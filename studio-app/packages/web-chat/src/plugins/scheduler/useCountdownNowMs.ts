import { useEffect, useState } from "react";

/**
 * Lightweight 1Hz clock hook that ONLY ticks while `active` is true
 * (e.g., at least one scheduled execution timer is actively counting down).
 */
export function useCountdownNowMs(active: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  return nowMs;
}
