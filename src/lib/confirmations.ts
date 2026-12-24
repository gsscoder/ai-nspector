import { createContext, useContext } from "react";
import type { ConfirmationId, Confirmations } from "@/settingsApi";

export const ALL_CONFIRMATIONS: Confirmations = { analysisRuns: true, removeRepo: true, regeneratePrompt: true };

export interface ConfirmationChoices {
  confirmations: Confirmations;
  setConfirmation: (id: ConfirmationId, ask: boolean) => void; // saves the choice; App reports a failure
}

export const ConfirmationsContext = createContext<ConfirmationChoices>({
  confirmations: ALL_CONFIRMATIONS,
  setConfirmation: () => {},
});

export const useConfirmations = () => useContext(ConfirmationsContext);
