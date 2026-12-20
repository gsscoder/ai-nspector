import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { Tabs } from "@base-ui/react/tabs";
import { BookOpen, GitCompare, LayoutGrid } from "lucide-react";

export type RightPane = "tasks" | "overview" | "changes";

export const DEFAULT_RIGHT_WIDTH = 288;
const MIN_WIDTH = 180;
const MAX_WIDTH = 560;
const KEY_STEP = 16;

export const clampWidth = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));
const isResizeKey = (key: string) => key === "ArrowLeft" || key === "ArrowRight";
const isRightPane = (value: unknown): value is RightPane => value === "tasks" || value === "overview" || value === "changes";

export default function RightSidebar({
  width,
  onWidthChange,
  pane,
  onPaneChange,
  titleControls,
  tasks,
  overview,
  changes,
}: {
  width: number;
  onWidthChange: (width: number) => void;
  pane: RightPane;
  onPaneChange: (pane: RightPane) => void;
  titleControls: ReactNode; // the window controls, which this sidebar carries at the window top
  tasks: ReactNode;
  overview: ReactNode;
  changes: ReactNode;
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
    <aside style={{ width }} className="relative flex max-w-[40vw] shrink-0 flex-col border-l bg-card/40">
      <div data-tauri-drag-region className="flex h-9 shrink-0 select-none items-center justify-end">
        {titleControls}
      </div>
      <Tabs.Root
        value={pane}
        onValueChange={(value) => isRightPane(value) && onPaneChange(value)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <Tabs.List className="flex h-10 shrink-0 items-center gap-1 bg-background px-2">
          <Tabs.Tab
            value="tasks"
            aria-label="Tasks"
            title="Tasks"
            data-focus-id="pane:tasks"
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring data-active:bg-muted data-active:text-foreground dark:data-active:bg-muted/50"
          >
            <LayoutGrid className="size-4" />
          </Tabs.Tab>
          <Tabs.Tab
            value="overview"
            aria-label="Overview"
            title="Overview"
            data-focus-id="pane:overview"
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring data-active:bg-muted data-active:text-foreground dark:data-active:bg-muted/50"
          >
            <BookOpen className="size-4" />
          </Tabs.Tab>
          <Tabs.Tab
            value="changes"
            aria-label="Changes"
            title="Changes"
            data-focus-id="pane:changes"
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring data-active:bg-muted data-active:text-foreground dark:data-active:bg-muted/50"
          >
            <GitCompare className="size-4" />
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="tasks" className="flex min-h-0 flex-1 flex-col outline-none">
          {tasks}
        </Tabs.Panel>
        <Tabs.Panel value="overview" className="flex min-h-0 flex-1 flex-col outline-none">
          {overview}
        </Tabs.Panel>
        <Tabs.Panel value="changes" className="flex min-h-0 flex-1 flex-col outline-none">
          {changes}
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
