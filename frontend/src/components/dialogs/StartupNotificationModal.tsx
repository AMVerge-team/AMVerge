import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown from "react-markdown";

import Tooltip from "../common/Tooltip";
import { useEscapeToClose } from "../common/useEscapeToClose";
import { FaTimes } from "../icons/animated";
import {
  parseSafeHttpsUrl,
  safeMarkdownComponents,
  safeMarkdownUrlTransform,
} from "../../utils/safeUrl";

export type StartupNotification = {
  id: string;
  targetVersion?: string | null;
  title: string;
  bodyMarkdown: string;
  bannerImageUrl?: string | null;
  createdAt?: string | null;
  mode?: "default" | "update";
};

type StartupNotificationModalProps = {
  notification: StartupNotification;
  onClose: (doNotShowAgain: boolean) => void;
};

function buildBannerCandidates(rawUrl?: string | null): string[] {
  const safeUrl = parseSafeHttpsUrl(rawUrl);
  if (!safeUrl) {
    return [];
  }

  const candidates = [safeUrl];

  try {
    const parsed = new URL(safeUrl);
    const host = parsed.hostname.toLowerCase();
    const pathParts = parsed.pathname.split("/").filter(Boolean);

    if (host === "imgur.com" || host === "www.imgur.com" || host === "m.imgur.com") {
      const root = pathParts[0] ?? "";
      if (root === "a" || root === "gallery") {
        return [...new Set(candidates)];
      }

      const imageId = root.split(".")[0];

      if (imageId) {
        const directBase = `https://i.imgur.com/${imageId}`;
        candidates.push(
          `${directBase}.jpg`,
          `${directBase}.jpeg`,
          `${directBase}.png`,
          `${directBase}.webp`
        );
      }
    }

    if (host === "i.imgur.com" && pathParts.length > 0) {
      const imageId = pathParts[pathParts.length - 1].split(".")[0];
      if (imageId) {
        const directBase = `https://i.imgur.com/${imageId}`;
        candidates.push(
          `${directBase}.jpg`,
          `${directBase}.jpeg`,
          `${directBase}.png`,
          `${directBase}.webp`
        );
      }
    }
  } catch {
    return [...new Set(candidates)];
  }

  return [...new Set(candidates)];
}

function isImgurPageUrl(rawUrl?: string | null): boolean {
  const safeUrl = parseSafeHttpsUrl(rawUrl);
  if (!safeUrl) {
    return false;
  }

  try {
    const parsed = new URL(safeUrl);
    const host = parsed.hostname.toLowerCase();
    return host === "imgur.com" || host === "www.imgur.com" || host === "m.imgur.com";
  } catch {
    return false;
  }
}

async function resolveImgurOEmbedCandidates(rawUrl: string): Promise<string[]> {
  const safeRawUrl = parseSafeHttpsUrl(rawUrl);
  if (!safeRawUrl) {
    return [];
  }

  const endpoint = `https://api.imgur.com/oembed.json?url=${encodeURIComponent(safeRawUrl)}`;
  const response = await fetch(endpoint, { method: "GET" });
  if (!response.ok) {
    return [];
  }

  const payload = (await response.json()) as {
    url?: unknown;
    thumbnail_url?: unknown;
  };

  const candidates: string[] = [];
  if (typeof payload.url === "string") {
    const safeCandidate = parseSafeHttpsUrl(payload.url);
    if (safeCandidate) candidates.push(safeCandidate);
  }
  if (typeof payload.thumbnail_url === "string") {
    const safeThumb = parseSafeHttpsUrl(payload.thumbnail_url);
    if (safeThumb) candidates.push(safeThumb);
  }

  return [...new Set(candidates)];
}

export default function StartupNotificationModal({
  notification,
  onClose,
}: StartupNotificationModalProps) {
  const { t } = useTranslation("jobs");
  const isUpdateMode = notification.mode === "update";
  const [doNotShowAgain, setDoNotShowAgain] = useState(false);
  const [bannerCandidates, setBannerCandidates] = useState<string[]>([]);
  const [bannerIndex, setBannerIndex] = useState(0);

  useEffect(() => {
    let canceled = false;

    const loadCandidates = async () => {
      const baseCandidates = buildBannerCandidates(notification.bannerImageUrl);
      let finalCandidates = baseCandidates;

      if (notification.bannerImageUrl && isImgurPageUrl(notification.bannerImageUrl)) {
        try {
          const oembedCandidates = await resolveImgurOEmbedCandidates(notification.bannerImageUrl);
          finalCandidates = [...new Set([...oembedCandidates, ...baseCandidates])];
        } catch {
          finalCandidates = baseCandidates;
        }
      }

      if (!canceled) {
        setBannerCandidates(finalCandidates);
      }
    };

    setBannerIndex(0);
    setBannerCandidates([]);
    void loadCandidates();

    return () => {
      canceled = true;
    };
  }, [notification.id, notification.bannerImageUrl]);

  useEscapeToClose(() => onClose(isUpdateMode ? false : doNotShowAgain));

  const bannerSrc = bannerCandidates[bannerIndex];

  return (
    <div
      className="startup-notification-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="startup-notification-title"
      // a press that starts on the backdrop (not inside the card, and not a drag that ends there) closes it
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose(isUpdateMode ? false : doNotShowAgain);
      }}
    >
      <div className={`startup-notification-modal ${isUpdateMode ? "startup-notification-modal--update" : ""}`.trim()}>
        {isUpdateMode ? (
          <Tooltip content={t("common:close")}>
            <button
              type="button"
              className="startup-notification-icon-close"
              aria-label={t("startupNotification.closeAria")}
              onClick={() => onClose(false)}
            >
              <FaTimes aria-hidden="true" />
            </button>
          </Tooltip>
        ) : null}
        {bannerSrc ? (
          <div className="startup-notification-banner-wrap">
            <img
              className="startup-notification-banner"
              src={bannerSrc}
              alt={t("startupNotification.bannerAlt")}
              loading="eager"
              onError={() => {
                setBannerIndex((current) =>
                  current + 1 < bannerCandidates.length ? current + 1 : bannerCandidates.length
                );
              }}
            />
          </div>
        ) : null}

        <h2 id="startup-notification-title" className="startup-notification-title">
          {notification.title}
        </h2>
        
        <div className={`startup-notification-body ${isUpdateMode ? "startup-notification-body--update" : ""}`.trim()}>
          <ReactMarkdown
            components={safeMarkdownComponents}
            urlTransform={safeMarkdownUrlTransform}
          >
            {notification.bodyMarkdown}
          </ReactMarkdown>
        </div>

        {!isUpdateMode ? (
          <div className="startup-notification-actions">
            <label className="startup-notification-checkbox">
              <input
                type="checkbox"
                checked={doNotShowAgain}
                onChange={(event) => setDoNotShowAgain(event.target.checked)}
              />
              <span>{t("startupNotification.doNotShowAgain")}</span>
            </label>

            <button
              type="button"
              className="startup-notification-close"
              onClick={() => onClose(doNotShowAgain)}
            >
              {t("common:close")}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
