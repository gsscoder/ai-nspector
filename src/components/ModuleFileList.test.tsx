// Tests of the sort menu and the outlier mark of the module file list.
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ModuleFileList, { type FileSort } from "@/components/ModuleFileList";
import type { FileMetrics } from "@/types";

const metrics = (path: string, codeLines: number, complexity: number): FileMetrics => ({
  path,
  metrics: { codeLines, longest: null, mostComplex: { name: "f", line: 1, value: complexity } },
  usedBy: [],
  dependencies: [],
  outliers: path === "big.ts" ? ["size"] : [],
});

const byPath = new Map([metrics("small.ts", 10, 20), metrics("big.ts", 500, 2)].map((m) => [m.path, m]));

function List() {
  const [sort, setSort] = useState<FileSort>("default");
  return (
    <ModuleFileList
      files={["none.vue", "small.ts", "big.ts"].map((path) => ({ path, primary: true }))}
      selected={undefined}
      checked={new Set()}
      disabled={false}
      changes={new Map()}
      metrics={{ files: byPath }}
      sort={sort}
      onSort={setSort}
      onCheck={() => {}}
      onSelect={() => {}}
    />
  );
}

const order = () => screen.getAllByRole("listitem").map((li) => li.querySelector("button")?.title);

async function sortBy(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Sort files" }));
  fireEvent.click(await screen.findByRole("menuitemradio", { name }));
}

describe("ModuleFileList", () => {
  it("sorts high values first and keeps files without a value last", async () => {
    render(<List />);
    expect(order()).toEqual(["none.vue", "small.ts", "big.ts"]);
    await sortBy("Size");
    expect(order()).toEqual(["big.ts", "small.ts", "none.vue"]);
    await sortBy("Complexity");
    expect(order()).toEqual(["small.ts", "big.ts", "none.vue"]);
    await sortBy("Default order");
    expect(order()).toEqual(["none.vue", "small.ts", "big.ts"]);
  });

  it("marks an outlier file with its cause", () => {
    render(<List />);
    screen.getByRole("img", { name: "High for this project: code lines" });
  });
});
