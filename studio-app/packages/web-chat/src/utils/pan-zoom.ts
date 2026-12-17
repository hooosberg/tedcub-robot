import { useCallback, useEffect, useRef, useState } from "react";

export interface ZoomAnchor {
  anchorRatioX: number;
  anchorRatioY: number;
  viewportRelX: number;
  viewportRelY: number;
}

interface WebKitGestureEvent extends Event {
  scale: number;
  clientX: number;
  clientY: number;
}

const DRAG_THRESHOLD_PX = 4;

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (min > max) return min;
  return Math.max(min, Math.min(max, value));
}

export function clampZoomScale(scale: number, min: number, max: number): number {
  return clampNumber(scale, min, max);
}

/**
 * Steps cleanly to the next discrete zoom level in `steps`, even if the current
 * continuous scale (from trackpad pinch) sits between two preset steps.
 */
export function stepZoomScale(
  current: number,
  direction: -1 | 1,
  steps: readonly number[],
  min: number,
  max: number,
): number {
  const tolerance = 0.02;
  if (direction > 0) {
    for (const step of steps) {
      if (step > current + tolerance && step <= max + 1e-6) {
        return clampZoomScale(step, min, max);
      }
    }
    return clampZoomScale(max, min, max);
  }
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step < current - tolerance && step >= min - 1e-6) {
      return clampZoomScale(step, min, max);
    }
  }
  return clampZoomScale(min, min, max);
}

/**
 * Converts a ctrl/meta wheel delta into a smooth multiplicative zoom factor.
 */
export function wheelEventToZoomMultiplier(deltaY: number, deltaMode = 0): number {
  let normalized = deltaY;
  if (deltaMode === 1) normalized *= 16;
  else if (deltaMode === 2) normalized *= 120;
  const clamped = clampNumber(normalized, -60, 60);
  return Math.exp(-clamped * 0.007);
}

export function computeAnchorFromRects(params: {
  clientX: number;
  clientY: number;
  containerRect: { left: number; top: number; width: number; height: number };
  contentRect: { left: number; top: number; width: number; height: number };
}): ZoomAnchor {
  const { clientX, clientY, containerRect, contentRect } = params;
  const viewportRelX = clampNumber(clientX - containerRect.left, 0, Math.max(0, containerRect.width));
  const viewportRelY = clampNumber(clientY - containerRect.top, 0, Math.max(0, containerRect.height));
  const anchorRatioX =
    contentRect.width > 0 ? clampNumber((clientX - contentRect.left) / contentRect.width, 0, 1) : 0.5;
  const anchorRatioY =
    contentRect.height > 0 ? clampNumber((clientY - contentRect.top) / contentRect.height, 0, 1) : 0.5;
  return { anchorRatioX, anchorRatioY, viewportRelX, viewportRelY };
}

export function computeCenterAnchorFromRects(params: {
  containerRect: { left: number; top: number; width: number; height: number };
  contentRect: { left: number; top: number; width: number; height: number };
}): ZoomAnchor {
  return computeAnchorFromRects({
    clientX: params.containerRect.left + params.containerRect.width / 2,
    clientY: params.containerRect.top + params.containerRect.height / 2,
    containerRect: params.containerRect,
    contentRect: params.contentRect,
  });
}

export function computeScrollDeltaForAnchor(params: {
  containerLeft: number;
  containerTop: number;
  contentLeft: number;
  contentTop: number;
  contentWidth: number;
  contentHeight: number;
  anchor: ZoomAnchor;
}): { deltaX: number; deltaY: number } {
  const targetInContainerX =
    params.contentLeft - params.containerLeft + params.anchor.anchorRatioX * params.contentWidth;
  const targetInContainerY =
    params.contentTop - params.containerTop + params.anchor.anchorRatioY * params.contentHeight;
  return {
    deltaX: targetInContainerX - params.anchor.viewportRelX,
    deltaY: targetInContainerY - params.anchor.viewportRelY,
  };
}

export function isViewportScrollable(el: HTMLElement | null): boolean {
  if (!el) return false;
  return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
}

/**
 * Shared macOS-friendly Pan & Pinch-Zoom controller for scrollable preview viewports.
 *
 * - Preserves 120fps native two-finger trackpad panning (`wheel` without modifiers).
 * - Supports primary-button drag-to-pan (hand tool) whenever content overflows the viewport.
 * - Supports Safari/WKWebView trackpad pinch (`gesturestart`/`gesturechange`) and
 *   Chromium/mouse `Ctrl/Cmd + wheel` zoom anchored cleanly around the pointer.
 */
export function usePanZoomViewport({
  scrollRef,
  contentRef,
  currentScale,
  minScale,
  maxScale,
  enabled = true,
  onZoomScaleChange,
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  contentRef: React.RefObject<HTMLElement | null>;
  currentScale: number;
  minScale: number;
  maxScale: number;
  enabled?: boolean;
  onZoomScaleChange: (nextScale: number, anchor?: ZoomAnchor) => void;
}) {
  const [isDragging, setIsDragging] = useState(false);
  const suppressNextClickRef = useRef(false);
  const pendingAnchorRef = useRef<ZoomAnchor | null>(null);
  const gestureBaseScaleRef = useRef(currentScale);
  const gestureActiveRef = useRef(false);
  const lastGestureAtRef = useRef(0);

  const latestRef = useRef({
    currentScale,
    minScale,
    maxScale,
    enabled,
    onZoomScaleChange,
  });
  latestRef.current = {
    currentScale,
    minScale,
    maxScale,
    enabled,
    onZoomScaleChange,
  };

  const captureAnchor = useCallback(
    (clientX?: number, clientY?: number): ZoomAnchor | undefined => {
      const container = scrollRef.current;
      if (!container) return undefined;
      const containerRect = container.getBoundingClientRect();
      const contentEl = contentRef.current;
      const contentRect = contentEl ? contentEl.getBoundingClientRect() : containerRect;
      if (
        typeof clientX === "number" &&
        typeof clientY === "number" &&
        Number.isFinite(clientX) &&
        Number.isFinite(clientY)
      ) {
        return computeAnchorFromRects({
          clientX,
          clientY,
          containerRect,
          contentRect,
        });
      }
      return computeCenterAnchorFromRects({ containerRect, contentRect });
    },
    [scrollRef, contentRef],
  );

  const scheduleAnchor = useCallback((anchor: ZoomAnchor | undefined) => {
    if (anchor) {
      pendingAnchorRef.current = anchor;
    }
  }, []);

  const applyPendingAnchor = useCallback(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor) return;
    pendingAnchorRef.current = null;
    const container = scrollRef.current;
    const contentEl = contentRef.current || container;
    if (!container || !contentEl) return;
    const containerRect = container.getBoundingClientRect();
    const contentRect = contentEl.getBoundingClientRect();
    const { deltaX, deltaY } = computeScrollDeltaForAnchor({
      containerLeft: containerRect.left,
      containerTop: containerRect.top,
      contentLeft: contentRect.left,
      contentTop: contentRect.top,
      contentWidth: contentRect.width,
      contentHeight: contentRect.height,
      anchor,
    });
    if (Math.abs(deltaX) > 0.5) {
      container.scrollLeft += deltaX;
    }
    if (Math.abs(deltaY) > 0.5) {
      container.scrollTop += deltaY;
    }
  }, [scrollRef, contentRef]);

  useEffect(() => {
    if (!enabled) return;
    const container = scrollRef.current;
    if (!container) return;

    const resolveGestureAnchor = (ev: WebKitGestureEvent): ZoomAnchor | undefined => {
      const hasValidPoint =
        Number.isFinite(ev.clientX) &&
        Number.isFinite(ev.clientY) &&
        (ev.clientX !== 0 || ev.clientY !== 0);
      return hasValidPoint ? captureAnchor(ev.clientX, ev.clientY) : captureAnchor();
    };

    const onWheel = (e: WheelEvent) => {
      if (!latestRef.current.enabled) return;
      // Normal two-finger trackpad scroll (no Ctrl/Cmd): let native WebKit handle 120fps X/Y panning
      if (!e.ctrlKey && !e.metaKey) return;

      e.preventDefault();
      e.stopPropagation();

      if (gestureActiveRef.current || performance.now() - lastGestureAtRef.current < 120) {
        return;
      }

      const { currentScale: cur, minScale: minS, maxScale: maxS, onZoomScaleChange: emit } =
        latestRef.current;
      const multiplier = wheelEventToZoomMultiplier(e.deltaY, e.deltaMode);
      const nextScale = clampZoomScale(cur * multiplier, minS, maxS);
      if (Math.abs(nextScale - cur) < 0.001) return;

      const anchor = captureAnchor(e.clientX, e.clientY);
      scheduleAnchor(anchor);
      emit(nextScale, anchor);
    };

    const onGestureStart = (rawEvent: Event) => {
      if (!latestRef.current.enabled) return;
      const ev = rawEvent as WebKitGestureEvent;
      ev.preventDefault();
      gestureBaseScaleRef.current = latestRef.current.currentScale;
      gestureActiveRef.current = true;
      lastGestureAtRef.current = performance.now();
    };

    const onGestureChange = (rawEvent: Event) => {
      if (!latestRef.current.enabled) return;
      const ev = rawEvent as WebKitGestureEvent;
      ev.preventDefault();
      ev.stopPropagation();
      lastGestureAtRef.current = performance.now();
      const rawScale = Number.isFinite(ev.scale) && ev.scale > 0 ? ev.scale : 1;
      const { currentScale: cur, minScale: minS, maxScale: maxS, onZoomScaleChange: emit } =
        latestRef.current;
      const nextScale = clampZoomScale(gestureBaseScaleRef.current * rawScale, minS, maxS);
      if (Math.abs(nextScale - cur) < 0.002) return;

      const anchor = resolveGestureAnchor(ev);
      scheduleAnchor(anchor);
      emit(nextScale, anchor);
    };

    const onGestureEnd = (rawEvent: Event) => {
      if (!latestRef.current.enabled) return;
      rawEvent.preventDefault();
      gestureActiveRef.current = false;
      lastGestureAtRef.current = performance.now();
    };

    container.addEventListener("wheel", onWheel, { passive: false });
    container.addEventListener("gesturestart", onGestureStart, { passive: false });
    container.addEventListener("gesturechange", onGestureChange, { passive: false });
    container.addEventListener("gestureend", onGestureEnd, { passive: false });

    return () => {
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("gesturestart", onGestureStart);
      container.removeEventListener("gesturechange", onGestureChange);
      container.removeEventListener("gestureend", onGestureEnd);
    };
  }, [enabled, scrollRef, captureAnchor, scheduleAnchor]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!enabled || e.button !== 0 || e.pointerType === "touch") return;
      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      if (targetEl?.closest("button, a, input, select, textarea")) return;

      const container = scrollRef.current;
      if (!container) return;
      const canPanNow = isViewportScrollable(container);
      if (!canPanNow) return;

      const startX = e.clientX;
      const startY = e.clientY;
      const startScrollLeft = container.scrollLeft;
      const startScrollTop = container.scrollTop;
      let moved = false;

      const restoreBodyCursor = () => {
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      const onMove = (moveEv: PointerEvent) => {
        const dx = moveEv.clientX - startX;
        const dy = moveEv.clientY - startY;
        if (!moved) {
          if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
          moved = true;
          suppressNextClickRef.current = true;
          setIsDragging(true);
          document.body.style.cursor = "grabbing";
          document.body.style.userSelect = "none";
        }
        container.scrollLeft = startScrollLeft - dx;
        container.scrollTop = startScrollTop - dy;
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        restoreBodyCursor();
        setIsDragging(false);
        if (moved) {
          window.setTimeout(() => {
            suppressNextClickRef.current = false;
          }, 0);
        }
      };

      const onUp = () => {
        cleanup();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [enabled, scrollRef],
  );

  const consumeSuppressedClick = useCallback((): boolean => {
    if (!suppressNextClickRef.current) return false;
    suppressNextClickRef.current = false;
    return true;
  }, []);

  return {
    isDragging,
    handlePointerDown,
    consumeSuppressedClick,
    captureAnchor,
    scheduleAnchor,
    applyPendingAnchor,
  };
}
