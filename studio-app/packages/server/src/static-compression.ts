import zlib from "node:zlib";

export type SupportedCompressionEncoding = "br" | "gzip";

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".svg",
  ".txt",
  ".xml",
  ".webmanifest",
  ".map",
]);

const MIN_COMPRESS_BYTES = 1024;
const MAX_CACHE_ENTRIES = 64;

export function isCompressibleStaticExt(ext: string): boolean {
  return COMPRESSIBLE_EXTENSIONS.has(ext.toLowerCase());
}

/**
 * Picks the best supported compression encoding from an HTTP Accept-Encoding header.
 * Respects `q=0` explicit opt-outs (e.g. `br;q=0, gzip;q=1`).
 */
export function selectStaticEncoding(
  acceptEncodingHeader: string | undefined | null,
): SupportedCompressionEncoding | null {
  if (!acceptEncodingHeader) return null;
  let brAllowed = false;
  let gzipAllowed = false;
  for (const rawPart of acceptEncodingHeader.toLowerCase().split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const [tokenRaw, ...params] = part.split(";").map((s) => s.trim());
    let q = 1;
    for (const param of params) {
      if (param.startsWith("q=")) {
        const parsed = Number.parseFloat(param.slice(2));
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (q <= 0) continue;
    if (tokenRaw === "br") brAllowed = true;
    else if (tokenRaw === "gzip") gzipAllowed = true;
  }
  if (brAllowed) return "br";
  if (gzipAllowed) return "gzip";
  return null;
}

export class StaticCompressionCache {
  private readonly cache = new Map<string, Buffer>();

  compress(params: {
    cacheKey: string;
    ext: string;
    content: Buffer;
    acceptEncoding: string | undefined | null;
  }): { body: Buffer; encoding: SupportedCompressionEncoding | null; compressible: boolean } {
    const compressible = isCompressibleStaticExt(params.ext);
    if (!compressible || params.content.byteLength < MIN_COMPRESS_BYTES) {
      return { body: params.content, encoding: null, compressible };
    }
    const encoding = selectStaticEncoding(params.acceptEncoding);
    if (!encoding) {
      return { body: params.content, encoding: null, compressible };
    }

    const fullKey = `${params.cacheKey}:${encoding}`;
    const cached = this.cache.get(fullKey);
    if (cached) {
      // Refresh LRU insertion order
      this.cache.delete(fullKey);
      this.cache.set(fullKey, cached);
      return { body: cached, encoding, compressible };
    }

    const compressed =
      encoding === "br"
        ? zlib.brotliCompressSync(params.content, {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
            },
          })
        : zlib.gzipSync(params.content, { level: 6 });

    if (compressed.byteLength >= params.content.byteLength) {
      return { body: params.content, encoding: null, compressible };
    }

    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(fullKey, compressed);
    return { body: compressed, encoding, compressible };
  }

  clear(): void {
    this.cache.clear();
  }
}
