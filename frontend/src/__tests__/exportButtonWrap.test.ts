import { afterEach, describe, expect, it } from "vitest";

type NodeFs = {
  readFileSync: (path: URL, encoding: "utf8") => string;
};

async function readStyleFile(relPath: string): Promise<string> {
  const fsSpecifier = "node:fs";
  const fs = (await import(/* @vite-ignore */ fsSpecifier)) as NodeFs;
  return fs.readFileSync(new URL(relPath, import.meta.url), "utf8");
}

function stripAtContainerBlocks(css: string): string {
  // jsdom's CSSOM parser ignores @container rules, so keep top-level rules intact for computed-style checks
  return css.replace(/@container\s+[^{]+\{[\s\S]*?\n\}/g, "");
}

describe(".buttons and .export-main-button text wrapping", () => {
  const styleNodes: HTMLStyleElement[] = [];
  const domNodes: HTMLElement[] = [];

  afterEach(() => {
    for (const el of domNodes.splice(0)) el.remove();
    for (const st of styleNodes.splice(0)) st.remove();
  });

  it("imports exportControls.css after base.css so .export-main-button overrides .buttons white-space", async () => {
    const [indexCss, baseCss, exportControlsCss] = await Promise.all([
      readStyleFile("../styles/index.css"),
      readStyleFile("../styles/base.css"),
      readStyleFile("../styles/home/preview/exportControls.css"),
    ]);

    const basePos = indexCss.indexOf('./base.css"');
    const exportControlsPos = indexCss.indexOf('./home/preview/exportControls.css"');
    expect(basePos).toBeGreaterThan(-1);
    expect(exportControlsPos).toBeGreaterThan(basePos);

    const style = document.createElement("style");
    style.textContent = `${baseCss}\n${stripAtContainerBlocks(exportControlsCss)}`;
    document.head.appendChild(style);
    styleNodes.push(style);

    const plainBtn = document.createElement("button");
    plainBtn.className = "buttons";
    plainBtn.textContent = "Cancel";
    document.body.appendChild(plainBtn);
    domNodes.push(plainBtn);

    const exportBtn = document.createElement("button");
    exportBtn.className = "buttons export-main-button";
    exportBtn.textContent = "Export All (12 clips · 3 eps)";
    document.body.appendChild(exportBtn);
    domNodes.push(exportBtn);

    expect(window.getComputedStyle(plainBtn).whiteSpace).toBe("nowrap");
    expect(window.getComputedStyle(exportBtn).whiteSpace).toBe("normal");
  });
});
