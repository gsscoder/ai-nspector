import { useSyncExternalStore } from "react";

const STORAGE_KEY = "fileListWidth";

export const MIN_FILE_LIST_WIDTH = 180;
export const MAX_FILE_LIST_WIDTH = 480;
export const DEFAULT_FILE_LIST_WIDTH = 256;

const listeners = new Set<() => void>();

const clampWidth = (width: number) => Math.min(MAX_FILE_LIST_WIDTH, Math.max(MIN_FILE_LIST_WIDTH, width));

function readWidth(): number {
  const stored = Number(localStorage.getItem(STORAGE_KEY));
  return Number.isFinite(stored) && stored > 0 ? clampWidth(stored) : DEFAULT_FILE_LIST_WIDTH;
}

export function setFileListWidth(width: number) {
  localStorage.setItem(STORAGE_KEY, String(clampWidth(width)));
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// One width in px for all readers, also the hidden ones that stay mounted. It persists across restarts.
export const useFileListWidth = () => useSyncExternalStore(subscribe, readWidth);
