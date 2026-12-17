import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronDown, ChevronRight, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Category } from "@/types";

/** Edits the name in place. Saves only a changed, non-blank text, so a blur never overwrites a name that arrived while editing. */
function NameEditor({ initialName, onSave, onStop }: { initialName: string; onSave: (name: string) => void; onStop: () => void }) {
  const [startName] = useState(initialName);
  const [text, setText] = useState(initialName);
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  function finish(save: boolean) {
    if (finished.current) return;
    finished.current = true;
    const name = text.trim();
    if (save && name && name !== startName) onSave(name);
    onStop();
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  }

  return (
    <input
      ref={input}
      className="field h-7 text-base md:text-sm"
      aria-label="Category name"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(true)}
    />
  );
}

/** Collapses the category on click; renames it on double-click, `F2` or the pencil button. A pending name shows a spinner in place of the count. */
export default function CategoryHeader({
  category,
  count,
  holdsActive,
  naming,
  editing,
  onPointerDown,
  isClickAfterDrag,
  onSetCollapsed,
  onStartEdit,
  onStopEdit,
  onRename,
}: {
  category: Category;
  count: number;
  holdsActive: boolean;
  naming: boolean;
  editing: boolean;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  isClickAfterDrag: () => boolean;
  onSetCollapsed: (collapsed: boolean) => void;
  onStartEdit: () => void;
  onStopEdit: () => void;
  onRename: (name: string) => void;
}) {
  // The state before a click series, so a double-click restores it: both clicks of the series would otherwise toggle.
  const collapsedBeforeClick = useRef(category.collapsed);

  if (editing) {
    return (
      <div className="px-1 py-0.5">
        <NameEditor initialName={category.name} onSave={onRename} onStop={onStopEdit} />
      </div>
    );
  }

  const Chevron = category.collapsed ? ChevronRight : ChevronDown;
  return (
    <div className="group relative">
      <button
        className={`flex w-full items-center gap-1.5 rounded-md py-1.5 pr-8 pl-2 text-left text-xs font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring ${holdsActive ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:bg-foreground/5"}`}
        aria-expanded={!category.collapsed}
        data-focus-id={`category:${category.id}`}
        onPointerDown={onPointerDown}
        onClick={(e) => {
          if (isClickAfterDrag()) return;
          if (e.detail < 2) collapsedBeforeClick.current = category.collapsed;
          onSetCollapsed(!collapsedBeforeClick.current);
        }}
        onDoubleClick={() => {
          onSetCollapsed(collapsedBeforeClick.current);
          onStartEdit();
        }}
        onKeyDown={(e) => e.key === "F2" && onStartEdit()}
      >
        <Chevron className="size-4 shrink-0" />
        <span className="flex-1 truncate">{category.name}</span>
        {holdsActive && <span className="sr-only">Contains the open repository</span>}
        {naming ? (
          <span role="status" aria-label="Naming category" className="spinner size-3.5" />
        ) : (
          <span className="tabular-nums">{count}</span>
        )}
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground opacity-40 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100"
        aria-label="Rename category"
        onClick={onStartEdit}
      >
        <Pencil />
      </Button>
    </div>
  );
}
