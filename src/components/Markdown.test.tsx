// Tests of Markdown.tsx: the text is untrusted LLM output and must not navigate, run or load anything.
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import Markdown from "@/components/Markdown";

it("shows a link without an anchor, so the webview cannot leave the app", () => {
  const { container } = render(<Markdown text="[docs](https://example.com/x)" />);
  expect(container.querySelector("a, [href]")).toBeNull();
  expect(screen.getByText("docs").title).toBe("https://example.com/x");
});

it("creates no elements from raw HTML or images", () => {
  const text = [
    "<script>alert(1)</script>",
    '<img src="https://example.com/a.png" onerror="alert(1)">',
    "inline <b>bold</b> text",
    "![pixel](https://example.com/pixel.png)",
  ].join("\n\n");
  const { container } = render(<Markdown text={text} />);
  expect(container.querySelectorAll("script, img, b")).toHaveLength(0);
});
