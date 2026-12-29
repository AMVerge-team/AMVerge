import type { ClipItem } from "../../types/domain";
import type { ScoutHit } from "./types";
import { generateScoutPlaceholderSvg } from "./scoutPlaceholder";
import { formatClipTimeframe } from "../../components/clipsGrid/clipFormat";
import { isRemoteMediaUrl } from "./tutorialDemo";

function thumbnailDataUrl(b64: string): string {
  // webp starts with "RIFF....WEBP" ("uklgr" in base64); legacy dbs hold jpeg
  const mime = b64.startsWith("UklGR") ? "image/webp" : "image/jpeg";
  return `data:${mime};base64,${b64}`;
}

export function hitToClipItem(hit: ScoutHit, index: number): ClipItem {
  const timeframe = formatClipTimeframe(hit.startSec, hit.endSec) ?? "";
  const remote = isRemoteMediaUrl(hit.videoPath);
  const name = fileName(hit.videoPath);
  return {
    id: `scout_${hit.database}_${hitKey(hit)}`,
    src: hit.videoPath,
    ...(remote ? { clipPath: hit.videoPath } : {}),
    thumbnail: hit.thumbnailB64
      ? thumbnailDataUrl(hit.thumbnailB64)
      : remote
        ? hit.videoPath.replace(/\.mp4$/i, ".jpg")
        : generateScoutPlaceholderSvg(name, timeframe),
    thumbnailReady: true,
    originalPath: hit.videoPath,
    originalName: name,
    sceneIndex: index,
    startSec: hit.startSec,
    endSec: hit.endSec,
    score: hit.score,
    scoreKind: hit.scoreKind ?? null,
    textScore: hit.textScore ?? null,
    imageScore: hit.imageScore ?? null,
    database: hit.database,
    sourceKind: "video",
    episodeId: scoutCacheId(hit.database),
    scoutNeedsThumb: !remote && !hit.thumbnailB64,
    motion: hit.motion ?? null,
  };
}

/** cache id for a database's animated previews, prefixed so it never collides with an episode's */
export function scoutCacheId(database: string): string {
  const sanitized = database.replace(/[^A-Za-z0-9_-]+/g, "_");
  if (sanitized.length <= 60) return `scoutcache_${sanitized}`;
  let hash = 0;
  for (let i = 0; i < database.length; i++) {
    hash = ((hash << 5) - hash + database.charCodeAt(i)) | 0;
  }
  const hashHex = (hash >>> 0).toString(16);
  return `scout_${hashHex}_${sanitized.slice(-40)}`;
}

/** stable per-hit id, so re-running the same search does not remount every tile */
export function hitKey(hit: ScoutHit): string {
  return `${hit.videoPath}_${hit.sceneIndex}_${hit.startMs}`;
}

function fileName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}
