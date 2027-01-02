import { extname } from "node:path";

export const TEXT = "text/plain; charset=utf-8";

export const JAVASCRIPT = "text/javascript; charset=utf-8";

export const HTML = "text/html; charset=utf-8";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": HTML,
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": JAVASCRIPT,
  ".json": "application/json",
  ".mjs": JAVASCRIPT,
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": TEXT,
  ".wasm": "application/wasm",
  ".webp": "image/webp",
};

/** The `Content-Type` of `file`, by its extension. */
export function contentType(file: string): string {
  return CONTENT_TYPES[extname(file)] ?? "application/octet-stream";
}
