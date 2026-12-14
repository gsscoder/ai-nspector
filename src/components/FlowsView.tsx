import { useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink, Sparkles, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import CodeView from "@/components/CodeView";
import LlmHint from "@/components/LlmHint";
import ProjectReportView from "@/components/ProjectReportView";
import { createFlowAgentPrompt, openInEditor, startFlowAnalysis } from "@/api";
import { useLlmBlocked } from "@/lib/llmConfigured";
import { runOperation, useOperationRunning } from "@/lib/operations";
import { reportSummary } from "@/lib/project";
import type { Flow, FlowPart, FlowTags, FlowsFile, ProjectReport } from "@/types";

const CHIP = "rounded-md bg-muted px-1.5 py-0.5 text-xs text-foreground/80";
const WARNING_CHIP = "rounded-md bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-700 dark:text-amber-300";
const USER_INPUT = "user input reaches the prompt";

// Contract values are snake_case: "rag_answer" reads "rag answer".
const humanize = (value: string) => value.replace(/_/g, " ");

// "path:line" with a 1-based line; without a valid line suffix the whole text is the path.
function parseLocation(location: string): { path: string; line?: number } {
  const i = location.lastIndexOf(":");
  const line = Number(location.slice(i + 1));
  return i > 0 && Number.isInteger(line) && line > 0 ? { path: location.slice(0, i), line } : { path: location };
}

function LocationButton({ location, onOpen }: { location: string; onOpen: (location: string) => void }) {
  return (
    <button
      type="button"
      className="min-w-0 truncate rounded-sm font-mono text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      title={location}
      onClick={() => onOpen(location)}
    >
      {location}
    </button>
  );
}

function LocationDialog({ repoRoot, location, onClose }: { repoRoot: string; location: string; onClose: () => void }) {
  const { path, line } = parseLocation(location);
  const [openError, setOpenError] = useState<string | null>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-4xl">
        <div className="flex items-center gap-2">
          <DialogTitle className="min-w-0 flex-1 truncate font-mono text-sm font-normal" title={location}>
            {location}
          </DialogTitle>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              openInEditor(repoRoot, path).then(
                () => setOpenError(null),
                (e) => setOpenError(`Cannot open the file: ${String(e)}`),
              )
            }
          >
            <ExternalLink />
            Open in editor
          </Button>
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onClose}>
            <X />
            Close
          </Button>
        </div>
        {openError && (
          <p role="alert" className="text-sm text-destructive">
            {openError}
          </p>
        )}
        <div className="flex h-[60vh] min-h-0 flex-col overflow-hidden rounded-lg border bg-card">
          <CodeView repoPath={repoRoot} path={path} line={line} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FlowTagList({ tags }: { tags: FlowTags }) {
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm [&>dd]:flex [&>dd]:flex-wrap [&>dd]:items-center [&>dd]:gap-1.5 [&>dt]:text-muted-foreground">
      <dt>Purpose</dt>
      <dd>{humanize(tags.purpose)}</dd>
      <dt>Model</dt>
      <dd>
        {tags.model.name ?? <span className="text-muted-foreground">from config</span>}
        {Object.entries(tags.model.settings).map(([key, value]) => (
          <span key={key} className={`${CHIP} font-mono`}>
            {key}={String(value)}
          </span>
        ))}
      </dd>
      <dt>Output contract</dt>
      <dd>{humanize(tags.outputContract)}</dd>
      <dt>Input trust</dt>
      <dd>
        {tags.inputTrust === "user_controlled" ? (
          <span className={WARNING_CHIP}>{USER_INPUT}</span>
        ) : (
          humanize(tags.inputTrust)
        )}
        {tags.inputTrustNote && <span className="text-muted-foreground">{tags.inputTrustNote}</span>}
      </dd>
      <dt>Tools</dt>
      <dd>
        {tags.capabilities.length === 0 && <span className="text-muted-foreground">none</span>}
        {tags.capabilities.map((c, i) => (
          <span key={i} className={c.sideEffecting ? WARNING_CHIP : CHIP}>
            {c.name}
            {c.sideEffecting && " · side effects"}
          </span>
        ))}
      </dd>
      <dt>Output goes to</dt>
      <dd>
        {tags.destination.length === 0 && <span className="text-muted-foreground">unknown</span>}
        {tags.destination.map((d, i) => (
          <span key={i} className={CHIP}>
            {humanize(d)}
          </span>
        ))}
      </dd>
    </dl>
  );
}

function PartItem({ part, onOpenLocation }: { part: FlowPart; onOpenLocation: (location: string) => void }) {
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={CHIP}>{humanize(part.kind)}</span>
        {part.label && <span className="text-sm font-medium">{part.label}</span>}
        {part.location && (
          <span className="ml-auto flex min-w-0">
            <LocationButton location={part.location} onOpen={onOpenLocation} />
          </span>
        )}
      </div>
      {part.external && (
        <p className="text-sm text-muted-foreground">
          Loaded at runtime from {humanize(part.external.type)}
          {part.external.ref !== null && (
            <>
              : <span className="font-mono text-foreground/80">{part.external.ref}</span>
            </>
          )}
        </p>
      )}
      {part.text !== null && (
        <pre className="rounded-md bg-muted/50 p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
          {part.text}
        </pre>
      )}
      {part.text !== null && !part.verified && (
        <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300">
          <TriangleAlert className="size-3.5 shrink-0" />
          Text not found verbatim in the source
        </p>
      )}
    </li>
  );
}

// The parent keys this view by the flow, so the prompt review closes when another flow is selected.
function FlowDetail({
  repoRoot,
  repoName,
  projectId,
  projectName,
  flow,
  onOpenLocation,
  onShow,
}: {
  repoRoot: string;
  repoName: string;
  projectId: string;
  projectName: string;
  flow: Flow;
  onOpenLocation: (location: string) => void;
  onShow: () => void; // selects the flow and its tab
}) {
  const [report, setReport] = useState<ProjectReport | null>(null);
  const key = `flow-review:${repoRoot}:${projectId}:${flow.id}`;
  const running = useOperationRunning(key);
  const llmBlocked = useLlmBlocked();

  async function analyzePrompts() {
    const result = await runOperation(
      {
        title: `Reviewing prompts of flow ${flow.name} in ${projectName}`,
        repoRoot,
        repoName,
        key,
        projectId,
        onOpen: onShow,
        kind: "findings",
        lastDurationSecs: report && !report.cancelled ? report.durationSecs : undefined,
      },
      (opId) => startFlowAnalysis(repoRoot, projectId, flow.id, opId),
      { summary: (r) => reportSummary(r, 1), cancelled: (r) => r.cancelled },
    );
    // a run cancelled before the answer has no entry to show
    if (result && result.modules.length > 0) setReport(result);
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      <section className="flex flex-col gap-5 rounded-xl border bg-card p-4">
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="text-lg font-semibold tracking-tight">{flow.name}</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {flow.uncertain && <span className={`${WARNING_CHIP} mr-2`}>Uncertain</span>}
              {flow.summary}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <LlmHint />
            <Button variant="outline" size="sm" disabled={llmBlocked || running} onClick={analyzePrompts}>
              {running ? <span className="spinner" /> : <Sparkles />}
              {running ? "Running" : "Analyze prompts"}
            </Button>
          </div>
        </div>
        <FlowTagList tags={flow.tags} />
        {flow.locations.length > 0 && (
          <div>
            <h4 className="mb-2 text-sm font-medium">Locations</h4>
            <ul className="flex flex-col gap-1">
              {flow.locations.map((location, i) => (
                <li key={i} className="flex min-w-0 items-center gap-2">
                  <LocationButton location={location} onOpen={onOpenLocation} />
                  {i === 0 && <span className="shrink-0 text-xs text-muted-foreground">interaction point</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {flow.parts.length > 0 && (
          <div>
            <h4 className="mb-2 text-sm font-medium">Parts</h4>
            <ol className="flex flex-col gap-3">
              {flow.parts.map((part, i) => (
                <PartItem key={i} part={part} onOpenLocation={onOpenLocation} />
              ))}
            </ol>
          </div>
        )}
      </section>
      {report && (
        <ProjectReportView
          key={report.createdAt}
          report={report}
          analysisName="Prompt review"
          requested={1}
          promptTask={{
            title: `Writing agent prompt for flow ${flow.name} in ${projectName}`,
            repoRoot,
            repoName,
            key: `agent-prompt:${repoRoot}:${projectId}:${flow.id}`,
            projectId,
          }}
          createPrompt={(findings, opId) =>
            createFlowAgentPrompt(repoRoot, projectId, flow.id, findings[0]?.text ?? "", opId)
          }
          onClose={() => setReport(null)}
        />
      )}
    </div>
  );
}

// flows.flows has at least one flow; the parent keys this view by the file so the selection resets.
export default function FlowsView({
  repoRoot,
  repoName,
  projectId,
  projectName,
  flows,
  selectedId,
  onSelect,
  onShowFlows,
}: {
  repoRoot: string;
  repoName: string;
  projectId: string;
  projectName: string;
  flows: FlowsFile;
  selectedId: string | undefined; // unknown ids select the first flow
  onSelect: (flowId: string) => void;
  onShowFlows: () => void;
}) {
  const selected = flows.flows.find((f) => f.id === selectedId) ?? flows.flows[0];
  // Every flow the user opened stays mounted, so a prompt review and its report survive a flow switch.
  const [visited, setVisited] = useState<Flow[]>([flows.flows[0]]);
  const [unmatchedOpen, setUnmatchedOpen] = useState(false);
  const [shownLocation, setShownLocation] = useState<string | null>(null);
  const unmatched = flows.unmatched.length;

  function select(flow: Flow) {
    onSelect(flow.id);
    setVisited((all) => (all.includes(flow) ? all : [...all, flow]));
  }

  return (
    <div className="flex items-start gap-6">
      <aside className="w-72 shrink-0">
        <ul className="flex flex-col gap-0.5">
          {flows.flows.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                className={`w-full rounded-md px-2.5 py-1.5 text-left text-sm outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 ${f === selected ? "bg-muted" : "hover:bg-muted/50"}`}
                title={f.name}
                data-focus-id={`flow:${f.id}`}
                aria-current={f === selected ? "true" : undefined}
                onClick={() => select(f)}
              >
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  {f.tags.inputTrust === "user_controlled" && (
                    <span className="shrink-0" title={USER_INPUT}>
                      <TriangleAlert className="size-3.5 text-amber-600 dark:text-amber-400" />
                      <span className="sr-only">{USER_INPUT}</span>
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  <span className={CHIP}>{humanize(f.tags.purpose)}</span>
                  {f.uncertain && (
                    <span className="rounded border px-1 text-[10px] leading-4 text-muted-foreground">Uncertain</span>
                  )}
                </div>
              </button>
            </li>
          ))}
        </ul>
        {unmatched > 0 && (
          <div className="mt-4">
            <Button
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              aria-expanded={unmatchedOpen}
              onClick={() => setUnmatchedOpen(!unmatchedOpen)}
            >
              {unmatchedOpen ? <ChevronDown /> : <ChevronRight />}
              {unmatched} candidate {unmatched === 1 ? "file" : "files"} without a flow
            </Button>
            {unmatchedOpen && (
              <ul className="mt-1 flex flex-col gap-0.5 px-2.5">
                {flows.unmatched.map((path) => (
                  <li key={path} className="truncate font-mono text-xs text-muted-foreground" title={path}>
                    {path}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </aside>
      {visited.map((f) => (
        <div key={f.id} hidden={f !== selected} className="flex min-w-0 flex-1">
          <FlowDetail
            repoRoot={repoRoot}
            repoName={repoName}
            projectId={projectId}
            projectName={projectName}
            flow={f}
            onOpenLocation={setShownLocation}
            onShow={() => {
              select(f);
              onShowFlows();
            }}
          />
        </div>
      ))}
      {shownLocation !== null && (
        <LocationDialog repoRoot={repoRoot} location={shownLocation} onClose={() => setShownLocation(null)} />
      )}
    </div>
  );
}
