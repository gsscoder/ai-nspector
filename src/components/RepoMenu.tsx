import { useId, useRef, useState, type ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Box, Code, Cpu, Database, Ellipsis, Folder, FolderGit2, Globe, Package, Rocket, Server, Sparkles, Terminal, Trash2, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirmations } from "@/lib/confirmations";
import type { Category, RepoEntry } from "@/types";

interface RepoIcon {
  key: string;
  label: string;
  Icon: LucideIcon;
}

interface RepoColor {
  key: string;
  label: string;
  text: string;
  swatch: string;
}

const DEFAULT_ICON: RepoIcon = { key: "folder-git", label: "Default", Icon: FolderGit2 };
const REPO_ICONS: RepoIcon[] = [
  DEFAULT_ICON,
  { key: "folder", label: "Folder", Icon: Folder },
  { key: "code", label: "Code", Icon: Code },
  { key: "box", label: "Box", Icon: Box },
  { key: "package", label: "Package", Icon: Package },
  { key: "database", label: "Database", Icon: Database },
  { key: "globe", label: "Globe", Icon: Globe },
  { key: "server", label: "Server", Icon: Server },
  { key: "terminal", label: "Terminal", Icon: Terminal },
  { key: "cpu", label: "Cpu", Icon: Cpu },
  { key: "sparkles", label: "AI", Icon: Sparkles },
  { key: "rocket", label: "Rocket", Icon: Rocket },
];

const DEFAULT_COLOR: RepoColor = { key: "default", label: "Default", text: "text-muted-foreground", swatch: "bg-muted-foreground" };
const REPO_COLORS: RepoColor[] = [
  DEFAULT_COLOR,
  { key: "red", label: "Red", text: "text-red-500", swatch: "bg-red-500" },
  { key: "orange", label: "Orange", text: "text-orange-500", swatch: "bg-orange-500" },
  { key: "yellow", label: "Yellow", text: "text-yellow-500", swatch: "bg-yellow-500" },
  { key: "green", label: "Green", text: "text-green-500", swatch: "bg-green-500" },
  { key: "teal", label: "Teal", text: "text-teal-500", swatch: "bg-teal-500" },
  { key: "blue", label: "Blue", text: "text-blue-500", swatch: "bg-blue-500" },
  { key: "purple", label: "Purple", text: "text-purple-500", swatch: "bg-purple-500" },
  { key: "pink", label: "Pink", text: "text-pink-500", swatch: "bg-pink-500" },
  { key: "slate", label: "Slate", text: "text-slate-400", swatch: "bg-slate-400" },
  { key: "lime", label: "Lime", text: "text-lime-500", swatch: "bg-lime-500" },
  { key: "contrast", label: "Contrast", text: "text-foreground", swatch: "bg-foreground" },
];

/** Where the category select sends the repo. */
export type CategoryChoice = { kind: "none" } | { kind: "existing"; id: number } | { kind: "new" };

const NONE_VALUE = "none";
const NEW_VALUE = "new";

function parseChoice(value: string): CategoryChoice {
  if (value === NONE_VALUE) return { kind: "none" };
  if (value === NEW_VALUE) return { kind: "new" };
  return { kind: "existing", id: Number(value) };
}

export const repoIcon = (key: string | undefined) => REPO_ICONS.find((i) => i.key === key) ?? DEFAULT_ICON;
export const repoColor = (key: string | undefined) => REPO_COLORS.find((c) => c.key === key) ?? DEFAULT_COLOR;

function ChoiceRow({
  label,
  value,
  options,
  onValueChange,
}: {
  label: string;
  value: string;
  options: { key: string; label: string; content: ReactNode }[];
  onValueChange: (key: string) => void;
}) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="px-0.5 text-xs font-medium text-muted-foreground">
        {label}
      </span>
      <RadioGroup aria-labelledby={labelId} value={value} onValueChange={onValueChange} className="grid grid-cols-6 gap-1">
        {options.map((o) => (
          <Radio.Root
            key={o.key}
            value={o.key}
            aria-label={o.label}
            className="flex h-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-foreground/10 data-checked:text-foreground data-checked:inset-ring-1 data-checked:inset-ring-ring"
          >
            {o.content}
          </Radio.Root>
        ))}
      </RadioGroup>
    </div>
  );
}

/** Edits the name, icon, color and category of one repo; saves through `onSave` when the popover closes with a change, with the category choice only when it changed. Asks to remove it through `onRemove`; a removal without a question drops the change. Offers to close it when `onCloseRepo` is set. */
export default function RepoMenu({
  entry,
  folderName,
  categories,
  onSave,
  onRemove,
  onCloseRepo,
}: {
  entry: RepoEntry;
  folderName: string;
  categories: Category[];
  onSave: (entry: RepoEntry, category?: CategoryChoice) => void;
  onRemove: (entry: RepoEntry) => void;
  onCloseRepo?: () => void;
}) {
  const { confirmations } = useConfirmations();
  const [open, setOpen] = useState(false);
  const popoverActions = useRef<Popover.Root.Actions>(null);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState(DEFAULT_ICON.key);
  const [color, setColor] = useState(DEFAULT_COLOR.key);
  const savedIcon = repoIcon(entry.icon).key;
  const savedColor = repoColor(entry.color).key;
  const [category, setCategory] = useState(NONE_VALUE);
  const savedCategory = entry.category === undefined ? NONE_VALUE : String(entry.category);

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) {
      setName(entry.name ?? folderName);
      setIcon(savedIcon);
      setColor(savedColor);
      setCategory(savedCategory);
      return;
    }
    // A name equal to the folder name is no custom name.
    const trimmed = name.trim() === folderName ? "" : name.trim();
    const categoryChanged = category !== savedCategory;
    if (trimmed !== (entry.name ?? "") || icon !== savedIcon || color !== savedColor || categoryChanged) {
      onSave({ ...entry, name: trimmed, icon, color }, categoryChanged ? parseChoice(category) : undefined);
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={changeOpen} actionsRef={popoverActions} modal={false}>
      <Popover.Trigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground opacity-40 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 data-popup-open:opacity-100"
            aria-label="Repository options"
          />
        }
      >
        <Ellipsis />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="isolate z-50 outline-none" align="start" side="bottom" sideOffset={4}>
          <Popover.Popup className="z-50 flex w-64 origin-(--transform-origin) flex-col gap-3 rounded-lg bg-popover p-2 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95">
            <input
              className="field h-8 text-base md:text-sm"
              aria-label="Repository name"
              placeholder={folderName}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && popoverActions.current?.close()}
            />
            <ChoiceRow
              label="Icon"
              value={icon}
              onValueChange={setIcon}
              options={REPO_ICONS.map((i) => ({ key: i.key, label: i.label, content: <i.Icon className="size-4" /> }))}
            />
            <ChoiceRow
              label="Color"
              value={color}
              onValueChange={setColor}
              options={REPO_COLORS.map((c) => ({
                key: c.key,
                label: c.label,
                content: <span className={`size-4 rounded-full ${c.swatch}`} />,
              }))}
            />
            <label className="flex flex-col gap-1">
              <span className="px-0.5 text-xs font-medium text-muted-foreground">Category</span>
              <select className="field h-8 text-base md:text-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value={NONE_VALUE}>None</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value={NEW_VALUE}>New category</option>
              </select>
            </label>
            <div role="separator" className="-mx-2 h-px bg-border" />
            {onCloseRepo && (
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                onClick={() => {
                  popoverActions.current?.close();
                  onCloseRepo();
                }}
              >
                <X />
                Close repo
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="justify-start text-destructive hover:bg-destructive/10 hover:text-destructive dark:hover:bg-destructive/20"
              onClick={() => {
                // Without a question the repo goes at once, and a save would race with its removal.
                if (confirmations.removeRepo) popoverActions.current?.close();
                else setOpen(false);
                onRemove(entry);
              }}
            >
              <Trash2 />
              Remove repository
            </Button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
