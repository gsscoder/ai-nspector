import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronDown, ChevronUp, FolderPlus, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import CategoryHeader from "@/components/CategoryHeader";
import RepoMenu, { repoColor, repoIcon, type CategoryChoice } from "@/components/RepoMenu";
import {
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
import { dropValue, useRepoDrag, type DropTarget } from "@/lib/useRepoDrag";
import { getSettings, saveSidebarWidth } from "@/settingsApi";
import type { Repo, RepoEntry, ReposView } from "@/types";

const MIN_WIDTH = 180;
const MAX_WIDTH = 480;
const DEFAULT_WIDTH = 240;
const KEY_STEP = 16;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const clampWidth = (width: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width));
const isResizeKey = (key: string) => key === "ArrowLeft" || key === "ArrowRight";
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const DROP_HIGHLIGHT = "bg-foreground/10 inset-ring-1 inset-ring-ring";

interface RepoRow {
  entry: RepoEntry;
  folder: string;
  name: string;
}

function hoveredCategory(repos: RepoEntry[], target: DropTarget | null | undefined) {
  if (target?.kind === "category") return target.id;
  if (target?.kind === "repo") return repos.find((r) => r.path === target.path)?.category;
  return undefined;
}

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

  const { repos } = view;
  const { drag, startDrag, isClickAfterDrag } = useRepoDrag(listRef, dropRepo);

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
        .sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.entry.path, b.entry.path)),
    [view.repos],
  );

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
  }, [rows, categories]);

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

  function dropRepo(path: string, target: DropTarget) {
    const source = repos.find((r) => r.path === path);
    const hovered = target.kind === "repo" ? repos.find((r) => r.path === target.path) : undefined;
    if (!source || hovered === source || (target.kind === "repo" && !hovered)) return;
    if (hovered && hovered.category === undefined) {
      attempt(() => groupRepos([path, hovered.path]));
      return;
    }
    const category = target.kind === "category" ? target.id : (hovered?.category ?? null);
    if (category === (source.category ?? null)) return;
    changeThenRefresh(() => setRepoCategory(path, category));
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

  const dragged = drag ? repos.find((r) => r.path === drag.path) : undefined;
  const targetCategory = hoveredCategory(repos, drag?.target);
  const highlightedCategory = targetCategory !== dragged?.category ? targetCategory : undefined;
  const highlightedRepo = drag?.target?.kind === "repo" && drag.target.path !== drag.path ? drag.target.path : undefined;

  function renderRow({ entry, folder, name }: RepoRow, nested: boolean) {
    const { Icon } = repoIcon(entry.icon);
    const missing = entry.missing;
    const active = entry.path === activeRoot;
    const highlighted = !nested && entry.path === highlightedRepo;
    return (
      <li
        key={entry.path}
        data-drop={dropValue({ kind: "repo", path: entry.path })}
        className={`group relative rounded-md ${highlighted ? DROP_HIGHLIGHT : ""} ${drag?.path === entry.path ? "opacity-50" : ""}`}
      >
        <button
          className={`flex w-full items-center gap-2 rounded-md py-1.5 pr-8 ${nested ? "pl-5" : "pl-2"} text-left text-sm outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring ${active ? "bg-foreground/10" : "hover:bg-foreground/5"}`}
          title={missing ? `Folder not found: ${entry.path}` : entry.path}
          data-focus-id={`repo:${entry.path}`}
          aria-current={active ? "page" : undefined}
          onPointerDown={(e) => startDrag(e, entry.path, name)}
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
        />
      </li>
    );
  }

  return (
    <aside style={{ width }} className={`relative flex shrink-0 flex-col border-r bg-card/40 ${drag ? "select-none" : ""}`}>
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
        <ul
          ref={listRef}
          data-drop={dropValue({ kind: "ungroup" })}
          onScroll={updateCanScroll}
          className="h-full overflow-y-auto px-2 pb-2 [scrollbar-width:none]"
        >
          {rows.length === 0 && (
            <li className="px-2 py-1.5 text-sm text-muted-foreground">
              No repositories yet
              <span className="block text-xs">Use the folder button above to add one</span>
            </li>
          )}
          {categories.map((category) => {
            const members = rows.filter((row) => row.entry.category === category.id);
            return (
              <li
                key={category.id}
                data-drop={dropValue({ kind: "category", id: category.id })}
                className={`rounded-md ${highlightedCategory === category.id ? DROP_HIGHLIGHT : ""}`}
              >
                <CategoryHeader
                  category={category}
                  count={members.length}
                  holdsActive={category.collapsed && members.some((row) => row.entry.path === activeRoot)}
                  naming={naming.includes(category.id)}
                  editing={editingId === category.id}
                  onSetCollapsed={(collapsed) => setCollapsed(category.id, collapsed)}
                  onStartEdit={() => setEditingId(category.id)}
                  onStopEdit={() => setEditingId(null)}
                  onRename={(name) => rename(category.id, name)}
                />
                {!category.collapsed && <ul>{members.map((row) => renderRow(row, true))}</ul>}
              </li>
            );
          })}
          {rows.filter((row) => row.entry.category === undefined).map((row) => renderRow(row, false))}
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
        {dragged?.category !== undefined && (
          <div
            data-drop={dropValue({ kind: "ungroup" })}
            className={`absolute inset-x-2 bottom-2 z-20 rounded-md border border-dashed bg-card px-2 py-1.5 text-center text-xs text-muted-foreground ${drag?.target?.kind === "ungroup" ? DROP_HIGHLIGHT : ""}`}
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
