import type { ClipItem, EpisodeEntry } from "../../types/domain";

// the pure part of a no-detection import (names, clips, paths); plainImport.ts adds the app-facing calls

/** what rust's `import_plain_videos` returns per video */
export type PlainClip = {
  path: string;
  name: string;
  duration_sec: number;
  thumbnail: string;
  moved: boolean;
};

/** what `import_plain_videos` rejects with when stopped before anything was imported */
export const PLAIN_IMPORT_CANCELED = "Import canceled.";

const slashed = (p: string) => p.replace(/\\/g, "/");
const baseName = (p: string) => slashed(p).split("/").pop() || p;

/** whether `path` lives inside `dir`; case-insensitive, as windows and macos paths are */
export function isInside(path: string, dir: string): boolean {
  const base = slashed(dir).toLowerCase().replace(/\/+$/, "");
  return slashed(path).toLowerCase().startsWith(`${base}/`);
}

/** the deepest folder every video shares, or null when they share none */
function commonFolder(videos: string[]): string | null {
  const folders = videos.map((v) => slashed(v).split("/").slice(0, -1));
  const first = folders[0];
  if (!first) return null;
  let length = first.length;
  for (const parts of folders) {
    let i = 0;
    while (i < length && i < parts.length && parts[i].toLowerCase() === first[i].toLowerCase()) i++;
    length = i;
  }
  const name = first[length - 1];
  return length > 0 && name ? name : null;
}

/** the library entry's name: the video's own name, else the folder the videos share, else `fallback` */
export function plainEpisodeName(videos: string[], fallback: string): string {
  if (videos.length === 1) return baseName(videos[0]);
  return commonFolder(videos) ?? fallback;
}

/** one clip per video: the whole file is the clip, and its own path is what plays and exports */
export function plainClipItems(episodeId: string, clips: PlainClip[]): ClipItem[] {
  return clips.map((clip, index) => ({
    id: `${episodeId}_${index}`,
    src: clip.path,
    thumbnail: clip.thumbnail,
    thumbnailReady: true,
    originalName: clip.name,
    originalPath: clip.path,
    sceneIndex: index,
    startSec: 0,
    endSec: clip.duration_sec,
    clipPath: clip.path,
    clipMode: "source",
  }));
}

export function plainEpisodeEntry(
  episodeId: string,
  name: string,
  folderId: string | null,
  clips: ClipItem[]
): EpisodeEntry {
  return {
    id: episodeId,
    displayName: name,
    videoPath: clips[0]?.src ?? "",
    folderId,
    importedAt: Date.now(),
    clips,
    importMethod: "video_files",
  };
}
