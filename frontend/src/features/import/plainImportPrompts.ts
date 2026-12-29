import { create } from "zustand";

// the two questions a no-detection import can ask, answered by components/dialogs/PlainImportDialogs

export type MoveAnswer = { move: boolean; always: boolean };
export type SourceKind = "files" | "folder";

type MovePrompt = { target: string; count: number; resolve: (answer: MoveAnswer | null) => void };
type SourcePrompt = { resolve: (kind: SourceKind | null) => void };

export const usePlainImportPromptStore = create<{ move: MovePrompt | null; source: SourcePrompt | null }>(() => ({
  move: null,
  source: null,
}));

/** move into storage or keep in place; null when the user backs out of the import */
export function askMoveSource(target: string, count: number): Promise<MoveAnswer | null> {
  return new Promise((resolve) => {
    usePlainImportPromptStore.setState({ move: { target, count, resolve } });
  });
}

/** files or a folder, since one native picker cannot offer both; null when dismissed */
export function askPlainSource(): Promise<SourceKind | null> {
  return new Promise((resolve) => {
    usePlainImportPromptStore.setState({ source: { resolve } });
  });
}

export function answerMove(answer: MoveAnswer | null) {
  const prompt = usePlainImportPromptStore.getState().move;
  usePlainImportPromptStore.setState({ move: null });
  prompt?.resolve(answer);
}

export function answerSource(kind: SourceKind | null) {
  const prompt = usePlainImportPromptStore.getState().source;
  usePlainImportPromptStore.setState({ source: null });
  prompt?.resolve(kind);
}
