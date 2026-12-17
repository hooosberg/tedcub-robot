import React, { useState } from "react";
import { Lock, RefreshCw, ShieldAlert } from "lucide-react";
import { useAppPreferences } from "../preferences";
import { TedcubLogo } from "./TedcubLogo";

interface LanAuthGateProps {
  enabled: boolean;
  pairing: boolean;
  errorMessage?: string | null;
  onSubmitPasscode: (passcode: string) => Promise<void>;
  onRetryStatus: () => Promise<void>;
}

export function LanAuthGate({
  enabled,
  pairing,
  errorMessage,
  onSubmitPasscode,
  onRetryStatus,
}: LanAuthGateProps) {
  const { language } = useAppPreferences();
  const isZh = language === "zh-CN";
  const [passcode, setPasscode] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = passcode.trim();
    if (!cleaned || submitting) return;
    setSubmitting(true);
    try {
      await onSubmitPasscode(cleaned);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex h-full w-full items-center justify-center bg-slate-50 px-5 py-8 text-slate-900 max-md:pt-[calc(2rem+env(safe-area-inset-top,0px))] max-md:pb-[calc(2rem+env(safe-area-inset-bottom,0px))]">
      <div className="w-full max-w-[360px] rounded-2xl border border-slate-200/90 bg-white p-6 shadow-xl">
        <div className="flex flex-col items-center text-center">
          <TedcubLogo
            className="h-12 w-12 rounded-2xl ring-1 ring-slate-900/10"
            title="Tedcub"
          />
          <h1 className="mt-3.5 text-[17px] font-semibold tracking-tight text-slate-900">
            Tedcub
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            {pairing
              ? isZh
                ? "正在验证扫码配对..."
                : "Verifying pairing link..."
              : !enabled
                ? isZh
                  ? "电脑端暂未开启局域网手机访问"
                  : "LAN mobile access is disabled on host"
                : isZh
                  ? "请输入电脑端「设置 → 手机与远程访问」中的 6 位访问码"
                  : "Enter the 6-digit passcode shown in Host Settings → Mobile & Remote"}
          </p>
        </div>

        {pairing ? (
          <div className="mt-6 flex items-center justify-center gap-2 rounded-xl border border-slate-200/80 bg-slate-50 py-3 text-xs font-medium text-slate-600">
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            <span>{isZh ? "正在连接电脑端..." : "Connecting to host..."}</span>
          </div>
        ) : !enabled ? (
          <div className="mt-5 space-y-3">
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-left text-xs leading-relaxed text-amber-800">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                {isZh
                  ? "请在电脑端打开 Tedcub「设置 → 手机与远程访问」，打开开关后点击下方重试或重新扫码。"
                  : "Enable Mobile & Remote Access in Tedcub desktop Settings → Mobile & Remote, then retry."}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void onRetryStatus()}
              className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 text-sm font-medium text-white transition hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{isZh ? "重新检查" : "Retry"}</span>
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-3">
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                autoFocus
                maxLength={12}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value.replace(/\s+/g, ""))}
                placeholder={isZh ? "6 位数字访问码" : "6-digit passcode"}
                className="h-11 w-full rounded-xl border border-slate-200/90 bg-slate-50/60 pl-10 pr-4 font-mono text-base tracking-[0.22em] text-slate-900 outline-none transition focus:border-slate-900 focus:bg-white"
              />
            </div>

            {errorMessage && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {errorMessage}
              </div>
            )}

            <button
              type="submit"
              disabled={!passcode.trim() || submitting}
              className="flex h-11 w-full items-center justify-center rounded-xl bg-slate-900 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {submitting
                ? isZh
                  ? "验证中..."
                  : "Verifying..."
                : isZh
                  ? "进入 Tedcub"
                  : "Unlock Tedcub"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
