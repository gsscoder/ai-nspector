// Tests of the agent context card: groups, sources, totals and chips.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AgentContextCard from "@/components/AgentContextCard";
import type { AgentFile } from "@/types";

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
  file("CLAUDE.md", "instructions", { size: 400, atStart: true }),
  file("memory-bank/a.md", "knowledge", { source: "memory-bank" }),
  file("memory-bank/b.md", "knowledge", { source: "memory-bank" }),
  file(".claude/agents/x.md", "agents", { source: ".claude/agents" }),
  file(".mcp.json", "config"),
];

function renderCard(files: AgentFile[], changedPaths: string[] = []) {
  const onOpen = vi.fn();
  const { container } = render(
    <AgentContextCard files={files} changedPaths={new Set(changedPaths)} onOpen={onOpen} />,
  );
  return { container, onOpen };
}

const card = (name: RegExp) => screen.getByRole("button", { name });

describe("AgentContextCard", () => {
  it("shows the groups in order and the total of the files that load at start", () => {
    const { container } = renderCard(FILES);
    expect([...container.querySelectorAll("[data-focus-id]")].map((e) => e.getAttribute("data-focus-id"))).toEqual([
      "context-group:instructions",
      "context-group:knowledge",
      "context-group:agents",
      "context-group:config",
    ]);
    expect(screen.getByTitle(/^Estimated: file size \/ 4\./).textContent).toBe("6 files · ~1.7k tokens at start");
  });

  it("shows the files and tokens of a group, without tokens for tool configuration", () => {
    renderCard(FILES);
    expect(card(/^Instructions/).textContent).toContain("2 files · ~1.7k tokens");
    expect(card(/^Agents and skills/).textContent).toContain("1 file · ~100 tokens");
    expect(card(/^Tool configuration/).textContent).toContain("1 file");
    expect(card(/^Tool configuration/).textContent).not.toContain("tokens");
  });

  it("counts a binary file, but not its size as tokens", () => {
    renderCard([...FILES, file(".claude/skills/x/logo.png", "agents", { size: 80_000 })]);
    expect(card(/^Agents and skills/).textContent).toContain("2 files · ~100 tokens");
  });

  it("hides empty groups", () => {
    renderCard([file("AGENTS.md", "instructions")]);
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("renders nothing without files", () => {
    expect(renderCard([]).container.childElementCount).toBe(0);
  });

  it("shows the file count of a source only above one", () => {
    renderCard(FILES);
    expect(screen.getByTitle("memory-bank").parentElement?.textContent).toBe("memory-bank2");
    expect(screen.getByTitle("AGENTS.md").parentElement?.textContent).toBe("AGENTS.md");
  });

  it("shows three sources and names the others in a tooltip", () => {
    renderCard(["a", "b", "c", "d", "e"].map((name) => file(`${name}/AGENTS.md`, "instructions")));
    expect(screen.getByTitle("c/AGENTS.md")).toBeTruthy();
    expect(screen.queryByTitle("d/AGENTS.md")).toBeNull();
    expect(screen.getByText("+2 more").title).toBe("d/AGENTS.md\ne/AGENTS.md");
  });

  it("shows how many files are local, or only 'local' when all are", () => {
    renderCard([
      file("AGENTS.md", "instructions"),
      file("CLAUDE.local.md", "instructions", { local: true }),
      file(".mcp.json", "config", { local: true }),
    ]);
    const chips = screen.getAllByTitle("Ignored by git, not shared with the team");
    expect(chips.map((chip) => chip.textContent)).toEqual(["1 local", "local"]);
  });

  it("counts the changed files of a group", () => {
    renderCard(FILES, ["CLAUDE.md", "src/other.ts"]);
    expect(card(/^Instructions/).textContent).toContain("1 changed");
    expect(card(/^Knowledge/).textContent).not.toContain("changed");
  });

  it("opens the first file of the group", () => {
    const { onOpen } = renderCard(FILES);
    fireEvent.click(card(/^Knowledge/));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("memory-bank/a.md");
  });
});
