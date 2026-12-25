import { createElement } from "react";
import { open } from "@tauri-apps/plugin-shell";
import type { Components } from "react-markdown";

const ASCII_CONTROL_RE = /[\u0000-\u001F\u007F]/;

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
