import { useCallback, useEffect, useRef, useState } from "react";

const POPUP_HIDE_DELAY_MS = 180;

type UseHoverPopupOptions = {
  onDragEnd?: () => void;
};

/** manages hover/focus open state and drag-safe auto-dismiss for player popups */
export function useHoverPopup(options?: UseHoverPopupOptions) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const onDragEndRef = useRef(options?.onDragEnd);
  onDragEndRef.current = options?.onDragEnd;

  const cancelHide = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const show = useCallback(() => {
    cancelHide();
    setOpen(true);
  }, [cancelHide]);

  const scheduleHide = useCallback(() => {
    cancelHide();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      if (draggingRef.current) return;
      setOpen(false);
    }, POPUP_HIDE_DELAY_MS);
  }, [cancelHide]);

  const startDrag = useCallback(() => {
    draggingRef.current = true;
    cancelHide();
  }, [cancelHide]);

  useEffect(() => cancelHide, [cancelHide]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    const onPointerUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      onDragEndRef.current?.();
      if (!containerRef.current?.matches(":hover")) scheduleHide();
    };
    document.addEventListener("pointerup", onPointerUp);
    return () => document.removeEventListener("pointerup", onPointerUp);
  }, [scheduleHide]);

  return {
    open,
    setOpen,
    containerRef,
    show,
    scheduleHide,
    startDrag,
  };
}
