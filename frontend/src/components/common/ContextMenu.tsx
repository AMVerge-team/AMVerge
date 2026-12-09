import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeToClose } from "./useEscapeToClose";
import { useContextMenuStore, type ContextMenuId } from "../../stores/contextMenuStore";

const VIEWPORT_MARGIN = 8;

type ContextMenuProps = {
  id: ContextMenuId;
  x: number;
  y: number;
  onClose: () => void;
  className?: string;
  children: React.ReactNode;
};

export default function ContextMenu({
  id,
  x,
  y,
  onClose,
  className,
  children,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const activeMenu = useContextMenuStore((s) => s.activeMenu);
  const claimedRef = useRef(false);

  const [pos, setPos] = useState<{ left: number; top: number }>({ left: x, top: y });

  useLayoutEffect(() => {
    useContextMenuStore.getState().openContextMenu(id);
    claimedRef.current = true;
    return () => {
      claimedRef.current = false;
      useContextMenuStore.getState().closeContextMenu(id);
    };
  }, [id]);

  useEffect(() => {
    if (claimedRef.current && useContextMenuStore.getState().activeMenu !== id) {
      onCloseRef.current();
    }
  }, [activeMenu, id]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = x;
    let top = y;

    if (left + rect.width > vw - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, x - rect.width);
    }
    if (left + rect.width > vw - VIEWPORT_MARGIN) {
      left = Math.max(VIEWPORT_MARGIN, vw - rect.width - VIEWPORT_MARGIN);
    }
    if (top + rect.height > vh - VIEWPORT_MARGIN) {
      top = Math.max(VIEWPORT_MARGIN, y - rect.height);
    }
    if (top + rect.height > vh - VIEWPORT_MARGIN) {
      top = Math.max(VIEWPORT_MARGIN, vh - rect.height - VIEWPORT_MARGIN);
    }

    left = Math.max(VIEWPORT_MARGIN, left);
    top = Math.max(VIEWPORT_MARGIN, top);
    setPos({ left, top });
  }, [x, y]);

  useEscapeToClose(() => onCloseRef.current(), true);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const el = menuRef.current;
      if (el && el.contains(e.target as Node)) return;
      onCloseRef.current();
    };
    const onBlur = () => onCloseRef.current();
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  return createPortal(
    <div
      ref={menuRef}
      className={className ? `episode-context-menu ${className}` : "episode-context-menu"}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body
  );
}
