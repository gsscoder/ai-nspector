// Tests of clampWidth in RightSidebar.tsx: the limits and the integer width that Rust takes.
import { expect, it } from "vitest";
import { clampWidth } from "@/components/RightSidebar";

// a fraction comes from a pointer position on a zoomed screen, and fails the save
it.each([
  { width: 300.4, clamped: 300 },
  { width: 300.6, clamped: 301 },
  { width: 179.2, clamped: 180 },
  { width: 560.8, clamped: 560 },
])("clamps $width to the integer $clamped", ({ width, clamped }) => {
  expect(clampWidth(width)).toBe(clamped);
});
