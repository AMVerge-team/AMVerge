import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export type TourStep = {
  id: string;
  /** Anchor values to highlight; first visible element wins, empty array centers the card */
  targets: string[];
  title: string;
  body: ReactNode;
  /** Omitted when none of its targets are currently visible */
  optional?: boolean;
  /** Lets pointer events pass through only to the highlighted target */
  interactive?: boolean;
  /** Hide Next/Finish button for this step (when the user advances by performing an action) */
  hideNext?: boolean;
  /** Hide Back button for this step */
  hideBack?: boolean;
  /** Scroll the target element into view before locking the highlight box */
  scrollIntoView?: boolean;
  /** Optional hook to prepare UI state (open sidebar, modal, tab, etc.) before measuring */
  onEnter?: () => void;
  /** Optional: run the step's action when Next is clicked (for interactive steps that advance via UI state) */
  onNext?: () => void;
};

export type SpotlightTourLabels = {
  skip?: string;
  back?: string;
  next?: string;
  finish?: string;
};

export type SpotlightTourProps = {
  steps: TourStep[];
  /** Attribute name used to locate targets, e.g. "data-tour" or "data-scout-tour" */
  dataAttr?: string;
  ariaLabel: string;
  onFinish: () => void;
  /** Optional controlled step index (for tours that auto-advance on external UI state) */
  index?: number;
  onIndexChange?: (index: number) => void;
  /** Optional gate that delays target measurement until sandbox/modal UI is mounted */
  canMeasure?: () => boolean;
  /** Disable ArrowRight/ArrowLeft/Enter keyboard navigation (e.g. when typing in inputs) */
  disableArrowKeys?: boolean;
  /** Override default 340px card width */
  cardWidth?: number;
  labels?: SpotlightTourLabels;
};

type Box = { top: number; left: number; width: number; height: number };

const PAD = 6;
const GAP = 14;
const MARGIN = 12;

function findTargetElement(targets: string[], dataAttr: string): HTMLElement | null {
  for (const target of targets) {
    const nodes = document.querySelectorAll(`[${dataAttr}="${target}"]`);
    for (const node of nodes) {
      const el = node as HTMLElement;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}

// right of the target, else left, else below, else above, always kept on screen
function placeCard(box: Box | null, w: number, h: number) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (!box) return { left: (vw - w) / 2, top: (vh - h) / 2 };
  const clampTop = (t: number) => Math.min(Math.max(t, MARGIN), vh - h - MARGIN);
  const clampLeft = (l: number) => Math.min(Math.max(l, MARGIN), vw - w - MARGIN);
  if (box.left + box.width + GAP + w <= vw - MARGIN) {
    return { left: box.left + box.width + GAP, top: clampTop(box.top) };
  }
  if (box.left - GAP - w >= MARGIN) {
    return { left: box.left - GAP - w, top: clampTop(box.top) };
  }
  if (box.top + box.height + GAP + h <= vh - MARGIN) {
    return { left: clampLeft(box.left), top: box.top + box.height + GAP };
  }
  return { left: clampLeft(box.left), top: clampTop(box.top - GAP - h) };
}

/** Reusable spotlight walkthrough overlay with rAF target tracking, interactive cutouts, and keyboard nav */
export function SpotlightTour({
  steps: rawSteps,
  dataAttr = "data-tour",
  ariaLabel,
  onFinish,
  index: controlledIndex,
  onIndexChange,
  canMeasure,
  disableArrowKeys = false,
  cardWidth,
  labels,
}: SpotlightTourProps) {
  const [internalIndex, setInternalIndex] = useState(0);
  const index = controlledIndex ?? internalIndex;
  const setIndex = (nextIndex: number) => {
    if (onIndexChange) onIndexChange(nextIndex);
    else setInternalIndex(nextIndex);
  };

  const [box, setBox] = useState<Box | null>(null);
  // the highlight waits for its first stable measurement before appearing; later steps keep gliding
  const [highlightPlaced, setHighlightPlaced] = useState(false);
  const highlightPlacedRef = useRef(false);
  const [cardSize, setCardSize] = useState({ w: cardWidth ?? 340, h: 180 });
  const [placed, setPlaced] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  const steps = rawSteps.filter((s) => !s.optional || findTargetElement(s.targets, dataAttr));
  const clampedIndex = Math.max(0, Math.min(index, steps.length - 1));
  const step = steps[clampedIndex];
  const last = clampedIndex >= steps.length - 1;

  const goTo = (nextIndex: number) => {
    const clamped = Math.max(0, Math.min(steps.length - 1, nextIndex));
    steps[clamped]?.onEnter?.();
    setIndex(clamped);
  };

  const next = () => {
    if (last) {
      onFinish();
      return;
    }
    // an interactive step with an onNext runs its action (which advances the tour via UI state)
    if (step?.onNext) {
      step.onNext();
      return;
    }
    goTo(clampedIndex + 1);
  };
  const back = () => goTo(clampedIndex - 1);

  // Run initial step's onEnter once on mount
  const didInitRef = useRef(false);
  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    steps[clampedIndex]?.onEnter?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow the target while layout settles, modals animate, or window resizes
  useEffect(() => {
    if (!step || step.targets.length === 0) {
      highlightPlacedRef.current = false;
      setHighlightPlaced(false);
      setBox(null);
      return;
    }

    let frame = 0;
    let prev = "";
    let scrolledForStep = false;
    let stableFrames = 0;

    const tick = () => {
      if (canMeasure && !canMeasure()) {
        frame = requestAnimationFrame(tick);
        return;
      }
      const el = findTargetElement(step.targets, dataAttr);
      if (el) {
        if (step.scrollIntoView && !scrolledForStep) {
          el.scrollIntoView({ block: "center", behavior: "auto" });
          scrolledForStep = true;
        }
        const modalShell = el.closest(".app-modal, .quick-menu-dialog");
        const modalAnimating =
          modalShell?.getAnimations().some((anim) => anim.playState === "running") ?? false;
        if (!modalAnimating) {
          const r = el.getBoundingClientRect();
          const found: Box = {
            top: r.top - PAD,
            left: r.left - PAD,
            width: r.width + PAD * 2,
            height: r.height + PAD * 2,
          };
          const key = JSON.stringify(found);
          if (!highlightPlacedRef.current) {
            // hold both box and highlight until the target rect stops moving, then mount
            // the highlight cleanly at its final coordinates instead of gliding in
            if (key === prev) {
              stableFrames += 1;
              if (stableFrames >= 3) {
                highlightPlacedRef.current = true;
                setHighlightPlaced(true);
                setBox(found);
              }
            } else {
              prev = key;
              stableFrames = 1;
            }
          } else if (key !== prev) {
            prev = key;
            setBox(found);
          }
        }
      } else if (prev !== "null") {
        prev = "null";
        stableFrames = 0;
        setBox(null);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [step, dataAttr, canMeasure]);

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (el) setCardSize({ w: el.offsetWidth, h: el.offsetHeight });
  }, [step]);

  // Reveal the card shortly after first target is measured so it never slides in from (0, 0)
  useEffect(() => {
    if (placed) return;
    const timer = window.setTimeout(() => setPlaced(true), box ? 60 : 400);
    return () => window.clearTimeout(timer);
  }, [box, placed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onFinish();
      } else if (!disableArrowKeys && (e.key === "ArrowRight" || e.key === "Enter")) {
        if (!step?.hideNext || step?.onNext) next();
        else return;
      } else if (!disableArrowKeys && e.key === "ArrowLeft") {
        if (!step?.hideBack && clampedIndex > 0) back();
        else return;
      } else {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!step) return null;

  const pos = placeCard(box, cardSize.w, cardSize.h);
  const interactiveHole = Boolean(step.interactive && box && highlightPlaced);

  return createPortal(
    <div
      className={`spotlight-tour${interactiveHole ? " is-interactive" : ""}`}
      role="dialog"
      aria-modal={!interactiveHole}
      aria-label={ariaLabel}
    >
      {interactiveHole && box ? (
        <>
          <div className="spotlight-tour-shield" style={{ top: 0, left: 0, right: 0, height: Math.max(0, box.top) }} />
          <div
            className="spotlight-tour-shield"
            style={{ top: Math.max(0, box.top), left: 0, width: Math.max(0, box.left), height: box.height }}
          />
          <div
            className="spotlight-tour-shield"
            style={{ top: Math.max(0, box.top), left: box.left + box.width, right: 0, height: box.height }}
          />
          <div
            className="spotlight-tour-shield"
            style={{ top: box.top + box.height, left: 0, right: 0, bottom: 0 }}
          />
        </>
      ) : null}

      {/* distinct keys so React mounts a fresh highlight node at box instead of reusing
          spotlight-tour-dim (inset: 0) and CSS-transitioning it from top-left (0, 0) */}
      {box && highlightPlaced ? (
        <div key="highlight" className="spotlight-tour-highlight" style={box} />
      ) : (
        <div key="dim" className="spotlight-tour-dim" />
      )}

      <div
        ref={cardRef}
        className={`spotlight-tour-card${placed ? "" : " is-placing"}`}
        style={cardWidth ? { ...pos, width: cardWidth } : pos}
      >
        <h3 className="spotlight-tour-title">{step.title}</h3>
        <div className="spotlight-tour-body">{step.body}</div>

        <div className="spotlight-tour-footer">
          <span className="spotlight-tour-count">
            {clampedIndex + 1} / {steps.length}
          </span>
          <div className="spotlight-tour-actions">
            {!last && (
              <button type="button" className="spotlight-tour-btn is-ghost" onClick={onFinish}>
                {labels?.skip ?? "Skip"}
              </button>
            )}
            {clampedIndex > 0 && !step.hideBack && (
              <button type="button" className="spotlight-tour-btn" onClick={back}>
                {labels?.back ?? "Back"}
              </button>
            )}
            {(!step.hideNext || step.onNext) && (
              <button type="button" className="spotlight-tour-btn is-primary" onClick={next}>
                {last ? (labels?.finish ?? "Got it") : (labels?.next ?? "Next")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

export default SpotlightTour;
