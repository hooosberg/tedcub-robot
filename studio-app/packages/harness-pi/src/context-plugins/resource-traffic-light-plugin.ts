import { resourceGate, type ResourceTrafficLightGate } from "../resource-gate.js";
import type { TurnContextContribution, TurnContextPlugin, TurnContextPluginInput } from "./types.js";

/**
 * Zero-overhead host compute traffic-light context plugin (Layer 2C).
 * - When the machine is idle (green light): returns `null` (0 tokens, 0 steps, 0 KV cache impact).
 * - When heavy jobs / wide scans / high host load are active (yellow / red): tail-appends
 *   a compact 1–2 line resource alert so any new or running AI partner immediately knows
 *   host capacity and who is occupying heavy slots.
 */
export function createResourceTrafficLightContextPlugin(
  gate: ResourceTrafficLightGate = resourceGate,
): TurnContextPlugin {
  return {
    id: "resource-traffic-light",
    name: "Host Resource Traffic Light",

    collect(input: TurnContextPluginInput): TurnContextContribution | null {
      const snap = gate.getSnapshot();
      if (snap.light === "green") {
        return null;
      }
      const locale = input.locale === "en" ? "en" : "zh-CN";
      const promptBlock = gate.formatBusyTailPrompt(locale, snap);
      if (!promptBlock) return null;

      const isZh = locale !== "en";
      const lightLabel =
        snap.light === "red"
          ? isZh
            ? "🔴 高负载保护"
            : "🔴 High Load"
          : isZh
            ? "🟡 算力忙碌"
            : "🟡 Busy";

      return {
        pluginId: "resource-traffic-light",
        promptBlock,
        step: {
          id: "plugin_resource_traffic_light",
          title: isZh ? `宿主机算力红绿灯 · ${lightLabel}` : `Host Traffic Light · ${lightLabel}`,
          detail: `${snap.host.cpuCores}c/${snap.host.totalMemGB}GB · heavy ${snap.heavyUsed}/${snap.heavyLimit} · scan ${snap.scanUsed}/${snap.scanLimit}`,
          outputPreview: promptBlock,
        },
        meta: {
          light: snap.light,
          heavyUsed: snap.heavyUsed,
          heavyLimit: snap.heavyLimit,
          scanUsed: snap.scanUsed,
          scanLimit: snap.scanLimit,
        },
      };
    },
  };
}

export const resourceTrafficLightContextPlugin: TurnContextPlugin =
  createResourceTrafficLightContextPlugin();
