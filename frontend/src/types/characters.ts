export type CharacterScanMode = "fast" | "full";
export type CharacterEmbedder = "ccip" | "dinov2";

export type CharacterScanSceneInput = {
  clipId: string;
  startSec: number;
  endSec: number;
  clipPath?: string;
  thumbPath?: string;
};

export type CharacterScanEpisodeInput = {
  episodeId: string;
  episodeName: string;
  sourcePath: string;
  scenes: CharacterScanSceneInput[];
};

export type CharacterSceneItem = {
  episodeId: string;
  episodeName: string;
  sourcePath: string;
  clipId: string;
  clipPath?: string | null;
  thumbPath?: string | null;
  startSec: number;
  endSec: number;
  durationSec: number;
  quality: number;
  faceScale: number;
  solo: boolean;
  score: number;
};

export type CharacterCluster = {
  id: string;
  name: string;
  thumbnailPath?: string | null;
  sceneCount: number;
  totalDurationSec: number;
  avgQuality: number;
  scenes: CharacterSceneItem[];
};

export type CharacterScanResult = {
  dbPath: string;
  characters: CharacterCluster[];
  totalTracks?: number | null;
  totalScenes?: number | null;
};

export type CharacterNameSuggestion = {
  characterId: string;
  suggestedName: string;
  confidence: number;
  portraitUrl?: string | null;
};

export type CharacterProgressPayload = {
  stage: string;
  current: number;
  total: number;
  percent: number;
  message: string;
};

export type CharacterPreviewPayload = {
  thumbPath: string;
  episodeName: string;
  sceneIndex: number;
  totalScenes: number;
  facesFound: number;
  tracksFound: number;
  quality: number;
};

export type CharacterClipFilters = {
  soloOnly: boolean;
  closeUpsOnly: boolean;
  editLengthOnly: boolean;
};

export const DEFAULT_CHARACTER_CLIP_FILTERS: CharacterClipFilters = {
  soloOnly: false,
  closeUpsOnly: false,
  editLengthOnly: false,
};

/** Deterministic frontend cache key for a set of episode IDs. */
export function scopeKeyForEpisodeIds(episodeIds: string[]): string {
  const unique = Array.from(new Set(episodeIds.map((id) => id.trim()).filter(Boolean))).sort();
  return unique.join("\n");
}

/** Filters a character's scenes by the active clip filter toggles and keeps them ranked by score. */
export function filterCharacterScenes(
  scenes: CharacterSceneItem[],
  filters: CharacterClipFilters
): CharacterSceneItem[] {
  return scenes
    .filter((scene) => {
      if (filters.soloOnly && !scene.solo) return false;
      if (filters.closeUpsOnly && scene.faceScale < 0.15) return false;
      if (filters.editLengthOnly) {
        const dur = scene.durationSec > 0 ? scene.durationSec : Math.max(0, scene.endSec - scene.startSec);
        if (dur < 1.0 || dur > 6.0) return false;
      }
      return true;
    })
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
}

export function formatCharacterDuration(totalSec: number): string {
  if (!Number.isFinite(totalSec) || totalSec <= 0) return "0:00";
  const rounded = Math.round(totalSec);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}
