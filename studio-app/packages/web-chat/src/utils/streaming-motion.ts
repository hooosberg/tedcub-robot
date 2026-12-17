import { useEffect, useRef, useState } from "react";

export interface FramePacedTextOptions {
  /** Base reveal speed in characters per second when backlog is small */
  baseCps?: number;
  /** Additional chars/sec per queued character to catch up smoothly on bursts */
  backlogFactor?: number;
  /** Hard ceiling in chars/sec */
  maxCps?: number;
  /** Minimum ms between React state commits (caps 120Hz displays & heavy Markdown parses) */
  minIntervalMs?: number;
  /** Reset reveal cursor when targetText shrinks or diverges from prior prefix */
  resetOnPrefixMismatch?: boolean;
}

const STREAM_TOKEN_RE =
  /(\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]{1,4})/gu;

/**
 * Splits streaming text into prefix-stable display tokens (1 CJK char or up to 4 Latin chars)
 * so previously mounted spans keep their exact identity while newly appended tokens fade in.
 */
export function splitStreamTokens(text: string): string[] {
  if (!text) return [];
  return text.match(STREAM_TOKEN_RE) ?? [text];
}

/**
 * Advances a UTF-16 string offset by `count` code points without splitting surrogate pairs.
 */
function advanceByCodePoints(text: string, fromOffset: number, count: number): number {
  let idx = fromOffset;
  let remaining = count;
  while (idx < text.length && remaining > 0) {
    const cp = text.codePointAt(idx);
    idx += cp !== undefined && cp > 0xffff ? 2 : 1;
    remaining -= 1;
  }
  return Math.min(text.length, idx);
}

/**
 * Releases bursty SSE deltas on the display refresh cadence (rAF + fractional budget)
 * so characters glide out 1-2 at a time instead of jumping in discrete multi-char chunks.
 */
export function useFramePacedText(
  targetText: string,
  active: boolean,
  options: FramePacedTextOptions = {},
): string {
  const {
    baseCps = 92,
    backlogFactor = 4.8,
    maxCps = 2200,
    minIntervalMs = 16,
    resetOnPrefixMismatch = false,
  } = options;

  const [shownLen, setShownLen] = useState<number>(() => (active ? targetText.length : targetText.length));
  const targetRef = useRef(targetText);
  const prevTargetRef = useRef(targetText);
  const shownLenRef = useRef(shownLen);
  const budgetRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number | null>(null);
  const lastEmitTsRef = useRef<number>(0);

  targetRef.current = targetText;
  shownLenRef.current = shownLen;

  useEffect(() => {
    if (!active) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTsRef.current = null;
      lastEmitTsRef.current = 0;
      budgetRef.current = 0;
      prevTargetRef.current = targetText;
      setShownLen(targetText.length);
      return;
    }

    if (!targetText) {
      budgetRef.current = 0;
      prevTargetRef.current = "";
      setShownLen(0);
      return;
    }

    const prev = prevTargetRef.current;
    // If target jumps straight from empty to a large snapshot (>80 chars, e.g., reattaching to
    // an in-flight turn or restoring a cached snapshot), reveal immediately instead of replaying from char 0.
    if (!prev && targetText.length > 80) {
      budgetRef.current = 0;
      shownLenRef.current = targetText.length;
      setShownLen(targetText.length);
      prevTargetRef.current = targetText;
      return;
    }
    if (
      resetOnPrefixMismatch &&
      (targetText.length < prev.length ||
        (prev.length > 0 && !targetText.startsWith(prev.slice(0, 24))))
    ) {
      budgetRef.current = 0;
      shownLenRef.current = 0;
      setShownLen(0);
    } else if (!resetOnPrefixMismatch && targetText.length < shownLenRef.current) {
      budgetRef.current = 0;
      shownLenRef.current = targetText.length;
      setShownLen(targetText.length);
    }
    prevTargetRef.current = targetText;

    if (shownLenRef.current >= targetText.length) {
      return;
    }

    // When document is hidden/occluded, skip rAF pacing frames entirely and catch up when visible
    if (typeof document !== "undefined" && document.hidden) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTsRef.current = null;
      budgetRef.current = 0;
      shownLenRef.current = targetText.length;
      setShownLen(targetText.length);
      return;
    }

    if (rafRef.current !== null) {
      return;
    }

    const tick = (now: number) => {
      if (typeof document !== "undefined" && document.hidden) {
        rafRef.current = null;
        lastTsRef.current = null;
        budgetRef.current = 0;
        const fullLen = targetRef.current.length;
        if (shownLenRef.current !== fullLen) {
          shownLenRef.current = fullLen;
          setShownLen(fullLen);
        }
        return;
      }
      const target = targetRef.current;
      const current = shownLenRef.current;

      if (current >= target.length) {
        rafRef.current = null;
        lastTsRef.current = null;
        budgetRef.current = 0;
        return;
      }

      const prevTs = lastTsRef.current;
      lastTsRef.current = now;
      const dt = prevTs === null ? 1 / 60 : Math.min(0.05, Math.max(0.001, (now - prevTs) / 1000));

      const remaining = target.length - current;
      const cps =
        remaining <= 10
          ? baseCps
          : Math.min(maxCps, baseCps + (remaining - 10) * backlogFactor);

      budgetRef.current += cps * dt;
      const stepCount = Math.floor(budgetRef.current);
      const nextLenPreview = stepCount >= 1 ? advanceByCodePoints(target, current, stepCount) : current;
      const reachedEnd = nextLenPreview >= target.length;
      const dueForEmit = minIntervalMs <= 0 || now - lastEmitTsRef.current >= minIntervalMs || reachedEnd;

      if (stepCount >= 1 && dueForEmit) {
        budgetRef.current -= stepCount;
        lastEmitTsRef.current = now;
        shownLenRef.current = nextLenPreview;
        setShownLen(nextLenPreview);
      }

      if (shownLenRef.current < targetRef.current.length) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        lastTsRef.current = null;
        lastEmitTsRef.current = 0;
        budgetRef.current = 0;
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [targetText, active, baseCps, backlogFactor, maxCps, minIntervalMs, resetOnPrefixMismatch]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  if (!active) return targetText;
  return targetText.slice(0, Math.min(shownLen, targetText.length));
}
