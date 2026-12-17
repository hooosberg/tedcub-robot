import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isManagedServiceRunning,
  recordManagedServicePid,
  stopManagedService,
  type ManagedServiceStopResult,
} from "./service-lifecycle.js";
import type { ZenGateModelInfo } from "./zengate.js";

export interface OllamaPullProgressEvent {
  model: string;
  status: string;
  percent: number;
  completedBytes?: number;
  totalBytes?: number;
}

const retiredOllamaModels = new Set<string>();

function normalizeOllamaModelTag(id: string): string {
  const clean = id.trim().toLowerCase();
  if (!clean) return "";
  return clean.includes(":") ? clean : `${clean}:latest`;
}

/**
 * Detects permanent upstream retirement errors from Ollama Cloud proxy models
 * (e.g. `410 glm-4.6 was retired on June 16, 2026. Try glm-5.3-flash:cloud.`).
 */
export function isOllamaModelRetiredError(errorText?: string | null): boolean {
  if (!errorText) return false;
  return /\b410\b/i.test(errorText) || /\bwas retired on\b/i.test(errorText) || /\bmodel\b[^.\n]*\bretired\b/i.test(errorText);
}

export function markOllamaModelRetired(modelId: string): void {
  const norm = normalizeOllamaModelTag(modelId);
  if (norm) retiredOllamaModels.add(norm);
}

export function clearOllamaModelRetired(modelId: string): void {
  const norm = normalizeOllamaModelTag(modelId);
  if (norm) retiredOllamaModels.delete(norm);
}

export function isOllamaModelRetired(modelId: string): boolean {
  const norm = normalizeOllamaModelTag(modelId);
  return Boolean(norm && retiredOllamaModels.has(norm));
}

export interface OllamaRuntimeInfo {
  detected: boolean;
  running: boolean;
  managedByTedcub: boolean;
  baseUrl: string;
  apiKey: string;
  defaultModel: string;
  models: ZenGateModelInfo[];
  localModelCount: number;
  cloudModelCount: number;
}

interface RawOllamaTagModel {
  name?: string;
  model?: string;
  size?: number;
  remote_host?: string;
  remote_model?: string;
  details?: {
    family?: string;
    families?: string[] | null;
    parameter_size?: string;
  };
}

const EMBEDDING_MODEL_RE =
  /(^|[:/_-])(embed|embedding|bge|nomic-embed|mxbai-embed|snowflake-arctic-embed|all-minilm|rerank|jina-embeddings)/i;

function getOllamaHost(): string {
  const raw = (process.env.OLLAMA_HOST || "http://127.0.0.1:11434").trim();
  if (!raw) return "http://127.0.0.1:11434";
  const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  return withProto.replace(/\/+$/, "").replace(/\/v1$/i, "");
}

export function findOllamaBinary(): string | null {
  const envBin = process.env.OLLAMA_BIN?.trim();
  if (envBin && fs.existsSync(envBin)) return envBin;

  // Prefer lightweight pure-CLI installations first so Ollama never depends on
  // a resident Desktop GUI shell; keep Ollama.app bundle binary last as fallback.
  const cliCandidates: string[] =
    process.platform === "win32"
      ? [
          process.env.LOCALAPPDATA
            ? path.join(process.env.LOCALAPPDATA, "Programs", "Ollama", "ollama.exe")
            : "",
          process.env.ProgramFiles
            ? path.join(process.env.ProgramFiles, "Ollama", "ollama.exe")
            : "",
        ].filter(Boolean)
      : [
          "/opt/homebrew/bin/ollama",
          "/opt/homebrew/opt/ollama/bin/ollama",
          path.join(os.homedir(), ".local", "bin", "ollama"),
          "/usr/local/bin/ollama",
          "/usr/bin/ollama",
        ];

  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    cliCandidates.push(path.join(dir, process.platform === "win32" ? "ollama.exe" : "ollama"));
  }

  const appFallbacks =
    process.platform === "darwin"
      ? [
          "/Applications/Ollama.app/Contents/Resources/ollama",
          path.join(os.homedir(), "Applications/Ollama.app/Contents/Resources/ollama"),
        ]
      : [];

  const seen = new Set<string>();
  const ordered = [...cliCandidates, ...appFallbacks];
  for (const candidate of ordered) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      if (fs.existsSync(candidate)) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {
      // continue
    }
  }
  return null;
}

function parseParamBillions(paramSize?: string): number {
  if (!paramSize) return 0;
  const match = paramSize.trim().match(/^(\d+(?:\.\d+)?)\s*([bm])/i);
  if (!match) return 0;
  const num = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (!Number.isFinite(num)) return 0;
  return unit === "m" ? num / 1000 : num;
}

function isEmbeddingModel(m: RawOllamaTagModel): boolean {
  const id = String(m.name || m.model || "");
  if (EMBEDDING_MODEL_RE.test(id)) return true;
  const family = String(m.details?.family || "").toLowerCase();
  if (family === "bert" || family === "nomic-bert") return true;
  return false;
}

function isRemoteCloudProxyModel(m: RawOllamaTagModel): boolean {
  const id = String(m.name || m.model || "").toLowerCase();
  return Boolean(m.remote_host || m.remote_model || id.endsWith(":cloud"));
}

function scoreLocalChatModel(m: RawOllamaTagModel): number {
  const id = String(m.name || m.model || "").toLowerCase();
  const isRemote = isRemoteCloudProxyModel(m);
  const paramsB = parseParamBillions(m.details?.parameter_size);

  // Strictly prioritize true offline local models over :cloud proxy entries
  let score = isRemote ? -1000 : 1000;

  // Prefer capable 4B-32B local general chat models; deprioritize tiny <2B helper models
  if (!isRemote) {
    if (paramsB >= 7 && paramsB <= 32) score += 300;
    else if (paramsB >= 3 && paramsB < 7) score += 180;
    else if (paramsB > 32) score += 220;
    else if (paramsB > 0 && paramsB < 2) score -= 200;
  }

  // Model family quality bonus for tool-calling & multilingual reasoning
  if (id.startsWith("gemma4")) score += 90;
  else if (id.startsWith("qwen3.5")) score += 85;
  else if (id.startsWith("qwen3:") || id.startsWith("qwen3-")) score += 80;
  else if (id.startsWith("qwen2.5-coder")) score += 72;
  else if (id.startsWith("qwen2.5")) score += 70;
  else if (id.startsWith("deepseek")) score += 68;
  else if (id.startsWith("llama3")) score += 62;
  else if (id.startsWith("gemma3")) score += 55;
  else if (id.startsWith("mistral") || id.startsWith("phi4")) score += 50;

  // Slight tie-breaker toward larger parameter counts within the sweet spot
  score += Math.min(paramsB, 32);

  // Deprioritize specialized tiny function-calling or vision-only models when general chat models exist
  if (id.includes("functiongemma")) score -= 250;
  if (id.includes("-vl")) score -= 40;

  return score;
}

async function fetchOllamaTags(host: string): Promise<{
  ok: boolean;
  models: ZenGateModelInfo[];
  localModelCount: number;
  cloudModelCount: number;
}> {
  try {
    const res = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return { ok: false, models: [], localModelCount: 0, cloudModelCount: 0 };
    const payload = (await res.json()) as { models?: RawOllamaTagModel[] };
    const rawList = Array.isArray(payload.models) ? payload.models : [];

    // Filter out embedding-only models and runtime-confirmed retired `:cloud` stubs;
    // keep both local offline models (ranked first) and healthy `:cloud` proxy models.
    const chatCandidates = rawList.filter((m) => {
      const id = String(m.name || m.model || "").trim();
      return Boolean(id) && !isEmbeddingModel(m) && !isOllamaModelRetired(id);
    });

    const localModelCount = chatCandidates.filter((m) => !isRemoteCloudProxyModel(m)).length;
    const cloudModelCount = chatCandidates.length - localModelCount;

    const sorted = [...chatCandidates].sort((a, b) => scoreLocalChatModel(b) - scoreLocalChatModel(a));
    const models: ZenGateModelInfo[] = sorted.map((m) => ({
      id: String(m.name || m.model || "").trim(),
      contextWindow: isRemoteCloudProxyModel(m) ? 128000 : 32768,
      state: "ready",
    }));

    return { ok: true, models, localModelCount, cloudModelCount };
  } catch {
    return { ok: false, models: [], localModelCount: 0, cloudModelCount: 0 };
  }
}

function getOllamaModelsDir(): string {
  const envDir = process.env.OLLAMA_MODELS?.trim();
  if (envDir) return envDir;
  return path.join(os.homedir(), ".ollama", "models");
}

/**
 * Discovers pulled Ollama models directly from `~/.ollama/models/manifests` without
 * waking `ollama serve`, enabling zero-power standby detection when Ollama is idle.
 */
export function discoverOfflineOllamaModelsFromDisk(modelsRoot = getOllamaModelsDir()): {
  models: ZenGateModelInfo[];
  localModelCount: number;
  cloudModelCount: number;
} {
  const manifestsDir = path.join(modelsRoot, "manifests");
  if (!fs.existsSync(manifestsDir)) {
    return { models: [], localModelCount: 0, cloudModelCount: 0 };
  }

  const rawEntries: RawOllamaTagModel[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 5) return;
    let items: fs.Dirent[] = [];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.startsWith(".")) continue;
      const fullPath = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (item.isFile()) {
        const rel = path.relative(manifestsDir, fullPath);
        const parts = rel.split(path.sep).filter(Boolean);
        // Expected: <registry>/<namespace>/<model>/<tag>
        if (parts.length < 4) continue;
        const tag = parts[parts.length - 1];
        const modelName = parts[parts.length - 2];
        const namespace = parts[parts.length - 3];
        const registry = parts.slice(0, parts.length - 3).join("/");
        const fullName =
          registry === "registry.ollama.ai" && namespace === "library"
            ? `${modelName}:${tag}`
            : registry === "registry.ollama.ai"
              ? `${namespace}/${modelName}:${tag}`
              : `${registry}/${namespace}/${modelName}:${tag}`;

        let isCloud = tag.toLowerCase() === "cloud";
        try {
          const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8")) as {
            remote?: unknown;
            layers?: Array<{ mediaType?: string; size?: number }>;
          };
          if (parsed.remote) isCloud = true;
          const modelLayer = Array.isArray(parsed.layers)
            ? parsed.layers.find((l) => String(l.mediaType || "").includes(".image.model"))
            : undefined;
          if (modelLayer && typeof modelLayer.size === "number" && modelLayer.size < 1024) {
            isCloud = true;
          }
        } catch {
          // ignore malformed manifest
        }

        rawEntries.push({
          name: fullName,
          remote_host: isCloud ? "cloud" : undefined,
        });
      }
    }
  };

  walk(manifestsDir, 0);

  const chatCandidates = rawEntries.filter((m) => {
    const id = String(m.name || "").trim();
    return Boolean(id) && !isEmbeddingModel(m) && !isOllamaModelRetired(id);
  });

  const localModelCount = chatCandidates.filter((m) => !isRemoteCloudProxyModel(m)).length;
  const cloudModelCount = chatCandidates.length - localModelCount;

  const sorted = [...chatCandidates].sort((a, b) => scoreLocalChatModel(b) - scoreLocalChatModel(a));
  const models: ZenGateModelInfo[] = sorted.map((m) => ({
    id: String(m.name || "").trim(),
    contextWindow: isRemoteCloudProxyModel(m) ? 128000 : 32768,
    state: "ready",
  }));

  return { models, localModelCount, cloudModelCount };
}

export async function ensureOllamaRunning(options?: {
  autoStart?: boolean;
}): Promise<OllamaRuntimeInfo> {
  const host = getOllamaHost();
  const baseUrl = `${host}/v1`;
  const bin = findOllamaBinary();
  let tagResult = await fetchOllamaTags(host);

  if (!tagResult.ok && options?.autoStart !== false && bin) {
    try {
      const logDir = path.join(os.homedir(), ".tedcub");
      fs.mkdirSync(logDir, { recursive: true });
      const logFd = fs.openSync(path.join(logDir, "ollama.out.log"), "a");
      const child = spawn(bin, ["serve"], {
        detached: true,
        windowsHide: true,
        stdio: ["ignore", logFd, logFd],
      });
      if (child.pid) {
        recordManagedServicePid("ollama", child.pid, 11434);
      }
      child.unref();
      fs.closeSync(logFd);

      for (let i = 0; i < 10; i += 1) {
        await new Promise((r) => setTimeout(r, 400));
        tagResult = await fetchOllamaTags(host);
        if (tagResult.ok) break;
      }
    } catch {
      // ignore spawn errors
    }
  }

  const diskFallback = !tagResult.ok ? discoverOfflineOllamaModelsFromDisk() : null;
  const models = tagResult.ok ? tagResult.models : diskFallback?.models || [];
  const localModelCount = tagResult.ok
    ? tagResult.localModelCount
    : diskFallback?.localModelCount || 0;
  const cloudModelCount = tagResult.ok
    ? tagResult.cloudModelCount
    : diskFallback?.cloudModelCount || 0;

  return {
    detected: Boolean(bin || tagResult.ok),
    running: tagResult.ok,
    managedByTedcub: tagResult.ok && isManagedServiceRunning("ollama"),
    baseUrl,
    apiKey: "ollama-local",
    defaultModel: models[0]?.id || "",
    models,
    localModelCount,
    cloudModelCount,
  };
}

export async function deleteOllamaModel(
  modelId: string,
  baseUrl?: string,
): Promise<boolean> {
  const clean = modelId.trim();
  if (!clean) return false;
  const host = (baseUrl ? baseUrl.replace(/\/+$/, "").replace(/\/v1$/i, "") : "") || getOllamaHost();
  try {
    const res = await fetch(`${host}/api/delete`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: clean }),
      signal: AbortSignal.timeout(2500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function stopOllamaService(): Promise<ManagedServiceStopResult> {
  const host = getOllamaHost();
  return stopManagedService("ollama", async () => {
    const res = await fetchOllamaTags(host);
    return res.ok;
  });
}

const VALID_OLLAMA_MODEL_RE = /^[a-zA-Z0-9._:/-]+$/;

/**
 * Streams a real Ollama model download via `POST /api/pull`, emitting progress updates
 * and returning the refreshed OllamaRuntimeInfo once the pull succeeds.
 */
export async function pullOllamaModelStream(
  rawModelName: string,
  onProgress?: (ev: OllamaPullProgressEvent) => void,
  signal?: AbortSignal,
): Promise<{ model: string; runtime: OllamaRuntimeInfo }> {
  const modelName = rawModelName.trim();
  if (!modelName || modelName.length > 120 || !VALID_OLLAMA_MODEL_RE.test(modelName)) {
    throw new Error("无效的 Ollama 模型名称（示例：qwen3:8b、deepseek-r1:8b）。");
  }

  // Ensure Ollama daemon is running before pulling
  const preCheck = await ensureOllamaRunning({ autoStart: true });
  if (!preCheck.running) {
    throw new Error(
      preCheck.detected
        ? "无法启动本机 Ollama 服务（127.0.0.1:11434），请先确认 Ollama 可正常运行。"
        : process.platform === "win32"
          ? "未检测到本机 Ollama，请先安装 Ollama（winget install Ollama.Ollama 或前往 ollama.com）。"
          : "未检测到本机 Ollama，请先安装 Ollama（brew install ollama 或前往 ollama.com）。",
    );
  }

  const host = getOllamaHost();
  onProgress?.({
    model: modelName,
    status: "正在连接 Ollama 仓库并获取模型清单…",
    percent: 1,
  });

  const res = await fetch(`${host}/api/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: modelName, stream: true }),
    signal,
  });

  if (!res.ok || !res.body) {
    const errBody = await res.text().catch(() => "");
    throw new Error(errBody.trim() || `Ollama 下载请求失败（HTTP ${res.status}）`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let lastPercent = 1;
  // Track largest layer (weights blob) so multi-layer progress feels monotonic & accurate
  let largestLayerTotal = 0;
  let largestLayerCompleted = 0;

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let chunk: {
      status?: string;
      error?: string;
      digest?: string;
      total?: number;
      completed?: number;
    };
    try {
      chunk = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (chunk.error) {
      throw new Error(`Ollama 下载失败：${chunk.error}`);
    }
    const statusRaw = String(chunk.status || "").trim();
    const total = typeof chunk.total === "number" && chunk.total > 0 ? chunk.total : undefined;
    const completed =
      typeof chunk.completed === "number" && chunk.completed >= 0 ? chunk.completed : undefined;

    if (total && total >= largestLayerTotal) {
      largestLayerTotal = total;
      largestLayerCompleted = completed ?? 0;
    }

    let percent = lastPercent;
    if (statusRaw === "success") {
      percent = 100;
    } else if (statusRaw.includes("writing manifest")) {
      percent = Math.max(lastPercent, 98);
    } else if (statusRaw.includes("verifying sha256")) {
      percent = Math.max(lastPercent, 96);
    } else if (largestLayerTotal > 0) {
      const ratio = Math.min(1, largestLayerCompleted / largestLayerTotal);
      percent = Math.max(lastPercent, Math.min(95, Math.round(3 + ratio * 92)));
    } else if (statusRaw.includes("pulling manifest")) {
      percent = Math.max(lastPercent, 2);
    }
    lastPercent = percent;

    let displayStatus = statusRaw || "下载中…";
    if (statusRaw === "pulling manifest") displayStatus = "获取模型清单…";
    else if (statusRaw.startsWith("pulling ")) displayStatus = "正在下载模型权重…";
    else if (statusRaw.includes("verifying sha256")) displayStatus = "正在校验 SHA256 完整性…";
    else if (statusRaw.includes("writing manifest")) displayStatus = "正在写入本地模型配置…";
    else if (statusRaw === "success") displayStatus = "下载完成";

    onProgress?.({
      model: modelName,
      status: displayStatus,
      percent,
      completedBytes: largestLayerTotal > 0 ? largestLayerCompleted : completed,
      totalBytes: largestLayerTotal > 0 ? largestLayerTotal : total,
    });
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";
    for (const line of lines) {
      handleLine(line);
    }
  }
  if (buffer.trim()) {
    handleLine(buffer);
  }

  clearOllamaModelRetired(modelName);
  const runtime = await ensureOllamaRunning({ autoStart: false });
  const normalizedTarget = normalizeOllamaModelTag(modelName);
  const matched =
    runtime.models.find((m) => normalizeOllamaModelTag(m.id) === normalizedTarget)?.id ||
    modelName;

  onProgress?.({
    model: matched,
    status: "下载完成，已就绪",
    percent: 100,
    completedBytes: largestLayerTotal || undefined,
    totalBytes: largestLayerTotal || undefined,
  });

  return { model: matched, runtime };
}
