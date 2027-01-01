import { useState, useRef, useEffect, useLayoutEffect, useCallback, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FaChevronDown } from '../icons/animated';
import HoverMarqueeText from "./HoverMarqueeText";

export interface DropdownOption<T> {
  value: T;
  label: string;
  description?: string;
  trailingLabel?: string;
  icon?: ReactNode;
  muted?: boolean;
}

interface DropdownProps<T> {
  options: DropdownOption<T>[];
  value: T;
  onChange: (value: T) => void;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  disabled?: boolean;
  preferredDirection?: "auto" | "up" | "down";
  showTriggerDescription?: boolean;
  /** render menu in document.body so scrolled containers never clip it */
  portal?: boolean;
  /** fallback label shown when no option matches `value` (e.g. empty disabled picker) */
  placeholder?: string;
  /** optional footer rendered at the bottom of the dropdown menu */
  footer?: (close: () => void) => ReactNode;
}

export default function Dropdown<T extends string | number>({
  options,
  value,
  onChange,
  onOpenChange,
  className = "",
  disabled = false,
  preferredDirection = "auto",
  showTriggerDescription = true,
  portal = false,
  placeholder,
  footer,
}: DropdownProps<T>) {
  const [isOpen, setIsOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const [portalStyle, setPortalStyle] = useState<CSSProperties | undefined>(undefined);
  const [triggerHovered, setTriggerHovered] = useState(false);
  const [hoveredItemValue, setHoveredItemValue] = useState<T | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const setOpen = useCallback((next: boolean) => {
    if (isOpenRef.current === next) return;
    isOpenRef.current = next;
    setIsOpen(next);
    onOpenChangeRef.current?.(next);
  }, []);

  const selectedOption = options.find((opt) => opt.value === value);

  useEffect(() => {
    if (!isOpen) {
      setHoveredItemValue(null);
      setPortalStyle(undefined);
    }
  }, [isOpen]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };

    if (isOpen) {
      // use capture phase so modals that call stoppropagation() on mousedown still close open dropdowns
      document.addEventListener("mousedown", handleClickOutside, true);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside, true);
    };
  }, [isOpen, setOpen]);

  useLayoutEffect(() => {
    if (!isOpen) return;

    const recalculateDirection = () => {
      const container = containerRef.current;
      const menu = menuRef.current;
      if (!container || !menu) return;

      const viewportHeight = window.innerHeight;
      const viewportWidth = window.innerWidth;
      const rect = container.getBoundingClientRect();
      const gap = 6;
      const viewportPadding = 12;
      const spaceBelow = viewportHeight - rect.bottom - gap - viewportPadding;
      const spaceAbove = rect.top - gap - viewportPadding;
      const preferredHeight = Math.min(menu.scrollHeight, 420);

      let shouldOpenUp = spaceBelow < preferredHeight && spaceAbove > spaceBelow;
      if (preferredDirection === "up") shouldOpenUp = true;
      if (preferredDirection === "down") shouldOpenUp = false;

      setOpenUp(shouldOpenUp);

      if (portal) {
        // match the trigger's exact width so menu edges sit flush with the button
        const menuWidth = Math.max(rect.width, 96);
        const left = Math.max(
          viewportPadding,
          Math.min(rect.right - menuWidth, viewportWidth - menuWidth - viewportPadding)
        );
        setPortalStyle({
          position: "fixed",
          left,
          right: "auto",
          width: menuWidth,
          top: shouldOpenUp ? "auto" : rect.bottom + gap,
          bottom: shouldOpenUp ? viewportHeight - rect.top + gap : "auto",
          zIndex: 10050,
        });
      }
    };

    recalculateDirection();
    window.addEventListener("resize", recalculateDirection);
    window.addEventListener("scroll", recalculateDirection, true);
    return () => {
      window.removeEventListener("resize", recalculateDirection);
      window.removeEventListener("scroll", recalculateDirection, true);
    };
  }, [isOpen, options.length, preferredDirection, portal]);

  const toggleDropdown = () => {
    if (!disabled) setOpen(!isOpenRef.current);
  };

  const handleSelect = (val: T) => {
    onChange(val);
    setOpen(false);
  };

  const renderOptionContent = (option: DropdownOption<T>, isTrigger = false, hovered = false) => (
    <div className={`dropdown-item-content${option.description && (!isTrigger || showTriggerDescription) ? " has-description" : ""}`}>
      <div className="dropdown-item-main">
        {option.icon && <span className="dropdown-item-icon">{option.icon}</span>}
        <HoverMarqueeText text={option.label} className="dropdown-item-label" hovered={hovered} />
        {!isTrigger && option.trailingLabel && <span className="dropdown-item-trailing">{option.trailingLabel}</span>}
      </div>
      {option.description && (!isTrigger || showTriggerDescription) && (
        <HoverMarqueeText text={option.description} className="dropdown-item-description" hovered={hovered} />
      )}
    </div>
  );

  return (
    <div
      ref={containerRef}
      className={`custom-dropdown ${className} ${isOpen ? "open" : ""} ${openUp ? "open-up" : ""} ${
        disabled ? "disabled" : ""
      }`}
    >
      <div
        className="dropdown-trigger"
        onClick={toggleDropdown}
        onMouseEnter={() => setTriggerHovered(true)}
        onMouseLeave={() => setTriggerHovered(false)}
      >
        {selectedOption ? (
          <div className={`dropdown-value${selectedOption.description && showTriggerDescription ? " rich" : ""}`}>
            {renderOptionContent(selectedOption, true, triggerHovered)}
          </div>
        ) : (
          <HoverMarqueeText text={placeholder ?? String(value)} className="dropdown-value" hovered={triggerHovered} />
        )}
        {/* the arrow animates its own turn from the open state; a css rotation on top doubled it into a full spin */}
        <FaChevronDown className={`dropdown-icon${isOpen ? " is-open" : ""}`} open={isOpen} />
      </div>

      {isOpen &&
        (() => {
          const menuNode = (
            <div
              ref={menuRef}
              className={`dropdown-menu${portal ? ` is-portal${className ? ` ${className}-menu` : ""}` : ""}${openUp ? " open-up" : ""}`}
              style={portal ? (portalStyle ?? { position: "fixed", left: -9999, top: 0, right: "auto", width: "max-content", visibility: "hidden" }) : undefined}
            >
              {options.map((option) => (
                <div
                  key={option.value}
                  className={`dropdown-item${option.value === value ? " active" : ""}${option.muted ? " is-muted" : ""}`}
                  onClick={() => handleSelect(option.value)}
                  onMouseEnter={() => setHoveredItemValue(option.value)}
                  onMouseLeave={() => setHoveredItemValue((cur) => (cur === option.value ? null : cur))}
                >
                  {renderOptionContent(option, false, hoveredItemValue === option.value)}
                </div>
              ))}
              {footer && (
                <div className="dropdown-footer">
                  {footer(() => setOpen(false))}
                </div>
              )}
            </div>
          );
          return portal ? createPortal(menuNode, document.body) : menuNode;
        })()}
    </div>
  );
}
