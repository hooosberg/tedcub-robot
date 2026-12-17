import { shellBridge } from "../shell-bridge";
import {
  getNotificationSound,
  type NotificationSoundId,
  type SoundPreferences,
  type SoundSlotId,
} from "./sound-catalog";

let sharedAudioCtx: AudioContext | null = null;
const decodedBufferCache = new Map<string, Promise<AudioBuffer | null>>();
let activePreviewSource: AudioBufferSourceNode | null = null;
let activePreviewHtmlAudio: HTMLAudioElement | null = null;
let activeClockCheckTimer: number | null = null;
let suspendCtxTimer: number | null = null;
let activeWebAudioPlays = 0;
let unlockListenersAttached = false;
const lastPlayedAtBySlot: Record<SoundSlotId, number> = {
  chatDone: 0,
  scheduleTrigger: 0,
};

function clearSuspendTimer(): void {
  if (suspendCtxTimer !== null) {
    window.clearTimeout(suspendCtxTimer);
    suspendCtxTimer = null;
  }
}

function suspendAudioContextNow(): void {
  clearSuspendTimer();
  const ctx = sharedAudioCtx;
  if (!ctx || activeWebAudioPlays > 0) return;
  if ((ctx.state as string) === "running") {
    void ctx.suspend().catch(() => {});
  }
}

function scheduleSuspendAudioContext(delayMs = 2_000): void {
  clearSuspendTimer();
  if (typeof window === "undefined") return;
  suspendCtxTimer = window.setTimeout(() => {
    suspendCtxTimer = null;
    suspendAudioContextNow();
  }, delayMs);
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
}

function resetAudioContext(): void {
  clearSuspendTimer();
  activeWebAudioPlays = 0;
  const prev = sharedAudioCtx;
  sharedAudioCtx = null;
  decodedBufferCache.clear();
  if (prev && (prev.state as string) !== "closed") {
    try {
      void prev.close().catch(() => {});
    } catch {
      // ignore close errors
    }
  }
}

function getOrCreateAudioContext(): AudioContext | null {
  if (sharedAudioCtx) {
    if ((sharedAudioCtx.state as string) === "closed") {
      resetAudioContext();
    } else {
      return sharedAudioCtx;
    }
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  try {
    const ctx = new Ctor();
    ctx.addEventListener?.("statechange", () => {
      if ((ctx.state as string) === "closed" && sharedAudioCtx === ctx) {
        resetAudioContext();
      }
    });
    sharedAudioCtx = ctx;
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function needsResume(state: string): boolean {
  // WebKit on macOS uses non-standard "interrupted" alongside "suspended"
  return state === "suspended" || state === "interrupted";
}

async function resumeWithTimeout(ctx: AudioContext, timeoutMs = 600): Promise<boolean> {
  if ((ctx.state as string) === "running") return true;
  if ((ctx.state as string) === "closed") return false;
  try {
    await Promise.race([
      ctx.resume(),
      new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs)),
    ]);
  } catch {
    return false;
  }
  return (ctx.state as string) === "running";
}

async function ensureRunningAudioContext(): Promise<AudioContext | null> {
  clearSuspendTimer();
  let ctx = getOrCreateAudioContext();
  if (!ctx) return null;
  if (needsResume(ctx.state as string)) {
    const resumed = await resumeWithTimeout(ctx);
    if (!resumed || (ctx.state as string) !== "running") {
      resetAudioContext();
      ctx = getOrCreateAudioContext();
      if (!ctx) return null;
      if (needsResume(ctx.state as string)) {
        await resumeWithTimeout(ctx);
      }
    }
  }
  return (ctx.state as string) === "running" ? ctx : null;
}

export function initSoundEngineUnlock(): void {
  if (typeof window === "undefined" || unlockListenersAttached) return;
  unlockListenersAttached = true;

  const onVisibilityOrHide = () => {
    if (document.hidden) {
      suspendAudioContextNow();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityOrHide);
  window.addEventListener("pagehide", suspendAudioContextNow);

  // Inside native macOS shell (NSSound), avoid creating WebAudio AudioContext on clicks/keys
  // so WebKit.GPU never holds an idle `coreaudiod` power assertion.
  if (window.TedcubNativeShell?.playNotificationSound) {
    return;
  }

  const cleanupUnlock = () => {
    window.removeEventListener("pointerdown", unlock, true);
    window.removeEventListener("keydown", unlock, true);
  };
  const unlock = () => {
    if (window.TedcubNativeShell?.playNotificationSound) {
      cleanupUnlock();
      return;
    }
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (needsResume(ctx.state as string)) {
      void ctx
        .resume()
        .then(() => {
          if ((ctx.state as string) === "running") {
            cleanupUnlock();
            scheduleSuspendAudioContext(800);
          }
        })
        .catch(() => {});
    } else if ((ctx.state as string) === "running") {
      cleanupUnlock();
      scheduleSuspendAudioContext(800);
    }
  };
  window.addEventListener("pointerdown", unlock, { passive: true, capture: true });
  window.addEventListener("keydown", unlock, { passive: true, capture: true });
}

function stopActivePreview(): void {
  if (activeClockCheckTimer !== null) {
    window.clearTimeout(activeClockCheckTimer);
    activeClockCheckTimer = null;
  }
  if (activePreviewSource) {
    try {
      activePreviewSource.stop();
      activePreviewSource.disconnect();
    } catch {
      // ignore already stopped source
    }
    activePreviewSource = null;
  }
  if (activePreviewHtmlAudio) {
    try {
      activePreviewHtmlAudio.pause();
      activePreviewHtmlAudio.currentTime = 0;
    } catch {
      // ignore
    }
    activePreviewHtmlAudio = null;
  }
}

async function loadDecodedBuffer(url: string, ctx: AudioContext): Promise<AudioBuffer | null> {
  const cached = decodedBufferCache.get(url);
  if (cached) return cached;

  const task = (async () => {
    try {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const contentType = (resp.headers.get("content-type") || "").toLowerCase();
      if (contentType.includes("text/html")) {
        return null;
      }
      const arr = await resp.arrayBuffer();
      return await ctx.decodeAudioData(arr);
    } catch {
      return null;
    }
  })();

  decodedBufferCache.set(url, task);
  const resolved = await task;
  if (!resolved) {
    decodedBufferCache.delete(url);
  }
  return resolved;
}

async function playViaHtmlAudio(
  url: string,
  volume: number,
  isPreview: boolean,
): Promise<boolean> {
  if (typeof Audio === "undefined") return false;
  try {
    const audio = new Audio(url);
    audio.volume = Math.min(1, Math.max(0, volume));
    audio.preload = "auto";
    if (isPreview) {
      activePreviewHtmlAudio = audio;
      audio.addEventListener(
        "ended",
        () => {
          if (activePreviewHtmlAudio === audio) {
            activePreviewHtmlAudio = null;
          }
        },
        { once: true },
      );
    }
    await audio.play();
    return true;
  } catch {
    return false;
  }
}

export async function playSoundById(
  soundId: NotificationSoundId,
  volume: number,
  options?: { isPreview?: boolean },
): Promise<void> {
  const clampedVol = Math.min(1, Math.max(0, volume));
  if (clampedVol <= 0.005) return;

  const descriptor = getNotificationSound(soundId);
  const isPreview = Boolean(options?.isPreview);
  if (isPreview) {
    stopActivePreview();
  }

  // Layer 4 native shell playback (macOS NSSound): immune to WKWebView AudioContext suspension/interruption
  if (typeof window !== "undefined" && window.TedcubNativeShell?.playNotificationSound) {
    const playedNatively = await shellBridge.playNotificationSound?.({
      soundId,
      url: descriptor.audioUrl,
      volume: clampedVol,
      isPreview,
    });
    if (playedNatively) {
      return;
    }
  }

  const ctx = await ensureRunningAudioContext();
  if (!ctx) {
    await playViaHtmlAudio(descriptor.audioUrl, clampedVol, isPreview);
    return;
  }

  try {
    const buffer = await loadDecodedBuffer(descriptor.audioUrl, ctx);
    if (!buffer) {
      await playViaHtmlAudio(descriptor.audioUrl, clampedVol, isPreview);
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const gain = ctx.createGain();
    gain.gain.value = clampedVol;

    source.connect(gain);
    gain.connect(ctx.destination);

    let finished = false;
    let countedPlay = true;
    activeWebAudioPlays += 1;
    clearSuspendTimer();
    let checkTimer: number | null = null;
    const startClockTime = ctx.currentTime;

    const releasePlaySlot = () => {
      if (!countedPlay) return;
      countedPlay = false;
      activeWebAudioPlays = Math.max(0, activeWebAudioPlays - 1);
      scheduleSuspendAudioContext(2_000);
    };

    if (isPreview) {
      activePreviewSource = source;
    }

    source.onended = () => {
      finished = true;
      if (activePreviewSource === source) {
        activePreviewSource = null;
      }
      if (checkTimer !== null) {
        window.clearTimeout(checkTimer);
        if (activeClockCheckTimer === checkTimer) {
          activeClockCheckTimer = null;
        }
        checkTimer = null;
      }
      try {
        source.disconnect();
        gain.disconnect();
      } catch {
        // ignore
      }
      releasePlaySlot();
    };

    source.start(0);

    // Watchdog for wedged WebAudio output graphs (e.g. CoreAudio route change / sleep in long-lived WebViews):
    // if AudioContext clock fails to advance within 180ms, reset AudioContext and fall back to HTMLAudio.
    checkTimer = window.setTimeout(() => {
      if (activeClockCheckTimer === checkTimer) {
        activeClockCheckTimer = null;
      }
      checkTimer = null;
      if (finished) return;
      if (ctx.currentTime <= startClockTime + 0.001 || (ctx.state as string) !== "running") {
        releasePlaySlot();
        try {
          source.stop();
          source.disconnect();
          gain.disconnect();
        } catch {
          // ignore
        }
        if (activePreviewSource === source) {
          activePreviewSource = null;
        }
        resetAudioContext();
        void playViaHtmlAudio(descriptor.audioUrl, clampedVol, isPreview);
      }
    }, 180);
    if (isPreview) {
      activeClockCheckTimer = checkTimer;
    }
  } catch {
    resetAudioContext();
    await playViaHtmlAudio(descriptor.audioUrl, clampedVol, isPreview);
  }
}

export function previewNotificationSound(
  soundId: NotificationSoundId,
  volume: number,
): Promise<void> {
  return playSoundById(soundId, Math.max(0.15, volume), { isPreview: true });
}

export function playNotificationSlotSound(
  slot: SoundSlotId,
  prefs: SoundPreferences,
): void {
  if (!prefs.enabled || prefs.volume <= 0.005) return;
  if (slot === "chatDone" && !prefs.chatDoneEnabled) return;
  if (slot === "scheduleTrigger" && !prefs.scheduleTriggerEnabled) return;

  const now = Date.now();
  if (now - lastPlayedAtBySlot[slot] < 400) {
    return;
  }
  lastPlayedAtBySlot[slot] = now;

  const soundId =
    slot === "chatDone" ? prefs.chatDoneSound : prefs.scheduleTriggerSound;
  void playSoundById(soundId, prefs.volume, { isPreview: false });
}
