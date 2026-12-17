export type OsPrivacyPane =
  | "full_disk_access"
  | "files_and_folders"
  | "accessibility"
  | "screen_recording"
  | "automation";

export interface OsPermissionCheckItem {
  id: string;
  label: string;
  status: "granted" | "denied" | "unknown";
  detail: string;
  privacyPane?: OsPrivacyPane;
}

export interface OsShellInfo {
  platform: "macos" | "windows" | "linux" | "web";
  isNativeDesktop: boolean;
  framelessTitlebar?: boolean;
  appVersion: string;
  appBuild?: string;
  shellVersion?: string;
  shellBuild?: string;
  isDevMode?: boolean;
  bundleId?: string;
  appPath?: string;
  isInApplications?: boolean;
  installedInApplications?: boolean;
}

export interface FullDiskAccessGuideResult {
  openedSettings: boolean;
  revealedApp: boolean;
  appPath: string;
}

export interface InstallToApplicationsResult {
  ok: boolean;
  alreadyInstalled?: boolean;
  targetPath: string;
  relaunched: boolean;
  error?: string;
}

export type OsAppearanceMode = "system" | "light" | "dark";
export type OsResolvedAppearance = "light" | "dark";

export interface AppUpdateReleaseInfo {
  version: string;
  build: number;
  downloadUrl: string;
  publishedAt?: string;
  sizeBytes?: number;
  notes?: string;
  releasePageUrl?: string;
}

export interface AppUpdateState {
  status:
    | "idle"
    | "checking"
    | "up_to_date"
    | "available"
    | "downloading"
    | "verifying"
    | "installing"
    | "error";
  currentVersion: string;
  currentBuild: number;
  progress: number;
  message?: string;
  checkedAt?: number;
  manifestUrl?: string;
  release?: AppUpdateReleaseInfo;
}

export interface NativePickedLocalPathItem {
  path: string;
  name: string;
  kind: "image" | "file" | "folder";
  size: number;
  mimeType: string;
}

export interface NativeSoundPlayPayload {
  soundId: string;
  url: string;
  volume: number;
  isPreview?: boolean;
}

export interface DesktopShellBridge {
  getShellInfo(): Promise<OsShellInfo>;
  pickDirectory(prompt?: string): Promise<string | null>;
  pickLocalPaths?(prompt?: string): Promise<NativePickedLocalPathItem[]>;
  checkOsPermissions(): Promise<OsPermissionCheckItem[]>;
  requestFolderPermissions(): Promise<OsPermissionCheckItem[]>;
  openPermissionAssistant(pane?: OsPrivacyPane): Promise<FullDiskAccessGuideResult>;
  guideFullDiskAccess(): Promise<FullDiskAccessGuideResult>;
  installToApplications(relaunch?: boolean): Promise<InstallToApplicationsResult>;
  openSystemPrivacy(pane: OsPrivacyPane): Promise<boolean>;
  revealInFileManager(targetPath: string): Promise<boolean>;
  revealAppBundle(): Promise<boolean>;
  startWindowDrag?(): Promise<boolean>;
  toggleWindowZoom?(): Promise<boolean>;
  getSystemAppearance?(): Promise<OsResolvedAppearance>;
  setAppearance?(mode: OsAppearanceMode): Promise<OsResolvedAppearance>;
  getUpdateState?(): Promise<AppUpdateState | null>;
  checkForUpdates?(): Promise<AppUpdateState | null>;
  installUpdate?(): Promise<AppUpdateState | null>;
  reloadApp?(): Promise<boolean>;
  playNotificationSound?(payload: NativeSoundPlayPayload): Promise<boolean>;
}

declare global {
  interface Window {
    TedcubNativeShell?: Partial<DesktopShellBridge>;
  }
}

function detectBrowserPlatform(): OsShellInfo["platform"] {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent.toLowerCase() : "";
  if (ua.includes("mac")) return "macos";
  if (ua.includes("win")) return "windows";
  if (ua.includes("linux")) return "linux";
  return "web";
}

export const shellBridge: DesktopShellBridge = {
  async getShellInfo(): Promise<OsShellInfo> {
    if (window.TedcubNativeShell?.getShellInfo) {
      try {
        return await window.TedcubNativeShell.getShellInfo();
      } catch {
        // Fall through
      }
    }
    return {
      platform: detectBrowserPlatform(),
      isNativeDesktop: false,
      appVersion: "web",
    };
  },

  async pickDirectory(prompt?: string): Promise<string | null> {
    if (window.TedcubNativeShell?.pickDirectory) {
      return await window.TedcubNativeShell.pickDirectory(prompt);
    }
    return null;
  },

  async pickLocalPaths(prompt?: string): Promise<NativePickedLocalPathItem[]> {
    if (window.TedcubNativeShell?.pickLocalPaths) {
      try {
        const res = await window.TedcubNativeShell.pickLocalPaths(prompt);
        return Array.isArray(res) ? res : [];
      } catch {
        return [];
      }
    }
    return [];
  },

  async checkOsPermissions(): Promise<OsPermissionCheckItem[]> {
    if (window.TedcubNativeShell?.checkOsPermissions) {
      try {
        return await window.TedcubNativeShell.checkOsPermissions();
      } catch {
        // Fall through
      }
    }
    return [];
  },

  async requestFolderPermissions(): Promise<OsPermissionCheckItem[]> {
    if (window.TedcubNativeShell?.requestFolderPermissions) {
      try {
        return await window.TedcubNativeShell.requestFolderPermissions();
      } catch {
        // Fall through
      }
    }
    return await this.checkOsPermissions();
  },

  async openPermissionAssistant(pane: OsPrivacyPane = "full_disk_access"): Promise<FullDiskAccessGuideResult> {
    if (window.TedcubNativeShell?.openPermissionAssistant) {
      try {
        return await window.TedcubNativeShell.openPermissionAssistant(pane);
      } catch {
        // Fall through
      }
    }
    return await this.guideFullDiskAccess();
  },

  async guideFullDiskAccess(): Promise<FullDiskAccessGuideResult> {
    if (window.TedcubNativeShell?.guideFullDiskAccess) {
      try {
        return await window.TedcubNativeShell.guideFullDiskAccess();
      } catch {
        // Fall through
      }
    }
    const opened = await this.openSystemPrivacy("full_disk_access");
    return { openedSettings: opened, revealedApp: false, appPath: "" };
  },

  async installToApplications(relaunch = false): Promise<InstallToApplicationsResult> {
    if (window.TedcubNativeShell?.installToApplications) {
      try {
        return await window.TedcubNativeShell.installToApplications(relaunch);
      } catch (err) {
        return {
          ok: false,
          targetPath: "/Applications/Tedcub.app",
          relaunched: false,
          error: (err as Error).message,
        };
      }
    }
    return {
      ok: false,
      targetPath: "/Applications/Tedcub.app",
      relaunched: false,
      error: "仅在 macOS 原生桌面窗口中支持一键安装到应用程序",
    };
  },

  async openSystemPrivacy(pane: OsPrivacyPane): Promise<boolean> {
    if (window.TedcubNativeShell?.openSystemPrivacy) {
      return await window.TedcubNativeShell.openSystemPrivacy(pane);
    }
    return false;
  },

  async revealInFileManager(targetPath: string): Promise<boolean> {
    if (window.TedcubNativeShell?.revealInFileManager) {
      return await window.TedcubNativeShell.revealInFileManager(targetPath);
    }
    return false;
  },

  async revealAppBundle(): Promise<boolean> {
    if (window.TedcubNativeShell?.revealAppBundle) {
      return await window.TedcubNativeShell.revealAppBundle();
    }
    return false;
  },

  async startWindowDrag(): Promise<boolean> {
    if (window.TedcubNativeShell?.startWindowDrag) {
      return await window.TedcubNativeShell.startWindowDrag();
    }
    return false;
  },

  async toggleWindowZoom(): Promise<boolean> {
    if (window.TedcubNativeShell?.toggleWindowZoom) {
      return await window.TedcubNativeShell.toggleWindowZoom();
    }
    return false;
  },

  async getSystemAppearance(): Promise<OsResolvedAppearance> {
    if (window.TedcubNativeShell?.getSystemAppearance) {
      try {
        const res = await window.TedcubNativeShell.getSystemAppearance();
        if (res === "dark" || res === "light") return res;
      } catch {
        // Fall through
      }
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return "light";
  },

  async setAppearance(mode: OsAppearanceMode): Promise<OsResolvedAppearance> {
    if (window.TedcubNativeShell?.setAppearance) {
      try {
        const res = await window.TedcubNativeShell.setAppearance(mode);
        if (res === "dark" || res === "light") return res;
      } catch {
        // Fall through
      }
    }
    if (mode === "light" || mode === "dark") return mode;
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return "light";
  },

  async getUpdateState(): Promise<AppUpdateState | null> {
    if (window.TedcubNativeShell?.getUpdateState) {
      try {
        return (await window.TedcubNativeShell.getUpdateState()) ?? null;
      } catch {
        return null;
      }
    }
    return null;
  },

  async checkForUpdates(): Promise<AppUpdateState | null> {
    if (window.TedcubNativeShell?.checkForUpdates) {
      try {
        return (await window.TedcubNativeShell.checkForUpdates()) ?? null;
      } catch {
        return null;
      }
    }
    return null;
  },

  async installUpdate(): Promise<AppUpdateState | null> {
    if (window.TedcubNativeShell?.installUpdate) {
      try {
        return (await window.TedcubNativeShell.installUpdate()) ?? null;
      } catch {
        return null;
      }
    }
    return null;
  },

  async reloadApp(): Promise<boolean> {
    if (window.TedcubNativeShell?.reloadApp) {
      try {
        return Boolean(await window.TedcubNativeShell.reloadApp());
      } catch {
        // Fall through
      }
    }
    if (typeof window !== "undefined") {
      window.location.reload();
      return true;
    }
    return false;
  },

  async playNotificationSound(payload: NativeSoundPlayPayload): Promise<boolean> {
    if (window.TedcubNativeShell?.playNotificationSound) {
      try {
        return Boolean(await window.TedcubNativeShell.playNotificationSound(payload));
      } catch {
        return false;
      }
    }
    return false;
  },
};

export function isMacOsFramelessShell(): boolean {
  if (typeof window === "undefined") return false;
  const shellTag = document.documentElement.dataset.tedcubShell;
  if (shellTag === "windows" || shellTag === "linux") return false;
  return (
    shellTag === "macos" ||
    Boolean(window.TedcubNativeShell?.startWindowDrag)
  );
}

export function handleFramelessTopbarMouseDown(e: React.MouseEvent<HTMLElement>): void {
  if (e.button !== 0 || !isMacOsFramelessShell()) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest("button, a, input, textarea, select, [role='button'], [data-no-drag='true']")) {
    return;
  }
  if (e.detail === 2) {
    void shellBridge.toggleWindowZoom?.();
    return;
  }
  void shellBridge.startWindowDrag?.();
}
