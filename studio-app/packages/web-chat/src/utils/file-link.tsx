import React, { useEffect, useState } from "react";
import {
  FileArchive,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  Globe,
  Music,
} from "lucide-react";
import { isLikelyLocalFilePath, normalizeArtifactPath } from "../plugins/artifact-extractor";

const INLINE_IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

export function getFileExt(rawPath: string): string {
  const trimmed = (rawPath || "").trim();
  if (trimmed.startsWith("/api/artifacts/raw")) {
    try {
      const qIndex = trimmed.indexOf("?");
      if (qIndex >= 0) {
        const params = new URLSearchParams(trimmed.slice(qIndex + 1));
        const innerPath = params.get("path");
        if (innerPath) return getFileExt(innerPath);
      }
    } catch {
      // fall through to standard path check
    }
  }
  const clean = trimmed.split(/[?#]/)[0].replace(/[\\/]+$/, "");
  const base = clean.split(/[\\/]/).pop() || "";
  const idx = base.lastIndexOf(".");
  if (idx <= 0 || idx === base.length - 1) return "";
  return base.slice(idx).toLowerCase();
}

export function isImageFilePath(pathOrUrl: string): boolean {
  const trimmed = (pathOrUrl || "").trim();
  if (!trimmed) return false;
  if (/^data:image\//i.test(trimmed)) return true;
  return INLINE_IMAGE_EXT_RE.test(getFileExt(trimmed));
}

export function resolveRelativeLocalPath(rawUrl: string, baseDir?: string): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed || !baseDir) return trimmed;
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("~/") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return trimmed;
  }
  const cleanBase = baseDir.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleanBase) return trimmed;

  const suffixMatch = /^([^?#]+)([?#].*)?$/.exec(trimmed);
  const relPart = (suffixMatch ? suffixMatch[1] : trimmed).replace(/\\/g, "/");
  const suffix = suffixMatch?.[2] || "";

  const baseSegments = cleanBase.split("/").filter(Boolean);
  const isAbsBase = cleanBase.startsWith("/");
  for (const seg of relPart.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (baseSegments.length > 1 || (baseSegments.length === 1 && !/^[a-zA-Z]:$/.test(baseSegments[0]))) {
        baseSegments.pop();
      }
    } else {
      baseSegments.push(seg);
    }
  }
  const resolved = `${isAbsBase ? "/" : ""}${baseSegments.join("/")}`;
  return `${resolved}${suffix}`;
}

export function resolveInlineImageUrl(rawSrcOrPath: string): string {
  const trimmed = (rawSrcOrPath || "").trim();
  if (!trimmed) return "";
  if (
    /^(https?:|data:image\/|blob:|\/api\/uploads\/|\/api\/artifacts\/raw)/i.test(trimmed)
  ) {
    return trimmed;
  }
  const norm = normalizeArtifactPath(trimmed);
  if (norm.startsWith("/api/uploads/") || norm.startsWith("/api/artifacts/raw")) {
    return norm;
  }
  return `/api/artifacts/raw?path=${encodeURIComponent(norm)}`;
}

export function resolveImageSrcSet(rawSrcSet: string, baseDir?: string): string {
  const trimmed = (rawSrcSet || "").trim();
  if (!trimmed) return "";
  return trimmed
    .split(",")
    .map((candidate) => {
      const part = candidate.trim();
      if (!part) return "";
      const [urlToken, ...rest] = part.split(/\s+/);
      const resolvedUrl = resolveRelativeLocalPath(urlToken, baseDir);
      const finalUrl = resolveInlineImageUrl(resolvedUrl);
      return rest.length > 0 ? `${finalUrl} ${rest.join(" ")}` : finalUrl;
    })
    .filter(Boolean)
    .join(", ");
}

export function getCleanFileName(rawPath: string, preferredLabel?: string): string {
  if (preferredLabel) {
    const trimmed = preferredLabel.trim();
    // If the label itself looks like a full/relative path or URL, strip directory segments
    if (
      trimmed &&
      !trimmed.startsWith("/") &&
      !trimmed.startsWith("~/") &&
      !trimmed.startsWith("file://") &&
      !trimmed.includes("/") &&
      !trimmed.includes("\\")
    ) {
      return trimmed;
    }
    if (trimmed) {
      const normLabel = normalizeArtifactPath(trimmed);
      const base = normLabel.split(/[?#]/)[0].replace(/[\\/]+$/, "").split(/[\\/]/).pop();
      if (base) return base;
    }
  }
  const norm = normalizeArtifactPath(rawPath);
  const clean = norm.split(/[?#]/)[0].replace(/[\\/]+$/, "");
  const base = clean.split(/[\\/]/).pop() || clean;
  // Strip timestamp prefix on internal /api/uploads/<ts>_<rand>_<filename> if present
  if (rawPath.includes("/api/uploads/")) {
    const stripped = base.replace(/^\d{10,}_[a-z0-9]{4,}_/i, "");
    if (stripped) return stripped;
  }
  return base;
}

export function FileFormatIcon({
  pathOrName,
  onDark = false,
  className = "h-3.5 w-3.5 shrink-0",
}: {
  pathOrName: string;
  onDark?: boolean;
  className?: string;
}) {
  const ext = getFileExt(pathOrName);

  if (
    /^data:image\//i.test(pathOrName.trim()) ||
    /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(ext)
  ) {
    return (
      <FileImage
        className={`${className} ${onDark ? "text-emerald-100" : "text-emerald-600"}`}
      />
    );
  }
  if (/\.(mp4|mov|webm|m4v|mkv|avi|ogv)$/i.test(ext)) {
    return (
      <Film
        className={`${className} ${onDark ? "text-fuchsia-100" : "text-fuchsia-600"}`}
      />
    );
  }
  if (/\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(ext)) {
    return (
      <Music
        className={`${className} ${onDark ? "text-cyan-100" : "text-cyan-600"}`}
      />
    );
  }
  if (/\.(xlsx?|csv|tsv)$/i.test(ext)) {
    return (
      <FileSpreadsheet
        className={`${className} ${onDark ? "text-teal-100" : "text-teal-600"}`}
      />
    );
  }
  if (/\.(html?)$/i.test(ext)) {
    return (
      <Globe
        className={`${className} ${onDark ? "text-white/90" : "text-blue-600"}`}
      />
    );
  }
  if (
    /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|swift|go|rs|java|kt|c|cpp|h|hpp|cs|php|sh|zsh|bash|json|jsonl|yaml|yml|toml|ini|conf|sql|css|scss|less|xml|plist|vue|svelte|astro|diff|patch)$/i.test(
      ext,
    )
  ) {
    return (
      <FileCode2
        className={`${className} ${onDark ? "text-violet-100" : "text-violet-600"}`}
      />
    );
  }
  if (/\.(zip|tar|gz|tgz|7z|rar|dmg|pkg)$/i.test(ext)) {
    return (
      <FileArchive
        className={`${className} ${onDark ? "text-amber-200" : "text-amber-600"}`}
      />
    );
  }
  if (!ext && pathOrName.includes("/")) {
    return (
      <Folder
        className={`${className} ${onDark ? "text-amber-200" : "text-amber-500"}`}
      />
    );
  }
  return (
    <FileText
      className={`${className} ${onDark ? "text-white/90" : "text-blue-600"}`}
    />
  );
}

/**
 * Clean hyperlink-like inline file trigger:
 * Displays ONLY `[format icon] + filename` (never exposes raw directory paths in the bubble),
 * and opens the file directly in the built-in right-side reader pane on click.
 */
export function InlineFileLink({
  targetPath,
  label,
  onDark = false,
  onOpenArtifact,
}: {
  targetPath: string;
  label?: string;
  onDark?: boolean;
  onOpenArtifact: (path: string, label?: string) => void;
}) {
  const norm = normalizeArtifactPath(targetPath);
  const displayName = getCleanFileName(norm, label);

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpenArtifact(norm, displayName);
      }}
      title={displayName}
      className={`inline-flex max-w-full cursor-pointer items-center gap-1 align-baseline font-medium underline underline-offset-[3px] transition ${
        onDark
          ? "text-white decoration-white/65 hover:text-blue-50 hover:decoration-white"
          : "inline-file-link text-blue-600 decoration-blue-300/80 hover:text-blue-800 hover:decoration-blue-500"
      }`}
    >
      <FileFormatIcon
        pathOrName={norm || displayName}
        onDark={onDark}
        className="h-3.5 w-3.5 shrink-0 self-center"
      />
      <span className="truncate">{displayName}</span>
    </button>
  );
}

/**
 * Adaptive inline image preview for chat reports & markdown tables:
 * - Renders local paths (`file://`, `/Users/...`, `~/...`, `/api/uploads/...`) directly via `/api/artifacts/raw`
 *   so users see report images immediately without clicking first.
 * - Preserves original aspect ratio (`object-contain`, `w-auto h-auto`) inside both table cells and prose blocks.
 * - Gracefully falls back to `InlineFileLink` if loading fails (e.g. file moved/deleted).
 */
export function InlineArtifactImage({
  targetPath,
  alt,
  label,
  inTable = false,
  onDark = false,
  onOpenArtifact,
}: {
  targetPath: string;
  alt?: string;
  label?: string;
  inTable?: boolean;
  onDark?: boolean;
  onOpenArtifact?: (path: string, label?: string) => void;
}) {
  const trimmed = (targetPath || "").trim();
  const isExternal =
    /^https?:\/\//i.test(trimmed) ||
    /^data:image\//i.test(trimmed) ||
    /^blob:/i.test(trimmed);
  const norm = isExternal ? trimmed : normalizeArtifactPath(trimmed);
  const resolvedSrc = resolveInlineImageUrl(trimmed);
  const fallbackName = isExternal ? "" : getCleanFileName(norm);
  const captionText = (label || alt || fallbackName || "").trim();

  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    setLoadError(false);
  }, [resolvedSrc]);

  if (!resolvedSrc) return null;

  if (loadError) {
    if (!isExternal && onOpenArtifact) {
      return (
        <InlineFileLink
          targetPath={norm}
          label={captionText || fallbackName}
          onDark={onDark}
          onOpenArtifact={onOpenArtifact}
        />
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1 text-xs ${
          onDark ? "text-white/80" : "text-slate-500"
        }`}
      >
        <FileImage className="h-3.5 w-3.5 shrink-0 opacity-75" />
        <span className="truncate">{captionText || trimmed}</span>
      </span>
    );
  }

  const isPreviewableExternalImage =
    isExternal &&
    (/^data:image\//i.test(trimmed) ||
      (/^https?:\/\//i.test(trimmed) && isImageFilePath(trimmed)));
  const canOpenDrawer = Boolean(
    onOpenArtifact && (!isExternal || isPreviewableExternalImage),
  );
  const frameClass = inTable
    ? "chat-inline-image-frame chat-inline-image-frame--table inline-flex max-w-[116px] flex-col items-start gap-1 align-top"
    : "chat-inline-image-frame my-1 inline-flex max-w-[144px] flex-col items-start gap-1 align-top";
  const imgClass = inTable
    ? "chat-inline-image-img block h-auto max-h-16 w-auto max-w-[112px] rounded-md border border-slate-200/85 bg-white/90 object-contain shadow-2xs transition duration-150 group-hover/img:border-blue-300/90 group-hover/img:opacity-90"
    : "chat-inline-image-img block h-auto max-h-20 w-auto max-w-[140px] rounded-lg border border-slate-200/85 bg-white/90 object-contain shadow-[0_1px_2px_rgba(15,23,42,0.06)] transition duration-150 group-hover/img:border-blue-300/90 group-hover/img:opacity-90 group-hover/img:shadow-xs";
  const captionLabel = /^data:image\//i.test(captionText)
    ? "Image"
    : captionText;

  const imageElement = (
    <img
      src={resolvedSrc}
      alt={captionLabel || "image"}
      loading="lazy"
      decoding="async"
      onError={() => setLoadError(true)}
      className={imgClass}
    />
  );

  return (
    <span className={frameClass}>
      {canOpenDrawer ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenArtifact!(norm, captionLabel || fallbackName || undefined);
          }}
          title={captionLabel || fallbackName || "Click to preview"}
          className="group/img block max-w-full cursor-pointer text-left outline-none"
        >
          {imageElement}
        </button>
      ) : isExternal && /^https?:\/\//i.test(resolvedSrc) ? (
        <a
          href={resolvedSrc}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={captionLabel || resolvedSrc}
          className="group/img block max-w-full"
        >
          {imageElement}
        </a>
      ) : (
        <span className="block max-w-full">{imageElement}</span>
      )}
      {captionLabel && (
        <span
          className={`chat-inline-image-caption inline-flex items-center gap-1 truncate text-[11px] leading-tight ${
            inTable ? "max-w-[112px]" : "max-w-[140px]"
          } ${onDark ? "text-white/80" : "text-slate-500"}`}
          title={captionLabel}
        >
          <FileImage className="h-3 w-3 shrink-0 opacity-75" />
          <span className="truncate">{captionLabel}</span>
        </span>
      )}
    </span>
  );
}

/**
 * Converts bare local paths (`~/...`, `/Users/...`, `/tmp/...`, `file:///...`) outside fenced
 * code blocks into clean Markdown `[filename](file:///...)` links so raw system paths never clutter chat text.
 */
export function rewriteBareLocalPathsForDisplay(rawText: string): string {
  if (!rawText) return rawText;
  if (
    !rawText.includes("/Users/") &&
    !rawText.includes("~/") &&
    !rawText.includes("/tmp/") &&
    !rawText.includes("/private/tmp/") &&
    !rawText.includes("file://") &&
    !rawText.includes("/api/uploads/")
  ) {
    return rawText;
  }

  // Split by fenced code blocks (``` ... ```) so multi-line code blocks stay untouched
  const fenceParts = rawText.split(/(```[\s\S]*?```)/g);
  return fenceParts
    .map((segment, idx) => {
      if (idx % 2 === 1) return segment; // inside ``` fenced block

      // Protect existing markdown links/images `[...](...)`, inline code `` `...` ``, and external URLs
      return segment.replace(
        /(!?\[[^\]]*\]\([^)\n]+\)|`[^`\n]+`|https?:\/\/[^\s<>()]+)|((?:file:\/\/\/|\/api\/uploads\/|~\/|\/Users\/|\/private\/tmp\/|\/tmp\/)[^\s`"'()<>，。；：、！？\]】]+)/g,
        (full, protectedToken: string | undefined, barePath: string | undefined) => {
          if (protectedToken) return protectedToken;
          if (!barePath) return full;

          // Trim trailing punctuation or markdown emphasis delimiters stuck to the path
          const trimmedMatch = /^(.+?)([.,;:!?)'"\]}>*~]+)?$/.exec(barePath);
          const candidate = trimmedMatch ? trimmedMatch[1] : barePath;
          const trailing = trimmedMatch?.[2] || "";

          const norm = normalizeArtifactPath(candidate);
          if (!isLikelyLocalFilePath(norm)) {
            return full;
          }
          const cleanName = getCleanFileName(norm);
          const encodedHref = norm.startsWith("/api/uploads/")
            ? norm
            : `file://${encodeURI(norm)}`;
          return `[${cleanName}](${encodedHref})${trailing}`;
        },
      );
    })
    .join("");
}
