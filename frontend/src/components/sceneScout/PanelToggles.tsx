import type { CSSProperties } from "react";

import { useUIStateStore } from "../../stores/UIStore";

/** pads a toolbar row clear of the preview pane, so its controls end at the grid's right edge */
export function usePreviewPaneClearance(): CSSProperties | undefined {
  const previewCollapsed = useUIStateStore((s) => s.previewCollapsed);
  const previewSplitPct = useUIStateStore((s) => s.previewSplitPct);
  return previewCollapsed ? undefined : { paddingRight: `calc(max(280px, ${100 - previewSplitPct}%) + 10px)` };
}
