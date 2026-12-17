import type { RightPaneTab } from "../right-pane-tabs";

export const ROBOT_STUDIO_PLUGIN_ID = "robot-studio" as const;
export const ROBOT_STUDIO_TAB_ID = "plugin:robot-studio" as const;
export const ROBOT_STUDIO_PROXY = "/api/plugins/robot-studio/proxy" as const;

export function createRobotStudioTab(language: "en" | "zh-CN" = "zh-CN"): RightPaneTab {
  const isEn = language === "en";
  return {
    id: ROBOT_STUDIO_TAB_ID,
    kind: "plugin",
    pluginId: ROBOT_STUDIO_PLUGIN_ID,
    title: isEn ? "Robot Stage" : "机器人仿真台",
    subtitle: isEn
      ? "Isolated Physics Stage · Robot/Scene Switcher · Live Replay"
      : "独立物理仿真舞台 · 机型/场景切换 · 实时回放",
    openedAt: Date.now(),
  };
}

export interface RobotCatalogItem {
  id: string;
  title: string;
  subtitle?: string;
  kind?: string;
  default_scene?: string;
  has_mobile_base?: boolean;
}

export interface SceneCatalogItem {
  id: string;
  title: string;
  description?: string;
  recommended_robot?: string;
}

export interface NoiseProfileCatalogItem {
  id: string;
  title: string;
  description?: string;
}

export interface JointReading {
  pos: number;
  vel: number;
}

export interface TactilePadReading {
  touched: boolean;
  force_N: number;
  contacted_objects: string[];
}

export interface TactileTelemetry {
  left_pad?: TactilePadReading;
  right_pad?: TactilePadReading;
  palm?: TactilePadReading;
  any_contact?: boolean;
  max_force_N?: number;
  bilateral_held?: string | null;
  obstacle_contacts?: string[];
  arm_obstacle_contacts?: string[];
  chassis_contacts?: string[];
  chassis_impact_N?: number;
}

export interface WristRangefinderTelemetry {
  distance_m: number | null;
  surface_type?: string;
  hit_geom?: string | null;
  surface_z_est_m?: number | null;
}

export interface LidarSectorReading {
  bearing_deg: number;
  distance_m: number | null;
  type: "clear" | "object" | "obstacle" | "wall" | "surface" | string;
  hit: string | null;
}

export interface SensorSuiteTelemetry {
  enabled?: string[];
  imu_shock?: {
    current_g?: number;
    peak_g?: number;
    shock_detected?: boolean;
    chassis_hit_count?: number;
    recent_impacts?: Array<{
      sim_time_s?: number;
      shock_g?: number;
      part?: string;
      target?: string;
      force_N?: number;
    }>;
    recent_object_drops?: Array<{
      sim_time_s?: number;
      object_ref?: string;
      object?: string;
      impact_g?: number;
      impact_vel_m_s?: number;
    }>;
  };
  battery?: {
    percent?: number;
    remaining_wh?: number;
    capacity_wh?: number;
    voltage_v?: number;
    power_draw_w?: number;
    low_battery?: boolean;
  };
  thermal?: {
    ambient_c?: number;
    probe_c?: number;
    motor_c?: number;
    overheat_alert?: boolean;
  };
  olfactory?: {
    voc_ppm?: number;
    channels?: Record<string, number>;
    detected_odors?: Array<{ name?: string; ppm?: number; source?: string }>;
    gas_alert?: boolean;
  };
}

export interface AndonState {
  active?: boolean;
  domain?: string;
  code?: string;
  reason?: string;
  message?: string;
  options?: Array<{ id: string; label: string }>;
}

export interface RobotTelemetryData {
  frame_seq: number;
  robot_id: string;
  scene_id: string;
  seed: number;
  noise_profile?: string;
  locomotion_mode?: string;
  has_manipulator?: boolean;
  has_torso_lift?: boolean;
  observation_id: string;
  sim_time_s: number;
  stable: boolean;
  capsule?: string;
  base_pose?: { x?: number; y?: number; z?: number; yaw?: number };
  ee_position_m?: number[];
  gripper_opening_m?: number;
  joints?: Record<string, JointReading>;
  joint_limits?: Record<string, [number, number]>;
  tactile?: TactileTelemetry;
  sensors?: SensorSuiteTelemetry;
  wrist_rangefinder?: WristRangefinderTelemetry | null;
  onboard_lidar?: LidarSectorReading[] | null;
  actions_used?: number;
  max_actions?: number;
  stopped?: boolean;
  stop_reason?: string | null;
  andon?: AndonState | null;
  lease?: { holder_id?: string | null; holder?: string | null; active?: boolean; remaining_s?: number };
  camera_angle?: { azimuth: number; elevation: number; distance: number };
  annotate_onboard?: boolean;
}

export interface RecordingFrameMeta {
  id: number;
  sim_time_s: number;
  observation_id: string;
  action_label?: string;
  ts?: number;
}

export type FaultLayerId = "control_software" | "edge_runtime" | "robot_hardware" | "world_scene";

export interface RunLogEntry {
  id: number;
  ts: number;
  sim_time_s?: number;
  robot_id: string;
  scene_id: string;
  tool: string;
  owner_id: string;
  args: Record<string, unknown>;
  ok: boolean;
  duration_ms: number;
  observation_id?: string | null;
  error?: string | null;
  error_domain?: string | null;
  fault_layer?: FaultLayerId | null;
  fault_layer_label?: string | null;
  summary?: string;
}

export interface RunLogsPayload {
  total_calls: number;
  error_calls: number;
  fault_by_layer: Record<FaultLayerId, number>;
  last_verify?: Record<string, unknown> | null;
  logs: RunLogEntry[];
}

export interface SopPayload {
  robot_id: string;
  sop_markdown: string;
  trails: Array<{ ts?: string; symbol?: string; scope?: string; note?: string; raw?: string }>;
}
