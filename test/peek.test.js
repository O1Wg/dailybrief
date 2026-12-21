// The background video: its files exist, the Content-Security-Policy lets the page play it,
// every page loads the script, and the styles keep it dark-theme only and behind the content.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import vm from "node:vm";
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

// Runs peek.js against a tiny stand-in for the page and returns what it put there.
async function run({ theme = "dark", wide = true, reduced = false, saveData = false } = {}) {
  const make = (tag) => ({
    tag, children: [], paused: true,
    setAttribute() {},
    appendChild(c) { this.children.push(c); },
    insertBefore(c) { this.children.unshift(c); },
    play() { this.paused = false; },
    pause() { this.paused = true; },
  });
  let themeChanged = () => {};
  const root = { dataset: { theme } };
  const body = make("body");
  const matchMedia = (q) => ({ matches: q.includes("reduced-motion") ? reduced : wide });
  vm.runInNewContext(await read("peek.js"), {
    navigator: { connection: { saveData } },
    window: { matchMedia },
    document: { hidden: false, documentElement: root, body, createElement: make, addEventListener() {} },
    MutationObserver: class { constructor(f) { themeChanged = f; } observe() {} },
  });
  return {
    box: body.children[0],
    video: () => body.children[0]?.children[0],
    setTheme(t) { root.dataset.theme = t; themeChanged(); },
  };
}

test("dark theme: the light webm is offered first, the mp4 is the fallback, and it loops", async () => {
  const video = (await run()).video();
  assert.deepEqual(video.children.map((s) => [s.src, s.type]), [["/media/peek.webm", "video/webm"], ["/media/peek.mp4", "video/mp4"]]);
  assert.equal(video.loop, true);
  assert.equal(video.paused, false);
});

test("light theme: nothing is loaded until the visitor switches to dark", async () => {
  const page = await run({ theme: "light" });
  assert.equal(page.video(), undefined);
  page.setTheme("dark");
  const video = page.video();
  assert.equal(video.children.length, 2);
  assert.equal(video.paused, false);
  page.setTheme("light");
  assert.equal(video.paused, true);
  page.setTheme("dark");
  assert.equal(video.paused, false);
  assert.equal(page.box.children.length, 1);
  assert.equal(video.children.length, 2);
});

test("narrow windows and Data Saver get nothing, less motion gets the still picture", async () => {
  assert.equal((await run({ wide: false })).box, undefined);
  assert.equal((await run({ saveData: true })).box, undefined);
  const still = await run({ reduced: true });
  assert.equal(still.box.className, "peek peek-still");
  assert.equal(still.video(), undefined);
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
