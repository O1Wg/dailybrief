import { test } from "node:test";
import assert from "node:assert/strict";
import { markdown } from "../src/markdown.js";

test("Markdown: a link cannot inject an attribute (the bug the old escape() had)", () => {
  const html = markdown(`[click](https://a.example/"onmouseover="alert(1))`);
  assert.ok(!html.includes(`"onmouseover="`), html);
  assert.ok(!/<a [^>]*\sonmouseover=/.test(html), html);
});

test("Markdown: raw HTML and javascript: links are neutralised", () => {
  assert.ok(!markdown(`<script>alert(1)</script>`).includes("<script>"));
  assert.ok(!markdown(`<img src=x onerror=alert(1)>`).includes("<img"));
  assert.ok(!markdown(`[x](javascript:alert(1))`).includes("<a "));
  assert.ok(markdown(`[ok](https://example.org/a?b=1&c=2)`).includes(`href="https://example.org/a?b=1&amp;c=2"`));
  assert.ok(markdown(`[ok](https://example.org)`).includes(`rel="noopener noreferrer"`));
});

test("Markdown: formatting still works, and code stays literal", () => {
  assert.ok(markdown("**bold** and *italic*").includes("<strong>bold</strong>"));
  assert.ok(markdown("`**not bold**`").includes("<code>**not bold**</code>"));
  assert.ok(markdown("## Heading").includes("<h3>Heading</h3>"));
  assert.ok(markdown("- a\n- b").includes("<ul><li>a</li><li>b</li></ul>"));
  assert.ok(markdown("```c\nint a = 1 < 2;\n```").includes("int a = 1 &lt; 2;"));
  assert.ok(markdown("مرحبا").includes("<p>مرحبا</p>"));
});

test("Markdown: a first heading that repeats the post title is dropped", () => {
  assert.ok(!markdown("# What's new?\nbody", "What's new?").includes("<h2>"));
  assert.ok(markdown("# Different\nbody", "What's new?").includes("<h2>Different</h2>"));
});

test("Markdown: half-finished markup always ends (a hang here would hang the server)", { timeout: 5000 }, () => {
  for (const src of ["", "#", "# ", "-", "- ", "1.", "1. ", ">", "```", "```\nnever closed", "**", "[x](", "a\n# \n- \n1. \n>"]) {
    assert.equal(typeof markdown(src), "string", JSON.stringify(src));
  }
});
