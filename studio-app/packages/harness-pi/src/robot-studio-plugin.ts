import type { McpToolDefinition } from "./mcp-bridge.js";

export interface RobotStudioOpenPaneEvent {
  pluginId: "robot-studio";
  reason?: string;
}

export interface RobotStudioStatus {
  enabled: boolean;
  simUrl: string;
  reachable: boolean;
  robotId?: string;
  sceneId?: string;
  observationId?: string | number;
  stopped?: boolean;
  error?: string;
}

export const ROBOT_STUDIO_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "tedcub_robot_observe",
    description:
      "Observe the live MuJoCo physical robot (SO-101 6-DOF articulated arm or differential-drive mobile manipulator rover). Returns compressed sensor capsule (membrane dehydration), visual anchors (obj_1/zone_A with depth), tactile forces, LiDAR, action budget, lease & Andon status, and optionally captures onboard/wrist/overview PNG snapshots. Also opens Tedcub's right-pane Robot Studio viewer.",
    inputSchema: {
      type: "object",
      properties: {
        camera: {
          type: "string",
          enum: ["none", "robot", "wrist", "overview", "all"],
          description:
            "Optional camera snapshot to save as PNG path so you can inspect visuals (default 'robot').",
        },
        includeCapabilities: {
          type: "boolean",
          description: "Also include full robot kinematics, joint limits, and available action/skill schemas.",
        },
        openPane: {
          type: "boolean",
          description: "Automatically open/focus Tedcub's right-pane Robot Studio tab (default true).",
        },
      },
    },
  },
  {
    name: "tedcub_robot_act",
    description:
      "Send a physical control command, in-flight self-check, or cerebellum macro-skill to the live robot gateway. Every physical action returns a unified proprioception envelope (held_object, tactile forces, events like payload_dropped/impact, fresh observation_id). Always call tedcub_robot_observe (optionally includeCapabilities=true) first to obtain the latest string observation_id. Core primitives: robot_check ({check:'grasp'|'clearance'|'task'|'all',target_ref}), robot_move_to ({x,y,z,observation_id}), robot_gripper ({open:bool,observation_id}), robot_motor_command ({targets:{joint:val},observation_id}), robot_drive_wheels ({linear_m_s,angular_rad_s,duration_s,observation_id}), robot_reset ({}), robot_stop ({reason}). Cerebellum macro-skills: skill_scan_workspace ({center_x,center_y,radius_m,grid_n,observation_id}), skill_approach_and_grasp ({x,y,grasp_z,observation_id}), skill_safe_transfer ({target_x,target_y,release_z,release,observation_id}), skill_drive_heading ({distance_m,turn_deg,observation_id}), skill_navigate_to ({target_x,target_y,stop_distance_m,observation_id}), skill_verify_task ({mode:'zone'|'grasp',target_ref:'red_block'}), sop_record_trail ({symbol,note}).",
    inputSchema: {
      type: "object",
      properties: {
        tool: {
          type: "string",
          enum: [
            "robot_capabilities",
            "robot_check",
            "robot_move_to",
            "robot_gripper",
            "robot_motor_command",
            "robot_drive_wheels",
            "robot_reset",
            "robot_stop",
            "skill_scan_workspace",
            "skill_approach_and_grasp",
            "skill_safe_transfer",
            "skill_drive_heading",
            "skill_navigate_to",
            "skill_verify_task",
            "sop_record_trail",
          ],
          description: "Exact HostController tool or cerebellum macro-skill name.",
        },
        args: {
          type: "object",
          description:
            "Exact JSON arguments for the selected tool. Always pass the string observation_id returned by tedcub_robot_observe for physical actuation tools (e.g. { x: 0.12, y: 0.08, z: 0.18, observation_id: 'abc123:2' } or { target_x: 0.55, target_y: 0.55, observation_id: 'abc123:2' }).",
        },
        openPane: {
          type: "boolean",
          description: "Reveal the right-pane Robot Studio monitor (default true).",
        },
      },
      required: ["tool"],
    },
  },
  {
    name: "tedcub_robot_env",
    description:
      "Manage the Tedcub Robot physical simulation environment and isolated SOP/trails memory: switch between 'so101_arm' (6-DOF workbench arm), 'diff_rover_arm' (2-wheel mobile manipulator), 'scout_lift_arm' (4-wheel elevator mobile manipulator for floor-to-desk heights), and 'bionic_quadruped' (12-DOF bionic quadruped robot dog), select scenes ('workbench', 'lab_room', 'home_bedroom', 'rough_terrain') and noise profiles ('clean', 'noisy_home', 'rough_outdoor'), reset scene or robot pose, resolve Andon cord stop, inspect robot SOP & trails.log, or append a new field-note trail.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["status", "capabilities", "switch", "reset_scene", "reset_robot", "resolve_andon", "sop_info", "append_trail", "open_pane"],
          description: "Environment or SOP management action.",
        },
        robot_id: {
          type: "string",
          enum: ["so101_arm", "diff_rover_arm", "scout_lift_arm", "bionic_quadruped"],
          description: "Target robot model for action='switch' or 'sop_info'.",
        },
        scene_id: {
          type: "string",
          enum: ["workbench", "lab_room", "home_bedroom", "rough_terrain"],
          description: "Optional scene id ('workbench', 'lab_room', 'home_bedroom', 'rough_terrain').",
        },
        noise_profile: {
          type: "string",
          enum: ["clean", "noisy_home", "rough_outdoor"],
          description: "Optional physics/sensor noise profile ('clean', 'noisy_home', 'rough_outdoor').",
        },
        seed: { type: "number", description: "Optional scene randomization seed." },
        andon_action: {
          type: "string",
          description: "For action='resolve_andon': 'clear_andon' | 'reset_robot' | 'reset_scene'.",
        },
        trail_symbol: {
          type: "string",
          enum: ["+", "-", "~", "!", "x"],
          description: "For action='append_trail': SOP 5-symbol marker.",
        },
        trail_note: {
          type: "string",
          description: "For action='append_trail': concise operational lesson to record in isolated sop/trails.log.",
        },
      },
      required: ["action"],
    },
  },
];

export class RobotStudioPluginManager {
  private readonly simUrl: string;
  private readonly enabled: boolean;
  private readonly openPaneListeners = new Set<(ev: RobotStudioOpenPaneEvent) => void>();

  constructor(opts?: { simUrl?: string; enabled?: boolean }) {
    const envUrl = (process.env.EMBODIED_SIM_URL || "").trim();
    this.simUrl = (opts?.simUrl || envUrl || "http://127.0.0.1:8792").replace(/\/+$/, "");
    this.enabled = opts?.enabled ?? Boolean(opts?.simUrl || envUrl || process.env.EMBODIED_STUDIO_MODE === "1");
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getSimUrl(): string {
    return this.simUrl;
  }

  subscribeOpenPane(fn: (ev: RobotStudioOpenPaneEvent) => void): () => void {
    this.openPaneListeners.add(fn);
    return () => {
      this.openPaneListeners.delete(fn);
    };
  }

  emitOpenPane(reason?: string): void {
    const ev: RobotStudioOpenPaneEvent = { pluginId: "robot-studio", reason };
    for (const fn of this.openPaneListeners) {
      try {
        fn(ev);
      } catch {
        // ignore listener errors
      }
    }
  }

  private async requestJson(
    path: string,
    init?: { method?: string; body?: Record<string, unknown>; timeoutMs?: number },
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
    const method = init?.method || "GET";
    const res = await fetch(`${this.simUrl}${path}`, {
      method,
      headers: init?.body ? { "Content-Type": "application/json" } : undefined,
      body: init?.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init?.timeoutMs ?? 45_000),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = { raw: text };
    }
    return { ok: res.ok, status: res.status, data: parsed };
  }

  async getStatus(): Promise<RobotStudioStatus> {
    if (!this.enabled) {
      return { enabled: false, simUrl: this.simUrl, reachable: false };
    }
    try {
      const stateRes = await this.requestJson("/api/state", { timeoutMs: 3000 });
      const tel = (stateRes.data.telemetry || {}) as Record<string, unknown>;
      return {
        enabled: true,
        simUrl: this.simUrl,
        reachable: stateRes.ok,
        robotId: typeof tel.robot_id === "string" ? tel.robot_id : undefined,
        sceneId: typeof tel.scene_id === "string" ? tel.scene_id : undefined,
        observationId:
          typeof tel.observation_id === "string" || typeof tel.observation_id === "number"
            ? tel.observation_id
            : undefined,
        stopped: typeof tel.stopped === "boolean" ? tel.stopped : undefined,
      };
    } catch (err) {
      return {
        enabled: true,
        simUrl: this.simUrl,
        reachable: false,
        error: (err as Error).message || String(err),
      };
    }
  }

  async executeObserveTool(
    args: Record<string, unknown>,
    ownerId = "tedcub_agent",
  ): Promise<{ ok: boolean; text: string }> {
    if (args.openPane !== false) {
      this.emitOpenPane("robot_observe");
    }
    try {
      const obsRes = await this.requestJson("/api/robot/tool", {
        method: "POST",
        body: { tool: "robot_observe", args: {}, owner_id: ownerId },
      });
      const verbose = args.verbose === true;
      const rawObs = obsRes.data;
      const compactObs: Record<string, unknown> = verbose
        ? rawObs
        : {
            ok: rawObs.ok,
            observation_id: rawObs.observation_id,
            robot_id: rawObs.robot_id,
            scene_id: rawObs.scene_id,
            locomotion_mode: rawObs.locomotion_mode,
            noise_profile: rawObs.noise_profile,
            stable: rawObs.stable,
            capsule: rawObs.capsule,
            skill_hints: rawObs.skill_hints,
            tactile_brief: rawObs.tactile_brief,
            ...(rawObs.locomotion_mode !== "fixed" && rawObs.base_pose ? { base_pose: rawObs.base_pose } : {}),
            ...(rawObs.torso_lift_m !== null && rawObs.torso_lift_m !== undefined
              ? { torso_lift_m: rawObs.torso_lift_m }
              : {}),
          };
      const out: Record<string, unknown> = { observation: compactObs };
      const cam = String(args.camera || "robot").trim();
      if (cam && cam !== "none") {
        const cams = cam === "all" ? ["robot", "wrist", "overview"] : [cam];
        const snapshots: Record<string, unknown> = {};
        for (const c of cams) {
          const camRes = await this.requestJson("/api/robot/tool", {
            method: "POST",
            body: { tool: "robot_camera", args: { camera: c }, owner_id: ownerId },
          });
          const d = camRes.data;
          if (verbose) {
            snapshots[c] = d;
          } else {
            // Avoid duplicating full visual_anchors arrays already dehydrated inside observation.capsule / observation.visual_anchors*
            const anchorCount = Array.isArray(d.visual_anchors) ? d.visual_anchors.length : 0;
            snapshots[c] = {
              ok: d.ok !== false,
              camera: d.camera || c,
              observation_id: d.observation_id,
              image_bytes: d.image_bytes,
              saved_path: d.saved_path,
              anchor_count: anchorCount,
            };
          }
        }
        out.cameras = snapshots;
      }
      if (args.includeCapabilities === true) {
        const capRes = await this.requestJson("/api/robot/tool", {
          method: "POST",
          body: { tool: "robot_capabilities", args: {}, owner_id: ownerId },
        });
        out.capabilities = capRes.data;
      }
      return { ok: obsRes.ok, text: JSON.stringify(out) };
    } catch (err) {
      return {
        ok: false,
        text: `无法连接物理仿真引擎 (${this.simUrl})：${(err as Error).message || String(err)}`,
      };
    }
  }

  async executeActTool(
    args: Record<string, unknown>,
    ownerId = "tedcub_agent",
  ): Promise<{ ok: boolean; text: string }> {
    if (args.openPane !== false) {
      this.emitOpenPane("robot_act");
    }
    const tool = String(args.tool || "").trim();
    if (!tool) {
      return { ok: false, text: "缺少必填参数 tool（如 robot_move_to / skill_approach_and_grasp / skill_verify_task）。" };
    }
    const toolArgs =
      args.args && typeof args.args === "object" && !Array.isArray(args.args)
        ? (args.args as Record<string, unknown>)
        : {};
    try {
      const res = await this.requestJson("/api/robot/tool", {
        method: "POST",
        body: { tool, args: toolArgs, owner_id: ownerId },
        timeoutMs: 90_000,
      });
      return { ok: res.ok && res.data.ok !== false, text: JSON.stringify(res.data) };
    } catch (err) {
      return {
        ok: false,
        text: `机器人执行 ${tool} 失败 (${this.simUrl})：${(err as Error).message || String(err)}`,
      };
    }
  }

  async executeEnvTool(
    args: Record<string, unknown>,
    roomId = "default",
  ): Promise<{ ok: boolean; text: string }> {
    const action = String(args.action || "status").trim();
    this.emitOpenPane(`robot_env:${action}`);
    try {
      if (action === "open_pane") {
        const status = await this.getStatus();
        return { ok: true, text: JSON.stringify({ opened: true, status }, null, 2) };
      }
      if (action === "status") {
        const res = await this.requestJson("/api/state");
        return { ok: res.ok, text: JSON.stringify(res.data, null, 2) };
      }
      if (action === "capabilities") {
        const res = await this.requestJson("/api/robot/tool", {
          method: "POST",
          body: { tool: "robot_capabilities", args: {}, owner_id: roomId },
        });
        return { ok: res.ok, text: JSON.stringify(res.data, null, 2) };
      }
      if (action === "switch") {
        const robotId = String(args.robot_id || "so101_arm");
        const res = await this.requestJson("/api/env/switch", {
          method: "POST",
          body: {
            robot_id: robotId,
            scene_id: typeof args.scene_id === "string" ? args.scene_id : undefined,
            seed: typeof args.seed === "number" ? args.seed : 0,
            noise_profile: typeof args.noise_profile === "string" ? args.noise_profile : "clean",
          },
        });
        return { ok: res.ok, text: JSON.stringify(res.data, null, 2) };
      }
      if (action === "reset_scene") {
        const body: Record<string, unknown> = {};
        if (typeof args.seed === "number") body.seed = args.seed;
        if (typeof args.noise_profile === "string") body.noise_profile = args.noise_profile;
        const res = await this.requestJson("/api/env/reset_scene", {
          method: "POST",
          body,
        });
        return { ok: res.ok, text: JSON.stringify(res.data, null, 2) };
      }
      if (action === "reset_robot") {
        const res = await this.requestJson("/api/env/reset_robot", { method: "POST", body: {} });
        return { ok: res.ok, text: JSON.stringify(res.data, null, 2) };
      }
      if (action === "resolve_andon") {
        const res = await this.requestJson("/api/andon/resolve", {
          method: "POST",
          body: { action_id: String(args.andon_action || "clear_andon") },
        });
        return { ok: res.ok, text: JSON.stringify(res.data, null, 2) };
      }
      if (action === "sop_info") {
        const q = new URLSearchParams();
        if (typeof args.robot_id === "string" && args.robot_id) q.set("robot_id", args.robot_id);
        q.set("room_id", roomId);
        const res = await this.requestJson(`/api/sop?${q.toString()}`);
        return { ok: res.ok, text: JSON.stringify(res.data, null, 2) };
      }
      if (action === "append_trail") {
        const res = await this.requestJson("/api/sop/trails", {
          method: "POST",
          body: {
            symbol: String(args.trail_symbol || "!"),
            scope: typeof args.robot_id === "string" ? args.robot_id : undefined,
            note: String(args.trail_note || ""),
          },
        });
        return { ok: res.ok, text: JSON.stringify(res.data, null, 2) };
      }
      return { ok: false, text: `未知 action: ${action}` };
    } catch (err) {
      return {
        ok: false,
        text: `仿真环境操作失败 (${action})：${(err as Error).message || String(err)}`,
      };
    }
  }
}
