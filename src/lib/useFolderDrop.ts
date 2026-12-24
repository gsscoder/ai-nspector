import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";

// Tauri types each position as physical pixels, but only Windows sends them. Linux sends logical pixels.
function elementAt({ x, y }: { x: number; y: number }) {
  const scale = navigator.userAgent.includes("Windows") ? window.devicePixelRatio : 1;
  return document.elementFromPoint(x / scale, y / scale);
}

/**
 * Receives the absolute paths that the user drops on the area from the OS file manager.
 * Returns `true` while an OS drag is over the area. An element above the area, such as a modal dialog, blocks the drop.
 */
export function useFolderDrop(areaRef: RefObject<HTMLElement | null>, onDrop: (paths: string[]) => void): boolean {
  const [isOver, setIsOver] = useState(false);
  const dropPaths = useEffectEvent(onDrop);

  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      const isInArea = payload.type !== "leave" && areaRef.current?.contains(elementAt(payload.position)) === true;
      setIsOver(isInArea && payload.type !== "drop");
      if (isInArea && payload.type === "drop") dropPaths(payload.paths);
    });
    return () => {
      unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [areaRef]);

  return isOver;
}
