import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { askMoveSource } from "./plainImportPrompts";
import { isInside, plainEpisodeName as nameFor } from "./plainImportModel";

// a no-detection import: every video enters the library as it is, one clip each

export {
  isInside,
  PLAIN_IMPORT_CANCELED,
  plainClipItems,
  plainEpisodeEntry,
  type PlainClip,
} from "./plainImportModel";

/** the library entry's name for these videos */
export function plainEpisodeName(videos: string[]): string {
  return nameFor(videos, t("jobs:plainImport.defaultName"));
}

/**
 * whether to move the videos into storage: the saved "always move" answer, else a question.
 * null means the user backed out; files already in storage are never moved again
 */
export async function decideSourceMove(videos: string[]): Promise<boolean | null> {
  const settings = useGeneralSettingsStore.getState();
  const target = await invoke<string>("plain_import_target_dir", { customPath: settings.episodesPath });
  const outside = videos.filter((video) => !isInside(video, target));
  if (outside.length === 0) return false;
  if (settings.alwaysMoveSourceFiles) return true;

  const answer = await askMoveSource(target, outside.length);
  if (!answer) return null;
  if (answer.move && answer.always) useGeneralSettingsStore.setState({ alwaysMoveSourceFiles: true });
  return answer.move;
}
