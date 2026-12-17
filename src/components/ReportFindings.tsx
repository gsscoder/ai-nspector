import { Fragment, useEffect, useRef } from "react";
import Markdown from "@/components/Markdown";
import { STATUS_BADGE } from "@/lib/project";
import type { ModuleReport, Report } from "@/types";

function ModuleBody({ module }: { module: ModuleReport }) {
  switch (module.status) {
    case "done":
      return <Markdown text={module.text} className="text-sm leading-relaxed" />;
    case "nothingFound":
      return <p className="text-sm text-muted-foreground">No findings</p>;
    case "failed":
      return (
        <p role="alert" className="text-sm text-destructive">
          {module.error}
        </p>
      );
  }
}

// Module list and the findings of the selected module.
export default function ReportFindings({
  report,
  selectedId,
  onSelect,
}: {
  report: Report;
  selectedId: string | undefined; // unknown ids select the first module with findings
  onSelect: (id: string) => void;
}) {
  const selectedRow = useRef<HTMLButtonElement>(null);
  const shown =
    report.modules.find((m) => m.moduleId === selectedId) ??
    report.modules.find((m) => m.status === "done") ??
    report.modules[0];
  const shownId = shown?.moduleId;

  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [shownId]);

  if (report.modules.length > 1) {
    return (
      <div className="flex min-h-0 flex-1 flex-col border-t @xl:flex-row">
        <ul className="flex max-h-40 shrink-0 flex-col gap-0.5 overflow-y-auto border-b p-1 @xl:max-h-none @xl:w-64 @xl:border-r @xl:border-b-0">
          {report.modules.map((m) => {
            const selected = m.moduleId === shownId;
            return (
              <li key={m.moduleId}>
                <button
                  ref={selected ? selectedRow : undefined}
                  type="button"
                  aria-current={selected}
                  onClick={() => onSelect(m.moduleId)}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 ${selected ? "bg-foreground/10" : ""}`}
                >
                  <span className="min-w-0 flex-1 truncate" title={m.moduleName}>
                    {m.moduleName}
                  </span>
                  <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs ${STATUS_BADGE[m.status].className}`}>
                    {STATUS_BADGE[m.status].label}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {shown && (
          <article key={shown.moduleId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-4">
            <h4 className="font-medium">{shown.moduleName}</h4>
            <ModuleBody module={shown} />
          </article>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto border-t p-4">
      {report.modules.map((m) => (
        <Fragment key={m.moduleId}>
          <div className="flex items-center gap-2 rounded-md px-2 py-1 text-sm">
            <span className="min-w-0 flex-1 truncate">{m.moduleName}</span>
            <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs ${STATUS_BADGE[m.status].className}`}>
              {STATUS_BADGE[m.status].label}
            </span>
          </div>
          <article className="flex flex-col gap-2">
            <h4 className="font-medium">{m.moduleName}</h4>
            <ModuleBody module={m} />
          </article>
        </Fragment>
      ))}
    </div>
  );
}
