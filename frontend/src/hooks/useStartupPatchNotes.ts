import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";

import { t } from "../i18n";
import changelog from "../data/CHANGELOG.md?raw";
import type { StartupNotification } from "../components/dialogs/StartupNotificationModal";

const LAST_SEEN_VERSION_KEY = "amverge.lastSeenAppVersion";
const FORCE_PATCH_NOTES_FOR_DEV = import.meta.env.DEV;

// paste a direct image URL (or Imgur link) for a version's patch notes banner here
const PATCH_NOTES_BANNERS: Record<string, string> = {
  "2.5.0": "https://i.imgur.com/sq9G9dg.jpeg",
};

function bannerForVersion(version: string): string | null {
  const clean = version.trim().replace(/^v/i, "");
  const normalized = clean.replace(/(\.0)+$/, "");
  const candidate =
    PATCH_NOTES_BANNERS[clean] ??
    PATCH_NOTES_BANNERS[`v${clean}`] ??
    PATCH_NOTES_BANNERS[normalized] ??
    "";
  return candidate.trim() || null;
}

function sectionForVersion(version: string): string | null {
  const clean = version.trim().replace(/^v/i, "");
  const wanted = `v${clean}`;
  // "v2.5" and "v2.5.0" are the same release: compare with trailing .0 segments stripped
  const normalizeHeading = (h: string) => `v${h.replace(/^v/i, "").replace(/(\.0)+$/, "")}`;
  const wantedNormalized = normalizeHeading(clean);
  const lines = changelog.split("\n");
  let collecting = false;
  const body: string[] = [];

  for (const line of lines) {
    if (line.startsWith("# ") || line.startsWith("## ")) {
      if (collecting) break;
      const heading = line.replace(/^#+\s*/, "").trim();
      if (heading === wanted || normalizeHeading(heading) === wantedNormalized) {
        collecting = true;
      }
      continue;
    }
    if (collecting) {
      body.push(line);
    }
  }

  const text = body.join("\n").trim();
  return text || null;
}

export default function useStartupPatchNotes(): StartupNotification | null {
  const [notification, setNotification] = useState<StartupNotification | null>(null);

  useEffect(() => {
    let cancelled = false;

    const checkVersion = async () => {
      try {
        const currentVersion = (await getVersion()).trim().replace(/^v/i, "");
        const seenVersion = window.localStorage.getItem(LAST_SEEN_VERSION_KEY);
        if (!FORCE_PATCH_NOTES_FOR_DEV && seenVersion === currentVersion) {
          return;
        }

        if (!FORCE_PATCH_NOTES_FOR_DEV) {
          window.localStorage.setItem(LAST_SEEN_VERSION_KEY, currentVersion);
          if (!seenVersion) {
            return;
          }
        } else {
          console.info("[patch-notes] dev mode: showing patch notes on every launch");
        }

        const body = sectionForVersion(currentVersion);
        if (!body || cancelled) {
          return;
        }

        setNotification({
          id: `patch-notes-${currentVersion}`,
          mode: "update",
          title: t("jobs:patchNotesNotice.title", { version: currentVersion }),
          bodyMarkdown: body,
          bannerImageUrl: bannerForVersion(currentVersion),
          createdAt: null,
        });
      } catch (error) {
        console.error("[patch-notes] startup version check failed:", error);
      }
    };

    void checkVersion();

    return () => {
      cancelled = true;
    };
  }, []);

  return notification;
}
