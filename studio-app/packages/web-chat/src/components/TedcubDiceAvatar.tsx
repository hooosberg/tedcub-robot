import React, { useCallback, useEffect, useRef, useState } from "react";
import { TedcubLogo } from "./TedcubLogo";

interface TedcubDiceAvatarProps {
  language?: string;
}

type DiceValue = 1 | 2 | 3 | 4 | 5 | 6;

const PIP_COORDS: Record<DiceValue, Array<[number, number]>> = {
  1: [[18, 18]],
  2: [
    [25.5, 10.5],
    [10.5, 25.5],
  ],
  3: [
    [25.5, 10.5],
    [18, 18],
    [10.5, 25.5],
  ],
  4: [
    [11, 11],
    [25, 11],
    [11, 25],
    [25, 25],
  ],
  5: [
    [10.5, 10.5],
    [25.5, 10.5],
    [18, 18],
    [10.5, 25.5],
    [25.5, 25.5],
  ],
  6: [
    [11.2, 9.8],
    [11.2, 18],
    [11.2, 26.2],
    [24.8, 9.8],
    [24.8, 18],
    [24.8, 26.2],
  ],
};

function rollDie(): DiceValue {
  return (Math.floor(Math.random() * 6) + 1) as DiceValue;
}

function DiceFaceSvg({ value }: { value: DiceValue }) {
  const pips = PIP_COORDS[value];
  const isRed = value === 1 || value === 4;
  const pipRadius = value === 1 ? 4.3 : value === 6 ? 2.65 : 2.9;

  return (
    <svg
      viewBox="0 0 36 36"
      className="h-9 w-9 select-none rounded-[9px]"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="tc-die-surface" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="68%" stopColor="#f5f7fa" />
          <stop offset="100%" stopColor="#e8edf3" />
        </linearGradient>
        <radialGradient id="tc-pip-red" cx="38%" cy="32%" r="65%">
          <stop offset="0%" stopColor="#fb7185" />
          <stop offset="45%" stopColor="#e11d48" />
          <stop offset="100%" stopColor="#9f1239" />
        </radialGradient>
        <radialGradient id="tc-pip-ink" cx="38%" cy="32%" r="65%">
          <stop offset="0%" stopColor="#475569" />
          <stop offset="45%" stopColor="#1e293b" />
          <stop offset="100%" stopColor="#0f172a" />
        </radialGradient>
      </defs>
      <rect
        x="0.5"
        y="0.5"
        width="35"
        height="35"
        rx="8.5"
        fill="url(#tc-die-surface)"
        stroke="rgba(15,23,42,0.14)"
        strokeWidth="1"
      />
      <rect
        x="1.5"
        y="1.5"
        width="33"
        height="33"
        rx="7.5"
        fill="none"
        stroke="rgba(255,255,255,0.85)"
        strokeWidth="0.9"
      />
      {pips.map(([cx, cy], idx) => (
        <g key={idx}>
          <circle cx={cx} cy={cy + 0.45} r={pipRadius} fill="rgba(255,255,255,0.8)" />
          <circle
            cx={cx}
            cy={cy}
            r={pipRadius}
            fill={isRed ? "url(#tc-pip-red)" : "url(#tc-pip-ink)"}
          />
        </g>
      ))}
    </svg>
  );
}

const SHAKE_MS = 320;
const FLIP_SWAP_MS = 200;
const AUTO_RETURN_MS = 2800;
const NORMALIZE_AFTER_RETURN_MS = 520;

export const TedcubDiceAvatar = React.memo(function TedcubDiceAvatar({
  language = "zh",
}: TedcubDiceAvatarProps) {
  const [dieValue, setDieValue] = useState<DiceValue>(6);
  const [shaking, setShaking] = useState(false);
  const [rotationDeg, setRotationDeg] = useState(0);
  const [noTransition, setNoTransition] = useState(false);
  const [showingDie, setShowingDie] = useState(false);

  const shakerRef = useRef<HTMLSpanElement | null>(null);
  const timersRef = useRef<number[]>([]);
  const showingDieRef = useRef(false);
  const rotationRef = useRef(0);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  }, []);

  useEffect(() => {
    return () => clearTimers();
  }, [clearTimers]);

  const scheduleAutoReturn = useCallback(() => {
    schedule(() => {
      showingDieRef.current = false;
      setShowingDie(false);
      setNoTransition(false);
      const nextEven = rotationRef.current + 180;
      rotationRef.current = nextEven;
      setRotationDeg(nextEven);

      schedule(() => {
        if (!showingDieRef.current) {
          setNoTransition(true);
          rotationRef.current = 0;
          setRotationDeg(0);
          window.requestAnimationFrame(() => {
            setNoTransition(false);
          });
        }
      }, NORMALIZE_AFTER_RETURN_MS);
    }, AUTO_RETURN_MS);
  }, [schedule]);

  const handleRoll = useCallback(() => {
    clearTimers();
    const nextValue = rollDie();
    const wasShowingDie = showingDieRef.current;

    setNoTransition(false);
    // Restart wiggle cleanly without unmounting child logo/3D card
    const shakerEl = shakerRef.current;
    if (shakerEl && shaking) {
      shakerEl.classList.remove("tedcub-dice-shaker--active");
      void shakerEl.offsetWidth;
      shakerEl.classList.add("tedcub-dice-shaker--active");
    }
    setShaking(true);

    schedule(() => {
      setShaking(false);
      showingDieRef.current = true;
      setShowingDie(true);

      if (!wasShowingDie) {
        // Flip front (Tedcub) -> back (Dice): 0deg -> 180deg
        setDieValue(nextValue);
        const nextDeg = rotationRef.current + 180;
        rotationRef.current = nextDeg;
        setRotationDeg(nextDeg);
      } else {
        // Already showing die: full 360deg mid-air tumble, swapping pips cleanly while edge-on
        const nextDeg = rotationRef.current + 360;
        rotationRef.current = nextDeg;
        setRotationDeg(nextDeg);
        schedule(() => {
          setDieValue(nextValue);
        }, FLIP_SWAP_MS);
      }

      scheduleAutoReturn();
    }, SHAKE_MS);
  }, [clearTimers, schedule, scheduleAutoReturn, shaking]);

  const tooltip = showingDie
    ? language === "en"
      ? `Tedcub Robot rolled ${dieValue} · Click to roll again`
      : `Tedcub Robot 掷出了 ${dieValue} 点 · 点击再摇一次`
    : language === "en"
      ? "Tedcub Robot · Click to roll a die"
      : "Tedcub Robot · 点我摇个骰子";

  return (
    <button
      type="button"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={handleRoll}
      title={tooltip}
      aria-label={tooltip}
      className="tedcub-dice-stage mb-2 flex h-9 w-9 cursor-pointer items-center justify-center rounded-[9px] outline-none transition-transform duration-150 hover:scale-[1.04] active:scale-[0.96]"
    >
      <span
        ref={shakerRef}
        className={`tedcub-dice-shaker flex h-9 w-9 items-center justify-center ${
          shaking ? "tedcub-dice-shaker--active" : ""
        }`}
      >
        <span
          className={`tedcub-dice-card relative block h-9 w-9 ${
            noTransition ? "tedcub-dice-card--instant" : ""
          }`}
          style={{ transform: `rotateY(${rotationDeg}deg)` }}
        >
          <span className="tedcub-dice-face tedcub-dice-face--front">
            <TedcubLogo className="h-9 w-9 rounded-[9px]" title="" />
          </span>
          <span className="tedcub-dice-face tedcub-dice-face--back">
            <DiceFaceSvg value={dieValue} />
          </span>
        </span>
      </span>
    </button>
  );
});
