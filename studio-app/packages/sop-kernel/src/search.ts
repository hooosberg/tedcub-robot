import type { ParsedChatSearchQuery } from "./types.js";

function startOfLocalDay(year: number, monthIndex: number, day: number): number {
  return new Date(year, monthIndex, day, 0, 0, 0, 0).getTime();
}

function endOfLocalDay(year: number, monthIndex: number, day: number): number {
  return new Date(year, monthIndex, day, 23, 59, 59, 999).getTime();
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const probe = new Date(year, month - 1, day);
  return (
    probe.getFullYear() === year &&
    probe.getMonth() === month - 1 &&
    probe.getDate() === day
  );
}

/**
 * Parse natural chat search queries supporting both Chinese/English date expressions
 * ("今天", "昨天", "前天", "最近7天", "2026-12-09", "12月9日", "2026年12月")
 * and space-separated multi-keyword AND matching (e.g. "昨天 宣传片 配音").
 */
export function parseChatSearchQuery(
  raw: string,
  now: Date = new Date(),
): ParsedChatSearchQuery {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return {
      raw: "",
      keywords: [],
      sinceTs: null,
      untilTs: null,
      dateLabel: null,
    };
  }

  let remainder = trimmed;
  let sinceTs: number | null = null;
  let untilTs: number | null = null;
  let dateLabel: string | null = null;

  const setDayRange = (year: number, month: number, day: number, label: string) => {
    sinceTs = startOfLocalDay(year, month - 1, day);
    untilTs = endOfLocalDay(year, month - 1, day);
    dateLabel = label;
  };

  const todayY = now.getFullYear();
  const todayM = now.getMonth();
  const todayD = now.getDate();

  // 1. Explicit full date: YYYY-MM-DD / YYYY/M/D / YYYY.M.D / YYYY年M月D日(号)
  const fullDateRe =
    /(?:^|[\s,，;；])(\d{4})(?:[-/.年])(\d{1,2})(?:[-/.月])(\d{1,2})[日号]?(?=$|[\s,，;；])/;
  const fullMatch = fullDateRe.exec(remainder);
  if (fullMatch) {
    const y = Number(fullMatch[1]);
    const m = Number(fullMatch[2]);
    const d = Number(fullMatch[3]);
    if (isValidCalendarDate(y, m, d)) {
      const mm = String(m).padStart(2, "0");
      const dd = String(d).padStart(2, "0");
      setDayRange(y, m, d, `${y}-${mm}-${dd}`);
      remainder = remainder.replace(fullMatch[0], " ");
    }
  }

  // 2. Explicit Year-Month: YYYY年M月 or YYYY-MM
  if (sinceTs === null) {
    const ymRe = /(?:^|[\s,，;；])(\d{4})(?:年|[-/])(\d{1,2})月?(?=$|[\s,，;；])/;
    const ymMatch = ymRe.exec(remainder);
    if (ymMatch) {
      const y = Number(ymMatch[1]);
      const m = Number(ymMatch[2]);
      if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12) {
        const lastDay = new Date(y, m, 0).getDate();
        sinceTs = startOfLocalDay(y, m - 1, 1);
        untilTs = endOfLocalDay(y, m - 1, lastDay);
        dateLabel = `${y}年${m}月`;
        remainder = remainder.replace(ymMatch[0], " ");
      }
    }
  }

  // 3. Month + Day without year: M月D日 / M月D号 / M-D / M/D
  if (sinceTs === null) {
    const mdZhRe = /(?:^|[\s,，;；])(\d{1,2})月(\d{1,2})[日号](?=$|[\s,，;；])/;
    const mdSlashRe = /(?:^|[\s,，;；])(\d{1,2})[-/](\d{1,2})(?=$|[\s,，;；])/;
    const mdMatch = mdZhRe.exec(remainder) || mdSlashRe.exec(remainder);
    if (mdMatch) {
      const m = Number(mdMatch[1]);
      const d = Number(mdMatch[2]);
      let y = todayY;
      if (isValidCalendarDate(y, m, d)) {
        const candidateTs = startOfLocalDay(y, m - 1, d);
        // If user types "12月28日" in January, resolve to previous year
        if (candidateTs - now.getTime() > 30 * 86_400_000 && isValidCalendarDate(y - 1, m, d)) {
          y -= 1;
        }
        setDayRange(y, m, d, `${m}月${d}日`);
        remainder = remainder.replace(mdMatch[0], " ");
      }
    }
  }

  // 4. Relative Chinese/English date keywords
  if (sinceTs === null) {
    const recentDaysRe = /(?:^|[\s,，;；])(?:最近|近|过去)\s*(\d{1,3})\s*天(?=$|[\s,，;；])/;
    const recentMatch = recentDaysRe.exec(remainder);
    if (recentMatch) {
      const days = Math.min(365, Math.max(1, Number(recentMatch[1])));
      const start = new Date(todayY, todayM, todayD - (days - 1), 0, 0, 0, 0);
      sinceTs = start.getTime();
      untilTs = endOfLocalDay(todayY, todayM, todayD);
      dateLabel = `最近${days}天`;
      remainder = remainder.replace(recentMatch[0], " ");
    }
  }

  if (sinceTs === null) {
    const relPatterns: Array<{
      re: RegExp;
      resolve: () => { since: number; until: number; label: string };
    }> = [
      {
        re: /(?:^|[\s,，;；])(今天|今日|today)(?=$|[\s,，;；])/i,
        resolve: () => ({
          since: startOfLocalDay(todayY, todayM, todayD),
          until: endOfLocalDay(todayY, todayM, todayD),
          label: "今天",
        }),
      },
      {
        re: /(?:^|[\s,，;；])(昨天|昨日|yesterday)(?=$|[\s,，;；])/i,
        resolve: () => {
          const d = new Date(todayY, todayM, todayD - 1);
          return {
            since: startOfLocalDay(d.getFullYear(), d.getMonth(), d.getDate()),
            until: endOfLocalDay(d.getFullYear(), d.getMonth(), d.getDate()),
            label: "昨天",
          };
        },
      },
      {
        re: /(?:^|[\s,，;；])(前天)(?=$|[\s,，;；])/,
        resolve: () => {
          const d = new Date(todayY, todayM, todayD - 2);
          return {
            since: startOfLocalDay(d.getFullYear(), d.getMonth(), d.getDate()),
            until: endOfLocalDay(d.getFullYear(), d.getMonth(), d.getDate()),
            label: "前天",
          };
        },
      },
      {
        re: /(?:^|[\s,，;；])(本周|这周|this\s+week)(?=$|[\s,，;；])/i,
        resolve: () => {
          const dayOfWeek = now.getDay(); // 0=Sun..6=Sat
          const diffToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
          const monday = new Date(todayY, todayM, todayD - diffToMonday);
          return {
            since: startOfLocalDay(monday.getFullYear(), monday.getMonth(), monday.getDate()),
            until: endOfLocalDay(todayY, todayM, todayD),
            label: "本周",
          };
        },
      },
    ];

    for (const item of relPatterns) {
      const m = item.re.exec(remainder);
      if (m) {
        const res = item.resolve();
        sinceTs = res.since;
        untilTs = res.until;
        dateLabel = res.label;
        remainder = remainder.replace(m[0], " ");
        break;
      }
    }
  }

  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const token of remainder.split(/[\s,，;；]+/)) {
    const clean = token.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    keywords.push(clean);
    if (keywords.length >= 8) break;
  }

  return {
    raw: trimmed,
    keywords,
    sinceTs,
    untilTs,
    dateLabel,
  };
}

/**
 * Strip markdown noise and center the excerpt window around the first matched keyword
 * so search results immediately reveal the exact sentence where the hit occurred.
 */
export function buildMessageSearchSnippet(
  content: string,
  keywords: string[],
  maxLen = 110,
): string {
  const cleaned = String(content || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/```[\w-]*\n?/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/`+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "";
  if (cleaned.length <= maxLen) return cleaned;

  const lower = cleaned.toLowerCase();
  let bestIdx = -1;
  for (const kw of keywords) {
    const idx = lower.indexOf(kw.toLowerCase());
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx;
    }
  }

  if (bestIdx === -1 || bestIdx < Math.floor(maxLen * 0.45)) {
    return `${cleaned.slice(0, maxLen).trimEnd()}…`;
  }

  const start = Math.max(0, bestIdx - Math.floor(maxLen * 0.3));
  const end = Math.min(cleaned.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < cleaned.length ? "…" : "";
  return `${prefix}${cleaned.slice(start, end).trim()}${suffix}`;
}
