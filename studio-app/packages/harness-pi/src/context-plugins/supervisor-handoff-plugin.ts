import { tierOfRoom } from "../room-access.js";
import type { TurnContextContribution, TurnContextPlugin, TurnContextPluginInput } from "./types.js";

/**
 * Lightweight, zero-overhead supervisor binding & handoff directive plugin (Layer 2C).
 * - Normal turns without pending handoff or active dispatch report: returns `null` (0 tokens).
 * - On pending supervisor handoff: injects a one-shot directive telling the worker to report
 *   only to the new supervisor and stop notifying the previous one.
 * - During active dispatched / self_check continuation: appends a 1-line current supervisor anchor.
 */
export const supervisorHandoffContextPlugin: TurnContextPlugin = {
  id: "supervisor-handoff",
  name: "Supervisor Handoff & Reporting Route",

  collect(input: TurnContextPluginInput): TurnContextContribution | null {
    const room = input.room;
    if (!room || (room.kind && room.kind !== "direct") || tierOfRoom(room) !== "user") {
      return null;
    }

    const isZh = input.locale !== "en";
    const notice = room.pendingHandoffNotice;
    if (notice) {
      const prevLabel = notice.fromName?.trim() || (isZh ? "原主管" : "the previous manager");
      const reasonLine = notice.reason?.trim()
        ? isZh
          ? `（原因：${notice.reason.trim()}）`
          : ` (reason: ${notice.reason.trim()})`
        : "";
      const promptBlock = isZh
        ? [
            `【组织汇报线交接生效】${reasonLine}`,
            `你的直属主管已由「${prevLabel}」正式变更为「${notice.toName}」（${notice.toRoomId}）。`,
            `从此刻起，所有进度、交付成果与结单汇报一律只面向「${notice.toName}」，严禁再通知或回执给「${prevLabel}」（系统亦已自动将后续与在途回执转投至新主管）。`,
          ].join("\n")
        : [
            `[Supervisor Handoff Effective]${reasonLine}`,
            `Your direct supervisor has changed from "${prevLabel}" to "${notice.toName}" (${notice.toRoomId}).`,
            `From now on, report deliverables and status ONLY to "${notice.toName}" and stop notifying "${prevLabel}" (system receipts now route automatically to the new supervisor).`,
          ].join("\n");

      return {
        pluginId: "supervisor-handoff",
        promptBlock,
        step: {
          id: "plugin_supervisor_handoff",
          title: isZh ? `汇报线交接 · 转归 ${notice.toName}` : `Supervisor Handoff · ${notice.toName}`,
          detail: `${prevLabel} → ${notice.toName}`,
          outputPreview: promptBlock,
        },
        meta: {
          handoffAt: notice.at,
          toRoomId: notice.toRoomId,
          toName: notice.toName,
        },
      };
    }

    const supId = room.supervisorRoomId;
    if (!supId) return null;
    const isScheduledOrDispatched =
      Boolean(room.pendingDispatchReport) ||
      input.userText.startsWith("[后台任务自动复查") ||
      input.userText.startsWith("[Scheduled") ||
      input.userText.startsWith("【来自 ");
    if (!isScheduledOrDispatched) return null;

    const sup = input.kernel.getRoom(supId);
    if (!sup || sup.deletedAt || tierOfRoom(sup) !== "sudo") return null;
    const supPersona = sup.personas.find((p) => p.id === sup.primaryPersonaId) || sup.personas[0];
    const supName = supPersona?.name || sup.name;

    const promptBlock = isZh
      ? `【当前直属主管】「${supName}」（${sup.id}）。本任务完成后由系统自动向其发送回执，无需联系其他原主管。`
      : `[Current Supervisor] "${supName}" (${sup.id}). Final completion receipts route automatically to this supervisor.`;

    return {
      pluginId: "supervisor-handoff",
      promptBlock,
      meta: {
        supervisorRoomId: sup.id,
        supervisorName: supName,
      },
    };
  },
};
