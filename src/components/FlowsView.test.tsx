// Tests of FlowsView.tsx: the source locations, the warnings and the prompt review. start_flow_analysis is mocked.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FlowsView from "@/components/FlowsView";
import { EMPTY_FS } from "@/lib/fsChanges";
import { LlmConfiguredContext } from "@/lib/llmConfigured";
import { makeReport } from "@/test/fixtures";
import { callsOf, mockCommands } from "@/test/ipc";
import type { Flow, FlowPart, FlowsFile } from "@/types";

vi.mock("shiki", () => ({
  codeToHtml: async () =>
    `<pre>${Array.from({ length: 12 }, (_, i) => `<span class="line">row ${i + 1}</span>`).join("\n")}</pre>`,
}));

const flow = (id: string, extra: Partial<Flow> = {}): Flow => ({
  id,
  name: `Flow ${id}`,
  summary: "",
  uncertain: false,
  locations: [],
  tags: {
    purpose: "generation",
    model: { name: null, settings: {} },
    outputContract: "free_text",
    inputTrust: "internal_only",
    capabilities: [],
    destination: [],
  },
  parts: [],
  ...extra,
});

const part = (extra: Partial<FlowPart>): FlowPart => ({
  kind: "system",
  label: null,
  text: "prompt text",
  location: null,
  external: null,
  verified: true,
  ...extra,
});

// Holds the selected flow as the workspace does.
function Harness({ repoRoot, flows, initialId }: { repoRoot: string; flows: FlowsFile; initialId?: string }) {
  const [selectedId, setSelectedId] = useState(initialId);
  return (
    <FlowsView
      repoRoot={repoRoot}
      commit={null}
      repoName="repo"
      projectId="app"
      projectName="app"
      flows={flows}
      selectedId={selectedId}
      onSelect={setSelectedId}
      onShowFlows={() => {}}
      visible
      fs={EMPTY_FS}
    />
  );
}

const flowsFile = (flows: Flow[], unmatched: string[] = [], saveError?: string): FlowsFile => ({
  project: "app",
  cacheKey: "k",
  model: "test-model",
  generatedAt: "2026-12-18T00:00:00Z",
  candidates: unmatched,
  unmatched,
  flows,
  outdated: false,
  saveError,
});

// A repo root per test: the reports store is module state.
function show(
  repoRoot: string,
  flows: Flow[],
  unmatched: string[] = [],
  configured?: boolean,
  saveError?: string,
) {
  const report = makeReport({ id: "f1", kind: "flow", model: "model-f1", modules: [
    { moduleId: flows[0].id, moduleName: flows[0].name, status: "done", text: "finding", error: null, paths: [] },
  ] });
  let reviewed = false;
  const calls = mockCommands({
    read_file: () => "source",
    list_reports: () => ({ reports: reviewed ? [report] : [], changed: [] }),
    start_flow_analysis: () => {
      reviewed = true;
      return report;
    },
  });
  const file = flowsFile(flows, unmatched, saveError);
  render(
    <LlmConfiguredContext.Provider value={configured}>
      <Harness repoRoot={repoRoot} flows={file} />
    </LlmConfiguredContext.Provider>,
  );
  return calls;
}

const click = (name: string | RegExp) => act(async () => fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => {
  // jsdom has no scrollIntoView; CodeView calls it for the jump
  Element.prototype.scrollIntoView = () => {};
});

describe("FlowsView locations", () => {
  const paths = (calls: ReturnType<typeof show>) =>
    callsOf(calls, "read_file").map((c) => c.args);

  it("opens the file of path:line at that line", async () => {
    const calls = show("/line", [flow("a", { locations: ["src/a.py:12"] })]);
    await click("src/a.py:12");
    const row = await screen.findByText("row 12");
    await waitFor(() => expect(row.classList.contains("bg-amber-500/15")).toBe(true));
    expect(paths(calls)).toEqual([{ repoPath: "/line", path: "src/a.py" }]);
  });

  it.each(["src/a.py:x", "src/a.py:0"])("takes all of '%s' as the path", async (location) => {
    const calls = show(`/${location}`, [flow("a", { locations: [location] })]);
    await click(location);
    expect(paths(calls)).toEqual([{ repoPath: `/${location}`, path: location }]);
  });
});

describe("FlowsView warnings", () => {
  it("warns only for prompt text that is not in the source", () => {
    // unverified text can be invented by the model
    const external = part({ text: null, verified: false, external: { type: "database", ref: null } });
    show("/unverified", [flow("a", { parts: [part({ verified: false }), part({}), external] })]);
    expect(screen.getAllByText("Text not found verbatim in the source")).toHaveLength(1);
  });

  it("marks the flow that user input reaches", async () => {
    const risky = flow("a");
    show("/trust", [{ ...risky, tags: { ...risky.tags, inputTrust: "user_controlled" } }, flow("b")]);
    const row = (name: string) => screen.getByTitle(name);
    const warning = "user input reaches the prompt";
    expect(row("Flow a").textContent).toContain(warning);
    expect(row("Flow b").textContent).not.toContain(warning);
    // the list marker and the input trust tag of the shown flow
    expect(screen.getAllByText(warning)).toHaveLength(2);
    await act(async () => fireEvent.click(row("Flow b")));
    // the first detail stays mounted but hidden
    const visible = screen.getAllByText(warning).filter((el) => el.closest("[hidden]") === null);
    expect(visible.map((el) => el.closest("button")?.title)).toEqual(["Flow a"]);
  });

  it("lists the candidate files without a flow on request", async () => {
    show("/unmatched", [flow("a")], ["src/x.py", "src/y.py"]);
    expect(screen.queryByText("src/x.py")).toBeNull();
    await click("2 candidate files without a flow");
    screen.getByText("src/x.py");
    screen.getByText("src/y.py");
  });
});

describe("FlowsView prompt review", () => {
  it("publishes the report of the review to the flow", async () => {
    const calls = show("/review", [flow("a")]);
    await click("Analyze prompts");
    expect(callsOf(calls, "start_flow_analysis").map((c) => c.args)).toEqual([
      expect.objectContaining({ repoPath: "/review", projectId: "app", flowId: "a" }),
    ]);
    expect(screen.getByRole("button", { name: /^Reports/ }).textContent).toMatch(/^Reports1/);
    await click(/^Reports/);
    screen.getByText("model-f1");
  });

  it("disables the review while the LLM is not configured", () => {
    show("/nollm", [flow("a")], [], false);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Analyze prompts" }).disabled).toBe(true);
    screen.getByText("Configure the LLM in Settings first.");
  });

  it("disables the review of an unsaved flow", () => {
    show("/unsaved", [flow("a")], [], true, "disk full");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Analyze prompts" }).disabled).toBe(true);
  });
});

describe("FlowsView selection", () => {
  const flows = () => [flow("a", { locations: ["src/a.py"] }), flow("b", { locations: ["src/b.py"] })];
  // role queries skip hidden details, so this finds the location of the shown flow only
  const shown = () => screen.getByRole("button", { name: /^src\// });

  it("keeps the detail when equal flows arrive as new objects", async () => {
    // a reload or a save replaces the file; the open detail must not disappear or mount twice
    mockCommands({ list_reports: () => ({ reports: [], changed: [] }) });
    const errors = vi.spyOn(console, "error");
    const view = () => <Harness repoRoot="/replaced" flows={flowsFile(flows())} />;
    const { rerender } = render(view());
    const before = shown();
    await act(async () => rerender(view()));
    expect(shown()).toBe(before);
    await click(/^Flow b/);
    await click(/^Flow a/);
    expect(shown()).toBe(before);
    expect(screen.getAllByText("src/a.py")).toHaveLength(1);
    expect(screen.getAllByText("src/b.py")).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("shows the selected flow on mount when it is not the first one", async () => {
    // the workspace keeps the selection while the view is unmounted
    mockCommands({ list_reports: () => ({ reports: [], changed: [] }) });
    await act(async () => {
      render(<Harness repoRoot="/preselected" flows={flowsFile(flows())} initialId="b" />);
    });
    expect(shown().textContent).toBe("src/b.py");
  });
});
