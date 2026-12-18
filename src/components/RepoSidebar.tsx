import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Braces, ChevronDown, ChevronUp, FolderPlus, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import CategoryHeader from "@/components/CategoryHeader";
import RepoMenu, { repoColor, repoIcon, type CategoryChoice } from "@/components/RepoMenu";
import {
  arrangeSidebar,
  createCategory,
  listRepos,
  nameCategory,
  openRepo,
  pickFolder,
  relocateRepo,
  removeRepo,
  renameCategory,
  setCategoryCollapsed,
  setRepoCategory,
  updateRepo,
} from "@/api";
import { comparePosition, moveItem, sameRef, type DropTarget, type SidebarRef } from "@/lib/sidebarOrder";
import { DROP_END, dropValue, useSidebarDrag } from "@/lib/useSidebarDrag";
import { getSettings, saveSidebarWidth } from "@/settingsApi";
import type { Category, Repo, RepoEntry, ReposView, SidebarItem } from "@/types";

const MIN_WIDTH = 180;
const MAX_WIDTH = 480;
const DEFAULT_WIDTH = 240;
const KEY_STEP = 16;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const clampWidth = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));
const isResizeKey = (key: string) => key === "ArrowLeft" || key === "ArrowRight";
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const DROP_HIGHLIGHT = "bg-foreground/10 inset-ring-1 inset-ring-ring";
const INSERT_LINE = "before:pointer-events-none before:absolute before:right-1 before:z-10 before:h-0.5 before:rounded-full before:bg-ring";

interface RepoRow {
  entry: RepoEntry;
  folder: string;
  name: string;
}

type TopLevelRow = { kind: "repo"; row: RepoRow } | { kind: "category"; category: Category; members: RepoRow[] };

const positionOf = (item: TopLevelRow) => (item.kind === "repo" ? item.row.entry : item.category);

const toSidebarItem = (item: TopLevelRow): SidebarItem =>
  item.kind === "repo"
    ? { kind: "repo", path: item.row.entry.path }
    : { kind: "category", id: item.category.id, repos: item.members.map((row) => row.entry.path) };

export default function RepoSidebar({
  activeRoot,
  isOpen,
  onOpen,
  onActivate,
  onFocusActive,
  onClose,
  onRelocated,
}: {
  activeRoot: string | undefined;
  isOpen: (root: string) => boolean;
  onOpen: (repo: Repo) => void;
  onActivate: (root: string) => void;
  onFocusActive: () => void;
  onClose: (root: string) => void; // closes the workspace and cancels its operations
  onRelocated: (oldPath: string, entry: RepoEntry) => void;
}) {
  const [view, setView] = useState<ReposView>({ repos: [], categories: [] });
  const [naming, setNaming] = useState<number[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ entry: RepoEntry; name: string } | null>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [canScroll, setCanScroll] = useState({ up: false, down: false });
  const listRef = useRef<HTMLUListElement>(null);

  const categoryOf = (path: string) => view.repos.find((r) => r.path === path)?.category;
  const { drag, startDrag, isClickAfterDrag } = useSidebarDrag(listRef, dropRow);

  const categories = useMemo(
    () => [...view.categories].sort((a, b) => collator.compare(a.name, b.name) || a.id - b.id),
    [view.categories],
  );

  const rows = useMemo(
    () =>
      view.repos
        .map((entry) => {
          const folder = folderName(entry.path);
          return { entry, folder, name: entry.name ?? folder };
        })
        .sort(
          (a, b) =>
            comparePosition(a.entry, b.entry) ||
            collator.compare(a.name, b.name) ||
            collator.compare(a.entry.path, b.entry.path),
        ),
    [view.repos],
  );

  // The sort is stable: without positions, the categories come first, each group sorted by name.
  const topLevel = useMemo(() => {
    const items: TopLevelRow[] = [
      ...categories.map((category) => ({
        kind: "category" as const,
        category,
        members: rows.filter((row) => row.entry.category === category.id),
      })),
      ...rows.filter((row) => row.entry.category === undefined).map((row) => ({ kind: "repo" as const, row })),
    ];
    return items.sort((a, b) => comparePosition(positionOf(a), positionOf(b)));
  }, [rows, categories]);

  // open_repo registers the opened repo, so reload after each open.
  useEffect(() => {
    listRepos().then(setView).catch((e) => setError(String(e)));
  }, [activeRoot]);

  // A category dissolves when its last repo leaves; its id must not keep the editor open.
  useEffect(() => {
    setEditingId((id) => (view.categories.some((c) => c.id === id) ? id : null));
  }, [view.categories]);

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
  }, [topLevel]);

  async function open(findPath: () => Promise<string | null>) {
    setError(null);
    try {
      const path = await findPath();
      if (path) onOpen(await openRepo(path));
    } catch (e) {
      setError(String(e));
    }
  }

  async function attempt(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(String(e));
    }
  }

  function changeThenRefresh(change: () => Promise<unknown>) {
    return attempt(async () => {
      await change();
      setView(await listRepos());
    });
  }

  // The AI name replaces "Unnamed x" when it arrives; while that name stays, the name editor opens.
  async function groupRepos(paths: string[]) {
    const { id, name } = await createCategory(paths);
    setNaming((ids) => [...ids, id]);
    try {
      setView(await listRepos());
      const aiName = await nameCategory(id);
      const latest = await listRepos();
      setView(latest);
      if (aiName === null && latest.categories.some((c) => c.id === id && c.name === name)) setEditingId(id);
    } finally {
      setNaming((ids) => ids.filter((n) => n !== id));
    }
  }

  async function applyChoice(path: string, choice: CategoryChoice) {
    switch (choice.kind) {
      case "none":
        return setRepoCategory(path, null);
      case "existing":
        return setRepoCategory(path, choice.id);
      case "new":
        return groupRepos([path]);
    }
  }

  function saveStyle(entry: RepoEntry, choice?: CategoryChoice) {
    return changeThenRefresh(async () => {
      await updateRepo(entry);
      if (choice) await applyChoice(entry.path, choice);
    });
  }

  function dropInto(path: string, ref: SidebarRef) {
    if (ref.kind === "repo") {
      if (ref.path !== path) void attempt(() => groupRepos([path, ref.path]));
    } else if (ref.id !== categoryOf(path)) {
      void changeThenRefresh(() => setRepoCategory(path, ref.id));
    }
  }

  function dropRow(source: SidebarRef, target: DropTarget) {
    if (target.kind === "into") {
      if (source.kind === "repo") dropInto(source.path, target.ref);
      return;
    }
    const items = topLevel.map(toSidebarItem);
    const moved = moveItem(items, source, target);
    // An unchanged order is not saved: it would fix the default sort by name.
    if (JSON.stringify(moved) !== JSON.stringify(items)) void changeThenRefresh(() => arrangeSidebar(moved));
  }

  function setCollapsed(id: number, collapsed: boolean) {
    return changeThenRefresh(() => setCategoryCollapsed(id, collapsed));
  }

  function rename(id: number, name: string) {
    return changeThenRefresh(() => renameCategory(id, name));
  }

  async function locate(entry: RepoEntry) {
    setError(null);
    try {
      const path = await pickFolder();
      if (!path) return;
      const relocated = await relocateRepo(entry.path, path);
      onRelocated(entry.path, relocated);
      setView(await listRepos());
    } catch (e) {
      setError(String(e));
    }
  }

  async function confirmRemove(entry: RepoEntry) {
    setRemoving(null);
    setError(null);
    try {
      onClose(entry.path);
      await removeRepo(entry.path);
      setView(await listRepos());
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

  const draggedCategory = drag?.source.kind === "repo" ? categoryOf(drag.source.path) : undefined;

  function dragClass(ref: SidebarRef, nested: boolean) {
    if (!drag) return "";
    if (sameRef(drag.source, ref)) return "opacity-50";
    const { target } = drag;
    if (!target || target.kind === "end" || !sameRef(target.ref, ref)) return "";
    if (target.kind === "into") return ref.kind === "category" && ref.id === draggedCategory ? "" : DROP_HIGHLIGHT;
    return `${INSERT_LINE} ${nested ? "before:left-5" : "before:left-1"} ${target.side === "before" ? "before:top-0" : "before:bottom-0"}`;
  }

  function renderRow({ entry, folder, name }: RepoRow, nested: boolean) {
    const { Icon } = repoIcon(entry.icon);
    const missing = entry.missing;
    const active = entry.path === activeRoot;
    const ref: SidebarRef = { kind: "repo", path: entry.path };
    return (
      <li
        key={entry.path}
        data-drop={dropValue(ref)}
        className={`group relative rounded-md ${dragClass(ref, nested)}`}
      >
        <button
          className={`flex w-full items-center gap-2 rounded-md py-1.5 pr-8 ${nested ? "pl-5" : "pl-2"} text-left text-sm outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring ${active ? "bg-foreground/10" : "hover:bg-foreground/5"}`}
          title={missing ? `Folder not found: ${entry.path}` : entry.path}
          data-focus-id={`repo:${entry.path}`}
          aria-current={active ? "page" : undefined}
          onPointerDown={(e) => startDrag(e, ref, name)}
          onClick={() =>
            isClickAfterDrag()
              ? undefined
              : missing
                ? locate(entry)
                : active
                  ? onFocusActive()
                  : isOpen(entry.path)
                    ? onActivate(entry.path)
                    : open(async () => entry.path)
          }
        >
          {missing ? (
            <TriangleAlert className="size-4 shrink-0 text-amber-700 dark:text-amber-300" />
          ) : (
            <Icon className={`size-4 shrink-0 ${repoColor(entry.color).text}`} />
          )}
          <span className={`truncate ${missing ? "text-muted-foreground" : ""}`}>{name}</span>
        </button>
        <RepoMenu
          entry={entry}
          folderName={folder}
          categories={categories}
          onSave={saveStyle}
          onRemove={(target) => setRemoving({ entry: target, name })}
          onCloseRepo={isOpen(entry.path) ? () => onClose(entry.path) : undefined}
        />
      </li>
    );
  }

  return (
    <aside style={{ width }} className={`relative flex max-w-[40vw] shrink-0 flex-col border-r bg-card/40 ${drag ? "select-none" : ""}`}>
      <div data-tauri-drag-region className="flex h-9 shrink-0 select-none items-center">
        <h1 data-tauri-drag-region aria-label="ai-nspector" className="flex w-10 items-center self-stretch pl-4">
          <Braces aria-hidden strokeWidth={2.75} className="pointer-events-none size-4" />
        </h1>
      </div>
      <div className="flex h-10 shrink-0 items-center bg-background pr-2 pl-4">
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
        <ul
          ref={listRef}
          data-drop={DROP_END}
          onScroll={updateCanScroll}
          className="h-full overflow-y-auto px-2 pb-2 [scrollbar-width:none]"
        >
          {rows.length === 0 && (
            <li className="px-2 py-1.5 text-sm text-muted-foreground">
              No repositories yet
              <span className="block text-xs">Use the folder button above to add one</span>
            </li>
          )}
          {topLevel.map((item) => {
            if (item.kind === "repo") return renderRow(item.row, false);
            const { category, members } = item;
            const ref: SidebarRef = { kind: "category", id: category.id };
            return (
              <li
                key={category.id}
                data-drop={dropValue(ref)}
                className={`relative rounded-md ${dragClass(ref, false)}`}
              >
                <CategoryHeader
                  category={category}
                  count={members.length}
                  holdsActive={category.collapsed && members.some((row) => row.entry.path === activeRoot)}
                  naming={naming.includes(category.id)}
                  editing={editingId === category.id}
                  onPointerDown={(e) => startDrag(e, ref, category.name)}
                  isClickAfterDrag={isClickAfterDrag}
                  onSetCollapsed={(collapsed) => setCollapsed(category.id, collapsed)}
                  onStartEdit={() => setEditingId(category.id)}
                  onStopEdit={() => setEditingId(null)}
                  onRename={(name) => rename(category.id, name)}
                />
                {!category.collapsed && <ul>{members.map((row) => renderRow(row, true))}</ul>}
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
        {draggedCategory !== undefined && (
          <div
            data-drop={DROP_END}
            className={`absolute inset-x-2 bottom-2 z-20 rounded-md border border-dashed bg-card px-2 py-1.5 text-center text-xs text-muted-foreground ${drag?.target?.kind === "end" ? DROP_HIGHLIGHT : ""}`}
          >
            Drop here to ungroup
          </div>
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
      {removing && (
        <Dialog open onOpenChange={(next) => !next && setRemoving(null)}>
          <DialogContent className="max-w-sm">
            <div>
              <DialogTitle>Remove repository?</DialogTitle>
              <DialogDescription>{removing.name} is removed from the list. No files are deleted.</DialogDescription>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => confirmRemove(removing.entry)}>
                Remove
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {drag && (
        <div
          className="pointer-events-none fixed z-50 max-w-48 truncate rounded-md bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10"
          style={{ left: drag.x + 12, top: drag.y + 12 }}
        >
          {drag.name}
        </div>
      )}
    </aside>
  );
}
