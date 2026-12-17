import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SopKernel } from "./kernel.js";
import { buildMessageSearchSnippet, parseChatSearchQuery } from "./search.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function main() {
  // 1. Unit tests for natural date + multi-keyword parsing
  const refNow = new Date(2026, 11, 9, 17, 30, 0, 0); // 2026-12-09 17:30 local

  const q1 = parseChatSearchQuery("昨天 宣传片 配音", refNow);
  assert.equal(q1.dateLabel, "昨天");
  assert.deepEqual(q1.keywords, ["宣传片", "配音"]);
  assert.equal(new Date(q1.sinceTs!).getDate(), 8);
  assert.equal(new Date(q1.untilTs!).getDate(), 8);

  const q2 = parseChatSearchQuery("12月9日", refNow);
  assert.equal(q2.dateLabel, "12月9日");
  assert.deepEqual(q2.keywords, []);
  assert.equal(new Date(q2.sinceTs!).getMonth(), 11);
  assert.equal(new Date(q2.sinceTs!).getDate(), 9);

  const q3 = parseChatSearchQuery("2026-12-07 音频 字幕", refNow);
  assert.equal(q3.dateLabel, "2026-12-07");
  assert.deepEqual(q3.keywords, ["音频", "字幕"]);

  const q4 = parseChatSearchQuery("最近7天 渲染", refNow);
  assert.equal(q4.dateLabel, "最近7天");
  assert.deepEqual(q4.keywords, ["渲染"]);
  assert.equal(new Date(q4.sinceTs!).getDate(), 3);

  const snippet = buildMessageSearchSnippet(
    "前文有很多铺垫内容".repeat(12) +
      "这里是关键的配音混音成品位置assets/audio/master.wav" +
      "后续补充".repeat(8),
    ["配音"],
    64,
  );
  assert.ok(snippet.includes("配音"), "Snippet must center around matched keyword");
  assert.ok(snippet.startsWith("…"), "Snippet should include leading ellipsis when centered");

  // 2. End-to-end SQLite cross-room search + visibility & clearedTs filtering
  const dataDir = makeTempDir("tedcub-search-test-");
  try {
    const kernel = new SopKernel({
      dataDir,
      rolloverSoftTokenLimit: 20_000,
      rolloverWindowTurns: 6,
      sopHubDir: null,
    });

    const p1 = kernel.createPersona({
      name: "陈景言",
      role: "渠道审计",
      bio: "增长复盘",
      systemPrompt: "渠道审计专家",
      inContacts: false,
    });
    const p2 = kernel.createPersona({
      name: "温宁",
      role: "声音配音",
      bio: "配音混音",
      systemPrompt: "<!-- tedcub:squad-delegate -->",
      inContacts: false,
    });

    const directRoom = kernel.ensureDirectRoomForPersona(p1.id);
    const groupRoom = kernel.createRoom({
      name: "宣传片制作群",
      kind: "group",
      personas: [p1, p2],
    });
    const hiddenSubRoom = kernel.ensureDirectRoomForPersona(p2.id, groupRoom.id);

    const dayDec8 = new Date(2026, 11, 8, 14, 20, 0, 0).toISOString();
    const dayDec9 = new Date(2026, 11, 9, 16, 10, 0, 0).toISOString();

    const m1 = kernel.recordRoomMessage(directRoom.id, {
      role: "user",
      content: "帮我查一下昨天 YouTube 渠道的访问量和 Zenodo 下载数",
    }).message;
    const m2 = kernel.recordRoomMessage(groupRoom.id, {
      role: "assistant",
      personaId: p2.id,
      content: "主干线 part1-part5 的音频配音与字幕已经全部对齐完毕。",
    }).message;
    const mHidden = kernel.recordRoomMessage(hiddenSubRoom.id, {
      role: "assistant",
      personaId: p2.id,
      content: "这条子房镜像的音频配音消息不应该重复出现在外层搜索里。",
    }).message;

    // Backdate m1 to Dec 8, m2/mHidden to Dec 9 directly in SQLite
    const rawDb = new DatabaseSync(path.join(dataDir, "chat.db"));
    rawDb
      .prepare("UPDATE messages SET created_at = ?, created_ts = ? WHERE id = ?")
      .run(dayDec8, Date.parse(dayDec8), m1.id);
    rawDb
      .prepare("UPDATE messages SET created_at = ?, created_ts = ? WHERE id = ?")
      .run(dayDec9, Date.parse(dayDec9), m2.id);
    rawDb
      .prepare("UPDATE messages SET created_at = ?, created_ts = ? WHERE id = ?")
      .run(dayDec9, Date.parse(dayDec9), mHidden.id);
    rawDb.close();

    // Search "音频 配音" globally -> matches groupRoom only (hiddenSubRoom excluded!)
    const resAudio = kernel.searchGlobalChatHistory("音频 配音", { now: refNow });
    assert.equal(resAudio.totalHits, 1, "Hidden child sub-room must be excluded from global search");
    assert.equal(resAudio.groups.length, 1);
    assert.equal(resAudio.groups[0].roomId, groupRoom.id);
    assert.equal(resAudio.groups[0].latestHit.messageId, m2.id);

    // Search by natural date ONLY: "昨天" -> finds directRoom Dec 8 message
    const resYesterday = kernel.searchGlobalChatHistory("昨天", { now: refNow });
    assert.equal(resYesterday.parsed.dateLabel, "昨天");
    assert.equal(resYesterday.totalHits, 1);
    assert.equal(resYesterday.groups[0].roomId, directRoom.id);
    assert.equal(resYesterday.groups[0].latestHit.messageId, m1.id);

    // Search by date + keyword: "12月9日 字幕" -> finds groupRoom Dec 9 message
    const resDateKw = kernel.searchGlobalChatHistory("12月9日 字幕", { now: refNow });
    assert.equal(resDateKw.totalHits, 1);
    assert.equal(resDateKw.groups[0].latestHit.messageId, m2.id);

    // Search by speaker name + keyword: "温宁 对齐"
    const resSpeaker = kernel.searchGlobalChatHistory("温宁 对齐", { now: refNow });
    assert.equal(resSpeaker.totalHits, 1);
    assert.equal(resSpeaker.groups[0].latestHit.messageId, m2.id);

    // Single-room search also supports natural date
    const singleHits = kernel.searchChatHistory(directRoom.id, "2026-12-08 Zenodo", 20, refNow);
    assert.equal(singleHits.length, 1);
    assert.equal(singleHits[0].id, m1.id);

    // Respect clearedTs: after clearing directRoom history, global search excludes pre-clear message
    kernel.clearRoomChat(directRoom.id);
    const afterClear = kernel.searchGlobalChatHistory("Zenodo", { now: refNow });
    assert.equal(afterClear.totalHits, 0, "Cleared room messages must not resurface in global search");

    console.log(
      "PASS: verify-search (natural dates, multi-keyword, snippets, 3-tier visibility, clearedTs)",
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
