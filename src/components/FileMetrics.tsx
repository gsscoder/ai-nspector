import type { ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { ChevronsUp } from "lucide-react";
import { CHANGED_CHIP } from "@/lib/changes";
import { LIST_POPUP } from "@/lib/project";
import type { Dependency, DependencyOrigin, FileMetrics as Metrics, FunctionMetric, Outlier } from "@/types";

// By path. null while the metrics load.
export type MetricsState = { files: Map<string, Metrics> } | { error: string } | null;

// The extensions the backend parses.
const PARSED = /\.(py|pyi|ts|mts|cts|tsx|js|jsx|mjs|cjs|cs|rs|go)$/;

const ORIGINS: { origin: DependencyOrigin; label: string }[] = [
  { origin: "project", label: "Project" },
  { origin: "thirdParty", label: "Third-party" },
  { origin: "builtIn", label: "Built-in" },
];

const INTERACTIVE =
  "rounded-sm outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50";

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <li className="flex max-w-full min-w-0 items-center gap-1 after:ml-1 after:text-muted-foreground after:content-['·'] last:after:content-none">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      {children}
    </li>
  );
}

function Unavailable({ reason }: { reason: string }) {
  return (
    <span title={reason} className="text-muted-foreground">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{reason}</span>
    </span>
  );
}

function Value({ outlier, children }: { outlier: boolean; children: ReactNode }) {
  if (!outlier) return <span className="shrink-0 text-foreground tabular-nums">{children}</span>;
  return (
    <span className={`flex shrink-0 items-center gap-0.5 tabular-nums ${CHANGED_CHIP}`}>
      <ChevronsUp aria-hidden="true" className="size-3" />
      {children}
      <span className="sr-only">high for this project</span>
    </span>
  );
}

function FunctionValue({
  metric,
  unit,
  outlier,
  onJump,
}: {
  metric: FunctionMetric;
  unit?: string;
  outlier: boolean;
  onJump: (line: number) => void;
}) {
  return (
    <button
      type="button"
      className={`flex min-w-0 items-center gap-1 text-foreground ${INTERACTIVE}`}
      title={`${metric.name}, line ${metric.line}`}
      onClick={() => onJump(metric.line)}
    >
      <span className="truncate">{metric.name}</span>
      <Value outlier={outlier}>
        {metric.value}
        {unit && ` ${metric.value === 1 ? unit : `${unit}s`}`}
      </Value>
    </button>
  );
}

// A count that opens its list; zero is plain text.
function CountPopover({ count, title, children }: { count: number; title: string; children: ReactNode }) {
  if (count === 0) return <Value outlier={false}>0</Value>;
  return (
    <Popover.Root modal={false}>
      <Popover.Trigger className={`text-foreground tabular-nums ${INTERACTIVE}`} aria-label={`${title} ${count}`}>
        {count}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="isolate z-50 outline-none" align="start" side="bottom" sideOffset={4}>
          <Popover.Popup aria-label={title} className={`w-80 ${LIST_POPUP}`}>
            <div className="min-h-0 overflow-y-auto p-1">{children}</div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

// Files of the module open on click; all other names are text.
function NameList({
  names,
  moduleFiles,
  onSelect,
}: {
  names: string[];
  moduleFiles: Set<string>;
  onSelect: (path: string) => void;
}) {
  return (
    <ul className="flex flex-col font-mono text-xs">
      {names.map((name) => (
        <li key={name}>
          {moduleFiles.has(name) ? (
            <Popover.Close
              className="w-full rounded-md px-2 py-1 text-left break-all outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={() => onSelect(name)}
            >
              {name}
            </Popover.Close>
          ) : (
            <span className="block px-2 py-1 break-all text-muted-foreground">{name}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

function DependencyGroups({
  dependencies,
  ...list
}: {
  dependencies: Dependency[];
  moduleFiles: Set<string>;
  onSelect: (path: string) => void;
}) {
  return ORIGINS.map(({ origin, label }) => {
    const names = dependencies.filter((d) => d.origin === origin).map((d) => d.name);
    if (names.length === 0) return null;
    return (
      <section key={origin}>
        <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">
          {label} {names.length}
        </h3>
        <NameList names={names} {...list} />
      </section>
    );
  });
}

// The metric strip of one file.
export default function FileMetrics({
  path,
  state,
  moduleFiles,
  onJump,
  onSelect,
}: {
  path: string;
  state: MetricsState;
  moduleFiles: Set<string>;
  onJump: (line: number) => void;
  onSelect: (path: string) => void;
}) {
  if (state && "error" in state) {
    return (
      <p role="alert" className="shrink-0 border-b px-4 py-1.5 text-xs text-destructive">
        {state.error}
      </p>
    );
  }
  const file = state?.files.get(path);
  const measure = file?.metrics;
  const usedBy = file?.usedBy;
  const dependencies = file?.dependencies;

  let missing = "loading";
  if (state) missing = PARSED.test(path) ? "unreadable or over 1 MB" : "not supported";
  const noFunction = measure ? "no named functions" : missing;
  const noUsedBy = measure ? "not counted: C# and Go do not import file by file" : missing;
  const outlier = (kind: Outlier) => file?.outliers.includes(kind) ?? false;

  return (
    <ul aria-label="File metrics" className="flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1 border-b px-4 py-1.5 text-xs">
      <Item label="Code lines">
        {measure ? <Value outlier={outlier("size")}>{measure.codeLines}</Value> : <Unavailable reason={missing} />}
      </Item>
      <Item label="Longest">
        {measure?.longest ? (
          <FunctionValue metric={measure.longest} unit="line" outlier={outlier("longest")} onJump={onJump} />
        ) : (
          <Unavailable reason={noFunction} />
        )}
      </Item>
      <Item label="Most complex">
        {measure?.mostComplex ? (
          <FunctionValue metric={measure.mostComplex} outlier={outlier("complexity")} onJump={onJump} />
        ) : (
          <Unavailable reason={noFunction} />
        )}
      </Item>
      <Item label="Used by">
        {usedBy ? (
          <CountPopover count={usedBy.length} title="Used by">
            <NameList names={usedBy} moduleFiles={moduleFiles} onSelect={onSelect} />
          </CountPopover>
        ) : (
          <Unavailable reason={noUsedBy} />
        )}
      </Item>
      <Item label="Dependencies">
        {dependencies ? (
          <CountPopover count={dependencies.length} title="Dependencies">
            <DependencyGroups dependencies={dependencies} moduleFiles={moduleFiles} onSelect={onSelect} />
          </CountPopover>
        ) : (
          <Unavailable reason={missing} />
        )}
      </Item>
    </ul>
  );
}
