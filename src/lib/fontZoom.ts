import { useEffect } from "react";

const STORAGE_KEY = "fontZoom";
const STEP = 0.1;

export const MIN_ZOOM = 0.7;
export const MAX_ZOOM = 1.6;
export const DEFAULT_ZOOM = 1;

export type ZoomAction = "in" | "out" | "reset";

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** The zoom level after one step in or out, or a reset to the default. */
export function nextZoom(current: number, action: ZoomAction): number {
  if (action === "reset") return DEFAULT_ZOOM;
  const step = action === "in" ? STEP : -STEP;
  // rounds away the binary floating-point drift from repeated +/- 0.1 steps
  return clampZoom(Math.round((current + step) * 100) / 100);
}

function actionFor(e: KeyboardEvent): ZoomAction | undefined {
  if (!e.ctrlKey || e.altKey || e.metaKey) return undefined;
  if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") return "in";
  if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") return "out";
  if (e.key === "0" || e.code === "Numpad0") return "reset";
  return undefined;
}

function loadZoom(): number {
  const stored = Number(localStorage.getItem(STORAGE_KEY));
  return Number.isFinite(stored) && stored > 0 ? clampZoom(stored) : DEFAULT_ZOOM;
}

function applyZoom(zoom: number) {
  document.documentElement.style.fontSize = `${zoom * 100}%`;
}

// Ctrl +/- resizes the whole UI between MIN_ZOOM and MAX_ZOOM; Ctrl 0 resets it. The size persists across restarts.
export function useFontZoom() {
  useEffect(() => {
    let zoom = loadZoom();
    applyZoom(zoom);

    function onKeyDown(e: KeyboardEvent) {
      const action = actionFor(e);
      if (action === undefined) return;
      e.preventDefault();
      zoom = nextZoom(zoom, action);
      applyZoom(zoom);
      localStorage.setItem(STORAGE_KEY, String(zoom));
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
