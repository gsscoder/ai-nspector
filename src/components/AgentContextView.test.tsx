// Tests of the agent context screen: the file list, the reader and the cover over tool configuration.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AgentContextView from "@/components/AgentContextView";
import { CoveredContext, EMPTY_FS, recordChange, type FsChanges } from "@/lib/fsChanges";
import { callsOf, deferred, mockCommands, queued, type CommandHandler } from "@/test/ipc";
import type { AgentFile, ChangedFile } from "@/types";

vi.mock("shiki", () => ({ codeToHtml: async (text: string) => `<pre>${text}</pre>` }));

const file = (path: string, group: AgentFile["group"], overrides: Partial<AgentFile> = {}): AgentFile => ({
  path,
  source: path,
  group,
  size: 400,
  atStart: false,
  local: false,
  ...overrides,
});

const FILES = [
  file("AGENTS.md", "instructions", { size: 6400, atStart: true }),
  file("src/AGENTS.md", "instructions"),
  file("memory-bank/a.md", "knowledge"),
  file(".claude/skills/review/SKILL.md", "agents", { local: true }),
  file(".mcp.json", "config"),
  file("opencode.json", "config"),
];

const SECRET = "secret-value";
const DIFF = `@@ -1 +1 @@\n-old\n+${SECRET}\n`;

interface Shown {
  path: string;
  fs: FsChanges;
  commit: string;
  changes: ChangedFile[];
  covered: boolean;
}

function renderView(
  path: string,
  options: { changes?: ChangedFile[]; readFile?: CommandHandler; files?: AgentFile[] } = {},
) {
  const calls = mockCommands({ read_file: options.readFile ?? (() => SECRET), file_diff: () => DIFF });
  const onSelect = vi.fn();
  let shown: Shown = { path, fs: EMPTY_FS, commit: "c1", changes: options.changes ?? [], covered: false };
  const view = () => (
    <CoveredContext.Provider value={shown.covered}>
      <AgentContextView
        repoRoot="/repo"
        commit={shown.commit}
        files={options.files ?? FILES}
        changes={new Map(shown.changes.map((c) => [c.path, c]))}
        selected={shown.path}
        onSelect={onSelect}
        fs={shown.fs}
      />
    </CoveredContext.Provider>
  );
  const { rerender } = render(view());
  return {
    onSelect,
    reads: () => callsOf(calls, "read_file").length,
    diffs: () => callsOf(calls, "file_diff").length,
    show: (change: Partial<Shown>) => {
      shown = { ...shown, ...change };
      rerender(view());
    },
  };
}

// The header of the reader has the same title as the row of the selected file.
function row(path: string) {
  const found = screen.getAllByTitle(path).find((e) => e.dataset.focusId === `context-file:${path}`);
  if (!found) throw new Error(`no row: ${path}`);
  return found;
}
const touched = (path: string, fs = EMPTY_FS) =>
  recordChange(fs, { root: "/repo", paths: [path], all: false, git: false, structural: false });
const modified = (path: string, added = 1): ChangedFile => ({ path, status: "modified", added, deleted: 1 });
const showContent = () => fireEvent.click(screen.getByRole("button", { name: "Show content" }));
const expectCovered = () => {
  screen.getByRole("button", { name: "Show content" });
  expect(screen.queryByText(SECRET)).toBeNull();
};

describe("AgentContextView list", () => {
  it("shows the total and one section per group with its file count", async () => {
    renderView("AGENTS.md");
    await screen.findByText(SECRET);
    screen.getByText("Files that direct AI coding agents in this repo · 6 files · ~1.6k tokens at start");
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Instructions2",
      "Knowledge1",
      "Agents and skills1",
      "Tool configuration2",
    ]);
  });

  it("shows name, badges, git status, folder and tokens of a file", async () => {
    renderView("AGENTS.md", { changes: [modified("src/AGENTS.md")] });
    await screen.findByText(SECRET);
    expect(row("AGENTS.md").textContent).toBe("AGENTS.mdat start~1.6k tokens");
    expect(row("src/AGENTS.md").textContent).toBe("AGENTS.mdMsrc · ~100 tokens");
    expect(row(".mcp.json").textContent).toBe(".mcp.json");
  });

  it("shows no tokens for a binary file", async () => {
    const font = ".claude/skills/review/Inter.TTF";
    renderView("AGENTS.md", { files: [...FILES, file(font, "agents")] });
    await screen.findByText(SECRET);
    expect(row(font).textContent).toBe("Inter.TTF.claude/skills/review");
  });

  it("names a skill by its folder", async () => {
    renderView("AGENTS.md");
    await screen.findByText(SECRET);
    expect(row(".claude/skills/review/SKILL.md").textContent).toBe("reviewlocal.claude/skills · ~100 tokens");
  });

  it("marks the selected file and selects another one", async () => {
    const { onSelect } = renderView("AGENTS.md");
    await screen.findByText(SECRET);
    expect(row("AGENTS.md").getAttribute("aria-current")).toBe("true");
    fireEvent.click(row("memory-bank/a.md"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("memory-bank/a.md");
  });

  it("scrolls to the group of the file on open, not on a row click", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return this.textContent?.startsWith("Knowledge") ? 120 : 300;
    });
    const { show } = renderView("memory-bank/a.md");
    await screen.findByText(SECRET);
    const list = row("AGENTS.md").closest(".overflow-y-auto");
    expect(list?.scrollTop).toBe(120);
    show({ path: ".mcp.json" });
    expect(list?.scrollTop).toBe(120);
  });

  it("shows the list in the popover of a narrow view, with the focus on the selected file", async () => {
    const { onSelect } = renderView("src/AGENTS.md");
    await screen.findByText(SECRET);
    fireEvent.click(screen.getByRole("button", { name: /^AGENTS\.md.*6 files$/ }));
    const popover = await screen.findByRole("dialog", { name: "Files" });
    await waitFor(() => expect(document.activeElement).toBe(within(popover).getByTitle("src/AGENTS.md")));
    fireEvent.click(within(popover).getByTitle("memory-bank/a.md"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("memory-bank/a.md");
  });
});

describe("AgentContextView content", () => {
  it("reloads the file after a change on disk", async () => {
    const { reads, show } = renderView("AGENTS.md");
    await screen.findByText(SECRET);
    show({ fs: touched("AGENTS.md") });
    await waitFor(() => expect(reads()).toBe(2));
  });

  it.each([".claude/skills/deploy/.env", ".claude/skills/deploy/.env.local"])(
    "covers %s, with its diff, and reads nothing before the click",
    async (path) => {
      const { reads, diffs } = renderView(path, { files: [file(path, "agents")], changes: [modified(path)] });
      expectCovered();
      fireEvent.click(screen.getByRole("button", { name: "Diff" }));
      await act(async () => {});
      expectCovered();
      expect(reads() + diffs()).toBe(0);
      expect(screen.queryByRole("button", { name: "Open in diff view" })).toBeNull();
      showContent();
      await screen.findByText(SECRET);
    },
  );

  it.each<[string, AgentFile[]]>([
    [".env", []],
    ["deploy/.env.local", []],
    [".claude/settings.local.json", [file(".claude/settings.local.json", "config")]],
    ["shared/mcp.json", [file(".mcp.json", "config", { linkTarget: "shared/mcp.json" })]],
  ])("covers a link to %s and reads nothing before the click", async (linkTarget, others) => {
    const link = file("AGENTS.md", "instructions", { linkTarget });
    const { reads } = renderView("AGENTS.md", { files: [link, ...others] });
    expectCovered();
    await act(async () => {});
    expect(reads()).toBe(0);
  });

  it("shows a link to another instruction file", async () => {
    const link = file("CLAUDE.md", "instructions", { linkTarget: "AGENTS.md" });
    renderView("CLAUDE.md", { files: [link, ...FILES] });
    await screen.findByText(SECRET);
  });

  it("shows a file with a name that only starts like .env", async () => {
    const path = ".claude/skills/deploy/.envrc.md";
    renderView(path, { files: [file(path, "agents")] });
    await screen.findByText(SECRET);
  });

  it("covers tool configuration and reads nothing before the click", async () => {
    const { reads } = renderView(".mcp.json");
    screen.getByText("This file can hold secrets.");
    await act(async () => {});
    expect(reads()).toBe(0);
    showContent();
    await screen.findByText(SECRET);
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Content of .mcp.json" }));
  });

  it("covers the diff too and offers no uncovered diff view", async () => {
    const { reads, diffs } = renderView(".mcp.json", { changes: [modified(".mcp.json")] });
    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    await act(async () => {});
    expectCovered();
    expect(reads() + diffs()).toBe(0);
    expect(screen.queryByRole("button", { name: "Open in diff view" })).toBeNull();
    showContent();
    await screen.findByText(SECRET);
    expect(diffs()).toBe(1);
  });

  it("offers the diff view for other files", async () => {
    renderView("AGENTS.md", { changes: [modified("AGENTS.md")] });
    await screen.findByText(SECRET);
    screen.getByRole("button", { name: "Open in diff view" });
  });

  it("covers again after a file switch, also on the way back", async () => {
    const { show } = renderView(".mcp.json");
    showContent();
    await screen.findByText(SECRET);
    show({ path: "opencode.json" });
    expectCovered();
    show({ path: ".mcp.json" });
    expectCovered();
  });

  it.each<[string, Partial<Shown>]>([
    ["the file changes on disk", { fs: touched(".mcp.json") }],
    ["its folder changes on disk", { fs: recordChange(EMPTY_FS, { root: "/repo", paths: [], all: true, git: false, structural: false }) }],
    ["its git state changes", { changes: [modified(".mcp.json", 2)] }],
    ["its git change goes away", { changes: [] }],
    ["the commit changes", { commit: "c2" }],
    ["Settings, the diff screen or another repo hides the screen", { covered: true }],
  ])("covers again and stays covered when %s", async (_, change) => {
    const { reads, show } = renderView(".mcp.json", { changes: [modified(".mcp.json")] });
    showContent();
    await screen.findByText(SECRET);
    show(change);
    expectCovered(); // in the same render, before any effect loads new content
    show({ changes: [modified(".mcp.json")], commit: "c1", covered: false });
    await act(async () => {});
    expectCovered();
    expect(reads()).toBe(1);
  });

  it("stays uncovered when another file changes, and a git refresh loads nothing", async () => {
    const { diffs, show } = renderView(".mcp.json", { changes: [modified(".mcp.json")] });
    showContent();
    await screen.findByText(SECRET);
    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    await waitFor(() => expect(diffs()).toBe(1));
    show({ fs: touched("AGENTS.md"), changes: [modified(".mcp.json"), modified("AGENTS.md")] });
    await act(async () => {});
    await screen.findByText(SECRET);
    expect(diffs()).toBe(1);
  });

  it("drops a read that ends after the cover is back", async () => {
    const read = deferred<string>();
    const { show } = renderView(".mcp.json", { readFile: queued([read]) });
    showContent();
    show({ fs: touched(".mcp.json") });
    await act(async () => read.resolve(SECRET));
    expectCovered();
  });
});
