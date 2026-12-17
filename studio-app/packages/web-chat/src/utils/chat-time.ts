import type { AppLanguage } from "../i18n";

const ZH_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const EN_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function parseDate(iso?: string): Date | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isSameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function isYesterdayOf(d: Date, now: Date): boolean {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return isSameCalendarDay(d, yesterday);
}

/** Stable local-timezone calendar day key, e.g. "2026-12-08". */
export function getLocalDateKey(iso?: string): string {
  const d = parseDate(iso);
  if (!d) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** True when a message starts a new calendar day (or is the first message). */
export function shouldShowDayDivider(prevIso: string | undefined, currIso: string): boolean {
  const currKey = getLocalDateKey(currIso);
  if (!currKey) return false;
  if (!prevIso) return true;
  const prevKey = getLocalDateKey(prevIso);
  return prevKey !== currKey;
}

/** True when two messages are on the same day but >= 5 minutes apart (WeChat time cluster). */
export function shouldShowWithinDayTimePill(
  prevIso: string | undefined,
  currIso: string,
): boolean {
  if (!prevIso) return false;
  if (shouldShowDayDivider(prevIso, currIso)) return false;
  const prevTs = Date.parse(prevIso);
  const currTs = Date.parse(currIso);
  if (!Number.isFinite(prevTs) || !Number.isFinite(currTs)) return false;
  return currTs - prevTs >= 5 * 60 * 1000;
}

/** Compact clock time: "14:25" */
export function formatClockTime(iso?: string): string {
  const d = parseDate(iso);
  if (!d) return "";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * Prominent centered day-divider label (WeChat-style daily section header).
 * Examples (zh-CN):
 *   - "今天 · 12月8日 周二"
 *   - "昨天 · 12月7日 周一"
 *   - "12月5日 周六"
 *   - "2025年12月5日 周五"
 * Examples (en):
 *   - "Today · Dec 8, Tue"
 *   - "Yesterday · Dec 7, Mon"
 *   - "Dec 5, Sat"
 *   - "Dec 5, 2025 · Fri"
 */
export function formatDayDividerLabel(iso: string, lang: AppLanguage = "zh-CN"): string {
  const d = parseDate(iso);
  if (!d) return "";
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const today = isSameCalendarDay(d, now);
  const yesterday = isYesterdayOf(d, now);

  if (lang === "en") {
    const mon = EN_MONTHS[d.getMonth()];
    const day = d.getDate();
    const wk = EN_WEEKDAYS[d.getDay()];
    if (today) return `Today · ${mon} ${day}, ${wk}`;
    if (yesterday) return `Yesterday · ${mon} ${day}, ${wk}`;
    if (sameYear) return `${mon} ${day}, ${wk}`;
    return `${mon} ${day}, ${d.getFullYear()} · ${wk}`;
  }

  const m = d.getMonth() + 1;
  const day = d.getDate();
  const wk = ZH_WEEKDAYS[d.getDay()];
  if (today) return `今天 · ${m}月${day}日 ${wk}`;
  if (yesterday) return `昨天 · ${m}月${day}日 ${wk}`;
  if (sameYear) return `${m}月${day}日 ${wk}`;
  return `${d.getFullYear()}年${m}月${day}日 ${wk}`;
}

/**
 * Per-message bubble timestamp:
 * - Today: compact "HH:mm"
 * - Yesterday: "昨天 HH:mm" / "Yesterday HH:mm"
 * - Earlier same year: "12/05 HH:mm" / "Dec 5, HH:mm"
 * - Earlier year: "2025/12/05 HH:mm" / "2025-12-05 HH:mm"
 */
export function formatBubbleTimestamp(iso: string, lang: AppLanguage = "zh-CN"): string {
  const d = parseDate(iso);
  if (!d) return "";
  const now = new Date();
  const hhmm = formatClockTime(iso);

  if (isSameCalendarDay(d, now)) {
    return hhmm;
  }
  if (isYesterdayOf(d, now)) {
    return lang === "en" ? `Yesterday ${hhmm}` : `昨天 ${hhmm}`;
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  if (lang === "en") {
    const mon = EN_MONTHS[d.getMonth()];
    if (sameYear) return `${mon} ${d.getDate()}, ${hhmm}`;
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hhmm}`;
  }
  if (sameYear) {
    return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${hhmm}`;
  }
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${hhmm}`;
}

/** Exact hover tooltip timestamp: "2026-12-05 14:25:08" */
export function formatFullTimestampTooltip(iso?: string): string {
  const d = parseDate(iso);
  if (!d) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Sidebar chat list right-aligned timestamp */
export function formatSidebarListTime(iso: string, lang: AppLanguage = "zh-CN"): string {
  const d = parseDate(iso);
  if (!d) return "";
  const now = new Date();
  if (isSameCalendarDay(d, now)) return formatClockTime(iso);
  if (isYesterdayOf(d, now)) return lang === "en" ? "Yesterday" : "昨天";
  const sameYear = d.getFullYear() === now.getFullYear();
  if (lang === "en") {
    if (sameYear) return `${EN_MONTHS[d.getMonth()]} ${d.getDate()}`;
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  if (sameYear) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}
