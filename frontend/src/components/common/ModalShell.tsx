import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FaTimes } from '../icons/animated';

import Tooltip from "./Tooltip";
import { useEscapeToClose } from "./useEscapeToClose";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled):not([type='hidden'])",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

const BLOCKING_OVERLAY_SELECTOR =
  ".crop-modal-overlay, .pxm-overlay, .episode-modal-overlay";

const PORTALED_POPOVER_SELECTOR =
  ".scout-queue-import-menu, .scout-queue-library-popover, .episode-context-menu, .dropdown-menu.is-portal";

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute("inert") && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"
  );
}

type ModalShellProps = {
  open: boolean;
  onClose: () => void;
  label: string;
  className?: string;
  children: ReactNode;
};

/** full-screen overlay for the settings and menu modals */
export default function ModalShell({
  open,
  onClose,
  label,
  className,
  children,
}: ModalShellProps) {
  const { t } = useTranslation("shell");
  const [contentReady, setContentReady] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  useEscapeToClose(onClose, open);

  useEffect(() => {
    if (!open) {
      setContentReady(false);
      return;
    }
    const frame = requestAnimationFrame(() => setContentReady(true));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // trap keyboard focus inside the topmost modal and restore focus to the trigger on close
  useEffect(() => {
    if (!open) return;

    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) {
      dialog.focus({ preventScroll: true });
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const currentDialog = dialogRef.current;
      if (!currentDialog) return;

      // defer to any nested modal mounted above this dialog
      const openDialogs = document.querySelectorAll<HTMLElement>("[role='dialog'][aria-modal='true']");
      if (openDialogs.length > 0 && openDialogs[openDialogs.length - 1] !== currentDialog) return;

      // bail out when a higher blocking overlay is mounted above this modal
      if (document.querySelector(BLOCKING_OVERLAY_SELECTOR)) return;

      const active = document.activeElement as HTMLElement | null;

      // allow keyboard navigation inside portaled menus/popovers opened from this modal
      if (active?.closest(PORTALED_POPOVER_SELECTOR)) return;

      const focusable = getFocusableElements(currentDialog);
      if (focusable.length === 0) {
        e.preventDefault();
        currentDialog.focus({ preventScroll: true });
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (!active || !currentDialog.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (e.shiftKey) {
        if (active === first || active === currentDialog) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="app-modal-overlay"
      // target check, not stoppropagation, which would also stop the native event outside-click handlers need
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`app-modal${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
      >
        <Tooltip content={t("common:close")}>
          <button
            type="button"
            className="app-modal-close"
            onClick={onClose}
            aria-label={t("modal.closeLabel", { label: label.toLowerCase() })}
          >
            <FaTimes aria-hidden="true" />
          </button>
        </Tooltip>
        {contentReady ? children : null}
      </div>
    </div>
  );
}
