// Tests of the focus fallback in session.ts.
import { expect, it, vi } from "vitest";
import { restoreFocus } from "@/lib/session";

// Puts the fallback control of a "context-file:" id on the page.
function showContextTitle() {
  vi.useFakeTimers();
  // jsdom has no layout, so no element counts as visible without this
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue(Object.assign([new DOMRect()], { item: () => null }));
  const title = document.createElement("h2");
  title.tabIndex = -1;
  title.dataset.focusId = "context:title";
  document.body.replaceChildren(title);
  return title;
}

it("focuses the title of the agent context screen when the saved file row does not show", () => {
  const title = showContextTitle();

  restoreFocus("context-file:CLAUDE.md");
  vi.runAllTimers();

  expect(document.activeElement).toBe(title);
});

// after input of the user, the focus is theirs
it.each(["pointerdown", "keydown"])("leaves the focus where it is after a %s of the user", (type) => {
  const title = showContextTitle();

  restoreFocus("context-file:CLAUDE.md");
  window.dispatchEvent(new Event(type));
  vi.runAllTimers();

  expect(document.activeElement).not.toBe(title);
});
