// The background video: its files exist, the Content-Security-Policy lets the page play it,
// every page loads the script, and the styles keep it dark-theme only and behind the content.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { SITE_CSP } from "../src/security.js";

const root = new URL("../dailybrief/", import.meta.url);
const read = (p) => readFile(new URL(p, root), "utf8");

test("the video files are served from the site and are not huge", async () => {
  for (const [name, max] of [["media/peek.mp4", 4e6], ["media/peek.webm", 2e6], ["media/peek-poster.jpg", 2e5]]) {
    const s = await stat(new URL(name, root));
    assert.ok(s.size > 1000 && s.size < max, `${name} is ${s.size} bytes`);
  }
  const js = await read("peek.js");
  for (const f of ["/media/peek.mp4", "/media/peek.webm", "/media/peek-poster.jpg"]) assert.ok(js.includes(f), f);
  assert.ok(!/https?:\/\//.test(js), "peek.js must not load anything from another site");
});

test("the CSP allows media from this site only", () => {
  assert.match(SITE_CSP, /(^|; )media-src 'self'(;|$)/);
  assert.match(SITE_CSP, /default-src 'none'/);
});

test("every page loads peek.js after theme.js", async () => {
  for (const page of ["index.html", "about/index.html", "archive/index.html", "post/index.html", "404.html"]) {
    const html = await read(page);
    assert.match(html, /<script src="\/theme\.js"><\/script>\s*<script src="\/peek\.js" defer><\/script>/, page);
  }
});

test("the styles keep the video behind the content and out of the light theme", async () => {
  const css = await read("style.css");
  assert.match(css, /\.peek\s*\{[^}]*pointer-events:\s*none/);
  assert.match(css, /\.peek\s*\{[^}]*z-index:\s*0/);
  assert.match(css, /\[data-theme="light"\]\s*\.peek\s*\{[^}]*display:\s*none/);
});
