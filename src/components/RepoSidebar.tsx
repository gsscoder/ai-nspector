import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronDown, ChevronUp, FolderPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import RepoMenu, { repoColor, repoIcon } from "@/components/RepoMenu";
import { listRepos, openRepo, pickFolder, updateRepo } from "@/api";
import { getSettings, saveSidebarWidth } from "@/settingsApi";
import type { Repo, RepoEntry } from "@/types";

const MIN_WIDTH = 180;
const MAX_WIDTH = 480;
const DEFAULT_WIDTH = 240;
const KEY_STEP = 16;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const clampWidth = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));
const isResizeKey = (key: string) => key === "ArrowLeft" || key === "ArrowRight";
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export default function RepoSidebar({
  activeRoot,
  onOpen,
  onFocusActive,
}: {
  activeRoot: string | undefined;
  onOpen: (repo: Repo) => void;
  onFocusActive: () => void;
}) {
  const [repos, setRepos] = useState<RepoEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [canScroll, setCanScroll] = useState({ up: false, down: false });
  const listRef = useRef<HTMLUListElement>(null);

  const rows = useMemo(
    () =>
      repos
        .map((entry) => {
          const folder = folderName(entry.path);
          return { entry, folder, name: entry.name ?? folder };
        })
        .sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.entry.path, b.entry.path)),
    [repos],
  );

  // open_repo registers the opened repo, so reload after each open.
  useEffect(() => {
    listRepos().then(setRepos).catch((e) => setError(String(e)));
  }, [activeRoot]);

  useEffect(() => {
    getSettings()
      .then(({ sidebarWidth }) => sidebarWidth !== undefined && setWidth(clampWidth(sidebarWidth)))
      .catch((e) => setError(String(e)));
  }, []);

  function updateCanScroll() {
    const list = listRef.current;
    if (!list) return;
    setCanScroll({ up: list.scrollTop > 0, down: list.scrollTop + list.clientHeight < list.scrollHeight - 1 });
  }

  useEffect(() => {
    updateCanScroll();
    const list = listRef.current;
    if (!list) return;
    const observer = new ResizeObserver(updateCanScroll);
    observer.observe(list);
    return () => observer.disconnect();
  }, [rows]);

  async function open(findPath: () => Promise<string | null>) {
    setError(null);
    try {
      const path = await findPath();
      if (path) onOpen(await openRepo(path));
    } catch (e) {
      setError(String(e));
    }
  }

  async function saveStyle(entry: RepoEntry) {
    setError(null);
    try {
      await updateRepo(entry);
      setRepos(await listRepos());
    } catch (e) {
      setError(String(e));
    }
  }

  function persistWidth(value: number) {
    saveSidebarWidth(value).catch((e) => setError(String(e)));
  }

  function startResize(e: PointerEvent<HTMLDivElement>) {
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startWidth = width;
    let latest = width;
    handle.setPointerCapture(e.pointerId);
    handle.onpointermove = (m) => {
      latest = clampWidth(startWidth + m.clientX - startX);
      setWidth(latest);
    };
    // pointerup and pointercancel both end with lostpointercapture, so one listener finishes every drag.
    handle.onlostpointercapture = () => {
      handle.onpointermove = null;
      handle.onlostpointercapture = null;
      persistWidth(latest);
    };
  }

  function resizeByKey(e: KeyboardEvent<HTMLDivElement>) {
    if (!isResizeKey(e.key)) return;
    e.preventDefault();
    setWidth(clampWidth(width + (e.key === "ArrowLeft" ? -KEY_STEP : KEY_STEP)));
  }

  function scrollList(direction: -1 | 1) {
    const list = listRef.current;
    if (list) list.scrollBy({ top: direction * list.clientHeight * 0.8 });
  }

  return (
    <aside style={{ width }} className="relative flex shrink-0 flex-col border-r bg-card/40">
      <div className="flex h-10 shrink-0 items-center pr-2 pl-4">
        <h2 className="flex-1 text-xs font-medium text-muted-foreground">Repositories</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          aria-label="Add repository"
          title="Add repository"
          onClick={() => open(pickFolder)}
        >
          <FolderPlus />
        </Button>
      </div>
      {error && <p className="px-4 pb-2 text-xs break-words text-destructive">{error}</p>}
      <div className="relative min-h-0 flex-1">
        {canScroll.up && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="absolute inset-x-2 top-0 z-10 w-auto bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Scroll up"
            onClick={() => scrollList(-1)}
          >
            <ChevronUp />
          </Button>
        )}
        <ul ref={listRef} onScroll={updateCanScroll} className="h-full overflow-y-auto px-2 pb-2 [scrollbar-width:none]">
          {rows.length === 0 && (
            <li className="px-2 py-1.5 text-sm text-muted-foreground">
              No repositories yet
              <span className="block text-xs">Use the folder button above to add one</span>
            </li>
          )}
          {rows.map(({ entry, folder, name }) => {
            const { Icon } = repoIcon(entry.icon);
            const active = entry.path === activeRoot;
            return (
              <li key={entry.path} className="group relative">
                <button
                  className={`flex w-full items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-left text-sm outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring ${active ? "bg-foreground/10" : "hover:bg-foreground/5"}`}
                  title={entry.path}
                  aria-current={active ? "page" : undefined}
                  onClick={() => (active ? onFocusActive() : open(async () => entry.path))}
                >
                  <Icon className={`size-4 shrink-0 ${repoColor(entry.color).text}`} />
                  <span className="truncate">{name}</span>
                </button>
                <RepoMenu entry={entry} folderName={folder} onSave={saveStyle} />
              </li>
            );
          })}
        </ul>
        {canScroll.down && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="absolute inset-x-2 bottom-0 z-10 w-auto bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Scroll down"
            onClick={() => scrollList(1)}
          >
            <ChevronDown />
          </Button>
        )}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        aria-valuenow={width}
        tabIndex={0}
        className="absolute inset-y-0 -right-0.5 z-10 w-1 cursor-col-resize outline-none transition-colors hover:bg-ring focus-visible:bg-ring active:bg-ring"
        onPointerDown={startResize}
        onKeyDown={resizeByKey}
        onKeyUp={(e) => isResizeKey(e.key) && persistWidth(width)}
      />
    </aside>
  );
}
