import { useMemo } from "react";
import type { ScenepackEntry, ScenepackFolder } from "../../../types/domain";

export type ScenepackStructure = {
  folderById: Map<string, ScenepackFolder>;
  foldersByParentId: Map<string | null, ScenepackFolder[]>;
  scenepacksByFolderId: Map<string, ScenepackEntry[]>;
  rootScenepacks: ScenepackEntry[];
  flatScenepackOrder: string[];
};

// groups packs and folders into the parent/child maps the tree renders from
export function useScenepackStructure(
  scenepacks: ScenepackEntry[],
  folders: ScenepackFolder[],
  forceExpanded = false
): ScenepackStructure {
  return useMemo(() => {
    const folderById = new Map<string, ScenepackFolder>();
    const foldersByParentId = new Map<string | null, ScenepackFolder[]>();
    const scenepacksByFolderId = new Map<string, ScenepackEntry[]>();
    const rootScenepacks: ScenepackEntry[] = [];

    for (const f of folders) {
      folderById.set(f.id, f);
      const siblings = foldersByParentId.get(f.parentId) ?? [];
      siblings.push(f);
      foldersByParentId.set(f.parentId, siblings);
    }

    for (const sp of scenepacks) {
      if (sp.folderId && folderById.has(sp.folderId)) {
        const list = scenepacksByFolderId.get(sp.folderId) ?? [];
        list.push(sp);
        scenepacksByFolderId.set(sp.folderId, list);
      } else {
        rootScenepacks.push(sp);
      }
    }

    const flatScenepackOrder: string[] = [];
    const visitFolder = (parentId: string | null) => {
      const childFolders = foldersByParentId.get(parentId) ?? [];
      for (const folder of childFolders) {
        if (forceExpanded || folder.isExpanded) {
          visitFolder(folder.id);
          const items = scenepacksByFolderId.get(folder.id) ?? [];
          for (const sp of items) {
            flatScenepackOrder.push(sp.id);
          }
        }
      }
    };
    visitFolder(null);
    for (const sp of rootScenepacks) {
      flatScenepackOrder.push(sp.id);
    }

    return {
      folderById,
      foldersByParentId,
      scenepacksByFolderId,
      rootScenepacks,
      flatScenepackOrder,
    };
  }, [scenepacks, folders, forceExpanded]);
}

/** a pack's cover, or its first clip's thumbnail */
export function scenepackCover(pack: ScenepackEntry): string | null {
  return pack.thumbnail ?? pack.clips[0]?.thumbnail ?? null;
}
