import { useEffect, useState } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { CheckIcon, ChevronDown, GitBranch, Info } from "lucide-react";
import { listBranches } from "@/api";
import { useRepoBusy } from "@/lib/operations";
import type { BranchKind, Branches, GitState } from "@/types";

interface BranchItem {
  kind: BranchKind;
  name: string;
}

interface BranchGroup {
  value: string;
  items: BranchItem[];
}

type BranchList = { kind: "loading" } | { kind: "failed"; error: string } | { kind: "ready"; groups: BranchGroup[] };

const SHORT_COMMIT_LENGTH = 7;

const itemName = (item: BranchItem) => item.name;
const sameItem = (a: BranchItem, b: BranchItem) => a.kind === b.kind && a.name === b.name;
const filesLabel = (count: number) => `${count} uncommitted ${count === 1 ? "file" : "files"}`;

function toGroups(branches: Branches): BranchGroup[] {
  const groups: BranchGroup[] = [
    { value: "Local", items: branches.local.map((name) => ({ kind: "local", name })) },
    { value: "Remote", items: branches.remote.map((name) => ({ kind: "remote", name })) },
  ];
  return groups.filter((g) => g.items.length > 0);
}

// A detached HEAD has no branch: the short commit names it.
const branchName = (git: GitState) => git.branch ?? git.commit?.slice(0, SHORT_COMMIT_LENGTH) ?? "HEAD";

// The trigger shows the branch and its change count; the menu lists the branches of the repo and switches on pick.
export default function BranchMenu({
  repoRoot,
  git,
  switching,
  triggerClassName,
  onSwitch,
}: {
  repoRoot: string;
  git: GitState;
  switching: boolean;
  triggerClassName: string;
  onSwitch: (kind: BranchKind, name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<BranchList>({ kind: "loading" });
  const taskBusy = useRepoBusy(repoRoot);
  const name = branchName(git);
  const changeCount = git.changes?.total ?? 0;
  const current: BranchItem | null = git.branch === null ? null : { kind: "local", name: git.branch };
  // git switches a branch only on a clean worktree, so the changes block the menu as well.
  const blockedByChanges = !switching && !taskBusy && changeCount > 0;
  const blocked = switching
    ? "A branch switch is running."
    : taskBusy
      ? "A task of this repo is running. Wait for it or cancel it to switch the branch."
      : blockedByChanges
        ? `Commit or discard ${changeCount} changed ${changeCount === 1 ? "file" : "files"} before switching branches.`
        : null;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listBranches(repoRoot).then(
      (branches) => !cancelled && setList({ kind: "ready", groups: toGroups(branches) }),
      (e: unknown) => !cancelled && setList({ kind: "failed", error: String(e) }),
    );
    return () => {
      cancelled = true;
    };
  }, [open, repoRoot]);

  function choose(item: BranchItem) {
    if (current !== null && sameItem(item, current)) return;
    onSwitch(item.kind, item.name);
  }

  return (
    <Combobox.Root<BranchItem>
      open={open}
      onOpenChange={setOpen}
      items={list.kind === "ready" ? list.groups : []}
      value={current}
      onValueChange={(item) => item !== null && choose(item)}
      itemToStringLabel={itemName}
      isItemEqualToValue={sameItem}
    >
      <Combobox.Trigger
        className={triggerClassName}
        title={changeCount > 0 ? `${name}, ${filesLabel(changeCount)}` : name}
        aria-label="Branch"
        data-focus-id="path:branch"
      >
        <span className="flex h-6.5 min-w-0 items-center gap-1.5 px-1">
          <GitBranch aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-6 max-w-40 truncate">{name}</span>
          <ChevronDown aria-hidden className="size-3 shrink-0" />
        </span>
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner className="isolate z-50 outline-none" align="start" sideOffset={4}>
          <Combobox.Popup className="z-50 flex max-h-(--available-height) w-72 origin-(--transform-origin) flex-col gap-1 overflow-hidden rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <Combobox.Input className="field h-7 text-base md:text-sm" placeholder="Search branches" aria-label="Search branches" />
            {blocked !== null && (
              <p className="flex items-start gap-1.5 px-1.5 py-1 text-xs text-muted-foreground">
                <Info aria-hidden className="mt-px size-3.5 shrink-0" />
                <span className="min-w-0 text-pretty">{blocked}</span>
              </p>
            )}
            {list.kind === "loading" && <p className="px-1.5 py-1 text-sm text-muted-foreground">Loading branches…</p>}
            {list.kind === "failed" && <p className="px-1.5 py-1 text-sm text-destructive">{list.error}</p>}
            {list.kind === "ready" && (
              <Combobox.List className="min-h-0 overflow-y-auto">
                {(group: BranchGroup) => (
                  <Combobox.Group key={group.value} items={group.items}>
                    <Combobox.GroupLabel className="px-1.5 py-1 text-xs font-medium text-muted-foreground">
                      {group.value}
                    </Combobox.GroupLabel>
                    <Combobox.Collection>
                      {(item: BranchItem) => (
                        <Combobox.Item
                          key={item.name}
                          value={item}
                          disabled={blocked !== null}
                          className="relative flex cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:text-muted-foreground data-selected:text-foreground"
                        >
                          <span className="min-w-0 truncate">{item.name}</span>
                          <Combobox.ItemIndicator className="pointer-events-none absolute right-2 flex items-center justify-center">
                            <CheckIcon className="size-4" />
                          </Combobox.ItemIndicator>
                        </Combobox.Item>
                      )}
                    </Combobox.Collection>
                  </Combobox.Group>
                )}
              </Combobox.List>
            )}
            {list.kind === "ready" && (
              <Combobox.Empty className="px-1.5 py-1 text-sm text-muted-foreground empty:hidden">
                No branch matches the filter.
              </Combobox.Empty>
            )}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
