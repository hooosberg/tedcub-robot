import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolCapability } from "@chat-sop/harness-auth";
import { TEDCUB_MCP_TOOLS } from "./mcp-bridge.js";
import { CORE_CAPABILITY_MCP_TOOLS, type CoreCapabilitiesStatusSnapshot } from "./core-capabilities.js";
import { HOST_TOOLS } from "./host-tools.js";
import { TEDCUB_WORKSPACE_TOOL } from "./workspace-tool.js";

export interface PiToolDescriptor {
  name: string;
  label: string;
  category: "sop" | "filesystem" | "channel";
  capability: ToolCapability;
  description: string;
  layer: "pi-core";
}

export type PiSkillSource =
  | "builtin"
  | "sop-hub"
  | "pi"
  | "local";

export interface PiSkillDescriptor {
  id: string;
  name: string;
  description: string;
  source: PiSkillSource;
  path: string;
}

export interface PiMcpServerDescriptor {
  name: string;
  transport: "stdio" | "http" | "sse" | "unknown";
  commandOrUrl: string;
  source: "tedcub" | "pi" | "external";
  disabled?: boolean;
  configPath: string;
  description?: string;
  toolCount?: number;
  toolNames?: string[];
  runtimeInjected?: boolean;
}

export interface PiContextPluginDescriptor {
  id: string;
  name: string;
  description?: string;
  linkedUiPluginId?: string;
}

export interface PiProviderPluginDescriptor {
  id: string;
  name: string;
  nameZh?: string;
  shortName: string;
  shortNameZh?: string;
  kind: "model-api" | "external-agent";
  active: boolean;
  description: string;
  descriptionZh?: string;
  capabilities: {
    streamingThought: boolean;
    permissionBridge: boolean;
    ownsHarnessTools: boolean;
    usageSemantics: "per-step" | "turn-cumulative";
  };
}

export interface PiCapabilitiesSnapshot {
  scannedAt: string;
  piSdkVersion: string;
  layerBoundary: {
    uiLayer: string;
    piLayer: string;
    providerLayer: string;
  };
  tools: PiToolDescriptor[];
  skills: PiSkillDescriptor[];
  mcpServers: PiMcpServerDescriptor[];
  contextPlugins: PiContextPluginDescriptor[];
  providerPlugins: PiProviderPluginDescriptor[];
  counts: {
    tools: number;
    skills: number;
    mcpServers: number;
    contextPlugins: number;
    providerPlugins: number;
  };
}

export const BUILTIN_PI_TOOLS: PiToolDescriptor[] = [
  {
    name: "read_file",
    label: "读取本地文件",
    category: "filesystem",
    capability: "read",
    description: "读取已授权目录内的本地文件内容（受 Harness 权限白名单与 SOP 门禁保护）",
    layer: "pi-core",
  },
  {
    name: "write_file",
    label: "新建/写入本地文件",
    category: "filesystem",
    capability: "edit",
    description: "在已授权目录内新建或覆写文件，并自动登记为会话可预览产物",
    layer: "pi-core",
  },
  {
    name: "edit_file",
    label: "局部编辑本地文件",
    category: "filesystem",
    capability: "edit",
    description: "精确替换已授权目录内本地文件的目标片段，并自动登记产物",
    layer: "pi-core",
  },
  {
    name: "list_dir",
    label: "列出本地目录",
    category: "filesystem",
    capability: "read",
    description: "列出已授权目录中的文件与子文件夹结构",
    layer: "pi-core",
  },
  {
    name: "run_command",
    label: "执行终端命令",
    category: "filesystem",
    capability: "bash",
    description: "在本机执行 shell 命令（与外接代理同一套 bash 授权闸门、敏感路径防火墙与危险命令黑名单）",
    layer: "pi-core",
  },
  {
    name: "sop_hub_search",
    label: "检索全局 SOP 中枢",
    category: "sop",
    capability: "read",
    description: "检索全局 SOP 中枢的规范节点与 trails.log 避坑记忆",
    layer: "pi-core",
  },
  {
    name: "sop_hub_read_node",
    label: "读取 SOP 节点原文",
    category: "sop",
    capability: "read",
    description: "按需稀疏读取指定 .sop.md 或 run.yaml 节点原文",
    layer: "pi-core",
  },
  {
    name: "sop_validate_graph",
    label: "校验 SOP 工作区图谱",
    category: "sop",
    capability: "read",
    description: "调用 SOP.md v0.3.9 validate-graph 校验契约、菱形继承、run.yaml 与 trails.log",
    layer: "pi-core",
  },
  {
    name: "update_plan",
    label: "实时更新任务步骤条",
    category: "sop",
    capability: "read",
    description: "在多步骤复杂任务中向聊天界面实时同步 3–8 步执行清单与当前进度",
    layer: "pi-core",
  },
  {
    name: "ask_user_question",
    label: "交互确认与多步选择题",
    category: "sop",
    capability: "read",
    description:
      "向输入框上方交互抽屉推送 2–6 项单选/多选、是否确认、自定义填写以及多步「下一步 → 确认发送」向导",
    layer: "pi-core",
  },
  {
    name: "run_channel_action",
    label: "执行外部通道动作",
    category: "channel",
    capability: "web",
    description: "受 SOP [x] 硬抑制门禁与授权策略约束的外部动作通道",
    layer: "pi-core",
  },
  // Tedcub tool surface (mcp-bridge.ts) — identical for CLI agents (MCP) and model APIs (pi).
  ...[...TEDCUB_MCP_TOOLS, TEDCUB_WORKSPACE_TOOL, ...HOST_TOOLS].map(
    (t): PiToolDescriptor => ({
      name: t.name,
      label: "label" in t && typeof t.label === "string" ? t.label : t.name,
      category: "sop",
      capability: "read",
      description: t.description,
      layer: "pi-core",
    }),
  ),
];

function parseSkillFrontmatter(raw: string): { name?: string; description?: string } {
  const match = raw.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!match) return {};
  const block = match[1];
  const nameMatch = block.match(/^name:\s*(.+)$/m);
  const descMatch = block.match(/^description:\s*(.+)$/m);
  const stripQuotes = (s?: string) =>
    s ? s.trim().replace(/^["']|["']$/g, "").trim() : undefined;
  return {
    name: stripQuotes(nameMatch?.[1]),
    description: stripQuotes(descMatch?.[1]),
  };
}

function scanSkillsInDir(
  dir: string,
  source: PiSkillDescriptor["source"],
  seenIds: Set<string>,
  out: PiSkillDescriptor[],
): void {
  if (!fs.existsSync(dir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const entryPath = path.join(dir, entry.name);
    let skillFile = "";
    try {
      const stat = fs.statSync(entryPath);
      if (stat.isDirectory()) {
        const candidate = path.join(entryPath, "SKILL.md");
        if (fs.existsSync(candidate)) skillFile = candidate;
      }
    } catch {
      continue;
    }
    if (!skillFile) continue;

    try {
      const head = fs.readFileSync(skillFile, "utf8").slice(0, 2000);
      const fm = parseSkillFrontmatter(head);
      const name = fm.name || entry.name;
      const id = `${source}:${name}`;
      if (seenIds.has(name.toLowerCase())) continue;
      seenIds.add(name.toLowerCase());
      out.push({
        id,
        name,
        description: (fm.description || "已安装本地技能").slice(0, 180),
        source,
        path: skillFile,
      });
    } catch {
      // ignore unreadable skill file
    }
  }
}

const CONTEXT_PLUGIN_META: Record<
  string,
  { description: string; linkedUiPluginId?: string }
> = {
  "persona-mention-summary": {
    description: "识别消息中的 @搭档 并注入目标搭档的轻量跨会话摘要（关联 UI 插件 @ 搭档摘要接入）",
    linkedUiPluginId: "persona-mention",
  },
  "squad-dispatch": {
    description: "在协作群自动注入实时任务脑图快照与增量合并派单协议（关联 UI 插件 分线协作看板）",
    linkedUiPluginId: "squad-board",
  },
  "hot-workspace-radar": {
    description: "零冗余工作区焦点雷达：按 7 天半衰期注入近期活跃项目路径、脚本与决策",
  },
  "builtin-skills-catalog": {
    description: "在静态前缀注入 Tedcub 内置独家技能稀疏目录，日常聊天零 Token 浪费",
  },
};

function scanMcpConfigFile(
  filePath: string,
  source: PiMcpServerDescriptor["source"],
  home: string,
  seenNames: Set<string>,
  out: PiMcpServerDescriptor[],
): void {
  if (!fs.existsSync(filePath)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const serversObj = (raw.mcpServers || raw.servers || {}) as Record<string, any>;
    if (!serversObj || typeof serversObj !== "object") return;

    for (const [name, cfg] of Object.entries(serversObj)) {
      if (!cfg || typeof cfg !== "object") continue;
      const key = name.toLowerCase();
      if (seenNames.has(key)) continue;
      seenNames.add(key);

      let transport: PiMcpServerDescriptor["transport"] = "unknown";
      let commandOrUrl = "";
      if (typeof cfg.serverUrl === "string" || typeof cfg.url === "string") {
        const u = String(cfg.serverUrl || cfg.url);
        transport = u.includes("sse") ? "sse" : "http";
        // Strip query params to prevent leaking any token in URL
        commandOrUrl = u.split("?")[0];
      } else if (typeof cfg.command === "string") {
        transport = "stdio";
        const args = Array.isArray(cfg.args)
          ? cfg.args
              .slice(0, 3)
              .map((a: unknown) => path.basename(String(a)))
              .join(" ")
          : "";
        commandOrUrl = [path.basename(cfg.command), args].filter(Boolean).join(" ").trim();
      }

      out.push({
        name,
        transport,
        commandOrUrl: commandOrUrl || "(configured)",
        source,
        disabled: Boolean(cfg.disabled),
        configPath: filePath.replace(home, "~"),
        description: typeof cfg.description === "string" ? cfg.description.slice(0, 160) : undefined,
      });
    }
  } catch {
    // ignore invalid json
  }
}

export function resolveBuiltinSkillsDir(): string | null {
  const envDir = process.env.TEDCUB_BUILTIN_SKILLS_DIR?.trim();
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    envDir || "",
    path.resolve(here, "../../../skills"),
    path.resolve(here, "../../../../skills"),
    path.resolve(process.cwd(), "skills"),
    path.resolve(process.cwd(), "prototype", "skills"),
  ].filter(Boolean);

  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return dir;
      }
    } catch {
      // ignore invalid candidate
    }
  }
  return null;
}

export function listBuiltinSkills(): PiSkillDescriptor[] {
  const dir = resolveBuiltinSkillsDir();
  if (!dir) return [];
  const skills: PiSkillDescriptor[] = [];
  scanSkillsInDir(dir, "builtin", new Set<string>(), skills);
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

export function getPiCapabilitiesSnapshot(opts?: {
  sopHubDir?: string;
  localMcpUrl?: string;
  coreCapabilitiesStatus?: CoreCapabilitiesStatusSnapshot | null;
  contextPlugins?: PiContextPluginDescriptor[];
  providerPlugins?: PiProviderPluginDescriptor[];
}): PiCapabilitiesSnapshot {
  const home = os.homedir();
  const skills: PiSkillDescriptor[] = [];
  const seenSkills = new Set<string>();

  // Priority order: Tedcub built-in skills -> SOP Hub -> Pi agent skills -> generic local skills
  const builtinSkillsDir = resolveBuiltinSkillsDir();
  if (builtinSkillsDir) {
    scanSkillsInDir(builtinSkillsDir, "builtin", seenSkills, skills);
  }
  if (opts?.sopHubDir) {
    scanSkillsInDir(path.join(opts.sopHubDir, "skills"), "sop-hub", seenSkills, skills);
  }
  scanSkillsInDir(path.join(home, ".pi", "agent", "skills"), "pi", seenSkills, skills);
  scanSkillsInDir(path.join(home, ".agents", "skills"), "local", seenSkills, skills);
  scanSkillsInDir(path.join(home, ".gemini", "config", "skills"), "local", seenSkills, skills);
  scanSkillsInDir(path.join(home, ".gemini", "skills"), "local", seenSkills, skills);
  scanSkillsInDir(path.join(home, ".claude", "skills"), "local", seenSkills, skills);

  const sourceOrder: Record<PiSkillSource, number> = {
    builtin: 0,
    "sop-hub": 1,
    pi: 2,
    local: 3,
  };
  skills.sort(
    (a, b) => sourceOrder[a.source] - sourceOrder[b.source] || a.name.localeCompare(b.name),
  );

  // MCP servers: Tedcub's own runtime bridge first, then built-in core capabilities, then passive local MCP configs
  const coreStatus = opts?.coreCapabilitiesStatus ?? null;
  const extraCoreTools = [
    ...(coreStatus?.browser.enabled
      ? CORE_CAPABILITY_MCP_TOOLS.filter((t) => t.name === "tedcub_browser_control")
      : []),
    ...(coreStatus?.desktop.enabled
      ? CORE_CAPABILITY_MCP_TOOLS.filter((t) => t.name === "tedcub_desktop_control")
      : []),
  ];
  const tedcubMcpTools = [
    ...TEDCUB_MCP_TOOLS,
    ...extraCoreTools,
  ];
  const mcpServers: PiMcpServerDescriptor[] = [
    {
      name: "tedcub-memory",
      transport: "http",
      commandOrUrl: opts?.localMcpUrl || "http://127.0.0.1:3789/api/mcp",
      source: "tedcub",
      disabled: false,
      runtimeInjected: true,
      configPath: "Tedcub Robot Runtime (mcp-bridge)",
      description:
        "Tedcub Robot 自研本地记忆、SOP 中枢、定时调度与真物理机器人桥接 HTTP MCP 服务（动态注入会话）",
      toolCount: tedcubMcpTools.length,
      toolNames: tedcubMcpTools.map((t) => t.name),
    },
  ];
  const seenMcp = new Set<string>(["tedcub-memory"]);
  if (coreStatus?.browser.owner === "tedcub" && coreStatus.browser.hostScriptPath) {
    mcpServers.push({
      name: "agentlimb",
      transport: "stdio",
      commandOrUrl: `node ${path.basename(coreStatus.browser.hostScriptPath)}`,
      source: "tedcub",
      disabled: !coreStatus.browser.enabled,
      runtimeInjected: coreStatus.browser.enabled,
      configPath: "Tedcub Bundled (vendor/agentlimb)",
      description: "Tedcub 内置 Chrome 浏览器控制（AgentLimb），零外部配置开箱即用",
    });
    seenMcp.add("agentlimb");
  }
  if (coreStatus?.desktop.owner === "tedcub" && coreStatus.desktop.binaryPath) {
    mcpServers.push({
      name: "cua-driver",
      transport: "stdio",
      commandOrUrl: path.basename(coreStatus.desktop.binaryPath),
      source: "tedcub",
      disabled: !coreStatus.desktop.enabled,
      runtimeInjected: coreStatus.desktop.enabled,
      configPath: "Tedcub Bundled (vendor/cua-driver)",
      description: "Tedcub 内置电脑桌面操控驱动（cua-driver），支持窗口读取与鼠键自动化",
    });
    seenMcp.add("cua-driver");
  }
  scanMcpConfigFile(path.join(home, ".pi", "agent", "mcp.json"), "pi", home, seenMcp, mcpServers);
  scanMcpConfigFile(
    path.join(home, ".pi", "agent", "settings.json"),
    "pi",
    home,
    seenMcp,
    mcpServers,
  );
  scanMcpConfigFile(
    path.join(home, ".gemini", "config", "mcp_config.json"),
    "external",
    home,
    seenMcp,
    mcpServers,
  );
  scanMcpConfigFile(path.join(home, ".claude.json"), "external", home, seenMcp, mcpServers);
  scanMcpConfigFile(
    path.join(home, ".claude", "settings.json"),
    "external",
    home,
    seenMcp,
    mcpServers,
  );

  const contextPlugins: PiContextPluginDescriptor[] = (opts?.contextPlugins || []).map((cp) => {
    const meta = CONTEXT_PLUGIN_META[cp.id];
    return {
      ...cp,
      description: cp.description || meta?.description,
      linkedUiPluginId: cp.linkedUiPluginId || meta?.linkedUiPluginId,
    };
  });

  const providerPlugins = opts?.providerPlugins || [];

  return {
    scannedAt: new Date().toISOString(),
    piSdkVersion: "0.73.1",
    layerBoundary: {
      uiLayer:
        "Layer 1 (web-chat)：纯表现层插件宿主（右侧分栏插件、Composer 触发器与只读透视），零底层业务耦合。",
      piLayer:
        "Layer 2C (harness-pi)：自研 Pi 引擎、TurnContext 上下文插件管道、Tedcub MCP 桥、Skills 与直连内置工具。",
      providerLayer:
        "Layer 3 (provider-plugins)：可插拔模型与外接运行器注册表，严格隔离 external-agent 与 model-api。",
    },
    tools: BUILTIN_PI_TOOLS,
    skills,
    mcpServers,
    contextPlugins,
    providerPlugins,
    counts: {
      tools: BUILTIN_PI_TOOLS.length,
      skills: skills.length,
      mcpServers: mcpServers.length,
      contextPlugins: contextPlugins.length,
      providerPlugins: providerPlugins.length,
    },
  };
}
