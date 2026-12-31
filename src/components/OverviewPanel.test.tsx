// Tests of the Overview sidebar pane in OverviewPanel.tsx: the no-repo, no-overview and loaded states.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import OverviewPanel from "@/components/OverviewPanel";
import { mockCommands } from "@/test/ipc";
import type { OverviewInfo } from "@/types";

const overview: OverviewInfo = { generatedAt: "2024-01-01T00:00:00Z", files: ["README.md"] };

describe("OverviewPanel", () => {
  it("shows no repo open without a repo", () => {
    render(<OverviewPanel repoRoot={undefined} overview={undefined} changed={false} onOpenDialog={() => {}} />);
    screen.getByText("No repo open");
  });

  it("offers Create overview when the repo has none, and calls onOpenDialog", async () => {
    const onOpenDialog = vi.fn();
    render(<OverviewPanel repoRoot="/repo" overview={null} changed={false} onOpenDialog={onOpenDialog} />);
    fireEvent.click(screen.getByRole("button", { name: "Create overview" }));
    expect(onOpenDialog).toHaveBeenCalledOnce();
  });

  it("loads and shows the full text, then switches to Brief", async () => {
    mockCommands({
      read_file: (args) => {
        const path = typeof args === "object" && args !== null && "path" in args ? args.path : undefined;
        return path === ".code-probe/brief.md" ? "the brief" : "the full overview";
      },
    });
    render(<OverviewPanel repoRoot="/repo" overview={overview} changed={false} onOpenDialog={() => {}} />);
    await waitFor(() => screen.getByText("the full overview"));
    fireEvent.click(screen.getByRole("button", { name: "Brief" }));
    screen.getByText("the brief");
  });

  it("shows the generated date as yyyy-dd-MM in local time", () => {
    mockCommands({ read_file: () => "text" });
    const info: OverviewInfo = { ...overview, generatedAt: new Date(2026, 0, 5, 12).toISOString() };
    render(<OverviewPanel repoRoot="/repo" overview={info} changed={false} onOpenDialog={() => {}} />);
    screen.getByText("Generated 2026-05-01");
  });

  it("shows the text of a changed overview for review", async () => {
    mockCommands({ read_file: () => "edited text" });
    render(<OverviewPanel repoRoot="/repo" overview={null} changed onOpenDialog={() => {}} />);
    await waitFor(() => screen.getByText("edited text"));
    screen.getByRole("button", { name: "Create overview" });
  });
});
