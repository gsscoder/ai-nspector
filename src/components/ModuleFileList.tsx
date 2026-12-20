import { Button } from "@/components/ui/button";
import { CHANGE_STATUS } from "@/lib/changes";
import { splitPath } from "@/lib/project";
import type { ChangedFile, Module } from "@/types";

export default function ModuleFileList({
  files,
  selected,
  checked,
  disabled,
  changes,
  onCheck,
  onSelect,
}: {
  files: Module["files"];
  selected: string | undefined;
  checked: Set<string>;
  disabled: boolean;
  changes: Map<string, ChangedFile>;
  onCheck: (paths: Set<string>) => void;
  onSelect: (path: string) => void;
}) {
  function toggle(path: string) {
    const next = new Set(checked);
    if (!next.delete(path)) next.add(path);
    onCheck(next);
  }

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b py-1.5 pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {checked.size} of {files.length} {files.length === 1 ? "file" : "files"}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
          disabled={disabled}
          onClick={() => onCheck(new Set(files.map((f) => f.path)))}
        >
          All
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
          disabled={disabled}
          onClick={() => onCheck(new Set())}
        >
          None
        </Button>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1">
        {files.map((f) => {
          const { name, dir } = splitPath(f.path);
          const change = changes.get(f.path);
          const status = change && CHANGE_STATUS[change.status];
          return (
            <li key={f.path} className="flex items-center gap-1.5 pl-2">
              <input
                type="checkbox"
                className="shrink-0 accent-primary"
                aria-label={`Include ${f.path} in the analysis`}
                checked={checked.has(f.path)}
                disabled={disabled}
                onChange={() => toggle(f.path)}
              />
              <button
                className={`min-w-0 flex-1 rounded-md px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 ${f.path === selected ? "bg-foreground/10" : "hover:bg-foreground/5"}`}
                title={f.path}
                data-focus-id={`file:${f.path}`}
                aria-current={f.path === selected ? "true" : undefined}
                onClick={() => onSelect(f.path)}
              >
                <div className="flex items-center gap-2">
                  <span className="truncate">{name}</span>
                  {!f.primary && (
                    <span className="shrink-0 rounded border px-1 text-[10px] leading-4 text-muted-foreground">secondary</span>
                  )}
                  {status && (
                    <span
                      role="img"
                      aria-label={status.label}
                      title={status.label}
                      className={`ml-auto shrink-0 font-mono text-xs font-semibold ${status.className}`}
                    >
                      {status.letter}
                    </span>
                  )}
                </div>
                <div className="truncate text-xs text-muted-foreground">{dir}</div>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
