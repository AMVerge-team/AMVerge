import { create } from "zustand";

type MergeModeState = {
  active: boolean;
  /** ordered clip IDs in exact click order */
  order: string[];
  /** id of the most recently created unified clip, cleared after spring-in animation */
  justMergedId: string | null;
  enter: (initialOrder?: string[]) => void;
  exit: () => void;
  toggleClip: (id: string) => void;
  removeClip: (id: string) => void;
  clear: () => void;
  setJustMergedId: (id: string | null) => void;
};

export const useMergeModeStore = create<MergeModeState>((set) => ({
  active: false,
  order: [],
  justMergedId: null,

  enter: (initialOrder = []) =>
    set({
      active: true,
      order: Array.from(new Set(initialOrder)),
    }),

  exit: () => set({ active: false, order: [] }),

  toggleClip: (id) =>
    set((s) => {
      const idx = s.order.indexOf(id);
      if (idx >= 0) {
        return { order: s.order.filter((x) => x !== id) };
      }
      return { order: [...s.order, id] };
    }),

  removeClip: (id) =>
    set((s) => ({ order: s.order.filter((x) => x !== id) })),

  clear: () => set({ order: [] }),

  setJustMergedId: (id) => set({ justMergedId: id }),
}));
