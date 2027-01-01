// Tests of the width of the file list column and of the open-in-editor error.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import FileReader from "@/components/FileReader";
import { deferred, mockCommands } from "@/test/ipc";

const reader = (path?: string) => (
  <FileReader repoRoot="/repo" path={path} change={undefined} fileCount={0} emptyText="" onSelect={() => {}} list={() => null}>
    {() => null}
  </FileReader>
);
const handle = () => screen.getByRole("separator", { name: "Resize file list" });
const press = (key: string, times: number) => {
  for (let i = 0; i < times; i++) fireEvent.keyDown(handle(), { key });
};

beforeEach(() => localStorage.clear());

describe("FileReader list width", () => {
  it("changes by arrow key within both limits and stays for the next reader", () => {
    const { unmount } = render(reader());
    expect(handle().getAttribute("aria-valuenow")).toBe("256");
    press("ArrowRight", 1);
    expect(handle().getAttribute("aria-valuenow")).toBe("272");
    press("ArrowLeft", 20);
    expect(handle().getAttribute("aria-valuenow")).toBe("180");
    press("ArrowRight", 30);
    expect(handle().getAttribute("aria-valuenow")).toBe("480");

    unmount();
    render(reader());
    expect(handle().getAttribute("aria-valuenow")).toBe("480");
  });

  it("resizes by arrow key from the rendered width, not the stored one", () => {
    // the CSS limit can make the column narrower than the stored width, and a step must then be visible
    render(reader());
    const column = handle().parentElement;
    if (!column) throw new Error("no list column");
    // jsdom has no layout
    Object.defineProperty(column, "offsetWidth", { value: 200 });
    press("ArrowLeft", 1);
    expect(handle().getAttribute("aria-valuenow")).toBe("184");
  });
});

describe("FileReader open-in-editor error", () => {
  const open = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Open in editor" })));
  // both the editor and the file manager fallback must fail
  const failingEditor = (reveal: () => Promise<unknown>) =>
    mockCommands({ open_in_editor: () => Promise.reject("no editor"), "plugin:opener|reveal_item_in_dir": reveal });

  it("does not show under another path", async () => {
    failingEditor(() => Promise.reject("no file manager"));
    const { rerender } = render(reader("a.ts"));
    await open();
    expect(screen.getByRole("alert").textContent).toBe("Cannot open the file: no file manager");
    // the path can change without a pick in the list
    rerender(reader("b.ts"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not show a late failure under the next path", async () => {
    const reveal = deferred<null>();
    failingEditor(() => reveal.promise);
    const { rerender } = render(reader("a.ts"));
    await open();
    rerender(reader("b.ts"));
    await act(async () => reveal.reject("no file manager"));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
