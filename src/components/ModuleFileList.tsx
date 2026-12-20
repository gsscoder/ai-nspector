import { ArrowUpDown, ChevronsUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { MetricsState } from "@/components/FileMetrics";
import { CHANGE_STATUS } from "@/lib/changes";
import { splitPath } from "@/lib/project";
import type { ChangedFile, FileMetrics, Module, Outlier } from "@/types";

const SORTS = [
  { value: "default", label: "Default order" },
  { value: "size", label: "Size" },
  { value: "complexity", label: "Complexity" },
] as const;

export type FileSort = (typeof SORTS)[number]["value"];

const OUTLIER_CAUSES: Record<Outlier, string> = {
  size: "code lines",
  longest: "longest function",
  complexity: "complexity",
};

// High values first; files without a value keep their order at the end.
function sortFiles(files: Module["files"], sort: FileSort, byPath: Map<string, FileMetrics> | undefined) {
  if (sort === "default" || !byPath) return files;
  const value = (path: string) => {
    const measure = byPath.get(path)?.metrics;
    return (sort === "size" ? measure?.codeLines : measure?.mostComplex?.value) ?? -1;
  };
  return [...files].sort((a, b) => value(b.path) - value(a.path));
}

export default function ModuleFileList({
  files,
  selected,
  checked,
  disabled,
  changes,
  metrics,
  sort,
  onSort,
  onCheck,
  onSelect,
}: {
  files: Module["files"];
  selected: string | undefined;
  checked: Set<string>;
  disabled: boolean;
  changes: Map<string, ChangedFile>;
  metrics: MetricsState;
  sort: FileSort;
  onSort: (sort: FileSort) => void;
  onCheck: (paths: Set<string>) => void;
  onSelect: (path: string) => void;
}) {
  function toggle(path: string) {
    const next = new Set(checked);
    if (!next.delete(path)) next.add(path);
    onCheck(next);
  }

  const byPath = metrics && "files" in metrics ? metrics.files : undefined;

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
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label="Sort files"
                title="Sort files"
              />
            }
          >
            <ArrowUpDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-40">
            <DropdownMenuRadioGroup value={sort} onValueChange={onSort}>
              {SORTS.map((s) => (
                <DropdownMenuRadioItem key={s.value} value={s.value} closeOnClick>
                  {s.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1">
        {sortFiles(files, sort, byPath).map((f) => {
          const { name, dir } = splitPath(f.path);
          const change = changes.get(f.path);
          const status = change && CHANGE_STATUS[change.status];
          const outliers = byPath?.get(f.path)?.outliers ?? [];
          const outlierText = `High for this project: ${outliers.map((o) => OUTLIER_CAUSES[o]).join(", ")}`;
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
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    {outliers.length > 0 && (
                      <span role="img" aria-label={outlierText} title={outlierText} className="text-foreground/80">
                        <ChevronsUp className="size-3.5" />
                      </span>
                    )}
                    {status && (
                      <span
                        role="img"
                        aria-label={status.label}
                        title={status.label}
                        className={`font-mono text-xs font-semibold ${status.className}`}
                      >
                        {status.letter}
                      </span>
                    )}
                  </span>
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
