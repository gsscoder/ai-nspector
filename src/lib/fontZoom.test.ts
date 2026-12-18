// Tests of nextZoom in fontZoom.ts: the zoom level after a Ctrl +/- step or a Ctrl 0 reset.
import { describe, expect, it } from "vitest";
import { DEFAULT_ZOOM, MAX_ZOOM, MIN_ZOOM, nextZoom } from "@/lib/fontZoom";

describe("nextZoom", () => {
  it("steps up and down", () => {
    expect(nextZoom(1, "in")).toBeCloseTo(1.1);
    expect(nextZoom(1, "out")).toBeCloseTo(0.9);
  });

  it("resets to the default regardless of the current zoom", () => {
    expect(nextZoom(1.5, "reset")).toBe(DEFAULT_ZOOM);
    expect(nextZoom(0.7, "reset")).toBe(DEFAULT_ZOOM);
  });

  it("clamps at the maximum and minimum", () => {
    expect(nextZoom(MAX_ZOOM, "in")).toBe(MAX_ZOOM);
    expect(nextZoom(MIN_ZOOM, "out")).toBe(MIN_ZOOM);
  });

  it("does not drift from binary floating-point error over repeated steps", () => {
    let zoom = DEFAULT_ZOOM;
    for (let i = 0; i < 5; i++) zoom = nextZoom(zoom, "in");
    expect(zoom).toBeCloseTo(1.5);
    for (let i = 0; i < 5; i++) zoom = nextZoom(zoom, "out");
    expect(zoom).toBe(DEFAULT_ZOOM);
  });
});
