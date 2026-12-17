import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AppWindow,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileQuestion,
  FolderOpen,
  Loader2,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Play,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { api, type ArtifactMeta } from "../api";
import {
  classifyPreviewableMediaKind,
  normalizeMediaMatchKey,
  sliceRoomMediaWindow,
  type RoomMediaItem,
} from "../plugins/artifact-extractor";
import { useAppPreferences } from "../preferences";
import { shellBridge } from "../shell-bridge";
import { getFileExt, isImageFilePath } from "../utils/file-link";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { ImageReadOnlyPreview } from "./ImageReadOnlyPreview";
import { PdfReadOnlyPreview } from "./PdfReadOnlyPreview";

export interface PreviewTargetItem {
  path: string;
  label?: string;
}

function extToFenceLang(ext: string): string {
  const map: Record<string, string> = {
    ".ts": "typescript",
    ".tsx": "tsx",
    ".js": "javascript",
    ".jsx": "jsx",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".py": "python",
    ".rb": "ruby",
    ".swift": "swift",
    ".go": "go",
    ".rs": "rust",
    ".java": "java",
    ".kt": "kotlin",
    ".c": "c",
    ".cpp": "cpp",
    ".h": "c",
    ".hpp": "cpp",
    ".cs": "csharp",
    ".php": "php",
    ".json": "json",
    ".jsonl": "json",
    ".html": "html",
    ".htm": "html",
    ".css": "css",
    ".scss": "scss",
    ".less": "less",
    ".sh": "bash",
    ".zsh": "bash",
    ".bash": "bash",
    ".sql": "sql",
    ".yaml": "yaml",
    ".yml": "yaml",
    ".toml": "toml",
    ".ini": "ini",
    ".xml": "xml",
    ".plist": "xml",
    ".svg": "xml",
    ".diff": "diff",
    ".patch": "diff",
    ".md": "markdown",
  };
  return map[ext.toLowerCase()] || "text";
}

function formatMediaClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

const VIDEO_PLAYBACK_RATES = [1, 1.25, 1.5, 2, 0.75] as const;

interface VideoPlaybackSnapshot {
  time: number;
  playing: boolean;
  rate: number;
  volume: number;
  muted: boolean;
}

function VideoControlBar({
  variant,
  isEn,
  isDark,
  playing,
  currentTime,
  duration,
  effectiveVolume,
  muted,
  playbackRate,
  isFullscreen,
  onTogglePlay,
  onSeekStart,
  onSeekEnd,
  onSeek,
  onCycleRate,
  onToggleMute,
  onVolumeChange,
  onToggleFullscreen,
}: {
  variant: "inline" | "theater";
  isEn: boolean;
  isDark: boolean;
  playing: boolean;
  currentTime: number;
  duration: number;
  effectiveVolume: number;
  muted: boolean;
  playbackRate: number;
  isFullscreen: boolean;
  onTogglePlay: () => void;
  onSeekStart: () => void;
  onSeekEnd: () => void;
  onSeek: (nextTime: number) => void;
  onCycleRate: () => void;
  onToggleMute: () => void;
  onVolumeChange: (nextVal: number) => void;
  onToggleFullscreen: () => void;
}) {
  const isTheater = variant === "theater";
  const progressPct =
    duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const volumePct = Math.round(effectiveVolume * 100);
  const trackBg = isTheater
    ? "rgba(255, 255, 255, 0.24)"
    : isDark
      ? "rgba(148, 163, 184, 0.28)"
      : "rgba(148, 163, 184, 0.36)";
  const progressFill = isTheater ? "#60a5fa" : isDark ? "#3b82f6" : "#2563eb";
  const volumeFill = isTheater ? "#f8fafc" : isDark ? "#60a5fa" : "#0f172a";

  return (
    <div
      className={
        isTheater
          ? "w-full max-w-4xl rounded-2xl border border-white/15 bg-slate-950/85 px-4 py-3 text-white shadow-2xl backdrop-blur-md"
          : "w-full max-w-3xl rounded-xl border border-slate-200/85 bg-white px-3 py-2.5 shadow-2xs"
      }
    >
      <div className="flex items-center gap-2.5">
        <span
          className={`w-11 shrink-0 text-left font-mono text-[11px] tabular-nums ${
            isTheater ? "text-slate-200" : "text-slate-600"
          }`}
        >
          {formatMediaClock(currentTime)}
        </span>
        <input
          type="range"
          min={0}
          max={duration > 0 ? duration : 0}
          step={0.05}
          value={Math.min(currentTime, duration || 0)}
          disabled={duration <= 0}
          onPointerDown={onSeekStart}
          onPointerUp={onSeekEnd}
          onPointerCancel={onSeekEnd}
          onBlur={onSeekEnd}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label={isEn ? "Playback progress" : "播放进度"}
          style={{
            background: `linear-gradient(to right, ${progressFill} 0%, ${progressFill} ${progressPct}%, ${trackBg} ${progressPct}%, ${trackBg} 100%)`,
          }}
          className="tedcub-sound-slider min-w-0 flex-1 disabled:cursor-default disabled:opacity-50"
        />
        <span
          className={`w-11 shrink-0 text-right font-mono text-[11px] tabular-nums ${
            isTheater ? "text-slate-400" : "text-slate-500"
          }`}
        >
          {formatMediaClock(duration)}
        </span>
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onTogglePlay}
            title={playing ? (isEn ? "Pause" : "暂停") : isEn ? "Play" : "播放"}
            aria-label={playing ? (isEn ? "Pause" : "暂停") : isEn ? "Play" : "播放"}
            className={
              isTheater
                ? "flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg bg-white text-slate-950 transition hover:bg-slate-200 active:scale-95"
                : "flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg bg-slate-900 text-white transition hover:bg-slate-800 active:scale-95"
            }
          >
            {playing ? (
              <Pause className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
            )}
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onCycleRate}
            title={isEn ? "Playback speed" : "切换播放倍速"}
            className={
              isTheater
                ? "h-8 cursor-pointer rounded-lg border border-white/15 bg-white/10 px-2.5 font-mono text-[11px] font-medium tabular-nums text-slate-100 transition hover:bg-white/20"
                : "h-7 cursor-pointer rounded-lg border border-slate-200/90 bg-slate-50 px-2 font-mono text-[11px] font-medium tabular-nums text-slate-600 transition hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900"
            }
          >
            {playbackRate}x
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleMute}
            title={muted || effectiveVolume === 0 ? (isEn ? "Unmute" : "取消静音") : isEn ? "Mute" : "静音"}
            aria-label={muted || effectiveVolume === 0 ? (isEn ? "Unmute" : "取消静音") : isEn ? "Mute" : "静音"}
            className={
              isTheater
                ? "flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-200 transition hover:bg-white/15 hover:text-white"
                : "flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
            }
          >
            {muted || effectiveVolume === 0 ? (
              <VolumeX className="h-3.5 w-3.5" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={effectiveVolume}
            onChange={(e) => onVolumeChange(Number(e.target.value))}
            aria-label={isEn ? "Volume" : "音量"}
            style={{
              background: `linear-gradient(to right, ${volumeFill} 0%, ${volumeFill} ${volumePct}%, ${trackBg} ${volumePct}%, ${trackBg} 100%)`,
            }}
            className="tedcub-sound-slider w-16 sm:w-20"
          />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleFullscreen}
            title={
              isFullscreen
                ? isEn
                  ? "Exit fullscreen (Esc)"
                  : "退出全屏 (Esc)"
                : isEn
                  ? "Fullscreen"
                  : "全屏播放"
            }
            aria-label={
              isFullscreen
                ? isEn
                  ? "Exit fullscreen"
                  : "退出全屏"
                : isEn
                  ? "Fullscreen"
                  : "全屏播放"
            }
            className={
              isTheater
                ? "ml-0.5 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-200 transition hover:bg-white/15 hover:text-white"
                : "ml-0.5 flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
            }
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Dedicated crisp video player for the right preview drawer:
 * - Avoids macOS 26+ WebKit Liquid Glass native `<video controls>` translucent
 *   capsules blurring/hiding the progress track & volume slider in narrow panes.
 * - Uses a top-level Portal theater lightbox instead of `webkitEnterFullscreen()` /
 *   element `requestFullscreen()` so macOS WKWebView + NSGlassEffectView + transformed
 *   drawer layers never black out the screen or lose custom playback controls.
 */
function VideoPreviewPlayer({
  src,
  title,
  isEn,
  onFailed,
}: {
  src: string;
  title: string;
  isEn: boolean;
  onFailed: () => void;
}) {
  const { resolvedTheme } = useAppPreferences();
  const isDark = resolvedTheme === "dark";
  const inlineVideoRef = useRef<HTMLVideoElement | null>(null);
  const theaterVideoRef = useRef<HTMLVideoElement | null>(null);
  const theaterOverlayRef = useRef<HTMLDivElement | null>(null);
  const pendingSyncRef = useRef<VideoPlaybackSnapshot | null>(null);
  const idleTimerRef = useRef<number | null>(null);

  const [isTheaterFullscreen, setIsTheaterFullscreen] = useState(false);
  const [theaterControlsVisible, setTheaterControlsVisible] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [seeking, setSeeking] = useState(false);

  const getActiveVideo = useCallback(() => {
    return isTheaterFullscreen ? theaterVideoRef.current : inlineVideoRef.current;
  }, [isTheaterFullscreen]);

  useEffect(() => {
    setIsTheaterFullscreen(false);
    setTheaterControlsVisible(true);
    pendingSyncRef.current = null;
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setSeeking(false);
  }, [src]);

  useEffect(() => {
    if (!seeking) return;
    const stopSeeking = () => setSeeking(false);
    window.addEventListener("pointerup", stopSeeking);
    window.addEventListener("pointercancel", stopSeeking);
    return () => {
      window.removeEventListener("pointerup", stopSeeking);
      window.removeEventListener("pointercancel", stopSeeking);
    };
  }, [seeking]);

  const togglePlay = useCallback(() => {
    const v = getActiveVideo();
    if (!v) return;
    if (v.paused || v.ended) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, [getActiveVideo]);

  const toggleMute = useCallback(() => {
    const v = getActiveVideo();
    if (!v) return;
    if (v.muted || v.volume === 0) {
      v.muted = false;
      if (v.volume === 0) {
        v.volume = 0.8;
      }
    } else {
      v.muted = true;
    }
  }, [getActiveVideo]);

  const handleVolumeChange = useCallback(
    (nextVal: number) => {
      const v = getActiveVideo();
      const clamped = Math.max(0, Math.min(1, nextVal));
      setVolume(clamped);
      setMuted(clamped === 0);
      if (!v) return;
      v.volume = clamped;
      v.muted = clamped === 0;
    },
    [getActiveVideo],
  );

  const handleSeek = useCallback(
    (nextTime: number) => {
      const v = getActiveVideo();
      setCurrentTime(nextTime);
      if (v && Number.isFinite(nextTime)) {
        v.currentTime = nextTime;
      }
    },
    [getActiveVideo],
  );

  const cyclePlaybackRate = useCallback(() => {
    const v = getActiveVideo();
    const idx = VIDEO_PLAYBACK_RATES.indexOf(
      playbackRate as (typeof VIDEO_PLAYBACK_RATES)[number],
    );
    const next = VIDEO_PLAYBACK_RATES[(idx + 1) % VIDEO_PLAYBACK_RATES.length];
    setPlaybackRate(next);
    if (v) {
      v.playbackRate = next;
    }
  }, [getActiveVideo, playbackRate]);

  const enterTheaterFullscreen = useCallback(() => {
    const iv = inlineVideoRef.current;
    if (iv) {
      pendingSyncRef.current = {
        time: Number.isFinite(iv.currentTime) ? iv.currentTime : currentTime,
        playing: !iv.paused && !iv.ended,
        rate: iv.playbackRate || playbackRate,
        volume: Number.isFinite(iv.volume) ? iv.volume : volume,
        muted: iv.muted,
      };
      iv.pause();
    } else {
      pendingSyncRef.current = {
        time: currentTime,
        playing,
        rate: playbackRate,
        volume,
        muted,
      };
    }
    setTheaterControlsVisible(true);
    setIsTheaterFullscreen(true);
  }, [currentTime, muted, playbackRate, playing, volume]);

  const exitTheaterFullscreen = useCallback(() => {
    const tv = theaterVideoRef.current;
    const iv = inlineVideoRef.current;
    if (tv) {
      const snap: VideoPlaybackSnapshot = {
        time: Number.isFinite(tv.currentTime) ? tv.currentTime : currentTime,
        playing: !tv.paused && !tv.ended,
        rate: tv.playbackRate || playbackRate,
        volume: Number.isFinite(tv.volume) ? tv.volume : volume,
        muted: tv.muted,
      };
      tv.pause();
      if (iv) {
        iv.playbackRate = snap.rate;
        iv.volume = snap.volume;
        iv.muted = snap.muted;
        if (Number.isFinite(snap.time) && iv.readyState >= 1) {
          iv.currentTime = snap.time;
        }
        if (snap.playing) {
          void iv.play().catch(() => {});
        } else {
          iv.pause();
        }
      }
      setCurrentTime(snap.time);
      setPlaying(snap.playing);
      setPlaybackRate(snap.rate);
      setVolume(snap.volume);
      setMuted(snap.muted);
    }
    pendingSyncRef.current = null;
    setIsTheaterFullscreen(false);
  }, [currentTime, muted, playbackRate, volume]);

  const toggleFullscreen = useCallback(() => {
    if (isTheaterFullscreen) {
      exitTheaterFullscreen();
    } else {
      enterTheaterFullscreen();
    }
  }, [enterTheaterFullscreen, exitTheaterFullscreen, isTheaterFullscreen]);

  const handlePlayerKeyDown = useCallback(
    (e: React.KeyboardEvent | KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        return;
      }
      const v = getActiveVideo();
      if (e.key === "Escape" && isTheaterFullscreen) {
        e.preventDefault();
        e.stopPropagation();
        exitTheaterFullscreen();
      } else if (e.code === "Space") {
        if (target instanceof HTMLButtonElement) return;
        e.preventDefault();
        togglePlay();
      } else if (e.code === "ArrowLeft" && v) {
        e.preventDefault();
        v.currentTime = Math.max(0, v.currentTime - 5);
      } else if (e.code === "ArrowRight" && v) {
        e.preventDefault();
        v.currentTime = Math.min(duration || v.currentTime + 5, v.currentTime + 5);
      } else if (e.key.toLowerCase() === "m") {
        e.preventDefault();
        toggleMute();
      } else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleFullscreen();
      }
    },
    [
      duration,
      exitTheaterFullscreen,
      getActiveVideo,
      isTheaterFullscreen,
      toggleFullscreen,
      toggleMute,
      togglePlay,
    ],
  );

  // Capture Escape & hotkeys globally while theater lightbox is open
  useEffect(() => {
    if (!isTheaterFullscreen) return;
    theaterOverlayRef.current?.focus();
    const onWindowKeyDown = (e: KeyboardEvent) => {
      handlePlayerKeyDown(e);
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
    };
  }, [handlePlayerKeyDown, isTheaterFullscreen]);

  // Auto-hide theater chrome while playing after 2.5s of pointer inactivity
  const bumpTheaterActivity = useCallback(() => {
    setTheaterControlsVisible(true);
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (isTheaterFullscreen && playing) {
      idleTimerRef.current = window.setTimeout(() => {
        setTheaterControlsVisible(false);
      }, 2500);
    }
  }, [isTheaterFullscreen, playing]);

  useEffect(() => {
    if (!isTheaterFullscreen || !playing) {
      setTheaterControlsVisible(true);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      return;
    }
    bumpTheaterActivity();
    return () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [bumpTheaterActivity, isTheaterFullscreen, playing]);

  const effectiveVolume = muted ? 0 : volume;

  return (
    <div
      tabIndex={0}
      onKeyDown={handlePlayerKeyDown}
      className="flex min-h-[calc(100%+1px)] flex-col items-center justify-center gap-3 p-4 outline-none"
    >
      <div
        onClick={togglePlay}
        onDoubleClick={enterTheaterFullscreen}
        className="group relative flex max-w-full cursor-pointer items-center justify-center overflow-hidden rounded-xl bg-black shadow-sm"
      >
        <video
          ref={inlineVideoRef}
          key={src}
          src={src}
          playsInline
          preload="metadata"
          onError={() => {
            setIsTheaterFullscreen(false);
            onFailed();
          }}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            setDuration(Number.isFinite(v.duration) ? v.duration : 0);
            if (!isTheaterFullscreen) {
              setVolume(v.volume);
              setMuted(v.muted);
            }
          }}
          onTimeUpdate={(e) => {
            if (!isTheaterFullscreen && !seeking) {
              setCurrentTime(e.currentTarget.currentTime);
            }
          }}
          onPlay={() => {
            if (!isTheaterFullscreen) setPlaying(true);
          }}
          onPause={() => {
            if (!isTheaterFullscreen) setPlaying(false);
          }}
          onEnded={() => {
            if (!isTheaterFullscreen) setPlaying(false);
          }}
          onVolumeChange={(e) => {
            if (!isTheaterFullscreen) {
              setVolume(e.currentTarget.volume);
              setMuted(e.currentTarget.muted);
            }
          }}
          onRateChange={(e) => {
            if (!isTheaterFullscreen) {
              setPlaybackRate(e.currentTarget.playbackRate);
            }
          }}
          className="block max-h-[calc(78vh-92px)] w-auto max-w-full outline-none"
        />
        {!playing && !isTheaterFullscreen && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/15 transition group-hover:bg-black/25">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-slate-900 shadow-md transition group-hover:scale-105">
              <Play className="ml-0.5 h-5 w-5 fill-current" />
            </span>
          </div>
        )}
      </div>

      {/* Crisp High-Contrast Control Bar (always visible & sharp at any pane width) */}
      <VideoControlBar
        variant="inline"
        isEn={isEn}
        isDark={isDark}
        playing={playing}
        currentTime={currentTime}
        duration={duration}
        effectiveVolume={effectiveVolume}
        muted={muted}
        playbackRate={playbackRate}
        isFullscreen={false}
        onTogglePlay={togglePlay}
        onSeekStart={() => setSeeking(true)}
        onSeekEnd={() => setSeeking(false)}
        onSeek={handleSeek}
        onCycleRate={cyclePlaybackRate}
        onToggleMute={toggleMute}
        onVolumeChange={handleVolumeChange}
        onToggleFullscreen={enterTheaterFullscreen}
      />

      {/* Full-Window Theater Lightbox Portal (escapes transformed pane layers & WKWebView fullscreen blackouts) */}
      {isTheaterFullscreen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={theaterOverlayRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={title || (isEn ? "Video preview" : "视频全屏预览")}
            onMouseMove={bumpTheaterActivity}
            onPointerDown={bumpTheaterActivity}
            className="fixed inset-0 z-[1200] flex flex-col bg-black text-white outline-none select-none"
          >
            {/* Top Bar (left padding clears macOS frameless traffic lights) */}
            <div
              className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-between bg-gradient-to-b from-black/75 via-black/35 to-transparent pb-6 pl-24 pr-4 pt-3 transition-opacity duration-200 ${
                theaterControlsVisible ? "opacity-100" : "opacity-0"
              }`}
            >
              <div className="min-w-0 truncate text-[13px] font-medium text-white/90 drop-shadow-xs">
                {title}
              </div>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={exitTheaterFullscreen}
                title={isEn ? "Exit fullscreen (Esc)" : "退出全屏 (Esc)"}
                aria-label={isEn ? "Exit fullscreen" : "退出全屏"}
                className="pointer-events-auto ml-4 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-sm transition hover:bg-white/25"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Full-Viewport Video Stage */}
            <div
              onClick={togglePlay}
              onDoubleClick={exitTheaterFullscreen}
              className={`relative flex min-h-0 flex-1 items-center justify-center p-4 pb-28 pt-12 ${
                theaterControlsVisible ? "cursor-pointer" : "cursor-none"
              }`}
            >
              <video
                ref={theaterVideoRef}
                key={`theater-${src}`}
                src={src}
                playsInline
                preload="auto"
                onError={() => {
                  setIsTheaterFullscreen(false);
                  onFailed();
                }}
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (Number.isFinite(v.duration)) {
                    setDuration(v.duration);
                  }
                  const snap = pendingSyncRef.current;
                  if (!snap) return;
                  v.playbackRate = snap.rate;
                  v.volume = snap.volume;
                  v.muted = snap.muted;
                  if (
                    snap.time > 0.05 &&
                    Number.isFinite(snap.time) &&
                    Math.abs(v.currentTime - snap.time) > 0.05
                  ) {
                    v.currentTime = snap.time;
                  } else {
                    pendingSyncRef.current = null;
                    if (snap.playing) {
                      void v.play().catch(() => {});
                    }
                  }
                }}
                onSeeked={() => {
                  const v = theaterVideoRef.current;
                  const snap = pendingSyncRef.current;
                  if (!snap || !v) return;
                  pendingSyncRef.current = null;
                  if (snap.playing) {
                    void v.play().catch(() => {});
                  }
                }}
                onTimeUpdate={(e) => {
                  if (!seeking) {
                    setCurrentTime(e.currentTarget.currentTime);
                  }
                }}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                onVolumeChange={(e) => {
                  setVolume(e.currentTarget.volume);
                  setMuted(e.currentTarget.muted);
                }}
                onRateChange={(e) => {
                  setPlaybackRate(e.currentTarget.playbackRate);
                }}
                className="max-h-full max-w-full rounded-lg object-contain shadow-2xl outline-none"
              />

              {!playing && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <span className="flex h-16 w-16 items-center justify-center rounded-full bg-white/90 text-slate-950 shadow-2xl transition hover:scale-105">
                    <Play className="ml-1 h-7 w-7 fill-current" />
                  </span>
                </div>
              )}
            </div>

            {/* Bottom Floating Control Bar */}
            <div
              onClick={(e) => e.stopPropagation()}
              onMouseEnter={() => {
                if (idleTimerRef.current !== null) {
                  window.clearTimeout(idleTimerRef.current);
                  idleTimerRef.current = null;
                }
                setTheaterControlsVisible(true);
              }}
              className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center bg-gradient-to-t from-black/75 via-black/30 to-transparent px-6 pb-5 pt-10 transition-opacity duration-200 ${
                theaterControlsVisible ? "opacity-100" : "opacity-0"
              }`}
            >
              <div className="pointer-events-auto w-full max-w-4xl">
                <VideoControlBar
                  variant="theater"
                  isEn={isEn}
                  isDark={isDark}
                  playing={playing}
                  currentTime={currentTime}
                  duration={duration}
                  effectiveVolume={effectiveVolume}
                  muted={muted}
                  playbackRate={playbackRate}
                  isFullscreen
                  onTogglePlay={togglePlay}
                  onSeekStart={() => setSeeking(true)}
                  onSeekEnd={() => setSeeking(false)}
                  onSeek={handleSeek}
                  onCycleRate={cyclePlaybackRate}
                  onToggleMute={toggleMute}
                  onVolumeChange={handleVolumeChange}
                  onToggleFullscreen={exitTheaterFullscreen}
                />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * Pure Read-Only Word (.docx) Renderer powered by `docx-preview` (lazy loaded on demand).
 */
function DocxReadOnlyPreview({
  rawUrl,
  expanded = false,
  onFailed,
}: {
  rawUrl: string;
  expanded?: boolean;
  onFailed: () => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [rendering, setRendering] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setRendering(true);
    void (async () => {
      try {
        const [resp, docxMod] = await Promise.all([
          fetch(rawUrl),
          import("docx-preview"),
        ]);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = "";
        await docxMod.renderAsync(buf, containerRef.current, undefined, {
          className: "tedcub-docx",
          inWrapper: false,
          ignoreWidth: true,
          ignoreHeight: true,
          breakPages: false,
          useBase64URL: true,
        });
      } catch {
        if (!cancelled) onFailed();
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rawUrl, onFailed]);

  return (
    <div className="relative min-h-full bg-[#fafbfc] p-4">
      {rendering && (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      )}
      <div
        ref={containerRef}
        className={`mx-auto overflow-x-auto rounded-xl border border-slate-200/80 bg-white p-6 text-[13.5px] leading-relaxed text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.03)] [&_img]:max-w-full [&_img]:h-auto [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-slate-200 [&_td]:p-2 [&_th]:border [&_th]:border-slate-200 [&_th]:bg-slate-50 [&_th]:p-2 ${
          expanded ? "max-w-5xl" : "max-w-3xl"
        }`}
      />
    </div>
  );
}

interface ParsedSheet {
  name: string;
  rows: string[][];
  truncatedRows: boolean;
}

const MAX_SHEET_ROWS = 400;
const MAX_SHEET_COLS = 40;

/**
 * Pure Read-Only Spreadsheet (.xlsx / .xls / .csv / .tsv) Renderer powered by SheetJS (`xlsx`).
 */
function SpreadsheetReadOnlyPreview({
  rawUrl,
  onFailed,
}: {
  rawUrl: string;
  onFailed: () => void;
}) {
  const [sheets, setSheets] = useState<ParsedSheet[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const [resp, XLSX] = await Promise.all([fetch(rawUrl), import("xlsx")]);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        if (cancelled) return;
        const wb = XLSX.read(buf, { type: "array" });
        const parsed: ParsedSheet[] = wb.SheetNames.map((sheetName) => {
          const ws = wb.Sheets[sheetName];
          const rawRows = (XLSX.utils.sheet_to_json(ws, {
            header: 1,
            defval: "",
            blankrows: false,
          }) as unknown[][]) || [];
          const truncatedRows = rawRows.length > MAX_SHEET_ROWS;
          const sliced = rawRows.slice(0, MAX_SHEET_ROWS).map((row) =>
            (Array.isArray(row) ? row : [])
              .slice(0, MAX_SHEET_COLS)
              .map((cell) => (cell == null ? "" : String(cell))),
          );
          return {
            name: sheetName,
            rows: sliced,
            truncatedRows,
          };
        });
        setSheets(parsed);
        setActiveIdx(0);
      } catch {
        if (!cancelled) onFailed();
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rawUrl, onFailed]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  const current = sheets[activeIdx] || sheets[0];
  if (!current || current.rows.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-slate-400">
        空白表格
      </div>
    );
  }

  const colCount = Math.max(1, ...current.rows.map((r) => r.length));
  const headerRow = current.rows[0] || [];
  const bodyRows = current.rows.slice(1);

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      {sheets.length > 1 && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-200/75 bg-slate-50/80 px-3 py-1.5">
          {sheets.map((s, idx) => (
            <button
              key={s.name}
              type="button"
              onClick={() => setActiveIdx(idx)}
              className={`shrink-0 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition ${
                idx === activeIdx
                  ? "bg-white text-slate-900 shadow-2xs ring-1 ring-slate-200/80"
                  : "text-slate-500 hover:bg-white/60 hover:text-slate-800"
              }`}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-[12px] text-slate-700">
          <thead className="sticky top-0 z-10 bg-slate-100 text-[11.5px] font-semibold text-slate-800">
            <tr>
              {Array.from({ length: colCount }).map((_, cIdx) => (
                <th
                  key={cIdx}
                  className="border-b border-r border-slate-200/80 px-3 py-2 whitespace-nowrap"
                >
                  {headerRow[cIdx] || ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bodyRows.map((row, rIdx) => (
              <tr key={rIdx} className="even:bg-slate-50/55 hover:bg-blue-50/35">
                {Array.from({ length: colCount }).map((_, cIdx) => (
                  <td
                    key={cIdx}
                    className="max-w-[280px] truncate border-b border-r border-slate-100 px-3 py-1.5"
                    title={row[cIdx] || ""}
                  >
                    {row[cIdx] || ""}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CannotOpenState({
  isEn,
  reason,
  isDirectory,
  isPackage,
  ext,
  openingFolder,
  revealError,
  onOpenFolder,
}: {
  isEn: boolean;
  reason?: string | null;
  isDirectory?: boolean;
  isPackage?: boolean;
  ext?: string;
  openingFolder: boolean;
  revealError?: string | null;
  onOpenFolder: () => void;
}) {
  const isAppBundle = Boolean(isPackage && ext?.toLowerCase() === ".app");
  const title = isPackage
    ? isAppBundle
      ? isEn
        ? "macOS Application"
        : "macOS 应用"
      : isEn
        ? "macOS Package"
        : "macOS 复合文件包"
    : isEn
      ? "Unable to open file"
      : "文件无法打开";

  const subtitle = isDirectory
    ? isEn
      ? "Folders can be opened directly in Finder."
      : "这是一个文件夹，可在访达中直接打开"
    : reason ||
      (isEn
        ? "Preview is not supported for this file or it may have been moved."
        : "暂不支持内置预览此文件，或文件已被移动/删除");

  return (
    <div className="flex h-full select-none flex-col items-center justify-center p-6 text-center">
      {isAppBundle ? (
        <AppWindow className="mb-2.5 h-8 w-8 text-slate-300" />
      ) : (
        <FileQuestion className="mb-2.5 h-8 w-8 text-slate-300" />
      )}
      <div className="text-[13px] font-medium text-slate-700">{title}</div>
      <div className="mt-1 max-w-[260px] text-[11.5px] leading-relaxed text-slate-400">
        {subtitle}
      </div>
      <button
        type="button"
        disabled={openingFolder}
        onClick={onOpenFolder}
        className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3.5 py-1.5 text-[12px] font-medium text-slate-700 shadow-2xs transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 active:scale-[0.98] disabled:cursor-wait disabled:opacity-60"
      >
        {openingFolder ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-500" />
        ) : (
          <FolderOpen className="h-3.5 w-3.5 text-slate-500" />
        )}
        <span>
          {isDirectory
            ? isEn
              ? "Open Folder"
              : "打开文件夹"
            : isEn
              ? "Open Containing Folder"
              : "打开所在文件夹"}
        </span>
      </button>
      {revealError && (
        <div className="mt-2.5 max-w-[260px] text-[11px] text-rose-500">
          {revealError}
        </div>
      )}
    </div>
  );
}

/**
 * Built-in Minimalist Read-Only File Reader Tab Body
 *
 * - Top sub-bar: ONLY clickable file path (click = copy path) on the left + Open Folder icon on the right.
 * - Pure read-only preview across Markdown, Word (.docx), Excel/CSV, PDF, SVG, Images, Video, Audio, HTML, and Code/Text.
 * - Unsupported or unreadable files render a calm centered "文件无法打开" state with a direct "打开所在文件夹" button.
 */
export function ArtifactTabContent({
  targetPath,
  expanded = false,
  onOpenArtifact,
  roomMediaItems,
  onNavigateMedia,
}: {
  targetPath: string;
  expanded?: boolean;
  onOpenArtifact?: (path: string, label?: string) => void;
  roomMediaItems?: RoomMediaItem[];
  onNavigateMedia?: (path: string, label?: string) => void;
}) {
  const { language } = useAppPreferences();
  const isEn = language === "en";
  const [artifact, setArtifact] = useState<ArtifactMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [failReason, setFailReason] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [openingFolder, setOpeningFolder] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [invalidMediaKeys, setInvalidMediaKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setInvalidMediaKeys(new Set());
  }, [roomMediaItems]);

  const markMediaInvalid = useCallback((rawPath: string) => {
    const key = normalizeMediaMatchKey(rawPath);
    if (!key) return;
    setInvalidMediaKeys((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }, []);

  const trimmedTarget = targetPath.trim();
  const isDataImageTarget = /^data:image\//i.test(trimmedTarget);
  const isRemoteHttpImageTarget =
    /^https?:\/\//i.test(trimmedTarget) && isImageFilePath(trimmedTarget);
  const isExternalImageTarget = isDataImageTarget || isRemoteHttpImageTarget;

  useEffect(() => {
    let cancelled = false;
    setArtifact(null);
    setFailed(false);
    setFailReason(null);
    setRevealError(null);

    if (isExternalImageTarget) {
      const ext = getFileExt(trimmedTarget) || ".png";
      const urlName = isDataImageTarget
        ? `image${ext}`
        : decodeURIComponent(trimmedTarget.split(/[?#]/)[0].split("/").pop() || `image${ext}`);
      setArtifact({
        name: urlName,
        path: trimmedTarget,
        dirPath: "",
        ext,
        isDirectory: false,
        size: 0,
        mtime: "",
        mimeType: ext === ".svg" ? "image/svg+xml" : "image/*",
        previewKind: ext === ".svg" ? "svg" : "image",
        rawUrl: trimmedTarget,
      });
      setLoading(false);
      return;
    }

    setLoading(true);

    void (async () => {
      try {
        const res = await api.getArtifactMeta(targetPath);
        if (cancelled) return;
        if (
          res.artifact.isDirectory ||
          res.artifact.isPackage ||
          res.artifact.previewKind === "unsupported"
        ) {
          setArtifact(res.artifact);
          setFailed(true);
          if (res.artifact.isDirectory) {
            setFailReason(null);
          } else if (res.artifact.isPackage) {
            setFailReason(
              res.artifact.ext === ".app"
                ? isEn
                  ? "Application bundles cannot be previewed inline. Show it in Finder to inspect or move it."
                  : "这是一个 macOS 应用包（.app），可在访达中定位所在文件夹"
                : isEn
                  ? `macOS package (${res.artifact.ext || "bundle"}) cannot be previewed inline. Show it in Finder.`
                  : `这是一个 macOS 复合文件包（${res.artifact.ext || "package"}），可在访达中定位所在文件夹`,
            );
          } else {
            setFailReason(
              isEn
                ? `Built-in preview does not support ${res.artifact.ext || "this"} files.`
                : `暂不支持内置预览${res.artifact.ext ? ` ${res.artifact.ext}` : "此类"}格式文件`,
            );
          }
        } else {
          setArtifact(res.artifact);
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : "";
        setArtifact(null);
        setFailed(true);
        if (msg.includes("不存在") || msg.includes("404")) {
          setFailReason(isEn ? "File not found or may have been removed." : "文件不存在，可能已被移动或清理");
        } else if (msg) {
          setFailReason(msg);
        } else {
          setFailReason(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [targetPath, isEn, isExternalImageTarget, isDataImageTarget, trimmedTarget]);

  const displayPath = artifact?.path || targetPath;
  const toolbarPathText = isDataImageTarget
    ? isEn
      ? "Inline Image"
      : "内联图片"
    : displayPath;

  const handleOpenFolder = async () => {
    if (openingFolder) return;
    setOpeningFolder(true);
    setRevealError(null);
    try {
      let okNative = false;
      try {
        okNative = await shellBridge.revealInFileManager(displayPath);
      } catch {
        okNative = false;
      }
      if (!okNative) {
        const res = await api.revealArtifact(displayPath);
        if (!res?.ok) {
          throw new Error(isEn ? "Folder not found" : "未找到对应的文件夹");
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : isEn
            ? "Unable to open folder"
            : "无法打开所在文件夹";
      console.error("打开文件夹失败：", err);
      setRevealError(msg);
    } finally {
      setOpeningFolder(false);
    }
  };

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(displayPath);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1400);
    } catch {
      // ignore silently
    }
  };

  const handleRenderFailure = useCallback(() => {
    setFailed(true);
  }, []);

  const validRoomMediaItems = useMemo(() => {
    if (!roomMediaItems || roomMediaItems.length === 0) return [];
    if (invalidMediaKeys.size === 0) return roomMediaItems;
    return roomMediaItems.filter((item) => !invalidMediaKeys.has(normalizeMediaMatchKey(item.path)));
  }, [roomMediaItems, invalidMediaKeys]);

  const mediaWindow = useMemo(() => {
    if (validRoomMediaItems.length < 2 || !onNavigateMedia) {
      return { items: [] as RoomMediaItem[], currentIndex: -1 };
    }
    const byTarget = sliceRoomMediaWindow(validRoomMediaItems, targetPath, 16);
    if (byTarget.currentIndex >= 0) return byTarget;
    if (displayPath && displayPath !== targetPath) {
      return sliceRoomMediaWindow(validRoomMediaItems, displayPath, 16);
    }
    return byTarget;
  }, [validRoomMediaItems, onNavigateMedia, targetPath, displayPath]);

  const isMediaPreview = Boolean(
    (artifact &&
      (artifact.previewKind === "image" ||
        artifact.previewKind === "svg" ||
        artifact.previewKind === "video")) ||
      classifyPreviewableMediaKind(targetPath) !== null,
  );
  const canNavigateMedia = Boolean(
    onNavigateMedia &&
      isMediaPreview &&
      mediaWindow.items.length > 1 &&
      mediaWindow.currentIndex >= 0,
  );
  const prevMedia =
    canNavigateMedia && mediaWindow.currentIndex > 0
      ? mediaWindow.items[mediaWindow.currentIndex - 1]
      : null;
  const nextMedia =
    canNavigateMedia && mediaWindow.currentIndex < mediaWindow.items.length - 1
      ? mediaWindow.items[mediaWindow.currentIndex + 1]
      : null;

  const handleStepMedia = useCallback(
    (item: RoomMediaItem | null) => {
      if (!item || !onNavigateMedia) return;
      onNavigateMedia(item.path, item.label);
    },
    [onNavigateMedia],
  );

  // Keyboard navigation (ArrowLeft / ArrowRight) for image previews when not typing in an input
  useEffect(() => {
    if (!canNavigateMedia || artifact?.previewKind === "video") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT" ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      if (e.key === "ArrowLeft" && prevMedia) {
        e.preventDefault();
        handleStepMedia(prevMedia);
      } else if (e.key === "ArrowRight" && nextMedia) {
        e.preventDefault();
        handleStepMedia(nextMedia);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canNavigateMedia, artifact?.previewKind, prevMedia, nextMedia, handleStepMedia]);

  // Silently verify adjacent prev/next items exist and are real image/video media (auto-prunes dead links);
  // only warm up the single next image for instant flip (never preload video streams).
  useEffect(() => {
    if (!canNavigateMedia) return;
    const candidates = [prevMedia, nextMedia].filter(
      (item): item is RoomMediaItem => Boolean(item),
    );
    if (candidates.length === 0) return;
    let cancelled = false;
    const canWarmImage =
      artifact?.previewKind === "image" || artifact?.previewKind === "svg";

    for (const item of candidates) {
      const p = item.path.trim();
      if (/^(data:image\/|https?:\/\/)/i.test(p)) {
        if (item === nextMedia && item.kind === "image" && canWarmImage) {
          const img = new Image();
          img.src = p;
        }
        continue;
      }
      void api
        .getArtifactMeta(p)
        .then((res) => {
          if (cancelled) return;
          const a = res.artifact;
          const isValid = Boolean(
            a &&
              !a.isDirectory &&
              !a.isPackage &&
              (a.previewKind === "image" || a.previewKind === "svg" || a.previewKind === "video"),
          );
          if (!isValid) {
            markMediaInvalid(p);
            return;
          }
          if (
            item === nextMedia &&
            canWarmImage &&
            (a.previewKind === "image" || a.previewKind === "svg") &&
            a.rawUrl
          ) {
            const img = new Image();
            img.src = a.rawUrl;
          }
        })
        .catch(() => {
          if (!cancelled) {
            markMediaInvalid(p);
          }
        });
    }

    return () => {
      cancelled = true;
    };
  }, [canNavigateMedia, prevMedia, nextMedia, artifact?.previewKind, markMediaInvalid]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
      {/* Ultra-Minimal Top Toolbar: Left = Click Path to Copy, Right = Open Folder */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-3">
        <button
          type="button"
          onClick={() => void handleCopyPath()}
          title={isEn ? `${displayPath} (Click to copy)` : `${displayPath}（点击复制路径）`}
          className="group flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none"
        >
          <code className="min-w-0 truncate font-mono text-[11px] text-slate-500 transition group-hover:text-slate-900">
            {toolbarPathText}
          </code>
          {copiedPath && (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600">
              <Check className="h-2.5 w-2.5" />
              {isEn ? "Copied" : "已复制"}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {canNavigateMedia && (
            <div className="mr-0.5 flex items-center gap-0.5 rounded-md border border-slate-200/80 bg-white/80 px-1 py-0.5">
              <button
                type="button"
                disabled={!prevMedia}
                onClick={() => handleStepMedia(prevMedia)}
                title={
                  prevMedia
                    ? isEn
                      ? `Previous: ${prevMedia.label}`
                      : `上一个：${prevMedia.label}`
                    : isEn
                      ? "First item"
                      : "已是第一个"
                }
                aria-label={isEn ? "Previous media" : "上一个素材"}
                className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="select-none px-1 font-mono text-[10.5px] font-medium tabular-nums text-slate-500">
                {mediaWindow.currentIndex + 1}/{mediaWindow.items.length}
              </span>
              <button
                type="button"
                disabled={!nextMedia}
                onClick={() => handleStepMedia(nextMedia)}
                title={
                  nextMedia
                    ? isEn
                      ? `Next: ${nextMedia.label}`
                      : `下一个：${nextMedia.label}`
                    : isEn
                      ? "Last item"
                      : "已是最后一个"
                }
                aria-label={isEn ? "Next media" : "下一个素材"}
                className="flex h-5 w-5 cursor-pointer items-center justify-center rounded text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {isRemoteHttpImageTarget ? (
            <a
              href={displayPath}
              target="_blank"
              rel="noopener noreferrer"
              title={isEn ? "Open image in browser" : "在浏览器中打开原图"}
              aria-label={isEn ? "Open image in browser" : "在浏览器中打开原图"}
              className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          ) : !isDataImageTarget ? (
            <button
              type="button"
              disabled={openingFolder}
              onClick={() => void handleOpenFolder()}
              title={isEn ? "Show in Finder" : "打开所在文件夹"}
              aria-label={isEn ? "Show in Finder" : "打开所在文件夹"}
              className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900 disabled:cursor-wait disabled:opacity-60"
            >
              {openingFolder ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5" />
              )}
            </button>
          ) : null}
        </div>
      </div>
      {revealError && !failed && (
        <div className="shrink-0 border-b border-rose-100 bg-rose-50/80 px-3 py-1.5 text-[11px] text-rose-600">
          {revealError}
        </div>
      )}

      {/* Main Read-Only Preview Surface */}
      <div className="group/media relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          className={`min-h-0 flex-1 bg-[#fafbfc] ${
            !loading &&
            !failed &&
            artifact &&
            ["image", "svg", "pdf", "spreadsheet", "html"].includes(artifact.previewKind)
              ? "flex flex-col overflow-hidden"
              : "overflow-y-auto overflow-x-hidden"
          }`}
        >
        {loading ? (
          <div className="flex h-full items-center justify-center text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : failed || !artifact ? (
          <CannotOpenState
            isEn={isEn}
            reason={failReason}
            isDirectory={artifact?.isDirectory}
            isPackage={artifact?.isPackage}
            ext={artifact?.ext}
            openingFolder={openingFolder}
            revealError={revealError}
            onOpenFolder={() => void handleOpenFolder()}
          />
        ) : artifact.previewKind === "image" || artifact.previewKind === "svg" ? (
          <ImageReadOnlyPreview
            key={artifact.path}
            src={artifact.rawUrl}
            name={artifact.name}
            isSvg={artifact.previewKind === "svg"}
            isEn={isEn}
            onFailed={handleRenderFailure}
          />
        ) : artifact.previewKind === "video" ? (
          <VideoPreviewPlayer
            src={artifact.rawUrl}
            title={artifact.name}
            isEn={isEn}
            onFailed={handleRenderFailure}
          />
        ) : artifact.previewKind === "audio" ? (
          <div className="flex min-h-[calc(100%+1px)] flex-col items-center justify-center gap-4 p-6">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white text-cyan-600 shadow-xs ring-1 ring-slate-200/80">
              <Music className="h-6 w-6" />
            </div>
            <div className="max-w-xs truncate text-xs font-medium text-slate-700">
              {artifact.name}
            </div>
            <audio
              key={artifact.path}
              src={artifact.rawUrl}
              controls
              preload="metadata"
              onError={handleRenderFailure}
              className="w-full max-w-sm"
            />
          </div>
        ) : artifact.previewKind === "pdf" ? (
          <PdfReadOnlyPreview
            key={artifact.path}
            rawUrl={artifact.rawUrl}
            name={artifact.name}
            isEn={isEn}
            expanded={expanded}
            onFailed={handleRenderFailure}
          />
        ) : artifact.previewKind === "html" ? (
          <iframe
            key={artifact.path}
            title={artifact.name}
            src={artifact.rawUrl}
            sandbox="allow-scripts allow-forms"
            className="h-full w-full border-0 bg-white"
          />
        ) : artifact.previewKind === "docx" ? (
          <DocxReadOnlyPreview
            rawUrl={artifact.rawUrl}
            expanded={expanded}
            onFailed={handleRenderFailure}
          />
        ) : artifact.previewKind === "spreadsheet" ? (
          <SpreadsheetReadOnlyPreview rawUrl={artifact.rawUrl} onFailed={handleRenderFailure} />
        ) : artifact.previewKind === "markdown" ? (
          <div
            className={`mx-auto min-h-[calc(100%+1px)] w-full bg-white px-5 py-5 text-[14px] leading-relaxed text-slate-800 ${
              expanded ? "max-w-4xl" : "max-w-3xl"
            }`}
          >
            <MarkdownRenderer
              text={artifact.textContent || ""}
              softWrap
              allowHtml
              baseDir={artifact.dirPath}
              onOpenArtifact={onOpenArtifact}
            />
          </div>
        ) : artifact.previewKind === "text" ? (
          <div className="min-h-[calc(100%+1px)] p-4">
            <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <pre className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] font-mono text-[12.5px] leading-[1.7] text-slate-700">
                {artifact.textContent || ""}
              </pre>
            </div>
          </div>
        ) : artifact.textContent !== undefined ? (
          <div className="min-h-[calc(100%+1px)] p-3.5">
            <MarkdownRenderer
              text={`\`\`\`${extToFenceLang(artifact.ext)}\n${artifact.textContent}\n\`\`\``}
              softWrap
            />
          </div>
        ) : (
          <CannotOpenState
            isEn={isEn}
            reason={failReason}
            isDirectory={artifact?.isDirectory}
            isPackage={artifact?.isPackage}
            ext={artifact?.ext}
            openingFolder={openingFolder}
            revealError={revealError}
            onOpenFolder={() => void handleOpenFolder()}
          />
        )}
        </div>

        {/* Floating Side Prev / Next Media Arrows */}
        {canNavigateMedia && prevMedia && (
          <button
            type="button"
            onClick={() => handleStepMedia(prevMedia)}
            title={isEn ? `Previous: ${prevMedia.label}` : `上一个：${prevMedia.label}`}
            aria-label={isEn ? "Previous media" : "上一个素材"}
            className="absolute left-3 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-slate-200/80 bg-white/85 text-slate-700 opacity-50 shadow-sm backdrop-blur-sm transition hover:bg-white hover:text-slate-950 hover:opacity-100 active:scale-95 group-hover/media:opacity-90"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        )}
        {canNavigateMedia && nextMedia && (
          <button
            type="button"
            onClick={() => handleStepMedia(nextMedia)}
            title={isEn ? `Next: ${nextMedia.label}` : `下一个：${nextMedia.label}`}
            aria-label={isEn ? "Next media" : "下一个素材"}
            className="absolute right-3 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-slate-200/80 bg-white/85 text-slate-700 opacity-50 shadow-sm backdrop-blur-sm transition hover:bg-white hover:text-slate-950 hover:opacity-100 active:scale-95 group-hover/media:opacity-90"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
      </div>
    </div>
  );
}
