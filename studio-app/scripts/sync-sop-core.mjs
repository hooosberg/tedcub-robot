#!/usr/bin/env node
/**
 * Syncs the upstream SOP.md core (`sop_md/`) into `prototype/vendor/sop-md/`
 * without storing any local machine paths in metadata.
 *
 * Usage:
 *   node scripts/sync-sop-core.mjs            # Sync from SOP_CORE_DIR if configured, else GitHub upstream
 *   node scripts/sync-sop-core.mjs --local    # Sync strictly from SOP_CORE_DIR
 *   node scripts/sync-sop-core.mjs --upstream # Clone/fetch from GitHub upstream repo
 *   node scripts/sync-sop-core.mjs --check    # Verify vendor/sop-md matches local SOP_CORE_DIR (clean, tagged & pushed)
 *   node scripts/sync-sop-core.mjs --check --upstream # Also verify against GitHub upstream main/tag via ls-remote
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UPSTREAM_REPO = process.env.SOP_UPSTREAM_REPO || "https://github.com/hooosberg/SOP.md.git";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const prototypeRoot = path.resolve(__dirname, "..");
const vendorDir = path.join(prototypeRoot, "vendor", "sop-md");
const envPath = path.join(prototypeRoot, ".env");

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  for (const raw of fs.readFileSync(filePath, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    out[k] = v;
  }
  return out;
}

function copyTreeClean(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === "__pycache__" || entry.name === ".DS_Store" || entry.name.endsWith(".pyc")) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeClean(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function readGitCommit(repoDir) {
  try {
    return execFileSync("git", ["-C", repoDir, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function readSopVersion(sopMdDir) {
  const constantsPath = path.join(sopMdDir, "core", "constants.py");
  if (!fs.existsSync(constantsPath)) return "unknown";
  const text = fs.readFileSync(constantsPath, "utf8");
  const m = text.match(/CLI_VERSION\s*=\s*["']([^"']+)["']/);
  return m?.[1] || "unknown";
}

function readGitStatusDirty(repoDir) {
  try {
    return execFileSync("git", ["-C", repoDir, "status", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function readGitTagsAtHead(repoDir) {
  try {
    return execFileSync("git", ["-C", repoDir, "tag", "--points-at", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    return [];
  }
}

function readGitTagShortSha(repoDir, tag) {
  try {
    return execFileSync("git", ["-C", repoDir, "rev-parse", "--short", `${tag}^{commit}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

function readGitDiffNames(repoDir, range, subPath) {
  try {
    return execFileSync("git", ["-C", repoDir, "diff", "--name-only", range, "--", subPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    return null;
  }
}

function readGitBranchTracking(repoDir) {
  try {
    const head = execFileSync("git", ["-C", repoDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const upstream = execFileSync("git", ["-C", repoDir, "rev-parse", "origin/main"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return { head, upstream, syncedToOriginMain: Boolean(head && upstream && head === upstream) };
  } catch {
    return { head: null, upstream: null, syncedToOriginMain: null };
  }
}

function verifySynced({ localCoreDir, forceUpstream }) {
  const metaPath = path.join(vendorDir, "SYNC_META.json");
  const vendorPkgDir = path.join(vendorDir, "sop_md");
  if (!fs.existsSync(metaPath) || !fs.existsSync(path.join(vendorPkgDir, "core", "__init__.py"))) {
    throw new Error("vendor/sop-md 缺失或不完整，请先运行 npm run sync:sop。");
  }
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const vendorCodeVersion = readSopVersion(vendorPkgDir);
  if (!meta?.version || meta.version === "unknown" || vendorCodeVersion === "unknown") {
    throw new Error(`vendor/sop-md 版本异常: meta=${meta?.version}, code=${vendorCodeVersion}`);
  }
  if (meta.version !== vendorCodeVersion) {
    throw new Error(
      `vendor/sop-md 内部版本不一致: SYNC_META=${meta.version}, constants.py=${vendorCodeVersion}，请重新运行 npm run sync:sop。`,
    );
  }

  const hasLocalCore = Boolean(localCoreDir && fs.existsSync(path.join(localCoreDir, "sop_md", "core", "__init__.py")));
  if (hasLocalCore && !forceUpstream) {
    const dirty = readGitStatusDirty(localCoreDir);
    if (dirty) {
      throw new Error(`上游 SOP_CORE_DIR 存在未提交改动，请先完成上游测试/提交/发版后再同步 Tedcub。\n${dirty}`);
    }
    const localVersion = readSopVersion(path.join(localCoreDir, "sop_md"));
    const localSha = readGitCommit(localCoreDir);
    const tracking = readGitBranchTracking(localCoreDir);
    if (tracking.syncedToOriginMain === false) {
      throw new Error(
        `上游 SOP_CORE_DIR HEAD (${localSha}) 尚未推送到 origin/main，请先推送并打 tag v${localVersion} 发版。`,
      );
    }
    const headTags = readGitTagsAtHead(localCoreDir);
    const expectedTag = `v${localVersion}`;
    let expectedSha = localSha;
    let sopCodeUnchangedSinceTag = false;
    if (!headTags.includes(expectedTag)) {
      const tagSha = readGitTagShortSha(localCoreDir, expectedTag);
      const sopCodeDiff = tagSha ? readGitDiffNames(localCoreDir, `${expectedTag}..HEAD`, "sop_md") : null;
      if (tagSha && Array.isArray(sopCodeDiff) && sopCodeDiff.length === 0) {
        expectedSha = tagSha;
        sopCodeUnchangedSinceTag = true;
      } else {
        throw new Error(
          `上游 SOP_CORE_DIR 当前 HEAD (${localSha}, CLI_VERSION=${localVersion}) 缺少对应发布标签 ${expectedTag}（当前 tags: ${headTags.join(", ") || "无"}），且 sop_md/ 存在未发版代码改动，禁止同步未正式发版的提交。`,
        );
      }
    }
    if (meta.version !== localVersion || meta.commitSha !== expectedSha) {
      throw new Error(
        `vendor/sop-md (${meta.version}@${meta.commitSha}) 落后或偏离上游 SOP_CORE_DIR (${localVersion}@${expectedSha})，请先运行 npm run sync:sop。`,
      );
    }
    if (sopCodeUnchangedSinceTag) {
      console.error(
        `[sync-sop-core] Note: Upstream HEAD (${localSha}) has docs/paper-only commits since ${expectedTag} (${expectedSha}); sop_md/ core code is unchanged.`,
      );
    }
  }

  if (forceUpstream) {
    const out = execFileSync("git", ["ls-remote", UPSTREAM_REPO, "refs/heads/main", `refs/tags/v${meta.version}^{}`, `refs/tags/v${meta.version}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 20_000,
    });
    const mainLine = out
      .split(/\r?\n/)
      .find((line) => line.endsWith("\trefs/heads/main"));
    const remoteMainSha = mainLine ? mainLine.split(/\s+/)[0].slice(0, 7) : null;
    if (remoteMainSha && meta.commitSha && !remoteMainSha.startsWith(meta.commitSha) && !meta.commitSha.startsWith(remoteMainSha)) {
      throw new Error(
        `vendor/sop-md (${meta.version}@${meta.commitSha}) 与 GitHub 上游 main (${remoteMainSha}) 不一致，请先运行 npm run sync:sop:upstream。`,
      );
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      checked: true,
      version: meta.version,
      commitSha: meta.commitSha,
      localParity: hasLocalCore && !forceUpstream,
      upstreamChecked: forceUpstream,
    }),
  );
}

function main() {
  const args = new Set(process.argv.slice(2));
  const envFile = loadDotEnv(envPath);
  const localCoreDir = (process.env.SOP_CORE_DIR || envFile.SOP_CORE_DIR || "").trim();

  const forceUpstream = args.has("--upstream");
  const forceLocal = args.has("--local");
  const checkOnly = args.has("--check");

  if (checkOnly) {
    verifySynced({ localCoreDir, forceUpstream });
    return;
  }

  let sourceRepoDir = "";
  let sourceKind = "github-upstream";
  let tmpCloneDir = "";

  try {
    if (!forceUpstream && localCoreDir && fs.existsSync(path.join(localCoreDir, "sop_md", "core", "__init__.py"))) {
      sourceRepoDir = localCoreDir;
      sourceKind = "local-dev";
    } else if (forceLocal) {
      throw new Error("SOP_CORE_DIR 未配置或不包含 sop_md/core/__init__.py，无法执行本地同步。");
    } else {
      tmpCloneDir = fs.mkdtempSync(path.join(os.tmpdir(), "sop-md-upstream-"));
      execFileSync("git", ["clone", "--depth", "1", UPSTREAM_REPO, tmpCloneDir], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30_000,
      });
      sourceRepoDir = tmpCloneDir;
      sourceKind = "github-upstream";
    }

    const srcPkgDir = path.join(sourceRepoDir, "sop_md");
    if (!fs.existsSync(path.join(srcPkgDir, "core", "__init__.py"))) {
      throw new Error("上游仓库中未找到 sop_md/core/__init__.py。");
    }

    const commitSha = readGitCommit(sourceRepoDir);
    const version = readSopVersion(srcPkgDir);

    const dstPkgDir = path.join(vendorDir, "sop_md");
    fs.rmSync(dstPkgDir, { recursive: true, force: true });
    copyTreeClean(srcPkgDir, dstPkgDir);

    const meta = {
      source: sourceKind,
      upstreamRepo: UPSTREAM_REPO,
      version,
      commitSha,
      syncedAt: new Date().toISOString(),
    };
    fs.mkdirSync(vendorDir, { recursive: true });
    fs.writeFileSync(path.join(vendorDir, "SYNC_META.json"), JSON.stringify(meta, null, 2) + "\n", "utf8");

    console.log(JSON.stringify({ ok: true, ...meta }));
  } finally {
    if (tmpCloneDir) {
      fs.rmSync(tmpCloneDir, { recursive: true, force: true });
    }
  }
}

try {
  main();
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  process.exit(1);
}
