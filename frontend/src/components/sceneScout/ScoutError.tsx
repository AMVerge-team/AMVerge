import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useUIStateStore } from "../../stores/UIStore";
import "./ScoutError.css";

/**
 * Inline error surface for Scene Scout. Clamps to two lines and appends a
 * "More" link that hover-underlines and opens Menu > Console, where the
 * full text (and the stack) lives because every scout error is logged there.
 */
export function ScoutError({ message, className = "" }: { message: string; className?: string }) {
  const { t } = useTranslation("scout");
  const openMenu = useUIStateStore((s) => s.openMenu);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [clamped, setClamped] = useState(false);

  // detect whether the two-line clamp actually cut anything, so "More" only shows when it's needed
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const check = () => setClamped(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [message]);

  return (
    <p className={`scout-error ${className}`.trim()} role="alert">
      <span ref={textRef} className="scout-error-text" title={message}>
        {message}
      </span>
      {clamped && (
        <>
          {" "}
          <button type="button" className="scout-error-more" onClick={() => openMenu("console")}>
            {t("error.more")}
          </button>
        </>
      )}
    </p>
  );
}

export default ScoutError;
