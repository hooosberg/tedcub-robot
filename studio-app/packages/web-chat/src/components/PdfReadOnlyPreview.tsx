import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2, Maximize2, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import {
  clampZoomScale,
  stepZoomScale,
  usePanZoomViewport,
} from "../utils/pan-zoom";

interface PdfPageEntry {
  pageNumber: number;
  baseWidth: number;
  baseHeight: number;
}

const ZOOM_STEPS = [0.5, 0.6, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;
const MIN_PDF_ZOOM = 0.5;
const MAX_PDF_ZOOM = 3;

/**
 * Adaptive Fit-Width PDF Previewer powered by lazy-loaded `pdfjs-dist`.
 * Solves macOS WKWebView's native PDF plugin locking A4 pages at tiny 1:1 point scale
 * inside wide or fullscreen panes by dynamically fitting container width via ResizeObserver.
 */
export function PdfReadOnlyPreview({
  rawUrl,
  name,
  isEn,
  expanded = false,
  onFailed,
}: {
  rawUrl: string;
  name: string;
  isEn: boolean;
  expanded?: boolean;
  onFailed: () => void;
}) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pagesColumnRef = useRef<HTMLDivElement | null>(null);
  const canvasRefs = useRef<Record<number, HTMLCanvasElement | null>>({});
  const pdfDocRef = useRef<any>(null);
  const renderGenerationRef = useRef(0);
  const activeTasksRef = useRef<Array<{ cancel: () => void }>>([]);

  const [containerWidth, setContainerWidth] = useState(0);
  const [pages, setPages] = useState<PdfPageEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [zoomFactor, setZoomFactor] = useState(1);
  const [renderZoomFactor, setRenderZoomFactor] = useState(1);
  const [fallbackIframe, setFallbackIframe] = useState(false);

  // Track live container width so toggling split <-> fullscreen immediately stretches PDF to max width
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    let rafId = 0;
    const measure = () => {
      const nextWidth = Math.floor(el.clientWidth);
      if (nextWidth > 0) {
        setContainerWidth((prev) => (Math.abs(prev - nextWidth) >= 2 ? nextWidth : prev));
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
  }, [fallbackIframe]);

  // Reset zoom to Fit-Width whenever opening a new PDF or toggling fullscreen expand
  useEffect(() => {
    setZoomFactor(1);
    setRenderZoomFactor(1);
  }, [rawUrl, expanded]);

  // Debounce crisp PDF.js re-rendering during continuous trackpad pinch gestures
  useEffect(() => {
    if (Math.abs(zoomFactor - renderZoomFactor) < 0.005) return;
    const timer = window.setTimeout(() => {
      setRenderZoomFactor(zoomFactor);
    }, 90);
    return () => window.clearTimeout(timer);
  }, [zoomFactor, renderZoomFactor]);

  // Load PDF document lazily when rawUrl changes
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFallbackIframe(false);
    setPages([]);

    const prevDoc = pdfDocRef.current;
    pdfDocRef.current = null;
    if (prevDoc && typeof prevDoc.destroy === "function") {
      void prevDoc.destroy().catch(() => {});
    }

    void (async () => {
      try {
        const [resp, pdfjsLib, workerMod] = await Promise.all([
          fetch(rawUrl),
          import("pdfjs-dist"),
          import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
        ]);

        if (!resp.ok) {
          if (!cancelled) onFailed();
          return;
        }

        const buf = await resp.arrayBuffer();
        if (cancelled) return;

        if (workerMod?.default && pdfjsLib.GlobalWorkerOptions.workerSrc !== workerMod.default) {
          pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
        }

        const loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(buf),
          verbosity: 0,
        });
        const doc = await loadingTask.promise;
        if (cancelled) {
          void (doc as unknown as { destroy?: () => Promise<void> }).destroy?.().catch(() => {});
          return;
        }

        pdfDocRef.current = doc;
        const metaPages: PdfPageEntry[] = [];
        for (let i = 1; i <= doc.numPages; i += 1) {
          const page = await doc.getPage(i);
          if (cancelled) return;
          const vp = page.getViewport({ scale: 1 });
          metaPages.push({
            pageNumber: i,
            baseWidth: vp.width,
            baseHeight: vp.height,
          });
        }
        if (!cancelled) {
          setPages(metaPages);
        }
      } catch {
        if (!cancelled) {
          setFallbackIframe(true);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      for (const task of activeTasksRef.current) {
        try {
          task.cancel();
        } catch {
          // ignore
        }
      }
      activeTasksRef.current = [];
      const doc = pdfDocRef.current;
      pdfDocRef.current = null;
      if (doc && typeof doc.destroy === "function") {
        void doc.destroy().catch(() => {});
      }
    };
  }, [rawUrl, onFailed]);

  const horizontalPadding = containerWidth >= 820 ? 36 : 20;
  const availableWidth = Math.max(240, containerWidth - horizontalPadding);

  // Render pages sharply at containerWidth * renderZoomFactor * devicePixelRatio
  useEffect(() => {
    const doc = pdfDocRef.current;
    if (!doc || pages.length === 0 || containerWidth <= 0 || fallbackIframe) return;

    const gen = ++renderGenerationRef.current;
    for (const task of activeTasksRef.current) {
      try {
        task.cancel();
      } catch {
        // ignore
      }
    }
    activeTasksRef.current = [];

    setRendering(true);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    void (async () => {
      try {
        for (const entry of pages) {
          if (renderGenerationRef.current !== gen) return;
          const canvas = canvasRefs.current[entry.pageNumber];
          if (!canvas) continue;

          const page = await doc.getPage(entry.pageNumber);
          if (renderGenerationRef.current !== gen) return;

          const fitScale = availableWidth / Math.max(1, entry.baseWidth);
          const effectiveScale = Math.max(0.25, fitScale * renderZoomFactor);
          const renderViewport = page.getViewport({ scale: effectiveScale * dpr });

          const ctx = canvas.getContext("2d");
          if (!ctx) continue;

          canvas.width = Math.max(1, Math.floor(renderViewport.width));
          canvas.height = Math.max(1, Math.floor(renderViewport.height));

          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const task = page.render({
            canvasContext: ctx,
            viewport: renderViewport,
          });
          activeTasksRef.current.push(task);
          await task.promise;
        }
      } catch (err: any) {
        if (err?.name !== "RenderingCancelledException" && renderGenerationRef.current === gen) {
          setFallbackIframe(true);
        }
      } finally {
        if (renderGenerationRef.current === gen) {
          setRendering(false);
        }
      }
    })();
  }, [pages, containerWidth, availableWidth, renderZoomFactor, fallbackIframe]);

  const handlePinchScale = useCallback((nextScale: number) => {
    setZoomFactor(clampZoomScale(nextScale, MIN_PDF_ZOOM, MAX_PDF_ZOOM));
  }, []);

  const {
    isDragging,
    handlePointerDown,
    captureAnchor,
    scheduleAnchor,
    applyPendingAnchor,
  } = usePanZoomViewport({
    scrollRef: scrollContainerRef,
    contentRef: pagesColumnRef,
    currentScale: zoomFactor,
    minScale: MIN_PDF_ZOOM,
    maxScale: MAX_PDF_ZOOM,
    enabled: !fallbackIframe && !loading && pages.length > 0,
    onZoomScaleChange: handlePinchScale,
  });

  useLayoutEffect(() => {
    applyPendingAnchor();
  }, [zoomFactor, applyPendingAnchor]);

  if (fallbackIframe) {
    return (
      <iframe
        key={rawUrl}
        title={name}
        src={`${rawUrl}#view=FitH`}
        className="h-full w-full border-0 bg-white"
      />
    );
  }

  const applyZoomWithAnchor = (nextZoom: number) => {
    scheduleAnchor(captureAnchor());
    setZoomFactor(clampZoomScale(nextZoom, MIN_PDF_ZOOM, MAX_PDF_ZOOM));
  };

  const stepZoom = (delta: -1 | 1) => {
    const next = stepZoomScale(zoomFactor, delta, ZOOM_STEPS, MIN_PDF_ZOOM, MAX_PDF_ZOOM);
    applyZoomWithAnchor(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "=" || e.key === "+") {
      e.preventDefault();
      stepZoom(1);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      stepZoom(-1);
    } else if (e.key === "0") {
      e.preventDefault();
      applyZoomWithAnchor(1);
    }
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-[#f3f5f8]">
      {pages.length > 0 && (
        <div className="flex h-8 shrink-0 items-center justify-between border-b border-slate-200/70 bg-white/90 px-3 text-[11px] text-slate-500 backdrop-blur-xs">
          <div className="flex items-center gap-2">
            <span className="font-medium text-slate-700">
              {isEn ? `${pages.length} page${pages.length > 1 ? "s" : ""}` : `共 ${pages.length} 页`}
            </span>
            {rendering && <Loader2 className="h-3 w-3 animate-spin text-slate-400" />}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => stepZoom(-1)}
              disabled={zoomFactor <= MIN_PDF_ZOOM + 0.005}
              title={isEn ? "Zoom out (-)" : "缩小 (-)"}
              aria-label={isEn ? "Zoom out" : "缩小"}
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-default disabled:opacity-40"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-[42px] text-center font-mono text-[10.5px] tabular-nums text-slate-700">
              {Math.round(zoomFactor * 100)}%
            </span>
            <button
              type="button"
              onClick={() => stepZoom(1)}
              disabled={zoomFactor >= MAX_PDF_ZOOM - 0.005}
              title={isEn ? "Zoom in (+)" : "放大 (+)"}
              aria-label={isEn ? "Zoom in" : "放大"}
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-default disabled:opacity-40"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
            {Math.abs(zoomFactor - 1) > 0.015 ? (
              <button
                type="button"
                onClick={() => applyZoomWithAnchor(1)}
                title={isEn ? "Fit to width (0)" : "自适应最大宽度 (0)"}
                className="ml-1 inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[10.5px] font-medium text-slate-700 transition hover:bg-slate-50"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                {isEn ? "Fit Width" : "自适应宽度"}
              </button>
            ) : (
              <span className="ml-1 inline-flex h-6 items-center gap-1 rounded-md bg-slate-100 px-2 text-[10.5px] font-medium text-slate-600">
                <Maximize2 className="h-2.5 w-2.5" />
                {isEn ? "Fit Width" : "自适应宽度"}
              </span>
            )}
          </div>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onKeyDown={handleKeyDown}
        className={`relative min-h-0 flex-1 overflow-auto overscroll-contain outline-none select-none ${
          isDragging ? "cursor-grabbing" : zoomFactor > 1.01 ? "cursor-grab" : ""
        }`}
      >
        {loading ? (
          <div className="flex h-full min-h-[200px] items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{isEn ? "Rendering PDF..." : "正在渲染 PDF…"}</span>
          </div>
        ) : (
          <div
            ref={pagesColumnRef}
            className="flex min-h-full w-max min-w-full flex-col items-center gap-3.5 px-2.5 py-3 sm:px-4 sm:py-4"
          >
            {pages.map((entry) => {
              const fitScale =
                containerWidth > 0 ? availableWidth / Math.max(1, entry.baseWidth) : 1;
              const estWidth = Math.max(1, Math.floor(entry.baseWidth * fitScale * zoomFactor));
              const estHeight = Math.max(1, Math.floor(entry.baseHeight * fitScale * zoomFactor));
              return (
                <div
                  key={entry.pageNumber}
                  style={{ width: `${estWidth}px`, height: `${estHeight}px` }}
                  className="shrink-0 overflow-hidden rounded-lg border border-slate-200/85 bg-white shadow-[0_2px_10px_rgba(15,23,42,0.06)]"
                >
                  <canvas
                    ref={(node) => {
                      canvasRefs.current[entry.pageNumber] = node;
                    }}
                    className="block h-full w-full"
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
