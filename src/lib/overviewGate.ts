import { createContext, useContext } from "react";

// Set while the repo has no usable overview: opens the overview dialog. A Core model task waits then.
export const OverviewGateContext = createContext<(() => void) | undefined>(undefined);

export const useOverviewGate = () => useContext(OverviewGateContext);
