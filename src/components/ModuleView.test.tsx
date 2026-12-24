// Tests of ModuleView.tsx: the filter button, and the code header with the Source and Diff modes, the jump, and the buttons of a changed file.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ModuleView from "@/components/ModuleView";
import { DiffContext } from "@/lib/diffContext";
import { EMPTY_FS } from "@/lib/fsChanges";
import { callsOf, mockCommands } from "@/test/ipc";
import type { ChangedFile, ChangeStatus, Module } from "@/types";

vi.mock("@/components/CodeView", () => ({
  default: ({ path, visible }: { path: string; visible: boolean }) => <div data-visible={visible}>source of {path}</div>,
}));
vi.mock("@/components/DiffView", () => ({ default: ({ file }: { file: ChangedFile }) => <div>diff of {file.path}</div> }));
vi.mock("@/components/FileMetrics", () => ({
  default: ({ onJump }: { onJump: (line: number) => void }) => <button onClick={() => onJump(3)}>jump</button>,
}));

const module: Module = {
  id: "m",
  name: "m",
  purpose: "",
  files: [
    { path: "a.ts", primary: true },
    { path: "b.ts", primary: true },
  ],
};

const changeOf = (path: string, status: ChangeStatus): [string, ChangedFile] => [path, { path, status }];

function show(
  changes: Map<string, ChangedFile>,
  selectedFile = "a.ts",
  openDiff = vi.fn(),
  initialFilter?: string,
) {
  const calls = mockCommands({ list_analyses: () => [], list_reports: () => ({ reports: [], changed: [] }), open_in_editor: () => null });
  const view = (analysisFilter: string | undefined) => (
    <DiffContext.Provider value={{ split: false, setSplit: () => {}, openDiff }}>
      <ModuleView
        repoRoot="/repo"
        commit="c1"
        changes={changes}
        repoName="repo"
        projectId="p"
        projectName="app"
        module={module}
        checkedFiles={undefined}
        onCheckFiles={() => {}}
        selectedFile={selectedFile}
        onSelectFile={() => {}}
        metrics={null}
        analysisFilter={analysisFilter}
        onClearFilter={() => rerender(view(undefined))}
        visible
        fs={EMPTY_FS}
      />
    </DiffContext.Provider>
  );
  const { rerender } = render(view(initialFilter));
  return calls;
}

describe("ModuleView code header", () => {
  it("shows the Source and Diff toggle only for a changed file", () => {
    show(new Map([changeOf("b.ts", "modified")]));
    expect(screen.queryByRole("group", { name: "Content" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in diff view" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Diff layout" })).toBeNull();
    screen.getByText("source of a.ts");
  });

  it("shows the source first and the diff after a click on Diff", () => {
    show(new Map([changeOf("a.ts", "modified")]));
    screen.getByText("source of a.ts");
    expect(screen.getByRole("button", { name: "Source" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("group", { name: "Diff layout" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    screen.getByText("diff of a.ts");
    expect(screen.queryByText("source of a.ts")).toBeNull();
    screen.getByRole("group", { name: "Diff layout" });
  });

  it("returns to the source on a metrics jump", () => {
    show(new Map([changeOf("a.ts", "modified")]));
    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    fireEvent.click(screen.getByRole("button", { name: "jump" }));
    screen.getByText("source of a.ts");
    expect(screen.queryByText("diff of a.ts")).toBeNull();
  });

  it("opens the main diff view of the file through the context", () => {
    const openDiff = vi.fn();
    show(new Map([changeOf("a.ts", "modified")]), "a.ts", openDiff);
    fireEvent.click(screen.getByRole("button", { name: "Open in diff view" }));
    expect(openDiff).toHaveBeenCalledWith("a.ts", "diff:open");
  });

  it("hides the source from reloads while the Reports tab shows", () => {
    show(new Map());
    expect(screen.getByText("source of a.ts").dataset.visible).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Reports/ }));
    expect(screen.getByText("source of a.ts").dataset.visible).toBe("false");
  });

  it("opens a changed file in the editor", () => {
    const calls = show(new Map([changeOf("a.ts", "modified")]));
    fireEvent.click(screen.getByRole("button", { name: "Open in editor" }));
    expect(callsOf(calls, "open_in_editor")).toHaveLength(1);
  });

  it("hides Open in editor for a deleted file", () => {
    show(new Map([changeOf("a.ts", "deleted")]));
    expect(screen.queryByRole("button", { name: "Open in editor" })).toBeNull();
    screen.getByRole("button", { name: "Open in diff view" });
  });
});

describe("ModuleView analyses filter", () => {
  it("names the filter, and a click clears it and keeps the focus in the view", () => {
    show(new Map(), "a.ts", vi.fn(), "slop");
    const button = screen.getByRole("button", { name: "Clear filter: slop" });
    expect(button.textContent).toBe("Filter: slop");
    fireEvent.click(button);
    expect(screen.queryByRole("button", { name: /^Clear filter/ })).toBeNull();
    expect(document.activeElement?.textContent).toBe("Code");
  });
});
