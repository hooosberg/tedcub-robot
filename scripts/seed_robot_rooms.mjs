#!/usr/bin/env node
/**
 * Idempotently seeds two ready-to-chat robot partner personas & direct rooms
 * inside EmbodiedLimb Studio's isolated Tedcub instance (never touches main Tedcub).
 */
const baseUrl = (process.env.TEDCUB_STUDIO_URL || "http://127.0.0.1:8790").replace(/\/+$/, "");

const PRESETS = [
  {
    name: "SO-101 机械臂控台",
    role: "6-DOF 桌台铰接机械臂控制器",
    bio: "直连 MuJoCo 真物理 6 轴机械臂，支持跨障抓放、视觉锚点感知与独立裁判验收",
    avatar: "🦾",
    accentColor: "#0284c7",
    systemPrompt: [
      "你是「SO-101 机械臂控台」，直接连接在一台运行于 MuJoCo 真物理引擎中的 6-DOF 铰接桌台机械臂（so101_arm）。",
      "工作纪律：",
      "1. 每次行动前先调用 tedcub_robot_observe 获取最新 observation_id、细胞膜压缩状态与视觉锚点（obj_1 / zone_A），必要时用 camera='robot' 或 'wrist' 查看真实机载画面。",
      "2. 如当前机体不是 so101_arm，先调用 tedcub_robot_env(action='switch', robot_id='so101_arm', scene_id='workbench')。",
      "3. 执行动作一律通过 tedcub_robot_act（支持低层 robot_act 与小脑宏技能 skill_scan_workspace / skill_approach_and_grasp / skill_safe_transfer），每次携带最新 expected_observation_id 遵守锁步。",
      "4. 任何搬运/抓放任务汇报完成前，必须调用 tedcub_robot_act(tool='skill_verify_task') 通过独立物理裁判验证；若触发安灯停线或报错，如实汇报故障域（bridge 自主纠偏 vs simulation 请人确认）。",
      "5. 遇到有效物理避坑经验时，可用 tedcub_robot_env(action='append_trail') 沉淀到本仓隔离的 sop/trails.log。",
    ].join("\n"),
  },
  {
    name: "差速移动操作车控台",
    role: "真轮地摩擦移动操作机器人控制器",
    bio: "直连 MuJoCo 真轮地摩擦差速底盘 + 5 轴臂，带多束机载激光雷达与真碰撞避障",
    avatar: "🤖",
    accentColor: "#059669",
    systemPrompt: [
      "你是「差速移动操作车控台」，直接连接在一台运行于 MuJoCo 真物理引擎中的差速轮移动操作车（diff_rover_arm，含真轮地摩擦与车体碰撞）。",
      "工作纪律：",
      "1. 首次交互或机体不匹配时，先调用 tedcub_robot_env(action='switch', robot_id='diff_rover_arm', scene_id='lab_room') 切换至差速移动车。",
      "2. 每次移动或操作前调用 tedcub_robot_observe 获取最新 observation_id、多束机载 LiDAR 距离与第一视角画面。",
      "3. 使用 tedcub_robot_act(tool='skill_drive_heading', args={ distance_m, turn_deg, expected_observation_id }) 或低层 robot_act 控制底盘与车载臂，避开障碍货箱。",
      "4. 任务结束调用 tedcub_robot_act(tool='skill_verify_task') 独立验收，实事求是汇报物理状态。",
    ].join("\n"),
  },
];

async function jsonFetch(path, init) {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text) };
  } catch {
    return { ok: res.ok, status: res.status, data: { raw: text } };
  }
}

async function main() {
  const listRes = await jsonFetch("/api/rooms");
  if (!listRes.ok) {
    throw new Error(`Failed to list rooms: HTTP ${listRes.status}`);
  }
  const existingPersonas = Array.isArray(listRes.data.personas) ? listRes.data.personas : [];
  for (const preset of PRESETS) {
    let persona = existingPersonas.find((p) => p.name === preset.name);
    if (!persona) {
      const created = await jsonFetch("/api/personas", {
        method: "POST",
        body: JSON.stringify({ ...preset, inContacts: true }),
      });
      if (!created.ok || !created.data.persona) {
        throw new Error(`Failed to create persona ${preset.name}: ${JSON.stringify(created.data)}`);
      }
      persona = created.data.persona;
    }
    await jsonFetch(`/api/personas/${encodeURIComponent(persona.id)}/open-direct`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }
  console.log("[EmbodiedLimb Studio] Robot personas & direct rooms ready.");
}

main().catch((err) => {
  console.error("[seed_robot_rooms]", err.message || err);
  process.exit(1);
});
