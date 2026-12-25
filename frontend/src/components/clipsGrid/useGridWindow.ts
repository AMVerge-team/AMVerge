import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

type GridWindowArgs = {
  scrollRef: React.RefObject<HTMLElement | null>;
  /** state, not a ref: the grid remounts on import, and the observers have to
   *  rebind to the new element when it does */
  gridEl: HTMLDivElement | null;
  itemCount: number;
  columns: number;
  /** rows kept mounted above and below the viewport */
  overscanRows?: number;
  /** false while the grid belongs to a hidden display:none page */
  enabled?: boolean;
};

export type GridWindow = {
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
};

/** rows rendered before the first measurement lands */
const SEED_ROWS = 4;
const EMPTY_WINDOW: GridWindow = { start: 0, end: 0, padTop: 0, padBottom: 0 };

/** windows a uniform css grid: only rows near the viewport mount, the rest becomes grid padding */
export function useGridWindow({
  scrollRef,
  gridEl,
  itemCount,
  columns,
  overscanRows = 3,
  enabled = true,
}: GridWindowArgs): GridWindow {
  const [window_, setWindow] = useState<GridWindow>({
    start: 0,
    end: Math.min(itemCount, SEED_ROWS * Math.max(1, columns)),
    padTop: 0,
    padBottom: 0,
  });

  // measured once per layout: row pitch, the grid's offset in the scroller, and its own padding
  const rowPitchRef = useRef(0);
  const gridTopRef = useRef(0);
  const basePadRef = useRef<number | null>(null);
  const frameRef = useRef<number | null>(null);

  const measure = useCallback(() => {
    if (!enabled) return false;
    const scroller = scrollRef.current;
    const grid = gridEl;
    const firstTile = grid?.firstElementChild as HTMLElement | null;
    if (!scroller || !grid || !firstTile) return false;

    const styles = getComputedStyle(grid);
    if (basePadRef.current === null) {
      basePadRef.current = parseFloat(styles.paddingTop) || 0;
    }
    const gap = parseFloat(styles.rowGap) || 0;
    const tileHeight = firstTile.getBoundingClientRect().height;
    if (tileHeight <= 0) return false;

    rowPitchRef.current = tileHeight + gap;
    gridTopRef.current =
      grid.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop +
      basePadRef.current;
    return true;
  }, [enabled, gridEl, scrollRef]);

  const update = useCallback(() => {
    if (!enabled) return;
    if (itemCount === 0) {
      setWindow((prev) =>
        prev.start === 0 && prev.end === 0 && prev.padTop === 0 && prev.padBottom === 0
          ? prev
          : EMPTY_WINDOW
      );
      return;
    }
    const scroller = scrollRef.current;
    if (!scroller) return;
    const pitch = rowPitchRef.current;
    if (pitch <= 0) {
      // unmeasured: keep an in-bounds seed batch on screen rather than collapsing to none
      const seedEnd = Math.min(itemCount, SEED_ROWS * Math.max(1, columns));
      setWindow((prev) =>
        prev.start < itemCount && prev.end > prev.start && prev.end <= itemCount
          ? prev
          : { start: 0, end: seedEnd, padTop: 0, padBottom: 0 }
      );
      return;
    }

    const cols = Math.max(1, columns);
    const rows = Math.ceil(itemCount / cols);
    const viewTop = scroller.scrollTop - gridTopRef.current;
    const viewBottom = viewTop + scroller.clientHeight;

    let firstRow = Math.max(0, Math.floor(viewTop / pitch) - overscanRows);
    let lastRow = Math.min(rows, Math.ceil(viewBottom / pitch) + overscanRows);

    // if itemCount shrank while scrolled past the new end of the grid, clamp to the last visible rows
    // so the slice never goes empty (which would prevent re-measuring tile height forever)
    if (firstRow >= rows || lastRow <= firstRow) {
      const visibleRows = Math.max(1, Math.ceil((scroller.clientHeight || pitch) / pitch));
      lastRow = rows;
      firstRow = Math.max(0, rows - visibleRows - overscanRows);
    }

    setWindow((prev) => {
      const next = {
        start: firstRow * cols,
        end: Math.min(itemCount, lastRow * cols),
        padTop: firstRow * pitch,
        padBottom: Math.max(0, (rows - lastRow) * pitch),
      };
      return prev.start === next.start &&
        prev.end === next.end &&
        prev.padTop === next.padTop &&
        prev.padBottom === next.padBottom
        ? prev
        : next;
    });
  }, [columns, enabled, itemCount, overscanRows, scrollRef]);

  const schedule = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      update();
    });
  }, [update]);

  // tile height follows column count and width, so both invalidate the pitch
  useLayoutEffect(() => {
    if (!enabled) return;
    if (itemCount === 0) {
      setWindow((prev) =>
        prev.start === 0 && prev.end === 0 && prev.padTop === 0 && prev.padBottom === 0
          ? prev
          : EMPTY_WINDOW
      );
      return;
    }
    if (measure() || rowPitchRef.current > 0) {
      update();
      return;
    }
    // the pitch comes from a rendered tile, so an empty or out-of-range window seeds a first batch
    const seedEnd = Math.min(itemCount, SEED_ROWS * Math.max(1, columns));
    setWindow((prev) =>
      prev.start === 0 && prev.end >= seedEnd && prev.end <= itemCount
        ? prev
        : { start: 0, end: seedEnd, padTop: 0, padBottom: 0 }
    );
  }, [enabled, measure, update, columns, itemCount]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!enabled || !scroller || !gridEl) return;

    scroller.addEventListener("scroll", schedule, { passive: true });

    const observer = new ResizeObserver(() => {
      if (measure()) update();
    });
    observer.observe(scroller);
    observer.observe(gridEl);

    return () => {
      scroller.removeEventListener("scroll", schedule);
      observer.disconnect();
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [enabled, gridEl, measure, schedule, scrollRef, update]);

  return window_;
}
