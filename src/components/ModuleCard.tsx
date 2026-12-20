import { Button } from "@/components/ui/button";
import { CHANGED_CHIP } from "@/lib/changes";
import { STATUS_BADGE } from "@/lib/project";
import type { Module, ModuleReport } from "@/types";

// What the cards and the graph of the modules of one project share.
export interface ModuleSelection {
  modules: Module[];
  checked: Set<string>;
  disabled: boolean;
  statuses: Map<string, ModuleReport["status"]>;
  changed?: Map<string, number>; // module id to the number of changed files; absent: none
  onOpenModule: (id: string) => void;
  onCheck: (id: string) => void;
  onOpenReport: (id: string) => void;
}

export function ModuleCardGrid({
  modules,
  checked,
  disabled,
  statuses,
  changed,
  onOpenModule,
  onCheck,
  onOpenReport,
  className = "",
}: ModuleSelection & { className?: string }) {
  return (
    <div className={`grid grid-cols-1 gap-3 @xl:grid-cols-2 @4xl:grid-cols-3 ${className}`}>
      {modules.map((m) => (
        <ModuleCard
          key={m.id}
          module={m}
          checked={checked.has(m.id)}
          disabled={disabled}
          status={statuses.get(m.id)}
          changed={changed?.get(m.id)}
          onOpen={() => onOpenModule(m.id)}
          onCheck={() => onCheck(m.id)}
          onOpenReport={() => onOpenReport(m.id)}
          focusId={`module:${m.id}`}
        />
      ))}
    </div>
  );
}

export default function ModuleCard({
  module: m,
  checked,
  disabled,
  status,
  changed = 0,
  onOpen,
  onCheck,
  onOpenReport,
  focusId,
  compact = false,
  className = "",
}: {
  module: Module;
  checked: boolean;
  disabled: boolean;
  status?: ModuleReport["status"];
  changed?: number;
  onOpen: () => void;
  onCheck: () => void;
  onOpenReport: () => void;
  focusId?: string;
  compact?: boolean;
  className?: string;
}) {
  const badge = status ? STATUS_BADGE[status] : null;
  return (
    <div
      className={`relative flex flex-col rounded-xl border bg-card text-left transition-colors hover:bg-muted/40 has-[>button:focus-visible]:border-ring has-[>button:focus-visible]:ring-3 has-[>button:focus-visible]:ring-ring/50 ${compact ? "p-3" : "p-4"} ${checked ? "border-primary" : "hover:border-foreground/20"} ${className}`}
    >
      <button
        data-focus-id={focusId}
        className={`block pr-7 text-left font-medium outline-none after:absolute after:inset-0 after:rounded-xl ${compact ? "truncate" : "break-words"}`}
        title={compact ? m.name : undefined}
        onClick={onOpen}
      >
        {m.name}
      </button>
      <div
        className={`mt-1 text-sm text-muted-foreground ${compact ? "line-clamp-2" : ""}`}
      >
        {m.purpose}
      </div>
      <div
        className={`mt-auto flex items-center justify-between gap-2 text-xs text-muted-foreground ${compact ? "pt-2" : "pt-3"}`}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0">
            {m.files.length} {m.files.length === 1 ? "file" : "files"}
          </span>
          {changed > 0 && <span className={`truncate ${CHANGED_CHIP}`}>{changed} changed</span>}
        </span>
        {badge && (
          <Button
            variant="ghost"
            size="xs"
            className={`relative z-10 h-6 ${badge.className}`}
            aria-label={`${badge.label}: ${m.name}, open report`}
            onClick={onOpenReport}
          >
            {badge.label}
          </Button>
        )}
      </div>
      <label
        className={`absolute z-10 flex size-8 cursor-pointer items-center justify-center ${compact ? "top-2 right-2" : "top-3 right-3"}`}
      >
        <input
          type="checkbox"
          className="accent-primary"
          aria-label={`Include ${m.name} in the analysis`}
          checked={checked}
          disabled={disabled}
          onChange={onCheck}
        />
      </label>
    </div>
  );
}
