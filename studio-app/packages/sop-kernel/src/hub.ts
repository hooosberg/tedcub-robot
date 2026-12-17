import fs from "node:fs";
import path from "node:path";
import type { TrailEntry, TrailSign } from "./types.js";

export interface SopHubNodeInfo {
  id: string;
  relPath: string;
  absPath?: string;
  kind: "registry" | "master";
  title?: string;
}

export interface SopHubSnapshot {
  connected: boolean;
  hubDir?: string | null;
  hubName: string;
  workspaceVersion: string;
  mounts: Array<{ name: string; relPath: string; absPath: string }>;
  nodes: SopHubNodeInfo[];
  trails: TrailEntry[];
  runsCount: number;
  activeRuns: Array<{ name: string; relPath: string; snippet: string }>;
}

/**
 * Read-only native adapter for a local personal SOP.md v0.3 hub.
 * Loads workspace registry, masters, mounts, trails.log, and active runs directly
 * in-process (zero MCP overhead) without modifying any hub files.
 */
export class SopHubAdapter {
  private hubDir: string | null;

  constructor(hubDir: string | null) {
    this.hubDir = hubDir;
  }

  getHubDir(): string | null {
    return this.hubDir;
  }

  setHubDir(nextHubDir: string | null): void {
    this.hubDir = nextHubDir;
  }

  isConnected(): boolean {
    if (!this.hubDir) return false;
    return (
      fs.existsSync(path.join(this.hubDir, "sop-workspace.yaml")) ||
      fs.existsSync(path.join(this.hubDir, "SOP.md"))
    );
  }

  /**
   * Returns a key -> resolved absolute path dictionary for all declared `@mounts`
   * across `sop-workspace.yaml` and its inherited `extends:` chain.
   */
  getResolvedMounts(): Record<string, string> {
    const snap = this.getSnapshot();
    const out: Record<string, string> = {};
    for (const m of snap.mounts) {
      out[m.name] = m.absPath;
    }
    return out;
  }

  private loadMergedWorkspaceGraph(wsYamlPath: string): {
    workspaceVersion: string;
    name: string;
    mounts: Array<{ name: string; relPath: string; absPath: string }>;
    nodes: SopHubNodeInfo[];
    trailsPaths: string[];
    runsDirs: string[];
    hubDirs: string[];
  } {
    const visited = new Set<string>();
    const visitChain = (
      yamlFile: string,
    ): {
      workspaceVersion: string;
      name: string;
      mountsMap: Map<string, { name: string; relPath: string; absPath: string }>;
      registryMap: Map<string, { relPath: string; absPath: string }>;
      mastersList: Array<{ relPath: string; absPath: string }>;
      trailsPaths: string[];
      runsDirs: string[];
      hubDirs: string[];
    } | null => {
      const resolvedYaml = path.resolve(yamlFile);
      if (visited.has(resolvedYaml) || !fs.existsSync(resolvedYaml)) return null;
      visited.add(resolvedYaml);

      let stat: fs.Stats;
      try {
        stat = fs.statSync(resolvedYaml);
      } catch {
        return null;
      }
      const actualYaml = stat.isDirectory()
        ? path.join(resolvedYaml, "sop-workspace.yaml")
        : resolvedYaml;
      if (!fs.existsSync(actualYaml)) return null;
      visited.add(actualYaml);

      const wsDir = path.dirname(actualYaml);
      const parsed = parseSimpleWorkspaceYaml(fs.readFileSync(actualYaml, "utf8"));

      const mountsMap = new Map<string, { name: string; relPath: string; absPath: string }>();
      const registryMap = new Map<string, { relPath: string; absPath: string }>();
      const mastersList: Array<{ relPath: string; absPath: string }> = [];
      const trailsPaths: string[] = [];
      const runsDirs: string[] = [];
      const hubDirs: string[] = [];

      // 1. Inherit parents declared in `extends:` first so child overrides on key collision
      for (const ext of parsed.extendsList) {
        const parentCandidate = path.resolve(wsDir, ext);
        const parentGraph = visitChain(parentCandidate);
        if (!parentGraph) continue;
        for (const [k, v] of parentGraph.mountsMap.entries()) mountsMap.set(k, v);
        for (const [k, v] of parentGraph.registryMap.entries()) registryMap.set(k, v);
        for (const m of parentGraph.mastersList) {
          if (!mastersList.some((x) => x.absPath === m.absPath)) mastersList.push(m);
        }
        for (const tp of parentGraph.trailsPaths) {
          if (!trailsPaths.includes(tp)) trailsPaths.push(tp);
        }
        for (const rd of parentGraph.runsDirs) {
          if (!runsDirs.includes(rd)) runsDirs.push(rd);
        }
        for (const hd of parentGraph.hubDirs) {
          if (!hubDirs.includes(hd)) hubDirs.push(hd);
        }
      }

      // 2. Overlay current workspace declarations
      if (!hubDirs.includes(wsDir)) hubDirs.push(wsDir);
      for (const [mName, mRel] of Object.entries(parsed.mounts)) {
        mountsMap.set(mName, {
          name: mName,
          relPath: mRel,
          absPath: path.resolve(wsDir, mRel),
        });
      }
      for (const [nId, nRel] of Object.entries(parsed.registry)) {
        registryMap.set(nId, {
          relPath: nRel,
          absPath: path.resolve(wsDir, nRel),
        });
      }
      for (const mRel of parsed.masters) {
        const abs = path.resolve(wsDir, mRel);
        if (!mastersList.some((x) => x.absPath === abs)) {
          mastersList.push({ relPath: mRel, absPath: abs });
        }
      }

      const localTrails = path.resolve(wsDir, parsed.trailsFile || "trails.log");
      if (!trailsPaths.includes(localTrails)) trailsPaths.push(localTrails);
      const localRuns = path.resolve(wsDir, parsed.runsDir || "runs");
      if (!runsDirs.includes(localRuns)) runsDirs.push(localRuns);
      for (const extraRel of parsed.extraRunsDirs) {
        const extraAbs = path.resolve(wsDir, extraRel);
        if (!runsDirs.includes(extraAbs)) runsDirs.push(extraAbs);
      }

      return {
        workspaceVersion: parsed.workspaceVersion || "0.3",
        name: parsed.name || path.basename(wsDir),
        mountsMap,
        registryMap,
        mastersList,
        trailsPaths,
        runsDirs,
        hubDirs,
      };
    };

    const rootDir = path.dirname(path.resolve(wsYamlPath));
    const merged = visitChain(wsYamlPath);
    if (!merged) {
      return {
        workspaceVersion: "0.3",
        name: "personal-sop-hub",
        mounts: [],
        nodes: [],
        trailsPaths: [],
        runsDirs: [],
        hubDirs: [rootDir],
      };
    }

    const nodes: SopHubNodeInfo[] = [];
    for (const [id, info] of merged.registryMap.entries()) {
      const displayRel = path.relative(rootDir, info.absPath) || info.relPath;
      nodes.push({
        id,
        relPath: displayRel,
        absPath: info.absPath,
        kind: "registry",
        title: this.extractTitleFromAbs(info.absPath),
      });
    }
    for (const m of merged.mastersList) {
      const existing = nodes.find((n) => n.absPath === m.absPath || n.relPath === m.relPath);
      if (!existing) {
        const displayRel = path.relative(rootDir, m.absPath) || m.relPath;
        nodes.push({
          id: `master/${path.basename(m.absPath, ".sop.md")}`,
          relPath: displayRel,
          absPath: m.absPath,
          kind: "master",
          title: this.extractTitleFromAbs(m.absPath),
        });
      }
    }

    return {
      workspaceVersion: merged.workspaceVersion,
      name: merged.name,
      mounts: Array.from(merged.mountsMap.values()),
      nodes,
      trailsPaths: merged.trailsPaths,
      runsDirs: merged.runsDirs,
      hubDirs: merged.hubDirs,
    };
  }

  getSnapshot(): SopHubSnapshot {
    if (!this.hubDir || !this.isConnected()) {
      return {
        connected: false,
        hubDir: this.hubDir,
        hubName: "未挂载外部中枢",
        workspaceVersion: "-",
        mounts: [],
        nodes: [],
        trails: [],
        runsCount: 0,
        activeRuns: [],
      };
    }

    const wsYamlPath = path.join(this.hubDir, "sop-workspace.yaml");
    if (!fs.existsSync(wsYamlPath) && fs.existsSync(path.join(this.hubDir, "SOP.md"))) {
      // SOP.md v0.3.6+ Level-0 standalone SOP.md project support
      const sopAbs = path.join(this.hubDir, "SOP.md");
      const trails = this.readTrails(path.join(this.hubDir, "trails.log"));
      const activeRuns = this.scanRuns(path.join(this.hubDir, "runs"));
      return {
        connected: true,
        hubDir: this.hubDir,
        hubName: `${path.basename(this.hubDir)} (Level-0)`,
        workspaceVersion: "0.3",
        mounts: [],
        nodes: [
          {
            id: "master/SOP",
            relPath: "SOP.md",
            absPath: sopAbs,
            kind: "master",
            title: this.extractTitleFromAbs(sopAbs),
          },
        ],
        trails,
        runsCount: activeRuns.length,
        activeRuns,
      };
    }

    const graph = this.loadMergedWorkspaceGraph(wsYamlPath);
    const trails: TrailEntry[] = [];
    const seenTrailLines = new Set<string>();
    for (const tp of graph.trailsPaths) {
      for (const t of this.readTrails(tp)) {
        const sig = `${t.timestamp}|${t.sign}|${t.target}|${t.note}`;
        if (!seenTrailLines.has(sig)) {
          seenTrailLines.add(sig);
          trails.push(t);
        }
      }
    }

    const activeRuns: Array<{ name: string; relPath: string; snippet: string }> = [];
    const seenRunNames = new Set<string>();
    for (const rd of graph.runsDirs) {
      for (const r of this.scanRuns(rd)) {
        if (!seenRunNames.has(r.name)) {
          seenRunNames.add(r.name);
          activeRuns.push(r);
        }
      }
    }

    const hubRoot = path.resolve(this.hubDir);
    return {
      connected: true,
      hubDir: hubRoot,
      hubName: graph.name || "personal-sop-hub",
      workspaceVersion: graph.workspaceVersion || "0.3",
      mounts: graph.mounts,
      nodes: graph.nodes,
      trails,
      runsCount: activeRuns.length,
      activeRuns,
    };
  }

  readNode(nodeIdOrRelPath: string, maxChars = 6000): { ok: boolean; path?: string; content: string } {
    if (!this.hubDir || !this.isConnected()) {
      return { ok: false, content: "当前未挂载外部 SOP 中枢。" };
    }
    const query = (nodeIdOrRelPath || "").trim();
    if (!query) {
      return { ok: false, content: "未指定要读取的中枢节点或挂载路径。" };
    }

    const wsYamlPath = path.join(this.hubDir, "sop-workspace.yaml");
    const graph = fs.existsSync(wsYamlPath) ? this.loadMergedWorkspaceGraph(wsYamlPath) : null;
    const snap = this.getSnapshot();

    // Build explicit whitelist of allowed directory roots:
    // 1) Active hub root; 2) Inherited `extends:` parent hub dirs; 3) Explicitly declared `@mounts` roots
    const allowedRoots = new Set<string>([path.resolve(this.hubDir)]);
    if (graph) {
      for (const hd of graph.hubDirs) allowedRoots.add(path.resolve(hd));
    }
    for (const m of snap.mounts) {
      allowedRoots.add(path.resolve(m.absPath));
    }

    let full = "";
    let displayPath = query;

    // 1. Support `@mountKey/subpath` shorthand
    if (query.startsWith("@")) {
      const withoutAt = query.slice(1);
      const slashIdx = withoutAt.search(/[\\/]/);
      const mountKey = slashIdx >= 0 ? withoutAt.slice(0, slashIdx) : withoutAt;
      const subRel = slashIdx >= 0 ? withoutAt.slice(slashIdx + 1) : "";
      const mountObj = snap.mounts.find((m) => m.name === mountKey);
      if (!mountObj) {
        return { ok: false, content: `未在 sop-workspace.yaml 中找到挂载域 @${mountKey}` };
      }
      full = subRel ? path.resolve(mountObj.absPath, subRel) : path.resolve(mountObj.absPath);
      displayPath = full;
    } else {
      const matched = snap.nodes.find(
        (n) =>
          n.id === query ||
          n.relPath === query ||
          `sop://${n.id}` === query ||
          n.id.includes(query) ||
          n.relPath.includes(query),
      );
      if (matched) {
        full = matched.absPath ? path.resolve(matched.absPath) : path.resolve(this.hubDir, matched.relPath);
        displayPath = matched.relPath;
      } else {
        full = path.isAbsolute(query) ? path.resolve(query) : path.resolve(this.hubDir, query);
        displayPath = query;
      }
    }

    const safeRealpath = (p: string): string => {
      try {
        return fs.realpathSync(p);
      } catch {
        return path.resolve(p);
      }
    };
    const resolvedAllowedRoots = Array.from(allowedRoots).map(safeRealpath);
    const isInsideAllowed = (candidate: string) => {
      const norm = path.resolve(candidate);
      return resolvedAllowedRoots.some(
        (root) => norm === root || norm.startsWith(root + path.sep),
      );
    };

    if (!isInsideAllowed(full)) {
      return {
        ok: false,
        content: "安全边界拦截：禁止越界读取中枢及已声明挂载域（@mounts）之外的文件。",
      };
    }

    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      return { ok: false, content: `未找到中枢节点或挂载文件：${displayPath}` };
    }
    const realFull = safeRealpath(full);
    if (!isInsideAllowed(realFull)) {
      return {
        ok: false,
        content: "安全边界拦截：符号链接指向中枢及已声明挂载域（@mounts）之外。",
      };
    }
    const raw = fs.readFileSync(realFull, "utf8");
    return {
      ok: true,
      path: displayPath,
      content: raw.length > maxChars ? `${raw.slice(0, maxChars)}\n\n...(已截断，总长 ${raw.length} 字符)` : raw,
    };
  }

  searchHub(query: string, limit = 8): Array<{ source: string; line: string }> {
    if (!this.hubDir || !this.isConnected()) return [];
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const snap = this.getSnapshot();
    const hits: Array<{ source: string; line: string }> = [];

    // 1. Search trails.log first
    for (const t of snap.trails) {
      const text = `[${t.sign}] ${t.target} | ${t.timestamp} | ${t.note}`;
      if (text.toLowerCase().includes(q)) {
        hits.push({ source: "trails.log", line: text });
        if (hits.length >= limit) return hits;
      }
    }

    // 2. Search SOP node files (including inherited `extends:` parent nodes)
    const seenPaths = new Set<string>();
    for (const node of snap.nodes) {
      const full = node.absPath || path.join(this.hubDir, node.relPath);
      if (seenPaths.has(full)) continue;
      seenPaths.add(full);
      if (!fs.existsSync(full)) continue;
      const lines = fs.readFileSync(full, "utf8").split("\n");
      for (const line of lines) {
        if (line.toLowerCase().includes(q)) {
          hits.push({ source: `${node.id} (${node.relPath})`, line: line.trim().slice(0, 220) });
          if (hits.length >= limit) return hits;
        }
      }
    }

    return hits;
  }

  private extractTitleFromAbs(fullPath: string): string | undefined {
    if (!fs.existsSync(fullPath)) return undefined;
    try {
      const head = fs.readFileSync(fullPath, "utf8").slice(0, 600);
      const m = head.match(/^#\s+(.+)$/m);
      return m?.[1]?.trim();
    } catch {
      return undefined;
    }
  }

  private readTrails(trailsPath: string): TrailEntry[] {
    if (!fs.existsSync(trailsPath)) return [];
    const lines = fs.readFileSync(trailsPath, "utf8").split("\n");
    const entries: TrailEntry[] = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      // Support SOP.md v0.3 canonical format:
      //   YYYY-MM-DD | <+|-|x|~|!> | <target_id> | <reason>
      // as well as sign-first format:
      //   <+|-|x|~|!> | <target_id> | YYYY-MM-DD | <reason>
      let sign = "";
      let target = "";
      let timestamp = "";
      let note = "";
      if (trimmed.includes("|")) {
        const parts = trimmed.split("|").map((p) => p.trim());
        if (parts.length >= 4) {
          if (["+", "-", "x", "~", "!"].includes(parts[1])) {
            [timestamp, sign, target] = parts;
            note = parts.slice(3).join(" | ");
          } else if (["+", "-", "x", "~", "!"].includes(parts[0])) {
            [sign, target, timestamp] = parts;
            note = parts.slice(3).join(" | ");
          }
        }
      } else {
        const m = trimmed.match(/^([+\-x~!])\s+(\S+)\s+(\S+)\s+(.+)$/);
        if (m) {
          [, sign, target, timestamp, note] = m;
        }
      }
      if (!["+", "-", "x", "~", "!"].includes(sign)) continue;
      entries.push({
        sign: sign as TrailSign,
        target,
        timestamp,
        note,
      });
    }
    return entries;
  }

  private scanRuns(runsDir: string): Array<{ name: string; relPath: string; snippet: string }> {
    if (!fs.existsSync(runsDir)) return [];
    const results: Array<{ name: string; relPath: string; snippet: string }> = [];
    const entries = fs.readdirSync(runsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === "archive") continue;
      const runFile = path.join(runsDir, entry.name, "run.yaml");
      if (!fs.existsSync(runFile)) continue;
      const raw = fs.readFileSync(runFile, "utf8");
      const statusMatch = raw.match(/^\s*status:\s*["']?([a-zA-Z0-9_-]+)["']?/m);
      const status = (statusMatch?.[1] || "").toLowerCase();
      if (status === "completed" || status === "abandoned" || status === "cancelled" || status === "done") {
        continue;
      }
      const snippet = raw.slice(0, 400).trim();
      const relPath = this.hubDir
        ? path.relative(this.hubDir, runFile) || `runs/${entry.name}/run.yaml`
        : `runs/${entry.name}/run.yaml`;
      results.push({
        name: entry.name,
        relPath,
        snippet,
      });
    }
    return results;
  }
}

export function parseSimpleWorkspaceYaml(yaml: string): {
  workspaceVersion: string;
  name: string;
  trailsFile: string;
  runsDir: string;
  extraRunsDirs: string[];
  extendsList: string[];
  mounts: Record<string, string>;
  registry: Record<string, string>;
  masters: string[];
} {
  const result = {
    workspaceVersion: "0.3",
    name: "",
    trailsFile: "trails.log",
    runsDir: "runs",
    extraRunsDirs: [] as string[],
    extendsList: [] as string[],
    mounts: {} as Record<string, string>,
    registry: {} as Record<string, string>,
    masters: [] as string[],
  };

  let section = "";
  for (const rawLine of yaml.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line.trim() || line.trim().startsWith("#")) continue;

    if (!line.startsWith(" ") && !line.startsWith("\t")) {
      const top = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
      if (!top) continue;
      const key = top[1];
      const rawVal = stripInlineYamlComment(top[2]);
      const val = rawVal.replace(/^["']|["']$/g, "").trim();
      if (!rawVal) {
        section = key;
      } else {
        section = "";
        if (key === "workspace_version") result.workspaceVersion = val;
        if (key === "name") result.name = val;
        if (key === "trails_file") result.trailsFile = val;
        if (key === "runs_dir") result.runsDir = val;
        if (key === "extra_runs_dirs") {
          if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
            const inner = rawVal.slice(1, -1).trim();
            if (inner) {
              for (const part of inner.split(",")) {
                const cleaned = part.trim().replace(/^["']|["']$/g, "").trim();
                if (cleaned) result.extraRunsDirs.push(cleaned);
              }
            }
          } else if (val) {
            result.extraRunsDirs.push(val);
          }
        }
        if (key === "extends") {
          if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
            const inner = rawVal.slice(1, -1).trim();
            if (inner) {
              for (const part of inner.split(",")) {
                const cleaned = part.trim().replace(/^["']|["']$/g, "").trim();
                if (cleaned) result.extendsList.push(cleaned);
              }
            }
          } else if (val) {
            result.extendsList.push(val);
          }
        }
        if (key === "masters" && rawVal.startsWith("[") && rawVal.endsWith("]")) {
          const inner = rawVal.slice(1, -1).trim();
          if (inner) {
            for (const part of inner.split(",")) {
              const cleaned = part.trim().replace(/^["']|["']$/g, "").trim();
              if (cleaned) result.masters.push(cleaned);
            }
          }
        }
      }
      continue;
    }

    const trimmed = line.trim();
    if (section === "masters") {
      const m = trimmed.match(/^-\s+(.+)$/);
      if (m?.[1]) {
        const cleaned = stripInlineYamlComment(m[1]).replace(/^["']|["']$/g, "").trim();
        if (cleaned) result.masters.push(cleaned);
      }
    } else if (section === "extends") {
      const m = trimmed.match(/^-\s+(.+)$/);
      if (m?.[1]) {
        const cleaned = stripInlineYamlComment(m[1]).replace(/^["']|["']$/g, "").trim();
        if (cleaned) result.extendsList.push(cleaned);
      }
    } else if (section === "extra_runs_dirs") {
      const m = trimmed.match(/^-\s+(.+)$/);
      if (m?.[1]) {
        const cleaned = stripInlineYamlComment(m[1]).replace(/^["']|["']$/g, "").trim();
        if (cleaned) result.extraRunsDirs.push(cleaned);
      }
    } else if (section === "mounts" || section === "registry") {
      // Align with SOP.md v0.3.6+ colon-key splitting (supports `sop://...` and quoted keys with `:`)
      const kv = splitYamlKeyValue(trimmed);
      if (kv) {
        result[section][kv[0]] = kv[1];
      }
    }
  }

  return result;
}

function splitYamlKeyValue(line: string): [string, string] | null {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ":" && (i + 1 === line.length || /\s/.test(line[i + 1]))) {
      const key = line.slice(0, i).trim().replace(/^["']|["']$/g, "");
      const rawVal = line.slice(i + 1).trim();
      const val = stripInlineYamlComment(rawVal).replace(/^["']|["']$/g, "").trim();
      if (key && val) return [key, val];
      return null;
    }
  }
  return null;
}

function stripInlineYamlComment(val: string): string {
  let quote: string | null = null;
  for (let i = 0; i < val.length; i++) {
    const ch = val[i];
    if (quote) {
      if (ch === quote && val[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(val[i - 1]))) {
      return val.slice(0, i).trim();
    }
  }
  return val.trim();
}
