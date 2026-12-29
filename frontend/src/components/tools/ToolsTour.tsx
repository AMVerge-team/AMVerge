import { useCallback, useMemo } from "react";

import { useUIStateStore } from "../../stores/UIStore";
import { SpotlightTour, type TourStep } from "../common/SpotlightTour";

/** First-visit interactive walkthrough for the AI Tools modal (Upscale & Depth Map) */
export function ToolsTour() {
  const setTourSeen = useUIStateStore((s) => s.setTourSeen);

  const finish = useCallback(() => {
    setTourSeen("tools", true);
  }, [setTourSeen]);

  const steps = useMemo<TourStep[]>(
    () => [
      {
        id: "tabs",
        targets: ["tabs"],
        title: "1. Choose a Tool",
        body: (
          <>
            Switch between <b>Upscale</b> (AI super-resolution) and <b>Depth Map</b> (per-frame depth pass). Everything
            runs <b>100% locally</b> on your machine.
          </>
        ),
      },
      {
        id: "viewer",
        targets: ["viewer"],
        title: "2. Load a Clip & Compare",
        body: (
          <>
            Drop any video here, click to pick a file, or right-click any clip in Library or Scene Scout and choose{" "}
            <b>Open in Tools</b>. During rendering you'll see live frames, and once done both players play side by side
            in sync.
          </>
        ),
      },
      {
        id: "settings",
        targets: ["settings"],
        title: "3. Model & Options",
        body: (
          <>
            Pick your AI model and quality settings (or colormap and grayscale for Depth Map). Changing any setting
            clears the current preview so you never export a stale result.
          </>
        ),
      },
      {
        id: "actions",
        targets: ["actions"],
        title: "4. Generate vs Export",
        body: (
          <>
            Click <b>Generate</b> to render a temporary preview in cache. Nothing is saved to your folders until you
            click <b>Export</b>.
          </>
        ),
      },
    ],
    []
  );

  return (
    <SpotlightTour
      steps={steps}
      dataAttr="data-tools-tour"
      ariaLabel="AI Tools walkthrough"
      cardWidth={360}
      onFinish={finish}
      labels={{
        finish: "Got it",
      }}
    />
  );
}

export default ToolsTour;
