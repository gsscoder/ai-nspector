import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { Tabs } from "@base-ui/react/tabs";
import { LayoutGrid } from "lucide-react";

export type RightPane = "tasks";

export const DEFAULT_RIGHT_WIDTH = 288;
const MIN_WIDTH = 180;
const MAX_WIDTH = 480;
const KEY_STEP = 16;

export const clampWidth = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));
const isResizeKey = (key: string) => key === "ArrowLeft" || key === "ArrowRight";
const isRightPane = (value: unknown): value is RightPane => value === "tasks";

export default function RightSidebar({
  width,
  onWidthChange,
  pane,
  onPaneChange,
  children,
}: {
  width: number;
  onWidthChange: (width: number) => void;
  pane: RightPane;
  onPaneChange: (pane: RightPane) => void;
  children: ReactNode;
}) {
  function startResize(e: PointerEvent<HTMLDivElement>) {
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startWidth = width;
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = (m) => onWidthChange(clampWidth(startWidth + startX - m.clientX));
    // pointerup and pointercancel both end with lostpointercapture, so one listener finishes every drag.
    handle.onlostpointercapture = () => {
      handle.onpointermove = null;
      handle.onlostpointercapture = null;
    };
  }

  function resizeByKey(e: KeyboardEvent<HTMLDivElement>) {
    if (!isResizeKey(e.key)) return;
    e.preventDefault();
    onWidthChange(clampWidth(width + (e.key === "ArrowLeft" ? KEY_STEP : -KEY_STEP)));
  }

  return (
    <aside style={{ width }} className="relative flex shrink-0 flex-col border-l bg-card/40">
      <Tabs.Root
        value={pane}
        onValueChange={(value) => isRightPane(value) && onPaneChange(value)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <Tabs.List className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
          <Tabs.Tab
            value="tasks"
            aria-label="Tasks"
            title="Tasks"
            data-focus-id="pane:tasks"
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring data-active:bg-foreground/10 data-active:text-foreground"
          >
            <LayoutGrid className="size-4" />
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="tasks" className="flex min-h-0 flex-1 flex-col outline-none">
          {children}
        </Tabs.Panel>
      </Tabs.Root>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize side panel"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        data-focus-id="sidebar:resize"
        className="absolute inset-y-0 -left-0.5 z-10 w-1 cursor-col-resize outline-none transition-colors hover:bg-ring focus-visible:bg-ring active:bg-ring"
        onPointerDown={startResize}
        onKeyDown={resizeByKey}
      />
    </aside>
  );
}
