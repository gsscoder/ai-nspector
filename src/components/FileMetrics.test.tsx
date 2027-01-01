// Tests of the metric strip: dashes with their reason, outlier text, the jump and the popovers.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import FileMetrics, { type MetricsState } from "@/components/FileMetrics";
import type { FileMetrics as Metrics } from "@/types";

const file: Metrics = {
  path: "src/a.ts",
  metrics: {
    codeLines: 412,
    longest: { name: "parseManifest", line: 10, value: 84 },
    mostComplex: { name: "resolveAll", line: 120, value: 31 },
  },
  usedBy: ["src/b.ts", "src/other.ts"],
  dependencies: [
    { name: "src/b.ts", origin: "project" },
    { name: "react", origin: "thirdParty" },
  ],
  outliers: ["complexity"],
};

const stateOf = (metrics: Metrics): MetricsState => ({ files: new Map([[metrics.path, metrics]]) });

function renderStrip(state: MetricsState, path = file.path) {
  const onJump = vi.fn();
  const onSelect = vi.fn();
  render(
    <FileMetrics
      path={path}
      state={state}
      moduleFiles={new Set(["src/a.ts", "src/b.ts"])}
      onJump={onJump}
      onSelect={onSelect}
    />,
  );
  return { onJump, onSelect };
}

const item = (label: string) => {
  const found = screen.getAllByRole("listitem").find((li) => li.textContent?.startsWith(label));
  if (!found) throw new Error(`no metric: ${label}`);
  return within(found);
};

describe("FileMetrics unavailable values", () => {
  it("gives a reason for each dash of a C# file without functions", () => {
    renderStrip(stateOf({ ...file, metrics: { codeLines: 3, longest: null, mostComplex: null }, usedBy: null }));
    item("Longest").getByTitle("no named functions");
    item("Complexity").getByTitle("no named functions");
    item("Used by").getByTitle("not counted: C# and Go do not import file by file");
  });

  it("separates an unsupported file from an unreadable one", () => {
    const empty = { ...file, metrics: null, usedBy: null, dependencies: null, outliers: [] };
    renderStrip(stateOf({ ...empty, path: "App.vue" }), "App.vue");
    expect(screen.getAllByTitle("not supported")).toHaveLength(5);
    renderStrip(stateOf({ ...empty, path: "big.ts" }), "big.ts");
    expect(screen.getAllByTitle("unreadable or over 1 MB")).toHaveLength(5);
  });

  it("shows dashes during the load and the text of an error", () => {
    renderStrip(null);
    expect(screen.getAllByTitle("loading")).toHaveLength(5);
    renderStrip({ error: "scan failed" });
    expect(screen.getByRole("alert").textContent).toBe("scan failed");
  });
});

describe("FileMetrics values", () => {
  it("names only the outlier as high for this project", () => {
    renderStrip(stateOf(file));
    item("Complexity").getByText("high for this project");
    expect(screen.getAllByText("high for this project")).toHaveLength(1);
  });

  it("jumps to the line of a function on each click", () => {
    const { onJump } = renderStrip(stateOf(file));
    const button = screen.getByRole("button", { name: /parseManifest/ });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onJump.mock.calls).toEqual([[10], [10]]);
  });

  it("groups the dependencies, omits empty groups and opens only module files", async () => {
    const { onSelect } = renderStrip(stateOf(file));
    fireEvent.click(screen.getByRole("button", { name: "Dependencies 2" }));
    const popup = within(await screen.findByRole("dialog", { name: "Dependencies" }));
    expect(popup.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Project 1", "Third-party 1"]);
    expect(popup.queryByRole("button", { name: "react" })).toBeNull();
    fireEvent.click(popup.getByRole("button", { name: "src/b.ts" }));
    expect(onSelect).toHaveBeenCalledWith("src/b.ts");
  });

  it("lists the files that use this file", async () => {
    renderStrip(stateOf(file));
    fireEvent.click(screen.getByRole("button", { name: "Used by 2" }));
    const popup = within(await screen.findByRole("dialog", { name: "Used by" }));
    popup.getByRole("button", { name: "src/b.ts" });
    popup.getByText("src/other.ts");
  });
});

describe("FileMetrics uppercase extension", () => {
  it("counts the file as a parsed one", () => {
    // the backend parses App.TS, so a missing result is a read failure
    renderStrip(stateOf({ ...file, path: "App.TS", metrics: null, usedBy: null, dependencies: null }), "App.TS");
    expect(screen.getAllByTitle("unreadable or over 1 MB")).toHaveLength(5);
  });
});
