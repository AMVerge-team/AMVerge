import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  FaImage,
  FaLayerGroup,
  FaListOl,
  FaMicrophone,
  FaMusic,
  FaObjectGroup,
  FaObjectUngroup,
  FaPlus,
  FaSearch,
  FaUndo,
} from "react-icons/fa";
import { useScenepacksStore } from "../../stores/scenepackStore";
import { useGeneralSettingsStore } from "../../stores/settingsStore";
import { addClipsToScenepack } from "../../utils/scenepackAdd";
import { imageThumbnail, mediaSrc } from "../../utils/mediaSrc";
import type { ClipItem, ScenepackEntry } from "../../types/domain";
import { useEscapeToClose } from "../common/useEscapeToClose";

type ScenepackPickerMenuProps = {
  /** the tile the menu opened on */
  clip: ClipItem;
  /** what gets added: that clip, or the whole selection when it is part of it */
  clips: ClipItem[];
  episodeId: string;
  /** where the menu opens, the click that spawned it */
  anchor: { x: number; y: number };
  onClose: () => void;
  /** opens the full modal, which is where a new scenepack gets named */
  onCreateNew: () => void;
  /** set when scene scout can continue this clip */
  onFindFlow?: () => void;
  /** merge selected clips immediately in grid */
  onMergeClips?: () => void;
  /** enter ordered merge mode starting from this clip / selection */
  onEnterMergeMode?: () => void;
  /** restore constituent clips from a unified clip */
  onUnmergeClip?: () => void;
  /** restore original pre-trim bounds on a trimmed clip */
  onResetTrim?: () => void;
  /** collapse split siblings back into the original clip */
  onRestoreSplit?: () => void;
  /** export clip audio as MP3 / WAV */
  onExportAudio?: () => void;
  /** isolate clip voicelines with AI */
  onExportVocals?: () => void;
};

/** picks the scenepack clips go into, right on the tile, without leaving the grid */
export function ScenepackPickerMenu({
  clip,
  clips,
  episodeId,
  anchor,
  onClose,
  onCreateNew,
  onFindFlow,
  onMergeClips,
  onEnterMergeMode,
  onUnmergeClip,
  onResetTrim,
  onRestoreSplit,
  onExportAudio,
  onExportVocals,
}: ScenepackPickerMenuProps) {
  const { t } = useTranslation("library");
  const scenepacks = useScenepacksStore((s) => s.scenepacks);
  const scenepackFolders = useScenepacksStore((s) => s.scenepackFolders);
  // only set while viewing a pack, the only place "use as cover" applies
  const openedScenepackId = useScenepacksStore((s) => s.openedScenepackId);
  const setScenepackThumbnail = useScenepacksStore((s) => s.setScenepackThumbnail);
  const vocalIsolationEnabled = useGeneralSettingsStore((s) => s.vocalIsolationEnabled);

  const leaveTimerRef = useRef<number | null>(null);

  // read through a ref: depending on the tile's ever-changing onclose rebuilt the listeners and left the menu stuck open
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // a press outside, escape, or losing window focus closes it
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".scenepack-picker-menu")) return;
      // only this tile's button is exempt, so it can toggle its own menu shut
      const anchorEl = target?.closest("[data-scenepack-anchor]") as HTMLElement | null;
      if (anchorEl?.dataset.scenepackAnchor === clip.id) return;
      onCloseRef.current();
    };
    const onBlur = () => onCloseRef.current();
    // a scroll under the menu closes it (the wheel already does, in usecontextmenucloseonscroll)
    const onScroll = (e: Event) => {
      const target = e.target as Element | null;
      if (target?.closest?.(".scenepack-picker-menu")) return;
      onCloseRef.current();
    };

    // capture, so stopped propagation or a scrolling container can't keep the menu alive
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [clip.id]);

  useEscapeToClose(() => onCloseRef.current());

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
    };
  }, []);

  // leaving closes it after a short grace, so clipping a corner on the way in doesn't
  const handleMouseLeave = () => {
    if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = window.setTimeout(() => onCloseRef.current(), 150);
  };

  const handleMouseEnter = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  // the click point is only a start: once measured, the menu is kept in the window and flipped up if needed
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState({ left: anchor.x, top: anchor.y });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(margin, Math.min(anchor.x, window.innerWidth - width - margin));
    const top =
      anchor.y + height + margin > window.innerHeight
        ? Math.max(margin, anchor.y - height)
        : anchor.y;
    setPlacement({ left, top });
  }, [anchor, scenepacks.length]);

  const isInPack = (pack: ScenepackEntry, c: ClipItem) =>
    pack.clips.some((p) => p.episodeId === episodeId && p.sceneIndex === (c.sceneIndex ?? 0));

  // a pack is greyed out only once every one of these clips is already in it
  const alreadyIn = useMemo(() => {
    const ids = new Set<string>();
    for (const pack of scenepacks) {
      if (clips.every((c) => isInPack(pack, c))) ids.add(pack.id);
    }
    return ids;
  }, [scenepacks, episodeId, clips]);

  // grouped by folder; packs outside any folder come first
  const groups = useMemo(() => {
    const known = new Map(scenepackFolders.map((f) => [f.id, f.name]));
    const root: ScenepackEntry[] = [];
    const byFolder = new Map<string, ScenepackEntry[]>();

    for (const pack of scenepacks) {
      if (pack.folderId && known.has(pack.folderId)) {
        const list = byFolder.get(pack.folderId) ?? [];
        list.push(pack);
        byFolder.set(pack.folderId, list);
      } else {
        root.push(pack);
      }
    }

    return [
      { id: null, name: null, packs: root },
      ...scenepackFolders
        .filter((f) => (byFolder.get(f.id) ?? []).length > 0)
        .map((f) => ({ id: f.id, name: f.name, packs: byFolder.get(f.id) ?? [] })),
    ].filter((g) => g.packs.length > 0);
  }, [scenepacks, scenepackFolders]);

  // starts the add and closes; clips show as placeholders in the pack until they are cut
  const handlePick = (pack: ScenepackEntry) => {
    addClipsToScenepack(clips.filter((c) => !isInPack(pack, c)), pack.id, episodeId);
    onClose();
  };

  // portalled to <body>: the tile's hover transform would trap a fixed menu inside its bounds
  return createPortal(
    <div
      ref={menuRef}
      className="episode-context-menu scenepack-picker-menu"
      style={{ left: placement.left, top: placement.top }}
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {onFindFlow && (
        <>
          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              onClose();
              onFindFlow();
            }}
          >
            <FaSearch aria-hidden="true" />
            {t("picker.findMatching")}
          </button>
          <div className="episode-context-menu-separator" />
        </>
      )}

      {(onMergeClips || onEnterMergeMode || onUnmergeClip || onResetTrim || onRestoreSplit) && (
        <>
          {onMergeClips && (
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                onClose();
                onMergeClips();
              }}
            >
              <FaObjectGroup aria-hidden="true" />
              Merge {clips.length} clips
            </button>
          )}
          {onEnterMergeMode && (
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                onClose();
                onEnterMergeMode();
              }}
            >
              <FaListOl aria-hidden="true" />
              Merge clips in order…
            </button>
          )}
          {onUnmergeClip && (
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                onClose();
                onUnmergeClip();
              }}
            >
              <FaObjectUngroup aria-hidden="true" />
              Unmerge clip
            </button>
          )}
          {onResetTrim && (
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                onClose();
                onResetTrim();
              }}
            >
              <FaUndo aria-hidden="true" />
              Reset Trim
            </button>
          )}
          {onRestoreSplit && (
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                onClose();
                onRestoreSplit();
              }}
            >
              <FaUndo aria-hidden="true" />
              Restore Original Clip
            </button>
          )}
          <div className="episode-context-menu-separator" />
        </>
      )}

      {(onExportAudio || (vocalIsolationEnabled && onExportVocals)) && (
        <>
          {onExportAudio && (
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                onClose();
                onExportAudio();
              }}
            >
              <FaMusic style={{ marginRight: 8, opacity: 0.8 }} />
              Export Audio (MP3)
            </button>
          )}
          {vocalIsolationEnabled && onExportVocals && (
            <button
              type="button"
              className="episode-context-menu-item"
              onClick={() => {
                onClose();
                onExportVocals();
              }}
            >
              <FaMicrophone style={{ marginRight: 8, opacity: 0.8 }} />
              Export Voicelines (AI)
            </button>
          )}
          <div className="episode-context-menu-separator" />
        </>
      )}

      {clips.length > 1 && (
        <div className="episode-context-menu-label">{t("addToScenepack.titleCount", { count: clips.length })}</div>
      )}

      {openedScenepackId && clips.length === 1 && clip.thumbnail && (
        <>
          <button
            type="button"
            className="episode-context-menu-item"
            onClick={() => {
              setScenepackThumbnail(openedScenepackId, clip.thumbnail);
              onClose();
            }}
          >
            <FaImage aria-hidden="true" />
            {t("picker.setThumbnail")}
          </button>
          <div className="episode-context-menu-separator" />
        </>
      )}

      {/* only the packs scroll, "New Scenepack…" stays reachable however many
          packs there are */}
      <div className="scenepack-picker-list">
      {groups.map((group) => (
        <div key={group.id ?? "root"}>
          {group.name && <div className="episode-context-menu-label">{group.name}</div>}

          {group.packs.map((pack) => {
            const isIn = alreadyIn.has(pack.id);
            const rawThumb =
              imageThumbnail(pack.thumbnail) ??
              pack.clips.map((c) => imageThumbnail(c.thumbnail)).find(Boolean);
            return (
              <button
                key={pack.id}
                type="button"
                className="episode-context-menu-item scenepack-picker-item"
                onClick={() => handlePick(pack)}
                disabled={isIn}
              >
                <span className="scenepack-picker-thumb" aria-hidden="true">
                  {rawThumb ? (
                    <img src={mediaSrc(rawThumb)} alt="" loading="lazy" />
                  ) : (
                    <FaLayerGroup />
                  )}
                </span>
                <span className="scenepack-picker-name">{pack.name}</span>
                <span className="scenepack-picker-count">
                  {isIn ? t("picker.added") : pack.clips.length}
                </span>
              </button>
            );
          })}
        </div>
      ))}

      </div>

      {groups.length > 0 && <div className="episode-context-menu-separator" />}

      <button
        type="button"
        className="episode-context-menu-item"
        onClick={() => {
          onClose();
          onCreateNew();
        }}
      >
        <FaPlus aria-hidden="true" />
        {t("picker.newScenepack")}
      </button>

    </div>,
    document.body
  );
}
