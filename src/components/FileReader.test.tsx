// Tests of the width of the file list column.
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import FileReader from "@/components/FileReader";

const reader = () => (
  <FileReader repoRoot="/repo" path={undefined} change={undefined} fileCount={0} emptyText="" onSelect={() => {}} list={() => null}>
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
});
