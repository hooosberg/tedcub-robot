import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { translate, type AppLanguage, type I18nKey } from "./i18n";
import { shellBridge } from "./shell-bridge";
import {
  DEFAULT_SOUND_PREFERENCES,
  initSoundEngineUnlock,
  normalizeSoundPreferences,
  type SoundPreferences,
} from "./audio";

export type AppThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
export type AppLanguageMode = AppLanguage | "system";

export const DEFAULT_FONT_SCALE = 1;
export const MIN_FONT_SCALE = 0.85;
export const MAX_FONT_SCALE = 1.5;
export const FONT_SCALE_STOPS = [0.85, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5] as const;

export function normalizeFontScale(raw: unknown): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_FONT_SCALE;
  }
  const clamped = Math.min(MAX_FONT_SCALE, Math.max(MIN_FONT_SCALE, num));
  // Snap cleanly to 5% steps (0.05) so percentages stay crisp without float drift
  return Math.round(clamped * 20) / 20;
}

export function stepFontScaleValue(current: number, direction: 1 | -1): number {
  const norm = normalizeFontScale(current);
  const eps = 0.001;
  if (direction > 0) {
    const next = FONT_SCALE_STOPS.find((stop) => stop > norm + eps);
    return next ?? MAX_FONT_SCALE;
  }
  for (let i = FONT_SCALE_STOPS.length - 1; i >= 0; i -= 1) {
    if (FONT_SCALE_STOPS[i] < norm - eps) {
      return FONT_SCALE_STOPS[i];
    }
  }
  return MIN_FONT_SCALE;
}

export function formatFontScalePercent(scale: number): number {
  return Math.round(normalizeFontScale(scale) * 100);
}

export function formatChatBodyFontPx(scale: number): string {
  const px = 14 * normalizeFontScale(scale);
  return Number.isInteger(px) ? String(px) : px.toFixed(1);
}

const PREFERENCES_STORAGE_KEY = "tedcub_app_preferences_v2";
const LEGACY_PREFERENCES_STORAGE_KEY = "tedcub_app_preferences_v1";

interface PersistedPreferences {
  theme: AppThemeMode;
  language: AppLanguageMode;
  sound: SoundPreferences;
  fontScale: number;
}

function isNativeMacShell(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.dataset.tedcubShell === "macos"
  );
}

function getSystemTheme(): ResolvedTheme {
  if (typeof document !== "undefined") {
    const nativeAppearance = document.documentElement.dataset.tedcubSystemAppearance;
    if (nativeAppearance === "dark" || nativeAppearance === "light") {
      return nativeAppearance;
    }
  }
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveSystemLanguage(candidates?: readonly string[]): AppLanguage {
  const list =
    candidates && candidates.length > 0
      ? candidates
      : typeof navigator !== "undefined"
        ? navigator.languages && navigator.languages.length > 0
          ? navigator.languages
          : navigator.language
            ? [navigator.language]
            : []
        : [];
  for (const raw of list) {
    const tag = String(raw || "").trim().toLowerCase();
    if (!tag) continue;
    if (tag === "zh" || tag.startsWith("zh-") || tag.startsWith("zh_")) {
      return "zh-CN";
    }
    if (tag === "en" || tag.startsWith("en-") || tag.startsWith("en_")) {
      return "en";
    }
  }
  return "en";
}

export function normalizeLanguageMode(raw: unknown): AppLanguageMode {
  if (raw === "zh-CN" || raw === "en" || raw === "system") {
    return raw;
  }
  return "system";
}

function resolveEffectiveLanguage(mode: AppLanguageMode, systemLanguage: AppLanguage): AppLanguage {
  return mode === "system" ? systemLanguage : mode;
}

export function loadAppPreferences(): PersistedPreferences {
  try {
    const raw = window.localStorage.getItem(PREFERENCES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedPreferences>;
      const theme: AppThemeMode =
        parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system"
          ? parsed.theme
          : "system";
      const language = normalizeLanguageMode(parsed.language);
      const sound = normalizeSoundPreferences(parsed.sound);
      const fontScale = normalizeFontScale(parsed.fontScale);
      return { theme, language, sound, fontScale };
    }

    // One-time migration from v1 (where default theme was hardcoded to "light"):
    // preserve language preference and unify appearance to follow OS system channel ("system").
    const legacyRaw = window.localStorage.getItem(LEGACY_PREFERENCES_STORAGE_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw) as Partial<PersistedPreferences>;
      const language = normalizeLanguageMode(parsed.language);
      const migrated: PersistedPreferences = {
        theme: "system",
        language,
        sound: DEFAULT_SOUND_PREFERENCES,
        fontScale: DEFAULT_FONT_SCALE,
      };
      saveAppPreferences(migrated);
      return migrated;
    }
  } catch {
    // ignore storage errors
  }
  return {
    theme: "system",
    language: "system",
    sound: DEFAULT_SOUND_PREFERENCES,
    fontScale: DEFAULT_FONT_SCALE,
  };
}

function saveAppPreferences(prefs: PersistedPreferences): void {
  try {
    window.localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function applyThemeToDocument(resolved: ResolvedTheme, language: AppLanguage): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
  root.lang = language;
}

export function applyFontScaleToDocument(fontScale: number): void {
  if (typeof document === "undefined") return;
  const normalized = normalizeFontScale(fontScale);
  const root = document.documentElement;
  root.style.setProperty("--tc-font-scale", String(normalized));
  root.dataset.fontScale = String(Math.round(normalized * 100));
}

export function bootstrapAppPreferences(): void {
  const prefs = loadAppPreferences();
  const resolved = prefs.theme === "system" ? getSystemTheme() : prefs.theme;
  const resolvedLang = resolveEffectiveLanguage(prefs.language, resolveSystemLanguage());
  applyThemeToDocument(resolved, resolvedLang);
  applyFontScaleToDocument(prefs.fontScale);
  void shellBridge.setAppearance?.(prefs.theme);
}

interface AppPreferencesContextValue {
  theme: AppThemeMode;
  resolvedTheme: ResolvedTheme;
  languageMode: AppLanguageMode;
  language: AppLanguage;
  sound: SoundPreferences;
  fontScale: number;
  setTheme: (theme: AppThemeMode) => void;
  setLanguage: (lang: AppLanguageMode) => void;
  updateSound: (patch: Partial<SoundPreferences>) => void;
  setFontScale: (scale: number) => void;
  stepFontScale: (direction: 1 | -1) => number;
  resetFontScale: () => void;
  t: (key: I18nKey) => string;
}

const AppPreferencesContext = createContext<AppPreferencesContextValue | null>(null);

export function AppPreferencesProvider({ children }: { children: React.ReactNode }) {
  const [prefs, setPrefs] = useState<PersistedPreferences>(() => loadAppPreferences());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());
  const [systemLanguage, setSystemLanguage] = useState<AppLanguage>(() => resolveSystemLanguage());
  const fontScaleRef = useRef<number>(prefs.fontScale);
  fontScaleRef.current = prefs.fontScale;

  useEffect(() => {
    initSoundEngineUnlock();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;

    const handleNativeAppearance = (ev: Event) => {
      const detail = (ev as CustomEvent<{ appearance?: string }>).detail;
      if (detail?.appearance === "dark" || detail?.appearance === "light") {
        setSystemTheme(detail.appearance);
      }
    };
    window.addEventListener("tedcub:system-appearance", handleNativeAppearance);

    let nativeOccluded = document.documentElement.dataset.tedcubOccluded === "true";
    const syncOcclusionDataset = () => {
      const occluded = nativeOccluded || document.hidden;
      document.documentElement.dataset.tedcubOccluded = occluded ? "true" : "false";
    };
    const handleNativeOcclusion = (ev: Event) => {
      const detail = (ev as CustomEvent<{ occluded?: boolean }>).detail;
      if (typeof detail?.occluded === "boolean") {
        nativeOccluded = detail.occluded;
        syncOcclusionDataset();
      }
    };
    const handleVisibilityChange = () => {
      syncOcclusionDataset();
      setSystemLanguage(resolveSystemLanguage());
    };
    const handleLanguageChange = () => {
      setSystemLanguage(resolveSystemLanguage());
    };
    syncOcclusionDataset();
    window.addEventListener("tedcub:window-occlusion", handleNativeOcclusion);
    window.addEventListener("languagechange", handleLanguageChange);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    if (isNativeMacShell()) {
      void shellBridge.getSystemAppearance?.().then((appearance) => {
        if (!cancelled && (appearance === "dark" || appearance === "light")) {
          document.documentElement.dataset.tedcubSystemAppearance = appearance;
          setSystemTheme(appearance);
        }
      });
      return () => {
        cancelled = true;
        window.removeEventListener("tedcub:system-appearance", handleNativeAppearance);
        window.removeEventListener("tedcub:window-occlusion", handleNativeOcclusion);
        window.removeEventListener("languagechange", handleLanguageChange);
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      };
    }

    if (typeof window.matchMedia !== "function") {
      return () => {
        cancelled = true;
        window.removeEventListener("tedcub:system-appearance", handleNativeAppearance);
        window.removeEventListener("tedcub:window-occlusion", handleNativeOcclusion);
        window.removeEventListener("languagechange", handleLanguageChange);
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      };
    }

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => {
      setSystemTheme(e.matches ? "dark" : "light");
    };
    setSystemTheme(mq.matches ? "dark" : "light");
    mq.addEventListener("change", onChange);
    return () => {
      cancelled = true;
      window.removeEventListener("tedcub:system-appearance", handleNativeAppearance);
      window.removeEventListener("tedcub:window-occlusion", handleNativeOcclusion);
      window.removeEventListener("languagechange", handleLanguageChange);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      mq.removeEventListener("change", onChange);
    };
  }, []);

  const resolvedTheme: ResolvedTheme = prefs.theme === "system" ? systemTheme : prefs.theme;
  const resolvedLanguage: AppLanguage = resolveEffectiveLanguage(prefs.language, systemLanguage);

  useEffect(() => {
    applyThemeToDocument(resolvedTheme, resolvedLanguage);
  }, [resolvedTheme, resolvedLanguage]);

  useEffect(() => {
    applyFontScaleToDocument(prefs.fontScale);
  }, [prefs.fontScale]);

  useEffect(() => {
    void shellBridge.setAppearance?.(prefs.theme);
  }, [prefs.theme]);

  const setTheme = useCallback((theme: AppThemeMode) => {
    setPrefs((prev) => {
      const next = { ...prev, theme };
      saveAppPreferences(next);
      return next;
    });
  }, []);

  const setLanguage = useCallback((language: AppLanguageMode) => {
    setPrefs((prev) => {
      const next = { ...prev, language };
      saveAppPreferences(next);
      return next;
    });
  }, []);

  const updateSound = useCallback((patch: Partial<SoundPreferences>) => {
    setPrefs((prev) => {
      const next = {
        ...prev,
        sound: normalizeSoundPreferences({ ...prev.sound, ...patch }),
      };
      saveAppPreferences(next);
      return next;
    });
  }, []);

  const setFontScale = useCallback((scale: number) => {
    const normalized = normalizeFontScale(scale);
    fontScaleRef.current = normalized;
    applyFontScaleToDocument(normalized);
    setPrefs((prev) => {
      if (Math.abs(prev.fontScale - normalized) < 0.001) return prev;
      const next = { ...prev, fontScale: normalized };
      saveAppPreferences(next);
      return next;
    });
  }, []);

  const stepFontScale = useCallback((direction: 1 | -1): number => {
    const nextScale = stepFontScaleValue(fontScaleRef.current, direction);
    fontScaleRef.current = nextScale;
    applyFontScaleToDocument(nextScale);
    setPrefs((prev) => {
      if (Math.abs(prev.fontScale - nextScale) < 0.001) return prev;
      const next = { ...prev, fontScale: nextScale };
      saveAppPreferences(next);
      return next;
    });
    return nextScale;
  }, []);

  const resetFontScale = useCallback(() => {
    fontScaleRef.current = DEFAULT_FONT_SCALE;
    applyFontScaleToDocument(DEFAULT_FONT_SCALE);
    setPrefs((prev) => {
      if (Math.abs(prev.fontScale - DEFAULT_FONT_SCALE) < 0.001) return prev;
      const next = { ...prev, fontScale: DEFAULT_FONT_SCALE };
      saveAppPreferences(next);
      return next;
    });
  }, []);

  const t = useCallback((key: I18nKey) => translate(resolvedLanguage, key), [resolvedLanguage]);

  const value = useMemo<AppPreferencesContextValue>(
    () => ({
      theme: prefs.theme,
      resolvedTheme,
      languageMode: prefs.language,
      language: resolvedLanguage,
      sound: prefs.sound,
      fontScale: prefs.fontScale,
      setTheme,
      setLanguage,
      updateSound,
      setFontScale,
      stepFontScale,
      resetFontScale,
      t,
    }),
    [
      prefs.theme,
      prefs.language,
      resolvedLanguage,
      prefs.sound,
      prefs.fontScale,
      resolvedTheme,
      setTheme,
      setLanguage,
      updateSound,
      setFontScale,
      stepFontScale,
      resetFontScale,
      t,
    ],
  );

  return (
    <AppPreferencesContext.Provider value={value}>{children}</AppPreferencesContext.Provider>
  );
}

export function useAppPreferences(): AppPreferencesContextValue {
  const ctx = useContext(AppPreferencesContext);
  if (!ctx) {
    const fallbackLang = resolveSystemLanguage();
    return {
      theme: "system",
      resolvedTheme: getSystemTheme(),
      languageMode: "system",
      language: fallbackLang,
      sound: DEFAULT_SOUND_PREFERENCES,
      fontScale: DEFAULT_FONT_SCALE,
      setTheme: () => {},
      setLanguage: () => {},
      updateSound: () => {},
      setFontScale: () => {},
      stepFontScale: () => DEFAULT_FONT_SCALE,
      resetFontScale: () => {},
      t: (key) => translate(fallbackLang, key),
    };
  }
  return ctx;
}
