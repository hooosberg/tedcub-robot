import React, { useState } from "react";
import {
  AlarmClock,
  Check,
  CheckCircle2,
  CircleDot,
  MessageSquare,
  Play,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  BUILTIN_NOTIFICATION_SOUNDS,
  getNotificationSound,
  previewNotificationSound,
  type NotificationSoundId,
  type SoundItemDescriptor,
  type SoundSlotId,
} from "../audio";
import { useAppPreferences } from "../preferences";

function ToneVisual({
  item,
  size = "md",
}: {
  item: SoundItemDescriptor;
  size?: "sm" | "md";
}) {
  const boxCls = size === "sm" ? "h-6 w-6 rounded-lg" : "h-9 w-9 rounded-xl";
  const imgCls = size === "sm" ? "h-4.5 w-4.5 object-contain" : "h-7 w-7 object-contain";
  const iconCls = size === "sm" ? "h-3.5 w-3.5 text-slate-600" : "h-4 w-4 text-slate-600";

  return (
    <span
      className={`tedcub-sound-icon-box flex shrink-0 items-center justify-center overflow-hidden ${boxCls}`}
    >
      {item.iconUrl ? (
        <img
          src={item.iconUrl}
          alt={item.labelZh}
          className={imgCls}
          loading="lazy"
          draggable={false}
        />
      ) : item.fallbackGlyph === "beads" ? (
        <CircleDot className={iconCls} />
      ) : item.fallbackGlyph === "check-circle" ? (
        <CheckCircle2 className={iconCls} />
      ) : (
        <Sparkles className={iconCls} />
      )}
    </span>
  );
}

function PillSwitch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 disabled:cursor-not-allowed disabled:opacity-45 ${
        checked
          ? "border-transparent bg-slate-900"
          : "border-slate-300/90 bg-slate-200/90"
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-[17px]" : "translate-x-[3px]"
        }`}
      />
    </button>
  );
}

export function SoundSettingsSection() {
  const { language, resolvedTheme, sound, updateSound, t } = useAppPreferences();
  const [editingSlot, setEditingSlot] = useState<SoundSlotId>("chatDone");
  const [previewingId, setPreviewingId] = useState<NotificationSoundId | null>(null);

  const volumePercent = Math.round(sound.volume * 100);
  const isMuted = !sound.enabled || volumePercent === 0;

  const triggerPreview = (id: NotificationSoundId) => {
    setPreviewingId(id);
    void previewNotificationSound(id, sound.volume);
    window.setTimeout(() => {
      setPreviewingId((cur) => (cur === id ? null : cur));
    }, 900);
  };

  const activeSlotSoundId: NotificationSoundId =
    editingSlot === "chatDone" ? sound.chatDoneSound : sound.scheduleTriggerSound;

  const handleSelectTone = (id: NotificationSoundId) => {
    if (editingSlot === "chatDone") {
      updateSound({ chatDoneSound: id, chatDoneEnabled: true });
    } else {
      updateSound({ scheduleTriggerSound: id, scheduleTriggerEnabled: true });
    }
    triggerPreview(id);
  };

  const chatTone = getNotificationSound(sound.chatDoneSound);
  const scheduleTone = getNotificationSound(sound.scheduleTriggerSound);

  const sliderTrackColor =
    resolvedTheme === "dark" ? "rgba(148, 163, 184, 0.24)" : "rgba(203, 213, 225, 0.9)";
  const sliderFillColor =
    resolvedTheme === "dark" ? "#3b82f6" : "#0f172a";

  const slots: {
    id: SoundSlotId;
    title: string;
    desc: string;
    enabled: boolean;
    tone: SoundItemDescriptor;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    {
      id: "chatDone",
      title: t("general.sound.slotChatTitle"),
      desc: t("general.sound.slotChatDesc"),
      enabled: sound.chatDoneEnabled,
      tone: chatTone,
      icon: MessageSquare,
    },
    {
      id: "scheduleTrigger",
      title: t("general.sound.slotScheduleTitle"),
      desc: t("general.sound.slotScheduleDesc"),
      enabled: sound.scheduleTriggerEnabled,
      tone: scheduleTone,
      icon: AlarmClock,
    },
  ];

  return (
    <section className="space-y-3.5">
      {/* Header + Master Toggle */}
      <div className="flex items-start justify-between gap-3">
        <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-900">
          {isMuted ? (
            <VolumeX className="h-4 w-4 text-slate-500" />
          ) : (
            <Volume2 className="h-4 w-4 text-slate-500" />
          )}
          {t("general.sound.title")}
        </h3>

        <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-600">
            {isMuted
              ? t("general.sound.mutedLabel")
              : `${t("general.sound.enabledLabel")} · ${volumePercent}%`}
          </span>
          <PillSwitch
            checked={sound.enabled}
            onChange={(next) => updateSound({ enabled: next })}
            label={t("general.sound.masterToggle")}
          />
        </div>
      </div>

      {/* Master Volume Bar */}
      <div
        className={`flex items-center gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 transition-opacity ${
          sound.enabled ? "opacity-100" : "pointer-events-none opacity-55"
        }`}
      >
        <button
          type="button"
          onClick={() => updateSound({ enabled: !sound.enabled })}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-slate-200/80 bg-white text-slate-600 transition hover:text-slate-900"
          title={t("general.sound.volume")}
        >
          {isMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
        </button>

        <div className="flex flex-1 items-center gap-3">
          <span className="shrink-0 text-[12px] font-medium text-slate-700">
            {t("general.sound.volume")}
          </span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={volumePercent}
            aria-label={t("general.sound.volume")}
            onChange={(e) => {
              const val = Number(e.target.value) / 100;
              updateSound({ volume: val, ...(val > 0 && !sound.enabled ? { enabled: true } : {}) });
            }}
            onPointerUp={() => {
              if (sound.enabled && sound.volume > 0) {
                triggerPreview(activeSlotSoundId);
              }
            }}
            className="tedcub-sound-slider w-full"
            style={{
              background: `linear-gradient(to right, ${sliderFillColor} 0%, ${sliderFillColor} ${volumePercent}%, ${sliderTrackColor} ${volumePercent}%, ${sliderTrackColor} 100%)`,
            }}
          />
          <span className="w-9 shrink-0 text-right font-mono text-[11.5px] font-medium tabular-nums text-slate-600">
            {volumePercent}%
          </span>
        </div>
      </div>

      {/* Two Scenario Cards (iOS Ringtone-style Slot Selector) */}
      <div
        className={`grid grid-cols-1 gap-2.5 transition-opacity sm:grid-cols-2 ${
          sound.enabled ? "opacity-100" : "pointer-events-none opacity-55"
        }`}
      >
        {slots.map((slot) => {
          const SlotIcon = slot.icon;
          const isEditing = editingSlot === slot.id;
          const toneLabel = language === "en" ? slot.tone.labelEn : slot.tone.labelZh;

          return (
            <div
              key={slot.id}
              role="button"
              tabIndex={0}
              onClick={() => setEditingSlot(slot.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setEditingSlot(slot.id);
                }
              }}
              className={`group flex cursor-pointer flex-col justify-between rounded-xl border p-3 text-left transition ${
                isEditing
                  ? "border-slate-900 bg-slate-50/90 ring-1 ring-slate-900/15"
                  : "border-slate-200/90 bg-white hover:border-slate-300 hover:bg-slate-50/50"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-semibold text-slate-900">
                  <SlotIcon className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                  <span className="truncate">{slot.title}</span>
                </div>

                <PillSwitch
                  checked={slot.enabled}
                  onChange={(next) =>
                    updateSound(
                      slot.id === "chatDone"
                        ? { chatDoneEnabled: next }
                        : { scheduleTriggerEnabled: next },
                    )
                  }
                  label={slot.title}
                />
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-200/60 pt-2">
                <div className="flex min-w-0 items-center gap-2">
                  <ToneVisual item={slot.tone} size="sm" />
                  <span className="truncate text-[12px] font-medium text-slate-800">
                    {toneLabel}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingSlot(slot.id);
                    triggerPreview(slot.tone.id);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200/80 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 transition hover:text-slate-900"
                >
                  <Play className="h-2.5 w-2.5 fill-current" />
                  {t("general.sound.previewBtn")}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Ringtone Picker Grid for the Selected Scenario */}
      <div
        className={`space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 transition-opacity ${
          sound.enabled ? "opacity-100" : "pointer-events-none opacity-55"
        }`}
      >
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="text-[11.5px] font-medium text-slate-700">
            {t("general.sound.pickerForPrefix")}{" "}
            <span className="font-semibold text-slate-900">
              {editingSlot === "chatDone"
                ? t("general.sound.slotChatTitle")
                : t("general.sound.slotScheduleTitle")}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {BUILTIN_NOTIFICATION_SOUNDS.map((item) => {
            const active = activeSlotSoundId === item.id;
            const isPreviewing = previewingId === item.id;
            const label = language === "en" ? item.labelEn : item.labelZh;
            const subtitle = language === "en" ? item.subtitleEn : item.subtitleZh;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectTone(item.id)}
                className={`group flex items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition ${
                  active
                    ? "border-slate-900 bg-white ring-1 ring-slate-900/15"
                    : "border-slate-200/80 bg-white hover:border-slate-300 hover:bg-slate-50/60"
                }`}
              >
                <ToneVisual item={item} size="md" />

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[12.5px] font-semibold text-slate-900">
                      {label}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-slate-400">
                      {item.durationLabel}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-slate-500">
                    {subtitle}
                  </div>
                </div>

                {active ? (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white">
                    {isPreviewing ? (
                      <Volume2 className="h-3 w-3 animate-pulse" />
                    ) : (
                      <Check className="h-3 w-3" />
                    )}
                  </span>
                ) : (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-slate-400 opacity-65 transition group-hover:bg-slate-100 group-hover:text-slate-700 group-hover:opacity-100">
                    <Play className="h-2.5 w-2.5 fill-current" />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
