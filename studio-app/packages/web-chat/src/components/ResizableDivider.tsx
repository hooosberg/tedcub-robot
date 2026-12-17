import React, { useCallback, useState } from "react";

interface ResizableDividerProps {
  /** 'left' resizes the panel to the left of the divider; 'right' resizes the panel to the right */
  direction: "left" | "right";
  /** Optional edge overlay positioning inside a sliding pane wrapper (zero layout width) */
  edge?: "left" | "right";
  /** Hide and disable interaction (e.g. while a pane is slid off-screen or fullscreen) */
  hidden?: boolean;
  onResize: (deltaPx: number) => void;
  onResizeStart?: () => void;
  onResizeEnd?: () => void;
  onDoubleClick?: () => void;
  ariaLabel?: string;
}

/**
 * WitNote-inspired subtle Apple/iPad resizable column divider:
 * - Renders a clean 1px hairline border at rest (zero visual bloat)
 * - Expands an invisible 9px hit zone centered on the hairline for effortless grabbing
 * - Reveals a refined vertical pill handle on hover & drag; double-click resets default width
 */
export const ResizableDivider: React.FC<ResizableDividerProps> = ({
  direction,
  edge,
  hidden = false,
  onResize,
  onResizeStart,
  onResizeEnd,
  onDoubleClick,
  ariaLabel = "拖动调整栏宽，双击恢复默认宽度",
}) => {
  const [dragging, setDragging] = useState(false);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      setDragging(true);
      onResizeStart?.();

      const startX = e.clientX;
      document.body.style.userSelect = "none";
      document.body.style.cursor = "col-resize";

      const handleMouseMove = (moveEvent: MouseEvent) => {
        moveEvent.preventDefault();
        const rawDelta = moveEvent.clientX - startX;
        const adjusted = direction === "right" ? -rawDelta : rawDelta;
        onResize(adjusted);
      };

      const handleMouseUp = () => {
        setDragging(false);
        onResizeEnd?.();
        document.removeEventListener("mousemove", handleMouseMove);
        document.removeEventListener("mouseup", handleMouseUp);
        window.removeEventListener("blur", handleMouseUp);
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      };

      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
      window.addEventListener("blur", handleMouseUp);
    },
    [direction, onResize, onResizeStart, onResizeEnd],
  );

  const edgePositionClass =
    edge === "right"
      ? "absolute inset-y-0 right-0"
      : edge === "left"
        ? "absolute inset-y-0 left-0"
        : "relative h-full shrink-0";

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-hidden={hidden || undefined}
      title={hidden ? undefined : ariaLabel}
      onMouseDown={hidden ? undefined : handleMouseDown}
      onDoubleClick={hidden ? undefined : onDoubleClick}
      className={`group z-20 hidden w-px select-none transition-opacity duration-200 md:flex md:items-center md:justify-center ${edgePositionClass} ${
        hidden ? "pointer-events-none opacity-0" : "cursor-col-resize opacity-100"
      }`}
    >
      {/* Crisp 1px interior hairline inside the unified floating card */}
      <div
        className={`h-full w-px transition-colors duration-150 ${
          dragging
            ? "bg-slate-900/70"
            : "tedcub-card-divider group-hover:bg-slate-400/70"
        }`}
      />
      {/* Invisible wide 9px hit-zone centered on the hairline */}
      <div className="absolute inset-y-0 -left-1 -right-1 cursor-col-resize" />
      {/* Subtle Apple-style center pill handle on hover/drag */}
      <div
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full transition-[opacity,background-color,transform] duration-150 ${
          dragging
            ? "h-12 w-[3.5px] bg-slate-900 opacity-100 shadow-xs"
            : "h-9 w-[3px] bg-slate-400/80 opacity-0 group-hover:opacity-100"
        }`}
      />
    </div>
  );
};
