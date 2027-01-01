import { useEffect, useRef, useState } from "react";
import { saveSession } from "@/settingsApi";
import type { SessionUi } from "@/types";

const SAVE_DELAY_MS = 300;
const FOCUS_WAIT_MS = 3000;
// Focus inside a dialog or a popup is transient; the restore never targets it.
// A Base UI toast has a dialog role too and is the only one that sets aria-modal to false.
export const TRANSIENT_FOCUS =
  "[role=dialog]:not([aria-modal=false]),[role=alertdialog]:not([aria-modal=false]),[role=menu],[role=listbox]";

// Saves the session after it stops changing; skips a session equal to the last saved one.
export function useSessionSave(session: SessionUi, enabled: boolean) {
  const saved = useRef("");
  useEffect(() => {
    if (!enabled) return;
    const serialized = JSON.stringify(session);
    if (serialized === saved.current) return;
    const timer = setTimeout(() => {
      saved.current = serialized;
      saveSession(session).catch((e: unknown) => console.error(e));
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [session, enabled]);
}

// The data-focus-id of the control that last had focus outside a dialog or popup.
export function useFocusId() {
  const [focusId, setFocusId] = useState<string | undefined>(undefined);
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof Element) || target.closest(TRANSIENT_FOCUS)) return;
      const id = target.closest<HTMLElement>("[data-focus-id]")?.dataset.focusId;
      if (id !== undefined) setFocusId(id);
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);
  return [focusId, setFocusId] as const;
}

// Ids repeat across the hidden workspaces, so only an element that takes layout space counts.
const findVisible = (id: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-focus-id]")).find(
    (el) => el.dataset.focusId === id && el.getClientRects().length > 0,
  );

const parentFocusId = (id: string) => {
  if (id.startsWith("analysis")) return "pane:analyses"; // run buttons and category headers
  if (id.startsWith("flow:")) return "tab:flows";
  if (id.startsWith("module:")) return "tab:modules";
  if (id.startsWith("change:")) return "title:sidebar"; // the Changes pane can be closed while the diff shows
  if (id.startsWith("context-file:")) return "context:title";
  return id.startsWith("file:") ? "view:code" : undefined; // the file list is hidden in a narrow window
};

function focusIfVisible(id: string | undefined): boolean {
  const element = id === undefined ? undefined : findVisible(id);
  element?.focus();
  return element !== undefined;
}

// The control may render after the repo data loads: waits for it, then falls back to its parent control.
export function restoreFocus(focusId: string) {
  if (focusIfVisible(focusId)) return;
  const observer = new MutationObserver(() => {
    if (focusIfVisible(focusId)) stop();
  });
  // After input of the user, the focus is theirs.
  const userInput = ["pointerdown", "keydown"] as const;
  userInput.forEach((type) => window.addEventListener(type, stop, true));
  const timer = setTimeout(() => {
    focusIfVisible(parentFocusId(focusId));
    stop();
  }, FOCUS_WAIT_MS);
  function stop() {
    observer.disconnect();
    clearTimeout(timer);
    userInput.forEach((type) => window.removeEventListener(type, stop, true));
  }
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "class"] });
}
