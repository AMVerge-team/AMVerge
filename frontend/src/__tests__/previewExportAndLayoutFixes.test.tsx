import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { DEFAULT_APP_STATE, useAppStateStore } from "../stores/appStore";
import { useWebpLoadingStore } from "../stores/webpLoadingStore";
import EpisodePanelTree from "../components/sidebar/episodePanel/EpisodePanelTree";
import type { EpisodeEntry, EpisodeFolder } from "../types/domain";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function extractAtRuleBlock(css: string, header: string): { index: number; body: string } {
  const index = css.indexOf(header);
  if (index === -1) return { index: -1, body: "" };
  const openBrace = css.indexOf("{", index + header.length);
  if (openBrace === -1) return { index, body: "" };
  let depth = 0;
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        return { index, body: css.slice(openBrace + 1, i) };
      }
    }
  }
  return { index, body: "" };
}

function makeEpisode(id: string, folderId: string | null): EpisodeEntry {
  return {
    id,
    displayName: `Episode ${id}`,
    videoPath: `/videos/${id}.mkv`,
    folderId,
    importedAt: 1700000000000,
    clips: [],
  };
}

describe("VIS-2 exportControls cascade and deep episode tree indentation", () => {
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    clearMocks();
    mockIPC(() => null, { shouldMockEvents: true });
    useAppStateStore.setState({
      ...DEFAULT_APP_STATE,
      liveImportEpisodeIds: [],
      reencodeQueue: [],
      selectedClipsByEpisode: {},
    });
    useWebpLoadingStore.setState({ pausedEpisodeId: null });
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container?.remove();
    container = null;
    clearMocks();
  });

  it("places @media (max-height: 640px) before @container previewContainer (min-width: 568px) so wide short viewports keep full-height export button", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const { readFileSync } = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync: (path: string, encoding: "utf8") => string;
    };
    const { resolve } = (await import(/* @vite-ignore */ pathSpec)) as {
      resolve: (...parts: string[]) => string;
    };
    const cwd = (globalThis as { process?: { cwd: () => string } }).process?.cwd() ?? ".";
    const exportControlsCss = readFileSync(
      resolve(cwd, "src/styles/home/preview/exportControls.css"),
      "utf8"
    );

    const mediaBlock = extractAtRuleBlock(exportControlsCss, "@media (max-height: 640px)");
    const containerBlock = extractAtRuleBlock(
      exportControlsCss,
      "@container previewContainer (min-width: 568px)"
    );

    expect(mediaBlock.index).toBeGreaterThan(-1);
    expect(containerBlock.index).toBeGreaterThan(-1);
    expect(mediaBlock.index).toBeLessThan(containerBlock.index);

    expect(mediaBlock.body).toMatch(/\.export-main-button\s*\{[^}]*height:\s*36px;/);
    expect(containerBlock.body).toMatch(/\.export-main-button\s*\{[^}]*height:\s*100%;/);
  });

  it("caps FolderRow and EpisodeRow indentation so deeply nested episodes never render left of their parent folder", () => {
    const depths = [0, 1, 2, 3, 4, 5, 6];
    const foldersByParentId = new Map<string | null, EpisodeFolder[]>();
    const episodesByFolderId = new Map<string, EpisodeEntry[]>();

    for (const d of depths) {
      const id = `folder-${d}`;
      const parentId = d === 0 ? null : `folder-${d - 1}`;
      const folder: EpisodeFolder = {
        id,
        name: `Depth ${d}`,
        parentId,
        isExpanded: true,
      };
      const siblings = foldersByParentId.get(parentId) ?? [];
      siblings.push(folder);
      foldersByParentId.set(parentId, siblings);
      episodesByFolderId.set(id, [makeEpisode(`ep-in-${d}`, id)]);
    }

    const root = createRoot(container!);
    act(() => {
      root.render(
        createElement(EpisodePanelTree, {
          rootEpisodes: [makeEpisode("ep-root", null)],
          foldersByParentId,
          episodesByFolderId,
          dropTarget: null,
          openedEpisodeId: null,
          selectedEpisodeId: null,
          selectedFolderId: null,
          multiSelectedIds: new Set<string>(),
          beginPointerDrag: () => () => {},
          handleEpisodeClick: () => () => {},
          handleClickWithOptionalDouble: () => () => {},
          openContextMenu: () => {},
          openFolderContextMenu: () => {},
          onOpenEpisode: () => {},
          onSelectFolder: () => {},
          onToggleFolderExpanded: () => {},
        })
      );
    });

    try {
      for (const d of depths) {
        const folderEl = container!.querySelector<HTMLElement>(`[data-folder-id="folder-${d}"]`);
        const epEl = container!.querySelector<HTMLElement>(`[data-episode-id="ep-in-${d}"]`);
        expect(folderEl).not.toBeNull();
        expect(epEl).not.toBeNull();

        const expectedFolderPad = 8 + Math.min(d, 4) * 10;
        const expectedEpisodePad = 8 + Math.min(d + 1, 4) * 10 + 14;
        const actualFolderPad = parseInt(folderEl!.style.paddingLeft, 10);
        const actualEpisodePad = parseInt(epEl!.style.paddingLeft, 10);

        expect(actualFolderPad).toBe(expectedFolderPad);
        expect(actualEpisodePad).toBe(expectedEpisodePad);
        expect(actualEpisodePad).toBeGreaterThan(actualFolderPad);
      }

      // Explicitly verify deep nesting (>= 5) stays capped and child episode remains to the right
      const folder5 = container!.querySelector<HTMLElement>('[data-folder-id="folder-5"]')!;
      const epIn5 = container!.querySelector<HTMLElement>('[data-episode-id="ep-in-5"]')!;
      expect(folder5.style.paddingLeft).toBe("48px");
      expect(epIn5.style.paddingLeft).toBe("62px");
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("preserves desktop sidebar proportions and frameless preview scrollbar outside narrow/short breakpoints", async () => {
    const fsSpec = "node:fs";
    const pathSpec = "node:path";
    const { readFileSync } = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync: (path: string, encoding: "utf8") => string;
    };
    const { resolve } = (await import(/* @vite-ignore */ pathSpec)) as {
      resolve: (...parts: string[]) => string;
    };
    const cwd = (globalThis as { process?: { cwd: () => string } }).process?.cwd() ?? ".";
    const sidebarCss = readFileSync(resolve(cwd, "src/styles/sidebar.css"), "utf8");
    const panelCss = readFileSync(resolve(cwd, "src/styles/home/preview/panel.css"), "utf8");
    const selectionBarTsx = readFileSync(
      resolve(cwd, "src/components/clipsGrid/SelectionActionBar.tsx"),
      "utf8"
    );

    const narrowSidebar = extractAtRuleBlock(sidebarCss, "@container sidebar (max-width: 260px)");
    expect(narrowSidebar.index).toBeGreaterThan(-1);
    const desktopSidebar = sidebarCss.slice(0, narrowSidebar.index);
    expect(desktopSidebar).toMatch(/\.sidebar-container\s*>\s*\.menu-buttons\s*\{[^}]*padding:\s*12px 20px 4px;/);
    expect(desktopSidebar).toMatch(/\.episode-panel,\s*\.sidebar-library\s*\{[^}]*padding:\s*8px 20px 20px;/);
    expect(desktopSidebar).toMatch(/\.episode-panel-title\s*\{[^}]*font-size:\s*16px;/);
    expect(desktopSidebar).toMatch(/\.episode-panel-action\.icon-only\s*\{[^}]*width:\s*30px;/);
    expect(narrowSidebar.body).toMatch(/\.sidebar-container\s*>\s*\.menu-buttons\s*\{[^}]*padding:\s*12px 12px 4px;/);
    expect(narrowSidebar.body).toMatch(/\.episode-panel-title\s*\{[^}]*font-size:\s*15px;/);

    const shortPreview = extractAtRuleBlock(panelCss, "@media (max-height: 760px)");
    expect(shortPreview.index).toBeGreaterThan(-1);
    const desktopPreview = panelCss.slice(0, shortPreview.index);
    expect(desktopPreview).toMatch(/\.preview-container\s*\{[^}]*scrollbar-width:\s*none;/);
    expect(desktopPreview).toMatch(/\.preview-container::-webkit-scrollbar\s*\{[^}]*display:\s*none;/);
    expect(panelCss).not.toContain(".preview-container::-webkit-scrollbar-thumb");
    expect(shortPreview.body).toMatch(/\.preview-container::-webkit-scrollbar\s*\{[^}]*width:\s*8px;/);

    expect(selectionBarTsx).toContain('"Other..."');
    expect(selectionBarTsx).toContain('"Other pack..."');
    expect(selectionBarTsx).not.toContain('"Other…"');
  });
});
