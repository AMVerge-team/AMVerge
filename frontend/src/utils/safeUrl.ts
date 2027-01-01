import { createElement } from "react";
import { open } from "@tauri-apps/plugin-shell";
import type { Components } from "react-markdown";

const ASCII_CONTROL_RE = /[\u0000-\u001F\u007F]/;
const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|avif)(?:;charset=[a-z0-9_-]+)?;base64,[A-Za-z0-9+/=]+$/i;
const SAFE_BLOB_INNER_PROTOCOLS = new Set(["https:", "http:", "tauri:"]);
const SAFE_OPAQUE_BLOB_INNER_RE = /^null\/[^\s/?#]+$/i;

function hostMatchesAllowlist(hostname: string, allowedHosts: readonly string[]): boolean {
  const normalizedHost = hostname.toLowerCase();
  return allowedHosts.some((entry) => {
    const normalizedEntry = entry.trim().toLowerCase();
    if (!normalizedEntry) return false;
    if (normalizedEntry.startsWith(".")) {
      const suffix = normalizedEntry.slice(1);
      return normalizedHost === suffix || normalizedHost.endsWith(normalizedEntry);
    }
    return normalizedHost === normalizedEntry;
  });
}

/**
 * Validates and normalizes an external HTTPS URL.
 * Rejects non-https schemes (`javascript:`, `file:`, `http:`, `data:`, `asset:`, etc.),
 * control characters, and embedded credentials.
 */
export function parseSafeHttpsUrl(
  rawUrl: string | null | undefined,
  allowedHosts?: readonly string[],
): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || ASCII_CONTROL_RE.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  if (allowedHosts && allowedHosts.length > 0 && !hostMatchesAllowlist(parsed.hostname, allowedHosts)) {
    return null;
  }

  return parsed.toString();
}

export function isSafeHttpsUrl(
  rawUrl: string | null | undefined,
  allowedHosts?: readonly string[],
): boolean {
  return parseSafeHttpsUrl(rawUrl, allowedHosts) !== null;
}

/**
 * Validates an inline base64 raster image data URL (`data:image/png|jpeg|webp|gif|avif;base64,...`).
 * Rejects SVG, HTML, and all non-image schemes/MIME types.
 */
export function parseSafeImageDataUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || ASCII_CONTROL_RE.test(trimmed)) return null;
  if (!SAFE_IMAGE_DATA_URL_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Validates a local browser `blob:` URL created via `URL.createObjectURL(...)`.
 * Used strictly for explicit local media previews, never for remote API fields.
 */
export function parseSafeBlobUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || ASCII_CONTROL_RE.test(trimmed) || /\s/.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "blob:") return null;

  const inner = trimmed.slice("blob:".length);
  if (SAFE_OPAQUE_BLOB_INNER_RE.test(inner)) {
    return parsed.toString();
  }

  let innerParsed: URL;
  try {
    innerParsed = new URL(inner);
  } catch {
    return null;
  }

  if (!SAFE_BLOB_INNER_PROTOCOLS.has(innerParsed.protocol)) return null;
  if (!innerParsed.hostname) return null;
  if (innerParsed.username || innerParsed.password) return null;
  if (innerParsed.pathname.length <= 1) return null;
  return parsed.toString();
}

/**
 * Validates a local unsaved image preview URL (`data:image/...` or `blob:`).
 * Used strictly for explicit local preview props, never for remote API fields.
 */
export function parseSafeLocalImagePreviewUrl(rawUrl: string | null | undefined): string | null {
  return parseSafeImageDataUrl(rawUrl) ?? parseSafeBlobUrl(rawUrl);
}

/**
 * Opens an external URL in the OS browser only if it is a valid HTTPS URL
 * (and matches `allowedHosts` when provided).
 */
export async function openSafeExternalUrl(
  rawUrl: string | null | undefined,
  allowedHosts?: readonly string[],
): Promise<boolean> {
  const safeUrl = parseSafeHttpsUrl(rawUrl, allowedHosts);
  if (!safeUrl) {
    console.warn("[safeUrl] blocked unsafe external URL", rawUrl);
    return false;
  }
  await open(safeUrl);
  return true;
}

/** Defense-in-depth URL transform for react-markdown: strips any non-HTTPS URLs. */
export function safeMarkdownUrlTransform(url: string): string {
  return parseSafeHttpsUrl(url) ?? "";
}

/**
 * Shared react-markdown component overrides that prevent in-WebView navigation hijacks
 * and block non-HTTPS links or embedded images.
 */
export const safeMarkdownComponents: Components = {
  a: ({ href, children, node: _node, onClick: _onClick, target: _target, rel: _rel, ...rest }) => {
    const safeHref = parseSafeHttpsUrl(href);
    if (!safeHref) {
      return createElement("span", { className: "markdown-unsafe-link" }, children);
    }
    return createElement(
      "a",
      {
        ...rest,
        href: safeHref,
        rel: "noopener noreferrer",
        target: "_blank",
        onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
          event.preventDefault();
          void openSafeExternalUrl(safeHref);
        },
      },
      children,
    );
  },
  img: ({ src, alt, node: _node, ...rest }) => {
    const safeSrc = parseSafeHttpsUrl(src);
    if (!safeSrc) return null;
    return createElement("img", { ...rest, src: safeSrc, alt: alt ?? "" });
  },
};
