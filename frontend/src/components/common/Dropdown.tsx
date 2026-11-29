import { useState, useRef, useEffect, useLayoutEffect, type ReactNode } from "react";
import { FaChevronDown } from '../icons/animated';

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
  className?: string;
  disabled?: boolean;
  preferredDirection?: "auto" | "up" | "down";
  showTriggerDescription?: boolean;
}

export default function Dropdown<T extends string | number>({
  options,
  value,
  onChange,
  className = "",
  disabled = false,
  preferredDirection = "auto",
  showTriggerDescription = true,
}: DropdownProps<T>) {
  const [isOpen, setIsOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selectedOption = options.find((opt) => opt.value === value);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      // use capture phase so modals that call stopPropagation() on mousedown still close open dropdowns
      document.addEventListener("mousedown", handleClickOutside, true);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside, true);
    };
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen) return;

    const recalculateDirection = () => {
      const container = containerRef.current;
      const menu = menuRef.current;
      if (!container || !menu) return;

      const viewportHeight = window.innerHeight;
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
    };

    recalculateDirection();
    window.addEventListener("resize", recalculateDirection);
    window.addEventListener("scroll", recalculateDirection, true);
    return () => {
      window.removeEventListener("resize", recalculateDirection);
      window.removeEventListener("scroll", recalculateDirection, true);
    };
  }, [isOpen, options.length, preferredDirection]);

  const toggleDropdown = () => {
    if (!disabled) setIsOpen(!isOpen);
  };

  const handleSelect = (val: T) => {
    onChange(val);
    setIsOpen(false);
  };

  const renderOptionContent = (option: DropdownOption<T>, isTrigger = false) => (
    <div className={`dropdown-item-content${option.description && (!isTrigger || showTriggerDescription) ? " has-description" : ""}`}>
      <div className="dropdown-item-main">
        {option.icon && <span className="dropdown-item-icon">{option.icon}</span>}
        <span className="dropdown-item-label">{option.label}</span>
        {!isTrigger && option.trailingLabel && <span className="dropdown-item-trailing">{option.trailingLabel}</span>}
      </div>
      {option.description && (!isTrigger || showTriggerDescription) && (
        <span className="dropdown-item-description">{option.description}</span>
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
      <div className="dropdown-trigger" onClick={toggleDropdown}>
        {selectedOption ? (
          <div className={`dropdown-value${selectedOption.description && showTriggerDescription ? " rich" : ""}`}>
            {renderOptionContent(selectedOption, true)}
          </div>
        ) : (
          <span className="dropdown-value">{String(value)}</span>
        )}
        {/* the arrow animates its own turn from the open state; a css rotation on top doubled it into a full spin */}
        <FaChevronDown className={`dropdown-icon${isOpen ? " is-open" : ""}`} open={isOpen} />
      </div>

      {isOpen && (
        <div ref={menuRef} className="dropdown-menu">
          {options.map((option) => (
            <div
              key={option.value}
              className={`dropdown-item${option.value === value ? " active" : ""}${option.muted ? " is-muted" : ""}`}
              onClick={() => handleSelect(option.value)}
            >
              {renderOptionContent(option)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
