import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  LogOut,
  Moon,
  Network,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
} from "lucide-react";
import { encode as encodeQr } from "uqr";
import {
  api,
  type LanAccessStatus,
  type LanInterfaceEndpoint,
  type LanSleepGuardMode,
} from "../api";
import { useAppPreferences } from "../preferences";

function QrCodeSvg({ value, size = 148 }: { value: string; size?: number }) {
  const matrix = useMemo(() => {
    try {
      return encodeQr(value, { ecc: "M", border: 2 });
    } catch {
      return null;
    }
  }, [value]);

  if (!matrix) return null;
  const count = matrix.size;

  return (
    <div
      className="inline-flex shrink-0 items-center justify-center rounded-xl border border-slate-200/90 bg-white p-2 shadow-2xs"
      style={{ backgroundColor: "#ffffff" }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${count} ${count}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label="LAN Pairing QR Code"
      >
        <rect width={count} height={count} fill="#ffffff" />
        {matrix.data.map((row, y) =>
          row.map((dark, x) =>
            dark ? (
              <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#0f172a" />
            ) : null,
          ),
        )}
      </svg>
    </div>
  );
}

function PillToggle({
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
      onClick={() => onChange(!checked)}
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

const TAILSCALE_DOWNLOAD_URL = "https://tailscale.com/download";
const EASYTIER_HOME_URL = "https://easytier.cn";
const SUNLOGIN_DOWNLOAD_URL = "https://sunlogin.oray.com/download";
const TODESK_DOWNLOAD_URL = "https://www.todesk.com/download.html";
const RUSTDESK_HOME_URL = "https://rustdesk.com";
const ANYDESK_HOME_URL = "https://anydesk.com";
const CLOUDFLARE_TUNNEL_DOCS_URL =
  "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/";
const TAILSCALE_FUNNEL_DOCS_URL = "https://tailscale.com/kb/1223/funnel";

function isVirtualMeshInterface(ep: LanInterfaceEndpoint): boolean {
  if (ep.kind === "tailscale") return true;
  if (ep.kind === "lan" && /^(utun|tun|wg|zt|easytier)/i.test(ep.interfaceName)) {
    return true;
  }
  return false;
}

function formatEndpointLabel(ep: LanInterfaceEndpoint, isZh: boolean): string {
  if (ep.kind === "custom") return isZh ? "自定义远程" : "Custom Remote";
  if (ep.kind === "tailscale") return "Tailscale";
  if (ep.interfaceName === "en0") return "Wi-Fi";
  if (/^(utun|tun|wg|zt|easytier)/i.test(ep.interfaceName)) {
    return isZh ? `虚拟组网 (${ep.interfaceName})` : `Virtual LAN (${ep.interfaceName})`;
  }
  return ep.interfaceName;
}

type ConnectionModeTab = "lan" | "mesh" | "custom" | "desktop";
type SleepPresetKey = "off" | "60" | "120" | "240" | "0";

const SLEEP_PRESET_OPTIONS: Array<{
  key: SleepPresetKey;
  minutes?: number;
  labelZh: string;
  labelEn: string;
}> = [
  { key: "off", labelZh: "跟随系统", labelEn: "System" },
  { key: "60", minutes: 60, labelZh: "1 小时后", labelEn: "1 hour" },
  { key: "120", minutes: 120, labelZh: "2 小时后", labelEn: "2 hours" },
  { key: "240", minutes: 240, labelZh: "4 小时后", labelEn: "4 hours" },
  { key: "0", minutes: 0, labelZh: "永不休眠", labelEn: "Never" },
];

function describeSleepPolicy(
  mode: LanSleepGuardMode,
  minutes: number,
  isZh: boolean,
): string {
  if (mode === "off") {
    return isZh
      ? "不主动阻止休眠，交由 Mac 系统设置控制（仅单对话开「防休眠」跑任务时保活）。"
      : "Follows macOS system sleep (only keeps awake during active turns with per-chat Keep Awake).";
  }
  const durationText = minutes > 0 ? formatIdleRemaining(minutes * 60_000, isZh) : "";
  if (mode === "ac-only") {
    if (minutes > 0) {
      return isZh
        ? `插电源时熄屏不断连；无任务且无操作 ${durationText}后自动休眠（拔电正常休眠）。`
        : `Stay reachable on AC power; auto-sleep after ${durationText} of inactivity (sleeps normally on battery).`;
    }
    return isZh
      ? "插电源时一直保持不断连，不会自动休眠（拔电后按系统正常休眠）。"
      : "Stay awake indefinitely while on AC power (sleeps normally on battery).";
  }
  if (minutes > 0) {
    return isZh
      ? `插电与电池供电均保持不断连；无任务且无操作 ${durationText}后自动休眠。`
      : `Stay reachable on AC and battery; auto-sleep after ${durationText} of inactivity.`;
  }
  return isZh
    ? "插电与电池供电均一直保持不断连，不会自动休眠（注意电量消耗）。"
    : "Always stay awake on AC and battery until switched off.";
}

function formatIdleRemaining(ms: number, isZh: boolean): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0 && mins > 0) {
    return isZh ? `${hours} 小时 ${mins} 分钟` : `${hours}h ${mins}m`;
  }
  if (hours > 0) {
    return isZh ? `${hours} 小时` : `${hours}h`;
  }
  return isZh ? `${mins} 分钟` : `${mins}m`;
}

export function LanSettingsSection() {
  const { language } = useAppPreferences();
  const isZh = language === "zh-CN";
  const [status, setStatus] = useState<LanAccessStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedEndpointUrl, setSelectedEndpointUrl] = useState<string>("");
  const [copiedKey, setCopiedKey] = useState<"url" | "code" | null>(null);
  const [activeGuideTab, setActiveGuideTab] = useState<ConnectionModeTab>("lan");
  const [customUrlInput, setCustomUrlInput] = useState<string>("");
  const [customUrlDirty, setCustomUrlDirty] = useState(false);
  const [customUrlNotice, setCustomUrlNotice] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const next = await api.getLanStatus();
      setStatus(next);
      setErrorMsg(null);
      setCustomUrlDirty((dirty) => {
        if (!dirty) {
          setCustomUrlInput(next.customRemoteUrl ?? "");
        }
        return dirty;
      });
      if (next.endpoints && next.endpoints.length > 0) {
        setSelectedEndpointUrl((cur) =>
          cur && next.endpoints?.some((ep) => ep.url === cur)
            ? cur
            : next.endpoints![0].url,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    const onFocus = () => {
      void loadStatus();
    };
    window.addEventListener("tedcub:window-focus", onFocus);
    return () => window.removeEventListener("tedcub:window-focus", onFocus);
  }, [loadStatus]);

  const handleToggleEnabled = async (nextEnabled: boolean) => {
    if (saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const next = await api.updateLanConfig({ enabled: nextEnabled });
      setStatus(next);
      if (next.endpoints && next.endpoints.length > 0) {
        setSelectedEndpointUrl((cur) =>
          cur && next.endpoints?.some((ep) => ep.url === cur)
            ? cur
            : next.endpoints![0].url,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveCustomRemoteUrl = async (rawValue: string) => {
    if (saving) return;
    const trimmed = rawValue.trim();
    setSaving(true);
    setCustomUrlNotice(null);
    try {
      const next = await api.updateLanConfig({ customRemoteUrl: trimmed });
      setStatus(next);
      setCustomUrlInput(next.customRemoteUrl ?? "");
      setCustomUrlDirty(false);
      if (next.customRemoteUrl) {
        const customEp = next.endpoints?.find((ep) => ep.kind === "custom");
        if (customEp) {
          setSelectedEndpointUrl(customEp.url);
        }
        setCustomUrlNotice({
          kind: "success",
          text: next.enabled
            ? isZh
              ? "已保存并放行跨域，上方二维码已切换到「自定义远程」入口。"
              : "Saved and allowed in CORS. QR code switched to Custom Remote."
            : isZh
              ? "已保存自定义远程地址；开启上方「允许手机端访问」后将自动生成配对二维码并放行跨域。"
              : "Custom remote URL saved. Turn on Allow Mobile Access above to generate its pairing QR code.",
        });
      } else {
        if (next.endpoints && next.endpoints.length > 0) {
          setSelectedEndpointUrl(next.endpoints[0].url);
        }
        setCustomUrlNotice({
          kind: "success",
          text: isZh ? "已清除自定义远程地址。" : "Custom remote URL cleared.",
        });
      }
    } catch (err) {
      setCustomUrlNotice({
        kind: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSelectSleepPreset = async (presetKey: SleepPresetKey, minutes?: number) => {
    if (saving) return;
    const currentMode = status?.sleepGuardMode ?? "ac-only";
    const currentMinutes = status?.sleepGuardIdleMinutes ?? 120;
    if (presetKey === "off") {
      if (currentMode === "off") return;
      setSaving(true);
      setErrorMsg(null);
      try {
        const next = await api.updateLanConfig({ sleepGuardMode: "off" });
        setStatus(next);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
      return;
    }

    const nextMode: LanSleepGuardMode = currentMode === "always" ? "always" : "ac-only";
    const nextMinutes = minutes ?? 120;
    if (currentMode === nextMode && currentMinutes === nextMinutes) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const next = await api.updateLanConfig({
        sleepGuardMode: nextMode,
        sleepGuardIdleMinutes: nextMinutes,
      });
      setStatus(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleBatteryAwake = async (allowOnBattery: boolean) => {
    if (saving) return;
    const nextMode: LanSleepGuardMode = allowOnBattery ? "always" : "ac-only";
    if ((status?.sleepGuardMode ?? "ac-only") === nextMode) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const next = await api.updateLanConfig({ sleepGuardMode: nextMode });
      setStatus(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRotatePasscode = async () => {
    if (saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const next = await api.rotateLanPasscode();
      setStatus(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async (text: string, key: "url" | "code") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1500);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleLogoutPhone = async () => {
    try {
      await api.logoutLan();
      window.dispatchEvent(new CustomEvent("tedcub:lan-auth-required"));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const endpoints = status?.endpoints ?? [];
  const hasMeshEndpoint = endpoints.some(isVirtualMeshInterface);
  const primaryLanEndpoint =
    endpoints.find((ep) => ep.kind === "lan" && !isVirtualMeshInterface(ep)) ?? null;
  const activeEndpoint =
    endpoints.find((ep) => ep.url === selectedEndpointUrl) || endpoints[0] || null;
  const savedCustomUrl = status?.customRemoteUrl ?? "";
  const hostPort = status?.port ?? 3789;
  const listenerErrors = status?.listener?.errors ?? {};
  const sleepGuard = status?.sleepGuard;
  const effectiveSleepMode: LanSleepGuardMode = status?.sleepGuardMode ?? "ac-only";
  const effectiveIdleMinutes = status?.sleepGuardIdleMinutes ?? 120;
  const activeSleepPresetKey: SleepPresetKey | null =
    effectiveSleepMode === "off"
      ? "off"
      : effectiveIdleMinutes === 60 ||
          effectiveIdleMinutes === 120 ||
          effectiveIdleMinutes === 240 ||
          effectiveIdleMinutes === 0
        ? (String(effectiveIdleMinutes) as SleepPresetKey)
        : null;

  const handleSelectEndpoint = (ep: LanInterfaceEndpoint) => {
    setSelectedEndpointUrl(ep.url);
    if (ep.kind === "custom") {
      setActiveGuideTab("custom");
    } else if (isVirtualMeshInterface(ep)) {
      setActiveGuideTab("mesh");
    } else {
      setActiveGuideTab("lan");
    }
  };

  const guideTabs: Array<{
    id: ConnectionModeTab;
    titleZh: string;
    titleEn: string;
    subZh: string;
    subEn: string;
    activeBadge?: boolean;
  }> = [
    {
      id: "lan",
      titleZh: "1. 同局域网 Wi-Fi",
      titleEn: "1. Local Wi-Fi",
      subZh: "默认 · 离线零配置",
      subEn: "Default · Offline",
      activeBadge: Boolean(primaryLanEndpoint),
    },
    {
      id: "mesh",
      titleZh: "2. 虚拟组网",
      titleEn: "2. Mesh VPN",
      subZh: "Tailscale / EasyTier",
      subEn: "Tailscale / EasyTier",
      activeBadge: hasMeshEndpoint,
    },
    {
      id: "custom",
      titleZh: "3. 自带远程地址",
      titleEn: "3. Custom Remote",
      subZh: "NAS / FRP / Cloudflare Tunnel",
      subEn: "NAS / FRP / Cloudflare Tunnel",
      activeBadge: Boolean(savedCustomUrl),
    },
    {
      id: "desktop",
      titleZh: "4. 远程桌面直控",
      titleEn: "4. Remote Desktop",
      subZh: "向日葵 / ToDesk / RustDesk",
      subEn: "RustDesk / AnyDesk",
    },
  ];

  return (
    <div className="space-y-6 p-6">
      {/* Section 1: Master Toggle + Pairing QR / Remote Status */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-900">
            <Smartphone className="h-4 w-4 text-slate-500" />
            {isZh ? "手机端网页访问与扫码配对" : "Mobile Web Access & Pairing"}
          </h3>
          {status && (
            <span
              className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                status.enabled
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-slate-200 bg-slate-50 text-slate-500"
              }`}
            >
              {status.enabled
                ? isZh
                  ? "已开启"
                  : "Enabled"
                : isZh
                  ? "未开启"
                  : "Off"}
            </span>
          )}
        </div>

        {loading ? (
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-3 text-xs text-slate-500">
            {isZh ? "正在检测本机网络状态..." : "Checking local network status..."}
          </div>
        ) : status && !status.isLoopback ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-900">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                {isZh ? "当前正在手机 / 远程端浏览" : "Connected remotely"}
              </div>
              <p className="text-[11.5px] leading-relaxed text-slate-500">
                {isZh
                  ? "为保障本机安全，开关远程访问、配置自定义地址或重置访问码需在电脑端「设置 → 手机与远程访问」中操作。"
                  : "Network toggles, custom remote URLs, and passcode rotation are restricted to desktop Settings → Mobile & Remote."}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleLogoutPhone()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-slate-300 hover:text-slate-900"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{isZh ? "退出当前设备" : "Lock This Device"}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
            {/* Master Toggle Row */}
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-slate-900">
                  {isZh ? "允许手机端访问（局域网 / 远程）" : "Allow Mobile Access (LAN / Remote)"}
                </div>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-slate-500">
                  {isZh
                    ? "零额外后台进程，内置静态资源压缩与防爆破鉴权。支持同 Wi-Fi、虚拟组网（Tailscale / EasyTier）、自带远程地址（NAS / FRP / 隧道），也可用向日葵 / ToDesk / RustDesk 直接远控电脑。"
                    : "Zero extra daemon, with built-in gzip/brotli compression and rate-limited auth. Works over local Wi-Fi, Tailscale/EasyTier, custom NAS/FRP/Tunnel URLs, or any remote desktop app."}
                </p>
              </div>
              <PillToggle
                checked={Boolean(status?.enabled)}
                onChange={(next) => void handleToggleEnabled(next)}
                disabled={saving}
                label={isZh ? "允许手机端访问" : "Allow Mobile Access"}
              />
            </div>

            {errorMsg && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] text-rose-700">
                {errorMsg}
              </div>
            )}

            {status?.enabled && (
              /* QR + Active Endpoint + 6-digit Passcode */
              <div className="border-t border-slate-200/70 pt-3">
                {endpoints.length === 0 ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11.5px] text-amber-800">
                    <span>
                      {isZh
                        ? "未检测到活跃的局域网 IPv4 网卡，请确认电脑已连接 Wi-Fi 或在下方填写自定义远程地址。"
                        : "No active LAN IPv4 interface detected. Check Wi-Fi or configure a custom remote URL below."}
                    </span>
                    <button
                      type="button"
                      onClick={() => void loadStatus()}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-300 bg-white px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      {isZh ? "刷新" : "Refresh"}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                    {activeEndpoint && (
                      <div className="flex shrink-0 flex-col items-center gap-1.5">
                        <QrCodeSvg value={activeEndpoint.pairUrl} size={136} />
                        <span className="text-[10.5px] text-slate-400">
                          {isZh ? "手机相机扫码直连" : "Scan with Phone Camera"}
                        </span>
                      </div>
                    )}

                    <div className="min-w-0 flex-1 space-y-2.5">
                      {/* Active Interface / Custom Remote Selector */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {endpoints.map((ep) => {
                          const active = activeEndpoint?.url === ep.url;
                          const tag = formatEndpointLabel(ep, isZh);
                          const Icon =
                            ep.kind === "custom"
                              ? Globe
                              : isVirtualMeshInterface(ep)
                                ? Network
                                : Wifi;
                          return (
                            <button
                              key={`${ep.kind}:${ep.url}`}
                              type="button"
                              onClick={() => handleSelectEndpoint(ep)}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                                active
                                  ? "border-slate-900 bg-white text-slate-900"
                                  : "border-slate-200/80 bg-white/60 text-slate-600 hover:bg-white"
                              }`}
                            >
                              <Icon className="h-3 w-3" />
                              <span>{tag}</span>
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() => void loadStatus()}
                          title={isZh ? "重新扫描本机网卡与虚拟组网入口" : "Rescan network interfaces"}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200/80 bg-white/60 px-2 py-1 text-[11px] font-medium text-slate-500 transition hover:bg-white hover:text-slate-800"
                        >
                          <RefreshCw className="h-3 w-3" />
                        </button>
                      </div>

                      {/* Direct URL */}
                      {activeEndpoint && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-slate-500">
                            {isZh ? "手机访问地址" : "Mobile URL"}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <code className="min-w-0 flex-1 truncate rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 font-mono text-[11.5px] text-slate-800 select-all">
                              {activeEndpoint.url}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopy(activeEndpoint.url, "url")}
                              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:text-slate-900"
                            >
                              {copiedKey === "url" ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              <span>
                                {copiedKey === "url"
                                  ? isZh
                                    ? "已复制"
                                    : "Copied"
                                  : isZh
                                    ? "复制"
                                    : "Copy"}
                              </span>
                            </button>
                          </div>
                          {activeEndpoint.kind !== "custom" && listenerErrors[activeEndpoint.ip] && (
                            <p className="text-[11px] text-amber-700">
                              {isZh ? "端口监听告警：" : "Bind notice: "}
                              {listenerErrors[activeEndpoint.ip]}
                            </p>
                          )}
                        </div>
                      )}

                      {/* 6-digit Passcode */}
                      {status.passcode && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-slate-500">
                            {isZh ? "6 位访问码（免扫码时输入）" : "6-Digit Passcode"}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="rounded-lg border border-slate-200/90 bg-white px-3 py-1 font-mono text-[13.5px] font-semibold tracking-[0.2em] text-slate-900 select-all">
                              {status.passcode}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopy(status.passcode!, "code")}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition hover:border-slate-300 hover:text-slate-900"
                            >
                              {copiedKey === "code" ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              <span>
                                {copiedKey === "code"
                                  ? isZh
                                    ? "已复制"
                                    : "Copied"
                                  : isZh
                                    ? "复制"
                                    : "Copy"}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleRotatePasscode()}
                              title={
                                isZh
                                  ? "使已配对设备全部失效并生成新访问码"
                                  : "Invalidate sessions and issue a new passcode"
                              }
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2.5 text-[11px] font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-900 disabled:opacity-45"
                            >
                              <RefreshCw className="h-3 w-3" />
                              <span>{isZh ? "重置访问码" : "Rotate"}</span>
                            </button>
                          </div>
                        </div>
                      )}

                      <p className="text-[11px] leading-relaxed text-slate-500">
                        {isZh
                          ? "Safari 打开后点击底部「分享 → 添加到主屏幕」，即可像原生 App 一样全屏运行在手机桌面。"
                          : "In iOS Safari, tap Share → Add to Home Screen for a full-screen app experience."}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {!loading && (!status || status.isLoopback) && (
        <>
          <div className="border-t border-slate-100" />

          {/* Section 2: Connection Modes Comparison & Custom Remote URL Setup */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-900">
                <Network className="h-4 w-4 text-slate-500" />
                {isZh ? "连接方案与特点对比" : "Connection Modes & Trade-offs"}
              </h3>
              <span className="text-[11px] text-slate-500">
                {isZh ? "按自己的网络环境任选其一" : "Pick the route that fits your network"}
              </span>
            </div>

            <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">

                {/* 4-Way Scheme Tabs (2x2 clean grid on desktop, stacked on mobile) */}
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {guideTabs.map((tab) => {
                    const selected = activeGuideTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveGuideTab(tab.id)}
                        className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition ${
                          selected
                            ? "border-slate-900 bg-white text-slate-900"
                            : "border-slate-200/80 bg-white/60 text-slate-600 hover:bg-white hover:text-slate-900"
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-1.5">
                          <span className="text-[11.5px] font-semibold">
                            {isZh ? tab.titleZh : tab.titleEn}
                          </span>
                          {tab.activeBadge && (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                          )}
                        </div>
                        <span className="mt-0.5 text-[10.5px] text-slate-500">
                          {isZh ? tab.subZh : tab.subEn}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Selected Scheme Details Card */}
                <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-white/70 p-3 text-[11.5px] leading-relaxed text-slate-600">
                  {activeGuideTab === "lan" && (
                    <div className="space-y-2">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-emerald-700">
                            {isZh ? "优势" : "Pros"}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-700">
                            {isZh
                              ? "100% 离线零配置、零注册、零第三方中转，局域网满速直连；手机端不占 VPN 槽位。"
                              : "100% offline, zero sign-up, zero relay server, full local speed, and no phone VPN conflict."}
                          </p>
                        </div>
                        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-amber-800">
                            {isZh ? "局限" : "Trade-offs"}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-700">
                            {isZh
                              ? "仅限手机与电脑连在同一 Wi-Fi（家里 / 办公室）；出门切 5G 后无法直连。"
                              : "Only works on the same Wi-Fi router; disconnects once you switch to cellular away from home."}
                          </p>
                        </div>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        {isZh
                          ? "适用：日常居家/办公随手遥控。保持电脑与手机在同一 Wi-Fi，直接扫上方「Wi-Fi」二维码即可。"
                          : "Best for everyday home/office use. Keep both devices on the same Wi-Fi and scan the Wi-Fi QR code above."}
                      </p>
                    </div>
                  )}

                  {activeGuideTab === "mesh" && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-emerald-700">
                            {isZh ? "优势" : "Pros"}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-700">
                            {isZh
                              ? "无需公网 IP 或 NAS，免费点对点加密穿透；装好后自动出现在上方二维码栏，电脑可照常开 VPN 驱动 AI。"
                              : "No public IP or NAS required, free encrypted mesh. Auto-detected in the QR tabs above while your computer keeps its AI VPN on."}
                          </p>
                        </div>
                        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-amber-800">
                            {isZh ? "局限" : "Trade-offs"}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-700">
                            {isZh
                              ? "手机端需装组网 App。iOS 同一时间只能开 1 个 VPN，手机连组网时需暂时关掉手机端代理软件。"
                              : "Requires installing a client app on your phone. iOS allows only one active VPN tunnel at a time."}
                          </p>
                        </div>
                      </div>

                      <div className="space-y-1.5 border-t border-slate-200/60 pt-2 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800">
                            {isZh ? "两款免费组网工具怎么选：" : "Choosing between two free mesh tools:"}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <a
                              href={TAILSCALE_DOWNLOAD_URL}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2 py-0.5 text-[10.5px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
                            >
                              <span>Tailscale</span>
                              <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                            </a>
                            <a
                              href={EASYTIER_HOME_URL}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2 py-0.5 text-[10.5px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
                            >
                              <span>EasyTier</span>
                              <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                            </a>
                          </div>
                        </div>
                        <ul className="list-disc space-y-1 pl-4 text-slate-600">
                          <li>
                            <strong className="text-slate-800">Tailscale</strong>：
                            {isZh
                              ? "海外极稳、生态成熟；国内首次登录需 Google 授权（可电脑代点确认），且电脑开小火箭/Clash 时建议把 tailscale.com / tailscale.io / ts.net 设为 DIRECT 直连，避免绕欧美中继变慢。"
                              : "Very mature globally. In regions where computer-side proxies are used, add DIRECT rules for tailscale.com, tailscale.io, and ts.net to avoid slow overseas relays."}
                          </li>
                          <li>
                            <strong className="text-slate-800">EasyTier</strong>：
                            {isZh
                              ? "开源免费、免 Google 登录、免实名、自带国内公共中继节点，适合国内无 NAS 用户；组网分配的 10.x.x.x 虚拟网卡会自动被 Tedcub 识别，点上方刷新按钮即可切换扫码。"
                              : "Open-source, no Google sign-in required, with domestic public relays. Its 10.x.x.x virtual adapter is auto-detected by Tedcub once connected."}
                          </li>
                        </ul>
                        {hasMeshEndpoint && (
                          <div className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[10.5px] font-medium text-emerald-700">
                            <Check className="h-3 w-3" />
                            <span>
                              {isZh
                                ? "已检测到活跃的虚拟组网入口，可直接切到上方对应标签扫码。"
                                : "Active mesh interface detected — select its tab above to scan."}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {activeGuideTab === "custom" && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-emerald-700">
                            {isZh ? "优势" : "Pros"}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-700">
                            {isZh
                              ? "手机无需装任何额外 App、零 VPN 冲突，出门 5G 点桌面图标秒开完整界面；双端 VPN 可各自自由开关。"
                              : "No extra phone app and zero VPN slot conflict. Tap the Home Screen icon on 5G with VPNs on or off."}
                          </p>
                        </div>
                        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-amber-800">
                            {isZh ? "局限" : "Trade-offs"}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-700">
                            {isZh
                              ? "需要你自行准备反代或免费穿透入口（Tedcub 零云端服务器支出）；首次配置约需 5 分钟。"
                              : "Bring your own reverse proxy or tunnel endpoint (~5 min one-time setup); Tedcub runs no cloud relay."}
                          </p>
                        </div>
                      </div>

                      <div className="space-y-1.5 border-t border-slate-200/60 pt-2 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800">
                            {isZh
                              ? "常见自建入口怎么选（按自身网络条件任选）："
                              : "Popular self-hosted & tunnel options:"}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <a
                              href={CLOUDFLARE_TUNNEL_DOCS_URL}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2 py-0.5 text-[10.5px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
                            >
                              <span>Cloudflare Tunnel</span>
                              <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                            </a>
                            <a
                              href={TAILSCALE_FUNNEL_DOCS_URL}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2 py-0.5 text-[10.5px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
                            >
                              <span>Tailscale Funnel</span>
                              <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                            </a>
                          </div>
                        </div>

                        <ul className="list-disc space-y-1 pl-4 text-slate-600">
                          <li>
                            <strong className="text-slate-800">Cloudflare Tunnel</strong>：
                            {isZh
                              ? "免费、支持 Google 登录、自动出 HTTPS 域名，且电脑和手机各自开 VPN 互不打架、手机免装 App 秒开。前提：长期固定域名需自备域名托管在 Cloudflare（也可先用 cloudflared 临时隧道试用）；国内裸连通常较慢或受阻，不一定人人能直接用，但在海外或双端均有代理时体验最佳。"
                              : "Free, Google sign-in supported, instant HTTPS with zero VPN conflict on desktop & phone. Needs your own domain on Cloudflare for a fixed URL (or use a temporary quick tunnel). Best globally or when both ends can reach Cloudflare."}
                          </li>
                          <li>
                            <strong className="text-slate-800">
                              {isZh ? "NAS / 软路由反代" : "NAS / Router Reverse Proxy"}
                            </strong>
                            ：{isZh
                              ? `群晖 / 飞牛 fnOS / 极空间 / Lucky 配置 HTTPS 反代指向本机 ${primaryLanEndpoint ? `${primaryLanEndpoint.ip}:${hostPort}` : `局域网IP:${hostPort}`}，延迟最低最稳（需家里有公网 IP 或 DDNS）。`
                              : `Point your Synology / fnOS / Caddy / Nginx HTTPS reverse proxy to ${primaryLanEndpoint ? `${primaryLanEndpoint.ip}:${hostPort}` : `<LAN-IP>:${hostPort}`} for the lowest latency.`}
                          </li>
                          <li>
                            <strong className="text-slate-800">
                              {isZh ? "无 NAS · 国内免费 FRP" : "Free FRP Tunnel (SakuraFRP / OpenFRP)"}
                            </strong>
                            ：{isZh
                              ? `如 SakuraFRP / OpenFRP（通常需一次实名），电脑连国内节点走直连与 VPN 驱动 AI 零冲突，手机裸 5G 直开。安全建议：转发目标优先填本机局域网 IP（${primaryLanEndpoint ? `${primaryLanEndpoint.ip}:${hostPort}` : `192.168.x.x:${hostPort}`}）或启用 HTTP 反代模式，勿将无代理头的纯 TCP 直接指向 127.0.0.1。`
                              : `Connect your host to a nearby FRP node. Security tip: target your LAN IP (${primaryLanEndpoint ? `${primaryLanEndpoint.ip}:${hostPort}` : `192.168.x.x:${hostPort}`}) or HTTP proxy mode rather than raw TCP 127.0.0.1.`}
                          </li>
                          <li>
                            <strong className="text-slate-800">Tailscale Funnel</strong>：
                            {isZh
                              ? "若电脑已装 Tailscale 且不介意公开 *.ts.net 域名，可一条命令出公网 HTTPS（手机无需连入 Tailscale VPN，适合海外或双方有代理环境）。"
                              : "If you already run Tailscale and don't mind a public *.ts.net URL, expose HTTPS directly without connecting your phone to the Tailscale VPN."}
                          </li>
                        </ul>
                      </div>

                      {/* Inline Custom Remote URL Config Form */}
                      <div className="space-y-1.5 border-t border-slate-200/60 pt-2.5">
                        <label
                          htmlFor="tedcub-custom-remote-url"
                          className="block text-[11px] font-medium text-slate-700"
                        >
                          {isZh
                            ? "自定义远程地址（保存后自动放行跨域并生成上方一键扫码）"
                            : "Custom Remote URL (auto-allowed in CORS & generates a pairing QR code above)"}
                        </label>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleSaveCustomRemoteUrl(customUrlInput);
                          }}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          <input
                            id="tedcub-custom-remote-url"
                            type="url"
                            value={customUrlInput}
                            onChange={(e) => {
                              setCustomUrlInput(e.target.value);
                              setCustomUrlDirty(true);
                              if (customUrlNotice) setCustomUrlNotice(null);
                            }}
                            placeholder="https://tedcub.example.com"
                            className="h-8 min-w-[200px] flex-1 rounded-lg border border-slate-200/90 bg-white px-2.5 font-mono text-[11.5px] text-slate-900 outline-none transition focus:border-slate-900"
                          />
                          <button
                            type="submit"
                            disabled={saving || customUrlInput.trim() === savedCustomUrl}
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-slate-900 px-3 text-[11px] font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <span>{isZh ? "保存并生成二维码" : "Save & Generate QR"}</span>
                          </button>
                          {savedCustomUrl && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleSaveCustomRemoteUrl("")}
                              title={isZh ? "清除自定义远程地址" : "Clear custom remote URL"}
                              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2.5 text-[11px] font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-900 disabled:opacity-45"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>{isZh ? "清除" : "Clear"}</span>
                            </button>
                          )}
                        </form>

                        {customUrlNotice && (
                          <div
                            className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                              customUrlNotice.kind === "success"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : "border-rose-200 bg-rose-50 text-rose-700"
                            }`}
                          >
                            {customUrlNotice.text}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {activeGuideTab === "desktop" && (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-emerald-700">
                            {isZh ? "优势" : "Pros"}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-700">
                            {isZh
                              ? "最简单粗暴零门槛，无需折腾路由器、域名或组网规则，彻底无视电脑与手机双端 VPN 冲突；还能顺手操作电脑上的浏览器、终端或系统弹窗。"
                              : "Easiest zero-networking option. Ignores VPN conflicts completely and lets you view or click anything on your desktop, not just Tedcub."}
                          </p>
                        </div>
                        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-amber-800">
                            {isZh ? "局限" : "Trade-offs"}
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-700">
                            {isZh
                              ? "手机看电脑整块桌面画面，缩放点按和打字不如原版手机网页顺手，流量消耗更高；依赖第三方远控服务（务必设强访问密码）。"
                              : "Streaming a full desktop screen to a phone is less ergonomic for typing, uses more mobile data, and relies on a third-party remote tool."}
                          </p>
                        </div>
                      </div>

                      <div className="space-y-1.5 border-t border-slate-200/60 pt-2 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800">
                            {isZh ? "常用免费远控软件（按地区选）：" : "Popular free remote desktop apps:"}
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isZh ? (
                              <>
                                <a
                                  href={SUNLOGIN_DOWNLOAD_URL}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2 py-0.5 text-[10.5px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
                                >
                                  <span>向日葵</span>
                                  <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                                </a>
                                <a
                                  href={TODESK_DOWNLOAD_URL}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2 py-0.5 text-[10.5px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
                                >
                                  <span>ToDesk</span>
                                  <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                                </a>
                                <a
                                  href={RUSTDESK_HOME_URL}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2 py-0.5 text-[10.5px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
                                >
                                  <span>RustDesk</span>
                                  <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                                </a>
                              </>
                            ) : (
                              <>
                                <a
                                  href={RUSTDESK_HOME_URL}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2 py-0.5 text-[10.5px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
                                >
                                  <span>RustDesk</span>
                                  <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                                </a>
                                <a
                                  href={ANYDESK_HOME_URL}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50/50 px-2 py-0.5 text-[10.5px] font-medium text-blue-600 transition hover:bg-blue-50 hover:text-blue-700"
                                >
                                  <span>AnyDesk</span>
                                  <ExternalLink className="h-2.5 w-2.5 opacity-75" />
                                </a>
                              </>
                            )}
                          </div>
                        </div>

                        <ul className="list-disc space-y-1 pl-4 text-slate-600">
                          <li>
                            <strong className="text-slate-800">
                              {isZh ? "国内主流" : "Open-Source"}
                            </strong>
                            ：{isZh
                              ? "向日葵 / ToDesk（免费版即可直连国内节点，电脑开梯子跑 AI、手机裸 5G 均完全不受影响）。"
                              : "RustDesk (free, open-source, cross-platform with mobile apps and optional self-hosting)."}
                          </li>
                          <li>
                            <strong className="text-slate-800">
                              {isZh ? "海外 / 开源主流" : "Alternative"}
                            </strong>
                            ：{isZh
                              ? "RustDesk（开源免费跨平台，无时长限制，支持自建或公共中继）或 AnyDesk。"
                              : "AnyDesk or Parsec for low-latency desktop streaming."}
                          </li>
                        </ul>

                        <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2 text-[11px] text-slate-600">
                          <div className="font-semibold text-slate-800">
                            {isZh ? "3 步快速用法：" : "3-step quick setup:"}
                          </div>
                          <ol className="mt-1 list-decimal space-y-0.5 pl-4">
                            <li>
                              {isZh
                                ? "电脑与手机分别安装同一款远控软件并登录同一账号（macOS 首次需在系统设置授予「屏幕录制」与「辅助功能」权限）；"
                                : "Install the same app on desktop and phone and sign in (grant macOS Screen Recording & Accessibility once);"}
                            </li>
                            <li>
                              {isZh
                                ? "电脑端开启「无人值守」并设置独立访问密码；若需出门不休眠，可在下方配置「Mac 自动休眠」或调整系统电源设置；"
                                : "Enable unattended access with a strong password, and configure Mac Auto-Sleep below or macOS power settings so your computer stays awake;"}
                            </li>
                            <li>
                              {isZh
                                ? "出门打开手机 App 直连电脑桌面即可操作完整版 Tedcub（此方式不依赖上方网页二维码，关闭网页端口也能用）。"
                                : "Open the mobile app away from home to control Tedcub directly on your desktop (works even with web access turned off)."}
                            </li>
                          </ol>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
            </div>
          </section>

          <div className="border-t border-slate-100" />

          {/* Section 3: Mac Auto-Sleep Policy (Single unified rule) */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-slate-900">
                <Moon className="h-4 w-4 text-slate-500" />
                {isZh ? "Mac 自动休眠（防出门断连）" : "Mac Auto-Sleep (Keep Reachable)"}
              </h3>
              {status?.enabled && sleepGuard && (
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                    sleepGuard.active
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : sleepGuard.idleTimedOut
                        ? "border-amber-200 bg-amber-50 text-amber-700"
                        : "border-slate-200 bg-white text-slate-500"
                  }`}
                >
                  {sleepGuard.active
                    ? effectiveSleepMode === "off"
                      ? isZh
                        ? "单对话任务保活中"
                        : "Awake (per-chat)"
                      : (sleepGuard.idleTimeoutMs ?? 0) > 0 && sleepGuard.idleRemainingMs != null
                        ? isZh
                          ? `保活中 · 约 ${formatIdleRemaining(sleepGuard.idleRemainingMs, true)}后休眠`
                          : `Awake · ~${formatIdleRemaining(sleepGuard.idleRemainingMs, false)} left`
                        : isZh
                          ? "保活中 · 永不休眠"
                          : "Awake · Never sleeps"
                    : sleepGuard.idleTimedOut
                      ? isZh
                        ? "已超时释放 · 即将休眠"
                        : "Timed out · Sleeping soon"
                      : effectiveSleepMode === "off"
                        ? isZh
                          ? "跟随系统"
                          : "System default"
                        : sleepGuard.supported
                          ? isZh
                            ? "未保活 · 跟随系统"
                            : "Idle · System sleep"
                          : isZh
                            ? "仅支持 macOS"
                            : "macOS only"}
                </span>
              )}
            </div>

            {status?.enabled ? (
              <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
                <div className="space-y-2.5 rounded-xl border border-slate-200/80 bg-white/70 p-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {SLEEP_PRESET_OPTIONS.map((opt) => {
                      const active = activeSleepPresetKey === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSelectSleepPreset(opt.key, opt.minutes)}
                          className={`rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition disabled:opacity-50 ${
                            active
                              ? "border-slate-900 bg-slate-900 text-white"
                              : "border-slate-200/85 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900"
                          }`}
                        >
                          {isZh ? opt.labelZh : opt.labelEn}
                        </button>
                      );
                    })}
                  </div>

                  <p className="text-[11px] leading-relaxed text-slate-600">
                    {describeSleepPolicy(effectiveSleepMode, effectiveIdleMinutes, isZh)}
                  </p>

                  {effectiveSleepMode !== "off" && (
                    <div className="flex items-center justify-between gap-3 border-t border-slate-200/60 pt-2.5">
                      <div className="min-w-0">
                        <div className="text-[11.5px] font-medium text-slate-800">
                          {isZh ? "使用电池时也保持唤醒" : "Keep awake on battery too"}
                        </div>
                        <p className="text-[10.5px] text-slate-500">
                          {isZh
                            ? "默认仅插电时保活；开启后拔掉电源也会按上方时间不断连。"
                            : "Off by default (AC only). Turn on to keep reachable on battery."}
                        </p>
                      </div>
                      <PillToggle
                        checked={effectiveSleepMode === "always"}
                        onChange={(checked) => void handleToggleBatteryAwake(checked)}
                        disabled={saving}
                        label={isZh ? "使用电池时也保持唤醒" : "Keep awake on battery too"}
                      />
                    </div>
                  )}
                </div>

                <p className="text-[11px] leading-relaxed text-slate-500">
                  {isZh
                    ? "注：macOS 熄屏/锁屏 ≠ 休眠（开盖仍可连）；完全合盖且未接外屏时硬件会强制休眠。"
                    : "Note: Display sleep does not disconnect LAN when open. Closing a MacBook lid without an external display triggers hardware sleep."}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-3 text-[11.5px] leading-relaxed text-slate-500">
                {isZh
                  ? "开启上方「允许手机端访问」后，可在此设置插电 / 电池定时防休眠保活；仅使用远程桌面直控时，也可直接在 macOS「系统设置 → 电池 / 锁定屏幕」中保持唤醒。"
                  : "Enable Allow Mobile Access above to configure automatic AC/battery sleep prevention here. If you only use a remote desktop app, you can also manage sleep in macOS System Settings."}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
