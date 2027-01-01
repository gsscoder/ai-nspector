import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown, ExternalLink, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import DiffLayoutToggle from "@/components/DiffLayoutToggle";
import { openInEditor } from "@/api";
import { useDiffContext } from "@/lib/diffContext";
import { MAX_FILE_LIST_WIDTH, MIN_FILE_LIST_WIDTH, setFileListWidth, useFileListWidth } from "@/lib/fileListWidth";
import { filesLabel, LIST_POPUP, splitPath } from "@/lib/project";
import type { ChangedFile } from "@/types";

const CONTENT_MODES: { value: "source" | "diff"; label: string }[] = [
  { value: "source", label: "Source" },
  { value: "diff", label: "Diff" },
];
const KEY_STEP = 16;

// The list column of a wide view, with a handle on its right edge that changes its width.
function FileListColumn({ children }: { children: ReactNode }) {
  const width = useFileListWidth();

  function startResize(e: PointerEvent<HTMLDivElement>) {
    const handle = e.currentTarget;
    const startX = e.clientX;
    // the CSS limit can make the column narrower than the stored width
    const startWidth = handle.parentElement?.offsetWidth || width;
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = (m) => setFileListWidth(startWidth + m.clientX - startX);
    // pointerup and pointercancel both end with lostpointercapture, so one listener finishes every drag.
    handle.onlostpointercapture = () => {
      handle.onpointermove = null;
      handle.onlostpointercapture = null;
    };
  }

  function resizeByKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const shownWidth = e.currentTarget.parentElement?.offsetWidth || width;
    setFileListWidth(shownWidth + (e.key === "ArrowLeft" ? -KEY_STEP : KEY_STEP));
  }

  return (
    <div style={{ width }} className="relative hidden max-w-1/2 shrink-0 flex-col border-r @3xl:flex">
      {children}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize file list"
        aria-valuemin={MIN_FILE_LIST_WIDTH}
        aria-valuemax={MAX_FILE_LIST_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        className="absolute inset-y-0 right-0 z-10 w-1 cursor-col-resize outline-none transition-colors hover:bg-ring focus-visible:bg-ring active:bg-ring"
        onPointerDown={startResize}
        onKeyDown={resizeByKey}
      />
    </div>
  );
}

// File list and content of the selected file. The list is a column, or a popover in a narrow view:
// an ancestor must be the `@container`.
export default function FileReader({
  repoRoot,
  path,
  change,
  fileCount,
  emptyText,
  onSelect,
  diffScreen = true,
  list,
  strip,
  children,
}: {
  repoRoot: string;
  path: string | undefined; // the selected file; undefined shows emptyText
  change: ChangedFile | undefined; // of the selected file
  fileCount: number;
  emptyText: string;
  onSelect: (path: string) => void;
  diffScreen?: boolean; // offers the diff screen, which shows the content without a cover
  list: (select: (path: string) => void) => ReactNode; // rendered in the column and in the popover
  strip?: (reader: { select: (path: string) => void; showSource: () => void }) => ReactNode; // between header and content
  children: (diff: ChangedFile | undefined) => ReactNode; // the content; diff is set in the Diff mode
}) {
  const { openDiff } = useDiffContext();
  const [openError, setOpenError] = useState<{ path: string; text: string } | null>(null);
  const [mode, setMode] = useState<"source" | "diff">("source");
  const [filesOpen, setFilesOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (change === undefined) setMode("source");
  }, [change]);

  function select(next: string) {
    onSelect(next);
    setOpenError(null);
    setFilesOpen(false);
  }

  const fileList = list(select);
  const pathParts = path ? splitPath(path) : null;

  return (
    <section className="flex min-h-0 flex-1 overflow-hidden rounded-xl border bg-card">
      <FileListColumn>{fileList}</FileListColumn>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {path && pathParts ? (
          <>
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b py-1.5 pr-1.5 pl-2">
              <Popover.Root open={filesOpen} onOpenChange={setFilesOpen} modal={false}>
                <Popover.Trigger
                  render={
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-w-0 grow basis-40 justify-start @3xl:hidden"
                      title={path}
                    />
                  }
                >
                  <span className="truncate">{pathParts.name}</span>
                  <span className="truncate text-muted-foreground">{pathParts.dir}</span>
                  <span className="shrink-0 text-muted-foreground">{filesLabel(fileCount)}</span>
                  <ChevronDown />
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Positioner className="isolate z-50 outline-none" align="start" side="bottom" sideOffset={4}>
                    <Popover.Popup
                      ref={popup}
                      // The focus also scrolls the list to the selected file.
                      initialFocus={() => popup.current?.querySelector<HTMLElement>("[aria-current=true]") ?? true}
                      aria-label="Files"
                      className={`w-80 ${LIST_POPUP}`}
                    >
                      {fileList}
                    </Popover.Popup>
                  </Popover.Positioner>
                </Popover.Portal>
              </Popover.Root>
              <span
                className="hidden min-w-0 flex-1 truncate pl-2 font-mono text-xs text-muted-foreground @3xl:block"
                title={path}
              >
                {path}
              </span>
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {change && (
                  <div role="group" aria-label="Content" className="flex gap-0.5">
                    {CONTENT_MODES.map(({ value, label }) => (
                      <Button
                        key={value}
                        type="button"
                        variant={mode === value ? "secondary" : "ghost"}
                        size="xs"
                        className={mode === value ? "" : "text-muted-foreground"}
                        aria-pressed={mode === value}
                        onClick={() => setMode(value)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                )}
                {change && mode === "diff" && <DiffLayoutToggle />}
                {change && diffScreen && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label="Open in diff view"
                    title="Open in diff view"
                    data-focus-id="diff:open"
                    onClick={() => openDiff(path, "diff:open")}
                  >
                    <Maximize2 />
                  </Button>
                )}
                {change?.status !== "deleted" && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label="Open in editor"
                    title="Open in editor"
                    onClick={() =>
                      openInEditor(repoRoot, path).then(
                        () => setOpenError(null),
                        (e) => setOpenError({ path, text: `Cannot open the file: ${String(e)}` }),
                      )
                    }
                  >
                    <ExternalLink />
                  </Button>
                )}
              </div>
            </div>
            {openError?.path === path && (
              <p role="alert" className="shrink-0 border-b px-4 py-2 text-sm text-destructive">
                {openError.text}
              </p>
            )}
            {strip?.({ select, showSource: () => setMode("source") })}
            {children(mode === "diff" ? change : undefined)}
          </>
        ) : (
          <p className="p-4 text-sm text-muted-foreground">{emptyText}</p>
        )}
      </div>
    </section>
  );
}
