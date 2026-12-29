import { forwardRef, useEffect, useRef, useState, type HTMLAttributes } from "react";

const MARQUEE_START_DELAY_MS = 500;
const MARQUEE_END_PAUSE_MS = 500;
const MARQUEE_SPEED_PX_PER_SEC = 42;

interface HoverMarqueeTextProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  text: string;
  className?: string;
  /**
   * when provided, parent controls hover state (e.g. hovering the entire dropdown trigger or option row).
   * when omitted, hovering this element itself (or its closest `hovertargetselector` ancestor) drives scrolling.
   */
  hovered?: boolean;
  hoverTargetSelector?: string;
}

/**
 * single-line text that truncates with ellipsis at rest, and on hover waits 0.5s,
 * smoothly scrolls to reveal the hidden tail, pauses 0.5s at the end, then resets and repeats.
 */
const HoverMarqueeText = forwardRef<HTMLSpanElement, HoverMarqueeTextProps>(function HoverMarqueeText(
  {
    text,
    className = "",
    hovered,
    hoverTargetSelector,
    ...rest
  },
  forwardedRef
) {
  const outerRef = useRef<HTMLSpanElement | null>(null);
  const innerRef = useRef<HTMLSpanElement>(null);
  const [selfHovered, setSelfHovered] = useState(false);
  const [scrolling, setScrolling] = useState(false);

  const setOuterRef = (node: HTMLSpanElement | null) => {
    outerRef.current = node;
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  };

  const activeHover = hovered !== undefined ? hovered : selfHovered;

  useEffect(() => {
    if (hovered !== undefined) return;
    const outer = outerRef.current;
    if (!outer) return;
    const target = hoverTargetSelector ? outer.closest(hoverTargetSelector) ?? outer : outer;

    const onEnter = () => setSelfHovered(true);
    const onLeave = () => setSelfHovered(false);

    target.addEventListener("mouseenter", onEnter);
    target.addEventListener("mouseleave", onLeave);
    return () => {
      target.removeEventListener("mouseenter", onEnter);
      target.removeEventListener("mouseleave", onLeave);
      setSelfHovered(false);
    };
  }, [hovered, hoverTargetSelector]);

  useEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!activeHover || !outer || !inner) {
      if (inner) inner.style.transform = "";
      setScrolling(false);
      return;
    }

    const overflow = Math.ceil(inner.scrollWidth - outer.clientWidth);
    if (overflow <= 2) {
      inner.style.transform = "";
      setScrolling(false);
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let timerId = 0;

    const resetTransform = () => {
      if (innerRef.current) innerRef.current.style.transform = "";
    };

    const runCycle = () => {
      if (cancelled) return;
      resetTransform();
      setScrolling(false);

      timerId = window.setTimeout(() => {
        if (cancelled) return;
        const currentOuter = outerRef.current;
        const currentInner = innerRef.current;
        if (!currentOuter || !currentInner) return;
        const dist = Math.ceil(currentInner.scrollWidth - currentOuter.clientWidth);
        if (dist <= 2) return;

        setScrolling(true);
        const durationMs = Math.max(400, (dist / MARQUEE_SPEED_PX_PER_SEC) * 1000);
        const startTime = performance.now();

        const step = (now: number) => {
          if (cancelled || !innerRef.current) return;
          const progress = Math.min(1, (now - startTime) / durationMs);
          innerRef.current.style.transform = `translateX(${-dist * progress}px)`;
          if (progress < 1) {
            rafId = window.requestAnimationFrame(step);
          } else {
            timerId = window.setTimeout(() => {
              if (!cancelled) runCycle();
            }, MARQUEE_END_PAUSE_MS);
          }
        };

        rafId = window.requestAnimationFrame(step);
      }, MARQUEE_START_DELAY_MS);
    };

    runCycle();

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      window.cancelAnimationFrame(rafId);
      resetTransform();
      setScrolling(false);
    };
  }, [activeHover, text]);

  return (
    <span
      {...rest}
      ref={setOuterRef}
      className={`${className}${scrolling ? " is-marquee-scrolling" : ""}`.trim()}
    >
      <span ref={innerRef} className="hover-marquee-inner">
        {text}
      </span>
    </span>
  );
});

export default HoverMarqueeText;
