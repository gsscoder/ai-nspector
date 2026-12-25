// Tests of the focus fallback in session.ts.
import { afterEach, expect, it, vi } from "vitest";
import { restoreFocus } from "@/lib/session";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("focuses the title of the agent context screen when the saved file row does not show", () => {
  vi.useFakeTimers();
  // jsdom has no layout, so no element counts as visible without this
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue(Object.assign([new DOMRect()], { item: () => null }));
  const title = document.createElement("h2");
  title.tabIndex = -1;
  title.dataset.focusId = "context:title";
  document.body.append(title);

  restoreFocus("context-file:CLAUDE.md");
  vi.runAllTimers();

  expect(document.activeElement).toBe(title);
});
