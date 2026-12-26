import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// jsdom has no ResizeObserver
export function stubResizeObserver() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

// For a test file whose views listen to backend events: the unlisten calls of the unmount end before the setup file
// removes the mocks.
export function unmountBeforeMocksClear() {
  afterEach(async () => {
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// jsdom has no layout: an element takes space unless a parent that matches `hidden` holds it
export function stubLayout(hidden: string) {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function (this: HTMLElement) {
    return Object.assign(this.closest(hidden) ? [] : [new DOMRect()], { item: () => null });
  });
}
