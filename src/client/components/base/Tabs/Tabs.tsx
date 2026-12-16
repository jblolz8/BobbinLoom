import React, { useCallback, useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "../Icon/Icon";
import "./Tabs.css";

export type TabItem<T extends string = string> = {
  id: T;
  label: React.ReactNode;
  icon?: IconName;
  badge?: React.ReactNode;
  disabled?: boolean;
  title?: string;
};

export type TabsVariant =
  | "underline"
  | "pill"
  | "enclosed"
  | "segmented"
  | "sidebar";

export type TabsProps<T extends string = string> = {
  tabs: TabItem<T>[];
  activeTab?: T | null;
  onChange: (tabId: T) => void;
  variant?: TabsVariant;
  size?: "sm" | "md";
  fullWidth?: boolean;
  sticky?: boolean;
  /** Invoke `onChange` even when clicking the already-active tab. */
  allowReselect?: boolean;
  /** Overlay zero-footprint edge-fade overflow arrows on horizontal variants. */
  scrollArrows?: boolean;
  /** Scroll the active tab toward center when activeTab changes or on overflowing mount. Defaults to `Boolean(scrollArrows)`. */
  autoScrollActive?: boolean;
  className?: string;
  ariaLabel?: string;
};

export interface TabPanelProps extends React.HTMLAttributes<HTMLDivElement> {
  active: boolean;
  children?: React.ReactNode;
}

export const TabPanel = React.forwardRef<HTMLDivElement, TabPanelProps>(
  function TabPanel({ active, className = "", children, ...props }, ref) {
    return (
      <div
        ref={ref}
        role="tabpanel"
        hidden={!active}
        className={["base-tab-panel", className].filter(Boolean).join(" ")}
        {...props}
      >
        {children}
      </div>
    );
  },
);

const OVERFLOW_THRESHOLD_PX = 2;

function TabsRoot<T extends string = string>({
  tabs,
  activeTab,
  onChange,
  variant = "underline",
  size = "md",
  fullWidth = false,
  sticky = false,
  allowReselect = false,
  scrollArrows = false,
  autoScrollActive,
  className = "",
  ariaLabel,
}: TabsProps<T>) {
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const leftArrowRef = useRef<HTMLButtonElement | null>(null);
  const rightArrowRef = useRef<HTMLButtonElement | null>(null);
  const showScrollShell = Boolean(scrollArrows) && variant !== "sidebar";
  const shouldAutoScrollActive = autoScrollActive ?? Boolean(scrollArrows);
  const hasActiveTab =
    activeTab != null && tabs.some((tab) => tab.id === activeTab);
  const needsResizeObserver =
    showScrollShell || (shouldAutoScrollActive && variant !== "sidebar");
  const pendingCenterRef = useRef(false);
  const [overflow, setOverflow] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });

  useEffect(() => {
    if (!overflow.left && document.activeElement === leftArrowRef.current) {
      leftArrowRef.current?.blur();
    }
    if (!overflow.right && document.activeElement === rightArrowRef.current) {
      rightArrowRef.current?.blur();
    }
  }, [overflow.left, overflow.right]);

  const updateOverflow = useCallback(() => {
    const el = tabsRef.current;
    if (!el) return;
    const hasOverflow = el.scrollWidth - el.clientWidth > OVERFLOW_THRESHOLD_PX;
    const left = hasOverflow && el.scrollLeft > OVERFLOW_THRESHOLD_PX;
    const right =
      hasOverflow &&
      el.scrollLeft < el.scrollWidth - el.clientWidth - OVERFLOW_THRESHOLD_PX;
    setOverflow((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  const centerActiveTab = useCallback((): boolean => {
    if (
      !shouldAutoScrollActive ||
      variant === "sidebar" ||
      activeTab == null ||
      !hasActiveTab
    ) {
      return false;
    }
    const el = tabsRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return false;

    const activeEl = el.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    if (!activeEl) return false;

    const containerRect = el.getBoundingClientRect();
    const tabRect = activeEl.getBoundingClientRect();
    const targetScrollLeft =
      tabRect.width > 0 && containerRect.width > 0
        ? el.scrollLeft +
          (tabRect.left - containerRect.left) +
          tabRect.width / 2 -
          el.clientWidth / 2
        : activeEl.offsetLeft + activeEl.offsetWidth / 2 - el.clientWidth / 2;

    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const clamped = Math.max(
      0,
      Math.min(maxScroll, Math.round(targetScrollLeft)),
    );

    if (typeof el.scrollTo === "function") {
      try {
        el.scrollTo({ left: clamped, behavior: "smooth" });
      } catch {
        el.scrollLeft = clamped;
      }
    } else {
      el.scrollLeft = clamped;
    }

    if (showScrollShell) {
      updateOverflow();
    }
    return true;
  }, [
    activeTab,
    hasActiveTab,
    shouldAutoScrollActive,
    showScrollShell,
    updateOverflow,
    variant,
  ]);

  const centerActiveTabRef = useRef(centerActiveTab);
  centerActiveTabRef.current = centerActiveTab;

  useEffect(() => {
    if (variant === "sidebar") return;
    const el = tabsRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (el.scrollWidth - el.clientWidth > OVERFLOW_THRESHOLD_PX) {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          pendingCenterRef.current = false;
          const delta = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
          const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
          el.scrollLeft = Math.max(0, Math.min(maxScroll, el.scrollLeft + delta));
          if (showScrollShell) {
            updateOverflow();
          }
        }
      }
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", handleWheel);
    };
  }, [showScrollShell, updateOverflow, variant]);

  useEffect(() => {
    if (!needsResizeObserver) return;
    const el = tabsRef.current;
    if (!el) return;

    const handleScroll = () => {
      if (el.scrollWidth > el.clientWidth) {
        pendingCenterRef.current = false;
      }
      if (showScrollShell) {
        updateOverflow();
      }
    };

    const handleResize = () => {
      if (pendingCenterRef.current && centerActiveTabRef.current()) {
        pendingCenterRef.current = false;
        return;
      }
      if (showScrollShell) {
        updateOverflow();
      }
    };

    if (showScrollShell) {
      updateOverflow();
    }
    el.addEventListener("scroll", handleScroll, { passive: true });

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(handleResize);
      observer.observe(el);
      return () => {
        el.removeEventListener("scroll", handleScroll);
        observer.disconnect();
      };
    }

    window.addEventListener("resize", handleResize);
    return () => {
      el.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleResize);
    };
  }, [needsResizeObserver, showScrollShell, updateOverflow]);

  useEffect(() => {
    if (!showScrollShell) return;
    if (tabs.length === 0) {
      setOverflow((prev) =>
        !prev.left && !prev.right ? prev : { left: false, right: false },
      );
      return;
    }
    updateOverflow();
  }, [showScrollShell, tabs, updateOverflow]);

  useEffect(() => {
    if (!shouldAutoScrollActive || variant === "sidebar" || !hasActiveTab) {
      pendingCenterRef.current = false;
      return;
    }
    pendingCenterRef.current = !centerActiveTab();
  }, [centerActiveTab, hasActiveTab, shouldAutoScrollActive, variant]);

  const scrollByDirection = useCallback(
    (direction: -1 | 1) => {
      const el = tabsRef.current;
      if (!el) return;
      if ((direction < 0 && !overflow.left) || (direction > 0 && !overflow.right)) {
        return;
      }
      pendingCenterRef.current = false;
      const step = Math.max(140, Math.round(el.clientWidth * 0.6));
      const delta = direction * step;
      if (typeof el.scrollBy === "function") {
        try {
          el.scrollBy({ left: delta, behavior: "smooth" });
        } catch {
          const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
          el.scrollLeft = Math.max(0, Math.min(maxScroll, el.scrollLeft + delta));
        }
      } else {
        const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
        el.scrollLeft = Math.max(0, Math.min(maxScroll, el.scrollLeft + delta));
      }
      updateOverflow();
    },
    [overflow.left, overflow.right, updateOverflow],
  );

  const handleTabKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
      if (variant === "sidebar") return;
      if (
        e.key !== "ArrowRight" &&
        e.key !== "ArrowLeft" &&
        e.key !== "Home" &&
        e.key !== "End"
      ) {
        return;
      }

      const enabledIndices: number[] = [];
      for (let i = 0; i < tabs.length; i += 1) {
        if (!tabs[i].disabled) enabledIndices.push(i);
      }
      if (enabledIndices.length === 0) return;

      let targetIndex: number;
      if (e.key === "Home") {
        targetIndex = enabledIndices[0];
      } else if (e.key === "End") {
        targetIndex = enabledIndices[enabledIndices.length - 1];
      } else {
        const currentPos = enabledIndices.indexOf(currentIndex);
        const step = e.key === "ArrowRight" ? 1 : -1;
        const basePos = currentPos === -1 ? 0 : currentPos;
        const nextPos =
          (basePos + step + enabledIndices.length) % enabledIndices.length;
        targetIndex = enabledIndices[nextPos];
      }

      e.preventDefault();
      const buttons =
        tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      buttons?.[targetIndex]?.focus();

      const nextTab = tabs[targetIndex];
      if (nextTab && !nextTab.disabled && (allowReselect || nextTab.id !== activeTab)) {
        onChange(nextTab.id);
      }
    },
    [activeTab, allowReselect, onChange, tabs, variant],
  );

  const containerClasses = [
    "base-tabs",
    `base-tabs--${variant}`,
    `base-tabs--${size}`,
    fullWidth ? "base-tabs--full-width" : "",
    sticky && !showScrollShell ? "base-tabs--sticky" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const tabListElement = (
    <div
      className={containerClasses}
      role="tablist"
      aria-orientation={variant === "sidebar" ? "vertical" : undefined}
      aria-label={ariaLabel}
      ref={tabsRef}
    >
      {tabs.map((tab, index) => {
        const isActive = activeTab === tab.id;
        const tabClasses = [
          "base-tab",
          `base-tab--${variant}`,
          `base-tab--${size}`,
          isActive ? "active" : "",
          tab.disabled ? "disabled" : "",
        ]
          .filter(Boolean)
          .join(" ");

        return (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={isActive}
            disabled={tab.disabled}
            title={tab.title}
            className={tabClasses}
            onKeyDown={(e) => handleTabKeyDown(e, index)}
            onClick={() => {
              if (!tab.disabled && (allowReselect || !isActive)) {
                onChange(tab.id);
              }
            }}
          >
            {tab.icon && (
              <Icon
                name={tab.icon}
                size={
                  variant === "segmented" || variant === "sidebar"
                    ? 15
                    : size === "sm"
                      ? 14
                      : 16
                }
                className="base-tab__icon"
              />
            )}
            <span className="base-tab__label">{tab.label}</span>
            {tab.badge && <span className="base-tab__badge">{tab.badge}</span>}
          </button>
        );
      })}
    </div>
  );

  if (!showScrollShell) {
    return tabListElement;
  }

  const shellClasses = [
    "base-tabs-scroll-shell",
    sticky ? "base-tabs-scroll-shell--sticky" : "",
    fullWidth ? "base-tabs-scroll-shell--full-width" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={shellClasses}>
      <button
        ref={leftArrowRef}
        type="button"
        tabIndex={-1}
        aria-label="Scroll tabs left"
        aria-hidden={overflow.left ? undefined : "true"}
        data-visible={overflow.left ? "true" : "false"}
        className="base-tabs-scroll-arrow base-tabs-scroll-arrow--left"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => scrollByDirection(-1)}
      >
        <span className="base-tabs-scroll-arrow__chip">
          <Icon name="ChevronLeft" size={14} />
        </span>
      </button>
      {tabListElement}
      <button
        ref={rightArrowRef}
        type="button"
        tabIndex={-1}
        aria-label="Scroll tabs right"
        aria-hidden={overflow.right ? undefined : "true"}
        data-visible={overflow.right ? "true" : "false"}
        className="base-tabs-scroll-arrow base-tabs-scroll-arrow--right"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => scrollByDirection(1)}
      >
        <span className="base-tabs-scroll-arrow__chip">
          <Icon name="ChevronRight" size={14} />
        </span>
      </button>
    </div>
  );
}

export const Tabs = Object.assign(TabsRoot, {
  Panel: TabPanel,
});
