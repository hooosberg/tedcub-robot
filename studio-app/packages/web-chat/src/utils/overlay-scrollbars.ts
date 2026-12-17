/**
 * Global Zero-Layout Auto-Hiding Overlay Scrollbars (Layer 1 · Web UI Utility)
 *
 * Why this exists:
 * - On macOS when `AppleShowScrollBars = Always` (or with external mice / Windows / Chromium),
 *   native scrollbars reserve layout width (6–15px) and stay permanently visible.
 * - `styles.css` hides native scrollbars globally (0px layout footprint at rest).
 * - This lightweight engine listens to capture-phase `scroll` events across the entire app
 *   (left sidebar, center chat stage, right workspace pane, drawers, dialogs, code blocks,
 *   textareas, and future plugins) and renders transient macOS-style floating overlay thumbs
 *   strictly while scrolling, fading them out and removing them from the DOM once idle.
 */

type Axis = "y" | "x";

interface AxisThumbState {
  axis: Axis;
  node: HTMLDivElement;
  visible: boolean;
  hovered: boolean;
  dragging: boolean;
  hideTimer: number | null;
  removeTimer: number | null;
  trackStart: number;
  trackLen: number;
  thumbLen: number;
}

interface ScrollTargetRecord {
  el: HTMLElement;
  y?: AxisThumbState;
  x?: AxisThumbState;
}

interface VisibleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const HIDE_DELAY_MS = 780;
const REMOVE_DELAY_MS = 260;
const TRACK_INSET_PX = 4;
const EDGE_INSET_PX = 3;
const CORNER_GAP_PX = 8;
const MIN_THUMB_PX = 28;
const MIN_TRACK_PX = 24;
const USER_INTENT_WINDOW_MS = 2200;

const SCROLL_NAV_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
  "Enter",
  "Backspace",
]);

let installedCleanup: (() => void) | null = null;

function isExcludedElement(el: HTMLElement): boolean {
  if (el.dataset.noScrollbar === "true") return true;
  if (el.classList.contains("thinking-waterfall-viewport")) return true;
  if (el.classList.contains("tedcub-osb-layer")) return true;
  return false;
}

function isScrollableOverflow(value: string): boolean {
  return value === "auto" || value === "scroll" || value === "overlay";
}

function isClippingOverflow(value: string): boolean {
  return value === "hidden" || value === "clip" || value === "auto" || value === "scroll" || value === "overlay";
}

function getInnerRect(el: HTMLElement): VisibleRect {
  const rect = el.getBoundingClientRect();
  const cs = window.getComputedStyle(el);
  const bl = parseFloat(cs.borderLeftWidth) || 0;
  const br = parseFloat(cs.borderRightWidth) || 0;
  const bt = parseFloat(cs.borderTopWidth) || 0;
  const bb = parseFloat(cs.borderBottomWidth) || 0;
  return {
    left: rect.left + bl,
    top: rect.top + bt,
    right: rect.right - br,
    bottom: rect.bottom - bb,
  };
}

function getClippedVisibleRect(el: HTMLElement): VisibleRect | null {
  const inner = getInnerRect(el);
  let left = Math.max(0, inner.left);
  let top = Math.max(0, inner.top);
  let right = Math.min(window.innerWidth, inner.right);
  let bottom = Math.min(window.innerHeight, inner.bottom);

  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const pcs = window.getComputedStyle(parent);
    if (isClippingOverflow(pcs.overflowX) || isClippingOverflow(pcs.overflowY)) {
      const prect = getInnerRect(parent);
      if (isClippingOverflow(pcs.overflowX)) {
        left = Math.max(left, prect.left);
        right = Math.min(right, prect.right);
      }
      if (isClippingOverflow(pcs.overflowY)) {
        top = Math.max(top, prect.top);
        bottom = Math.min(bottom, prect.bottom);
      }
    }
    parent = parent.parentElement;
  }

  if (right - left < MIN_TRACK_PX || bottom - top < MIN_TRACK_PX) {
    return null;
  }
  return { left, top, right, bottom };
}

function resolveScrollElement(target: EventTarget | null): HTMLElement | null {
  if (!target) return null;
  if (target === document || target === window) {
    return (document.scrollingElement as HTMLElement | null) ?? null;
  }
  if (target instanceof HTMLElement) {
    return target;
  }
  return null;
}

export function installOverlayScrollbars(): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  if (installedCleanup) {
    return installedCleanup;
  }

  const layer = document.createElement("div");
  layer.className = "tedcub-osb-layer";
  layer.setAttribute("aria-hidden", "true");
  document.body.appendChild(layer);

  const activeRecords = new Map<HTMLElement, ScrollTargetRecord>();
  const lastScrollPos = new WeakMap<HTMLElement, { top: number; left: number }>();

  let lastWheelOrTouchAt = 0;
  let lastWheelPath = new WeakSet<EventTarget>();
  let lastKeyIntentAt = 0;
  let lastKeyTarget: Node | null = null;
  let pointerDownPath = new WeakSet<EventTarget>();
  let pointerIsDown = false;
  let rafId: number | null = null;

  const scheduleSync = () => {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      syncAllActiveThumbs();
    });
  };

  const clearTimers = (thumb: AxisThumbState) => {
    if (thumb.hideTimer !== null) {
      window.clearTimeout(thumb.hideTimer);
      thumb.hideTimer = null;
    }
    if (thumb.removeTimer !== null) {
      window.clearTimeout(thumb.removeTimer);
      thumb.removeTimer = null;
    }
  };

  const destroyThumb = (record: ScrollTargetRecord, axis: Axis) => {
    const thumb = record[axis];
    if (!thumb) return;
    clearTimers(thumb);
    if (thumb.node.parentNode === layer) {
      layer.removeChild(thumb.node);
    }
    record[axis] = undefined;
    if (!record.y && !record.x) {
      activeRecords.delete(record.el);
    }
  };

  const scheduleHide = (record: ScrollTargetRecord, thumb: AxisThumbState) => {
    clearTimers(thumb);
    if (thumb.hovered || thumb.dragging) return;
    thumb.hideTimer = window.setTimeout(() => {
      thumb.hideTimer = null;
      if (thumb.hovered || thumb.dragging) return;
      thumb.visible = false;
      thumb.node.classList.remove("is-visible");
      thumb.removeTimer = window.setTimeout(() => {
        thumb.removeTimer = null;
        if (!thumb.visible && !thumb.hovered && !thumb.dragging) {
          destroyThumb(record, thumb.axis);
        }
      }, REMOVE_DELAY_MS);
    }, HIDE_DELAY_MS);
  };

  const attachThumbInteractions = (record: ScrollTargetRecord, thumb: AxisThumbState) => {
    const onEnter = () => {
      thumb.hovered = true;
      thumb.node.classList.add("is-hovered");
      clearTimers(thumb);
      if (!thumb.visible) {
        thumb.visible = true;
        thumb.node.classList.add("is-visible");
      }
    };

    const onLeave = () => {
      thumb.hovered = false;
      thumb.node.classList.remove("is-hovered");
      if (!thumb.dragging) {
        scheduleHide(record, thumb);
      }
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();

      thumb.dragging = true;
      thumb.node.classList.add("is-dragging");
      clearTimers(thumb);

      const el = record.el;
      const isY = thumb.axis === "y";
      const startPointer = isY ? ev.clientY : ev.clientX;
      const startScroll = isY ? el.scrollTop : el.scrollLeft;

      const onMove = (moveEv: PointerEvent) => {
        if (!el.isConnected) return;
        const maxScroll = isY
          ? Math.max(0, el.scrollHeight - el.clientHeight)
          : Math.max(0, el.scrollWidth - el.clientWidth);
        const maxTravel = Math.max(1, thumb.trackLen - thumb.thumbLen);
        const deltaPointer = (isY ? moveEv.clientY : moveEv.clientX) - startPointer;
        const nextScroll = Math.min(
          maxScroll,
          Math.max(0, startScroll + (deltaPointer / maxTravel) * maxScroll),
        );
        if (isY) {
          el.scrollTop = nextScroll;
        } else {
          el.scrollLeft = nextScroll;
        }
        positionRecord(record);
      };

      const onUp = () => {
        thumb.dragging = false;
        thumb.node.classList.remove("is-dragging");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        scheduleHide(record, thumb);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    };

    thumb.node.addEventListener("pointerenter", onEnter);
    thumb.node.addEventListener("pointerleave", onLeave);
    thumb.node.addEventListener("pointerdown", onPointerDown);
  };

  const ensureThumb = (record: ScrollTargetRecord, axis: Axis): AxisThumbState => {
    const existing = record[axis];
    if (existing) return existing;

    const node = document.createElement("div");
    node.className = `tedcub-osb-thumb tedcub-osb-thumb--${axis}`;
    layer.appendChild(node);

    const thumb: AxisThumbState = {
      axis,
      node,
      visible: false,
      hovered: false,
      dragging: false,
      hideTimer: null,
      removeTimer: null,
      trackStart: 0,
      trackLen: 0,
      thumbLen: MIN_THUMB_PX,
    };

    record[axis] = thumb;
    attachThumbInteractions(record, thumb);
    return thumb;
  };

  const positionThumb = (record: ScrollTargetRecord, thumb: AxisThumbState, rect: VisibleRect, hasBothAxes: boolean) => {
    const el = record.el;
    const cornerReserve = hasBothAxes ? CORNER_GAP_PX : 0;

    if (thumb.axis === "y") {
      const maxScroll = el.scrollHeight - el.clientHeight;
      if (maxScroll <= 4) {
        destroyThumb(record, "y");
        return false;
      }
      const trackStart = rect.top + TRACK_INSET_PX;
      const trackEnd = rect.bottom - TRACK_INSET_PX - cornerReserve;
      const trackLen = trackEnd - trackStart;
      if (trackLen < MIN_TRACK_PX) {
        destroyThumb(record, "y");
        return false;
      }
      const thumbLen = Math.min(
        trackLen,
        Math.max(MIN_THUMB_PX, (el.clientHeight / el.scrollHeight) * trackLen),
      );
      const ratio = Math.min(1, Math.max(0, el.scrollTop / maxScroll));
      const thumbTop = trackStart + ratio * (trackLen - thumbLen);
      const rightOffset = Math.max(0, window.innerWidth - rect.right + EDGE_INSET_PX);

      thumb.trackStart = trackStart;
      thumb.trackLen = trackLen;
      thumb.thumbLen = thumbLen;

      thumb.node.style.height = `${thumbLen.toFixed(1)}px`;
      thumb.node.style.right = `${rightOffset.toFixed(1)}px`;
      thumb.node.style.top = "0px";
      thumb.node.style.transform = `translate3d(0, ${thumbTop.toFixed(1)}px, 0)`;
      return true;
    } else {
      const maxScroll = el.scrollWidth - el.clientWidth;
      if (maxScroll <= 1) {
        destroyThumb(record, "x");
        return false;
      }
      const trackStart = rect.left + TRACK_INSET_PX;
      const trackEnd = rect.right - TRACK_INSET_PX - cornerReserve;
      const trackLen = trackEnd - trackStart;
      if (trackLen < MIN_TRACK_PX) {
        destroyThumb(record, "x");
        return false;
      }
      const thumbLen = Math.min(
        trackLen,
        Math.max(MIN_THUMB_PX, (el.clientWidth / el.scrollWidth) * trackLen),
      );
      const ratio = Math.min(1, Math.max(0, el.scrollLeft / maxScroll));
      const thumbLeft = trackStart + ratio * (trackLen - thumbLen);
      const bottomOffset = Math.max(0, window.innerHeight - rect.bottom + EDGE_INSET_PX);

      thumb.trackStart = trackStart;
      thumb.trackLen = trackLen;
      thumb.thumbLen = thumbLen;

      thumb.node.style.width = `${thumbLen.toFixed(1)}px`;
      thumb.node.style.bottom = `${bottomOffset.toFixed(1)}px`;
      thumb.node.style.left = "0px";
      thumb.node.style.transform = `translate3d(${thumbLeft.toFixed(1)}px, 0, 0)`;
      return true;
    }
  };

  const positionRecord = (record: ScrollTargetRecord): boolean => {
    const el = record.el;
    if (!el.isConnected) {
      destroyThumb(record, "y");
      destroyThumb(record, "x");
      return false;
    }
    const rect = getClippedVisibleRect(el);
    if (!rect) {
      destroyThumb(record, "y");
      destroyThumb(record, "x");
      return false;
    }
    const hasBothAxes = Boolean(record.y && record.x);
    let anyKept = false;
    if (record.y) {
      anyKept = positionThumb(record, record.y, rect, hasBothAxes) || anyKept;
    }
    if (record.x) {
      anyKept = positionThumb(record, record.x, rect, hasBothAxes) || anyKept;
    }
    return anyKept;
  };

  const syncAllActiveThumbs = () => {
    for (const record of Array.from(activeRecords.values())) {
      positionRecord(record);
    }
  };

  const hasUserScrollIntent = (el: HTMLElement, existingRecord?: ScrollTargetRecord): boolean => {
    // If already visible/active (e.g. macOS trackpad momentum scrolling), keep showing smoothly
    if (
      existingRecord &&
      (existingRecord.y?.visible ||
        existingRecord.x?.visible ||
        existingRecord.y?.dragging ||
        existingRecord.x?.dragging)
    ) {
      return true;
    }
    const now = performance.now();
    if (now - lastWheelOrTouchAt <= USER_INTENT_WINDOW_MS && lastWheelPath.has(el)) {
      return true;
    }
    if (now - lastKeyIntentAt <= USER_INTENT_WINDOW_MS) {
      if (
        !lastKeyTarget ||
        lastKeyTarget === document.body ||
        lastKeyTarget === document.documentElement ||
        el.contains(lastKeyTarget) ||
        lastKeyTarget === el
      ) {
        return true;
      }
    }
    if (pointerIsDown && pointerDownPath.has(el)) {
      return true;
    }
    return false;
  };

  const showAxis = (el: HTMLElement, axis: Axis) => {
    let record = activeRecords.get(el);
    if (!record) {
      record = { el };
      activeRecords.set(el, record);
    }
    const thumb = ensureThumb(record, axis);
    clearTimers(thumb);

    const rect = getClippedVisibleRect(el);
    if (!rect) {
      destroyThumb(record, axis);
      return;
    }
    const kept = positionThumb(record, thumb, rect, Boolean(record.y && record.x));
    if (!kept) return;

    if (!thumb.visible) {
      thumb.visible = true;
      // Trigger transition smoothly on next micro-frame if freshly inserted
      window.requestAnimationFrame(() => {
        if (thumb.visible) {
          thumb.node.classList.add("is-visible");
        }
      });
    }
    scheduleHide(record, thumb);
  };

  const handleScroll = (event: Event) => {
    const el = resolveScrollElement(event.target);
    if (!el || isExcludedElement(el)) return;

    const prev = lastScrollPos.get(el);
    const curTop = el.scrollTop;
    const curLeft = el.scrollLeft;
    lastScrollPos.set(el, { top: curTop, left: curLeft });

    // If other nested elements have active thumbs, keep their positions synced with outer scroll
    if (activeRecords.size > 0) {
      scheduleSync();
    }

    const existingRecord = activeRecords.get(el);
    if (!hasUserScrollIntent(el, existingRecord)) {
      return;
    }

    const cs = window.getComputedStyle(el);
    const canY = isScrollableOverflow(cs.overflowY) && el.scrollHeight - el.clientHeight > 4;
    const canX = isScrollableOverflow(cs.overflowX) && el.scrollWidth - el.clientWidth > 4;
    if (!canY && !canX) return;

    const deltaY = prev ? Math.abs(curTop - prev.top) : curTop;
    const deltaX = prev ? Math.abs(curLeft - prev.left) : curLeft;

    if (prev && deltaY <= 0.25 && deltaX <= 0.25) {
      return;
    }
    if (!prev && curTop === 0 && curLeft === 0) {
      return;
    }

    if (canY && (deltaY > 0.25 || (!canX && deltaX <= 0.25))) {
      showAxis(el, "y");
    }
    if (canX && (deltaX > 0.25 || (!canY && deltaY <= 0.25))) {
      showAxis(el, "x");
    }
  };

  const capturePath = (event: Event): WeakSet<EventTarget> => {
    const set = new WeakSet<EventTarget>();
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (path.length > 0) {
      for (const node of path) {
        if (node && typeof node === "object") {
          set.add(node);
        }
      }
    } else if (event.target instanceof Node) {
      let cur: Node | null = event.target;
      while (cur) {
        set.add(cur);
        cur = cur.parentNode;
      }
    }
    return set;
  };

  const handleWheel = (event: WheelEvent) => {
    lastWheelOrTouchAt = performance.now();
    lastWheelPath = capturePath(event);
  };

  const handleTouch = (event: TouchEvent) => {
    lastWheelOrTouchAt = performance.now();
    lastWheelPath = capturePath(event);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (SCROLL_NAV_KEYS.has(event.key)) {
      lastKeyIntentAt = performance.now();
      lastKeyTarget =
        (event.target instanceof Node ? event.target : null) ??
        (document.activeElement instanceof Node ? document.activeElement : null);
    }
  };

  const handlePointerDown = (event: PointerEvent) => {
    pointerIsDown = true;
    pointerDownPath = capturePath(event);
  };

  const handlePointerUp = () => {
    pointerIsDown = false;
    pointerDownPath = new WeakSet<EventTarget>();
  };

  const handleResize = () => {
    if (activeRecords.size > 0) {
      scheduleSync();
    }
  };

  document.addEventListener("scroll", handleScroll, { capture: true, passive: true });
  window.addEventListener("wheel", handleWheel, { capture: true, passive: true });
  window.addEventListener("touchstart", handleTouch, { capture: true, passive: true });
  window.addEventListener("touchmove", handleTouch, { capture: true, passive: true });
  window.addEventListener("keydown", handleKeyDown, { capture: true, passive: true });
  window.addEventListener("pointerdown", handlePointerDown, { capture: true, passive: true });
  window.addEventListener("pointerup", handlePointerUp, { capture: true, passive: true });
  window.addEventListener("pointercancel", handlePointerUp, { capture: true, passive: true });
  window.addEventListener("resize", handleResize, { passive: true });

  const cleanup = () => {
    document.removeEventListener("scroll", handleScroll, { capture: true });
    window.removeEventListener("wheel", handleWheel, { capture: true });
    window.removeEventListener("touchstart", handleTouch, { capture: true });
    window.removeEventListener("touchmove", handleTouch, { capture: true });
    window.removeEventListener("keydown", handleKeyDown, { capture: true });
    window.removeEventListener("pointerdown", handlePointerDown, { capture: true });
    window.removeEventListener("pointerup", handlePointerUp, { capture: true });
    window.removeEventListener("pointercancel", handlePointerUp, { capture: true });
    window.removeEventListener("resize", handleResize);
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    for (const record of Array.from(activeRecords.values())) {
      destroyThumb(record, "y");
      destroyThumb(record, "x");
    }
    activeRecords.clear();
    if (layer.parentNode) {
      layer.parentNode.removeChild(layer);
    }
    if (installedCleanup === cleanup) {
      installedCleanup = null;
    }
  };

  installedCleanup = cleanup;
  return cleanup;
}
