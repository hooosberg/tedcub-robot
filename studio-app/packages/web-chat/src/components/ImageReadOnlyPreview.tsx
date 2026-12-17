import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Maximize2, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import {
  clampZoomScale,
  stepZoomScale,
  usePanZoomViewport,
} from "../utils/pan-zoom";

const IMAGE_ZOOM_STEPS = [
  0.1, 0.15, 0.25, 0.35, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8,
] as const;
const MIN_IMAGE_SCALE = 0.05;
const MAX_IMAGE_SCALE = 8;

type ImageZoomState =
  | { mode: "fit" }
  | { mode: "scale"; scale: number };

/**
 * Interactive Read-Only Image & SVG Viewer for the Right Preview Drawer.
 *
 * - Default mode fits cleanly inside the viewport (never upscaling small images past 1:1).
 * - Click toggles Fit <-> 1:1 (or 200% if already 1:1) centered on the clicked point.
 * - Once content overflows in any direction, supports:
 *   1. Native macOS two-finger trackpad panning (up/down/left/right/diagonal)
 *   2. Hand-tool click-and-drag panning in all directions without edge clipping
 *   3. Trackpad pinch-to-zoom (`gesturestart`/`gesturechange`) and `Ctrl/Cmd + wheel`
 *   4. Toolbar controls (`-`, `%`, `+`, `1:1`, `Fit`) & keyboard shortcuts (`+`/`-`/`1`/`0`)
 */
export function ImageReadOnlyPreview({
  src,
  name,
  isSvg = false,
  isEn,
  onFailed,
}: {
  src: string;
  name: string;
  isSvg?: boolean;
  isEn: boolean;
  onFailed: () => void;
}) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number } | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [zoomState, setZoomState] = useState<ImageZoomState>({ mode: "fit" });

  // Reset zoom and natural dimensions when opening a different image
  useEffect(() => {
    setZoomState({ mode: "fit" });
    setNaturalSize(null);
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollLeft = 0;
      el.scrollTop = 0;
    }
  }, [src]);

  // Measure live viewport dimensions via ResizeObserver (adapts cleanly on pane resize / fullscreen expand)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    let rafId = 0;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      const h = Math.floor(el.clientHeight);
      if (w > 0 && h > 0) {
        setViewportSize((prev) =>
          prev && Math.abs(prev.width - w) < 2 && Math.abs(prev.height - h) < 2
            ? prev
            : { width: w, height: h },
        );
      }
    };

    measure();
    const observer = new ResizeObserver(() => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(measure);
    });
    observer.observe(el);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  // Outer p-4 (32px) + 1px border (2px) + optional SVG p-4 (32px)
  const frameChromePx = isSvg ? 34 : 2;
  const totalChromePx = 32 + frameChromePx;

  const fitScale = (() => {
    if (!naturalSize || !viewportSize) return 1;
    const availW = Math.max(48, viewportSize.width - totalChromePx);
    const availH = Math.max(48, viewportSize.height - totalChromePx);
    return Math.max(
      MIN_IMAGE_SCALE,
      Math.min(1, availW / naturalSize.width, availH / naturalSize.height),
    );
  })();

  const effectiveScale = zoomState.mode === "fit" ? fitScale : zoomState.scale;
  const minAllowedScale = Math.min(MIN_IMAGE_SCALE, fitScale);

  const displaySize = naturalSize
    ? {
        width: Math.max(1, Math.round(naturalSize.width * effectiveScale)),
        height: Math.max(1, Math.round(naturalSize.height * effectiveScale)),
      }
    : null;

  const canPan = Boolean(
    viewportSize &&
      displaySize &&
      (displaySize.width + totalChromePx > viewportSize.width + 1 ||
        displaySize.height + totalChromePx > viewportSize.height + 1),
  );

  const handlePinchScale = useCallback((nextScale: number) => {
    setZoomState({
      mode: "scale",
      scale: clampZoomScale(nextScale, minAllowedScale, MAX_IMAGE_SCALE),
    });
  }, [minAllowedScale]);

  const {
    isDragging,
    handlePointerDown,
    consumeSuppressedClick,
    captureAnchor,
    scheduleAnchor,
    applyPendingAnchor,
  } = usePanZoomViewport({
    scrollRef: scrollContainerRef,
    contentRef: frameRef,
    currentScale: effectiveScale,
    minScale: minAllowedScale,
    maxScale: MAX_IMAGE_SCALE,
    enabled: Boolean(naturalSize),
    onZoomScaleChange: handlePinchScale,
  });

  // Re-anchor scroll position synchronously before paint so cursor-focused zoom never jumps
  useLayoutEffect(() => {
    applyPendingAnchor();
  }, [effectiveScale, displaySize?.width, displaySize?.height, applyPendingAnchor]);

  const applyScaleWithAnchor = useCallback(
    (nextMode: ImageZoomState, clientX?: number, clientY?: number) => {
      scheduleAnchor(captureAnchor(clientX, clientY));
      setZoomState(nextMode);
    },
    [captureAnchor, scheduleAnchor],
  );

  const handleStepZoom = useCallback(
    (direction: -1 | 1) => {
      const next = stepZoomScale(
        effectiveScale,
        direction,
        IMAGE_ZOOM_STEPS,
        minAllowedScale,
        MAX_IMAGE_SCALE,
      );
      applyScaleWithAnchor({ mode: "scale", scale: next });
    },
    [effectiveScale, minAllowedScale, applyScaleWithAnchor],
  );

  const handleResetFit = useCallback(() => {
    setZoomState({ mode: "fit" });
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollLeft = 0;
      el.scrollTop = 0;
    }
  }, []);

  const handleActualSize = useCallback(() => {
    applyScaleWithAnchor({ mode: "scale", scale: 1 });
  }, [applyScaleWithAnchor]);

  const handleFrameClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (consumeSuppressedClick()) return;
      if (zoomState.mode === "fit") {
        // Click from Fit jumps to 1:1 (or 200% if the image already fits at 1:1)
        const targetScale = fitScale < 0.99 ? 1 : 2;
        applyScaleWithAnchor({ mode: "scale", scale: targetScale }, e.clientX, e.clientY);
        return;
      }
      handleResetFit();
    },
    [consumeSuppressedClick, zoomState.mode, fitScale, applyScaleWithAnchor, handleResetFit],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        handleStepZoom(1);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        handleStepZoom(-1);
      } else if (e.key === "0") {
        e.preventDefault();
        handleResetFit();
      } else if (e.key === "1") {
        e.preventDefault();
        handleActualSize();
      }
    },
    [handleStepZoom, handleResetFit, handleActualSize],
  );

  const isAtOneToOne = Math.abs(effectiveScale - 1) < 0.015;
  const cursorClass = isDragging
    ? "cursor-grabbing"
    : canPan
      ? "cursor-grab"
      : zoomState.mode === "fit"
        ? "cursor-zoom-in"
        : "cursor-zoom-out";

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-[#fafbfc]">
      {/* Minimal 32px Toolbar matching PdfReadOnlyPreview */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-slate-200/70 bg-white/90 px-3 text-[11px] text-slate-500 backdrop-blur-xs">
        <div className="flex min-w-0 items-center gap-2">
          {naturalSize ? (
            <span className="truncate font-mono text-[10.5px] tabular-nums text-slate-600">
              {naturalSize.width} × {naturalSize.height}
            </span>
          ) : (
            <span className="truncate text-[10.5px] text-slate-400">
              {isEn ? "Loading…" : "加载中…"}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => handleStepZoom(-1)}
            disabled={!naturalSize || effectiveScale <= minAllowedScale + 0.005}
            title={isEn ? "Zoom out (-)" : "缩小 (-)"}
            aria-label={isEn ? "Zoom out" : "缩小"}
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-default disabled:opacity-40"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <span className="min-w-[42px] text-center font-mono text-[10.5px] tabular-nums text-slate-700">
            {Math.round(effectiveScale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => handleStepZoom(1)}
            disabled={!naturalSize || effectiveScale >= MAX_IMAGE_SCALE - 0.005}
            title={isEn ? "Zoom in (+)" : "放大 (+)"}
            aria-label={isEn ? "Zoom in" : "放大"}
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-default disabled:opacity-40"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={handleActualSize}
            disabled={!naturalSize}
            title={isEn ? "Actual size 1:1 (1)" : "1:1 原图尺寸 (1)"}
            className={`ml-0.5 inline-flex h-6 cursor-pointer items-center rounded-md px-2 font-mono text-[10.5px] font-medium tabular-nums transition disabled:cursor-default disabled:opacity-40 ${
              isAtOneToOne && zoomState.mode === "scale"
                ? "bg-slate-100 text-slate-800"
                : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            1:1
          </button>

          {zoomState.mode !== "fit" ? (
            <button
              type="button"
              onClick={handleResetFit}
              title={isEn ? "Fit to view (0)" : "适应窗口 (0)"}
              className="ml-0.5 inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[10.5px] font-medium text-slate-700 transition hover:bg-slate-50"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              {isEn ? "Fit" : "适应窗口"}
            </button>
          ) : (
            <span className="ml-0.5 inline-flex h-6 items-center gap-1 rounded-md bg-slate-100 px-2 text-[10.5px] font-medium text-slate-600">
              <Maximize2 className="h-2.5 w-2.5" />
              {isEn ? "Fit" : "适应窗口"}
            </span>
          )}
        </div>
      </div>

      {/* Scrollable + Hand-Draggable Pan/Zoom Viewport (m-auto avoids negative-offset left/top clipping) */}
      <div
        ref={scrollContainerRef}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}
        onClick={() => {
          // Consume suppressed click even if pointer ended on background padding
          consumeSuppressedClick();
        }}
        className={`relative min-h-0 flex-1 overflow-auto overscroll-contain outline-none select-none ${
          isDragging ? "cursor-grabbing" : canPan ? "cursor-grab" : ""
        }`}
      >
        <div className="flex min-h-full w-max min-w-full p-4">
          <div
            ref={frameRef}
            onClick={(e) => {
              e.stopPropagation();
              handleFrameClick(e);
            }}
            className={`m-auto shrink-0 rounded-xl border border-slate-200/80 bg-white shadow-xs ${
              isSvg ? "p-4" : "overflow-hidden"
            } ${cursorClass}`}
          >
            <img
              src={src}
              alt={name}
              draggable={false}
              onLoad={(e) => {
                const nw = e.currentTarget.naturalWidth;
                const nh = e.currentTarget.naturalHeight;
                if (nw > 0 && nh > 0) {
                  setNaturalSize({ width: nw, height: nh });
                }
              }}
              onError={onFailed}
              style={
                displaySize
                  ? { width: `${displaySize.width}px`, height: `${displaySize.height}px` }
                  : undefined
              }
              className={`block select-none ${
                displaySize ? "max-w-none" : "max-h-[75vh] max-w-full object-contain"
              }`}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
