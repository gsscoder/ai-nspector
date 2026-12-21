import { createContext, useContext } from "react";

// split: the shared Unified or Split choice. openDiff: opens the main diff view of a changed file; Close returns focus to returnFocusId, default the Changes row.
export interface DiffContextValue {
  split: boolean;
  setSplit: (split: boolean) => void;
  openDiff: (path: string, returnFocusId?: string) => void;
}

export const DiffContext = createContext<DiffContextValue>({
  split: false,
  setSplit: () => {},
  openDiff: () => {},
});

export const useDiffContext = () => useContext(DiffContext);
