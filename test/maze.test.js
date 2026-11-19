import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalMazePath, mazePage, tarpitDelay } from "../src/maze.js";
import { MAZE_PREFIXES } from "../src/config.js";

test("the same URL always gives the same page (it behaves like a real site)", () => {
  const a = mazePage("/drafts/quiet-notes-weather/");
  const b = mazePage("/drafts/quiet-notes-weather/");
  assert.equal(a.html, b.html);
  assert.deepEqual(a.links, b.links);
});

test("different URLs give different pages", () => {
  const pages = new Set(["/drafts/a/", "/drafts/b/", "/internal/a/", "/private/x/y/", "/backup/"].map((p) => mazePage(p).html));
  assert.equal(pages.size, 5);
});

test("every page links onward, and every link stays inside the maze", () => {
  for (const start of ["/drafts/", "/internal/x/", "/private/a/b/c/", "/backup/z/"]) {
    const { links } = mazePage(start);
    assert.ok(links.length >= 6 && links.length <= 10, `${links.length} links`);
    for (const l of links) {
      assert.ok(MAZE_PREFIXES.some((p) => l.startsWith(p)), `${l} left the maze`);
      assert.match(l, /^\/[a-z0-9\-\/]+\/$/, `${l} has odd characters`);
    }
  }
});

test("a crawler that follows links never runs out of new pages", () => {
  const seen = new Set();
  const queue = ["/drafts/archive-2019/"];
  let visited = 0;
  while (queue.length && visited < 300) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    visited++;
    queue.push(...mazePage(url).links);
  }
  assert.equal(visited, 300, "the crawl ran dry");
  assert.ok(seen.size + queue.length > 1000, "the maze should be much wider than what was visited");
});

test("URLs stay short: very deep paths hop back toward the root", () => {
  const deep = "/drafts/" + Array.from({ length: 11 }, (_, i) => `level-${i}`).join("/") + "/";
  for (const l of mazePage(deep).links) {
    assert.ok(l.split("/").filter(Boolean).length <= 3, `${l} kept growing`);
  }
  // And the longest chain a crawler can build is bounded:
  let url = "/drafts/";
  let longest = 0;
  for (let i = 0; i < 60; i++) {
    url = mazePage(url).links[0];
    longest = Math.max(longest, url.length);
  }
  assert.ok(longest < 300, `URL grew to ${longest} characters`);
});

test("junk or hostile URLs still produce a clean page and never echo the input", () => {
  const rlo = String.fromCharCode(0x202e);
  for (const hostile of ["/drafts/<script>alert(1)</script>", "/internal/%3Cimg%20src=x%20onerror=alert(1)%3E", "/private/" + rlo + "..//..\\etc", "/drafts/" + "x".repeat(5000)]) {
    const { html, links } = mazePage(hostile);
    // The path is reduced to a-z 0-9 and "-" before use, so what survives is inert text.
    assert.ok(!html.includes("<script") && !html.includes("<img"), "markup leaked");
    assert.ok(!/onerror\s*=/i.test(html), "an event handler leaked");
    for (const l of links) assert.match(l, /^\/[a-z0-9\-\/]+\/$/, "a link contains unsafe characters");
    assert.match(html, /<meta name="robots" content="noindex, nofollow, noarchive">/);
  }
});

test("a non-maze URL (a banned human or bot asking for /about/) is moved under the maze", () => {
  assert.equal(canonicalMazePath("/about/"), "/drafts/about/");
  assert.equal(canonicalMazePath("/"), "/drafts/");
  assert.ok(MAZE_PREFIXES.some((p) => mazePage("/dalil/").links.every((l) => l.startsWith(p))));
});

test("maze pages never link to the real site (a trapped robot cannot walk out)", () => {
  const real = ["/", "/about/", "/archive/", "/dalil/", "/hello-world/", "/feed.xml", "/bots/"];
  const { html } = mazePage("/drafts/anything/");
  for (const r of real) assert.ok(!html.includes(`href="${r}"`), `links to ${r}`);
});

test("pages are small", () => {
  assert.ok(mazePage("/drafts/x/").html.length < 6000);
});

test("tarpitDelay grows with depth but is capped", () => {
  assert.ok(tarpitDelay(1, () => 0) < tarpitDelay(6, () => 0));
  assert.equal(tarpitDelay(100, () => 0.99), 4000);
  assert.ok(tarpitDelay(0, () => 0) >= 300);
});
