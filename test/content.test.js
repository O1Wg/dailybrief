import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildRewriter, renderArchive, renderFeed, renderLatest, renderPost, renderSitemap, trapMarkup, validatePosts } from "../src/content.js";
import { MAZE_PREFIXES, RESERVED_SLUGS, getConfig } from "../src/config.js";

const real = JSON.parse(await readFile(new URL("../dailybrief/posts/index.json", import.meta.url), "utf8"));

test("the real posts/index.json is valid, and every post has its Markdown file", async () => {
  const posts = validatePosts(real);
  assert.equal(posts.length, real.length, "an entry in posts/index.json is invalid (slug, date or title)");
  for (const p of posts) {
    const md = await readFile(new URL(`../dailybrief/posts/${p.slug}.md`, import.meta.url), "utf8");
    assert.ok(md.length > 0, `${p.slug}.md is empty`);
  }
});

test("no post may use a reserved slug (those are real pages or traps)", () => {
  for (const p of real) assert.ok(!RESERVED_SLUGS.has(p.slug), `"${p.slug}" is reserved`);
  for (const prefix of MAZE_PREFIXES) assert.ok(RESERVED_SLUGS.has(prefix.replaceAll("/", "")), `${prefix} must be reserved`);
});

test("validatePosts drops bad entries instead of trusting them, and sorts newest first", () => {
  const posts = validatePosts([
    { slug: "ok-one", title: "One", date: "2026-01-01", summary: "s" },
    { slug: "Bad Slug", title: "x", date: "2026-01-01" },
    { slug: "../etc", title: "x", date: "2026-01-01" },
    { slug: "about", title: "reserved", date: "2026-01-01" },
    { slug: "no-date", title: "x" },
    { slug: "bad-date", title: "x", date: "2026-13-45" },
    { slug: "ok-two", title: "Two", date: "2026-06-01" },
    { slug: "long-title", title: "x".repeat(300), date: "2026-01-01" },
    null, 42, "string",
  ]);
  assert.deepEqual(posts.map((p) => p.slug), ["ok-two", "ok-one"]);
  assert.deepEqual(validatePosts({ not: "a list" }), []);
});

test("a post is drawn with its title, date and text, and a hostile title stays text", () => {
  const html = renderPost({ slug: "a", title: `<script>"x"</script>`, date: "2026-01-01", summary: "" }, "Hello **you**");
  assert.ok(html.includes(`<h1 class="article-title" dir="auto">&lt;script&gt;&quot;x&quot;&lt;/script&gt;</h1>`), html);
  assert.ok(html.includes(`<time datetime="2026-01-01">2026-01-01</time>`), html);
  assert.ok(html.includes(`<div class="prose" dir="auto"><p>Hello <strong>you</strong></p></div>`), html);
});

test("every real post has text to show, and needs nothing the security policy blocks", async () => {
  for (const p of validatePosts(real)) {
    const html = renderPost(p, await readFile(new URL(`../dailybrief/posts/${p.slug}.md`, import.meta.url), "utf8"));
    assert.match(html, /<div class="prose" dir="auto"><(p|h\d|ul|ol|pre|blockquote)>/, p.slug);
    assert.ok(!/<script|<style|<[^>]+\s(style|on[a-z]+)=/i.test(html), p.slug);
  }
});

const manyPosts = (n) => validatePosts(Array.from({ length: n }, (_, i) => ({ slug: `p${i}`, title: `Post ${i}`, date: `${2000 + i}-01-01` })));

test("the home page lists the newest posts first, at most 10, with hostile text escaped", () => {
  assert.equal(renderLatest(validatePosts([
    { slug: "old", title: "Old", date: "2025-01-01" },
    { slug: "new", title: `<b>"New"</b>`, date: "2026-01-01", summary: `a "quoted" <i>summary</i>` },
  ])),
  `<li class="post-row"><time datetime="2026-01-01">2026-01-01</time><a href="/new/" dir="auto" title="a &quot;quoted&quot; &lt;i&gt;summary&lt;/i&gt;">&lt;b&gt;&quot;New&quot;&lt;/b&gt;</a></li>`
  + `<li class="post-row"><time datetime="2025-01-01">2025-01-01</time><a href="/old/" dir="auto">Old</a></li>`);
  assert.deepEqual([3, 10, 11].map((n) => renderLatest(manyPosts(n)).match(/<li /g).length), [3, 10, 10]);
  assert.equal(renderLatest([]), `<li class="post-row">No posts yet.</li>`);
});

test("the archive lists every post under its year, newest year first", () => {
  const html = renderArchive(validatePosts([
    { slug: "a", title: "A", date: "2025-03-01" }, { slug: "b", title: "B", date: "2026-02-01" }, { slug: "c", title: "C", date: "2026-01-01" },
  ]));
  assert.deepEqual([...html.matchAll(/<h2 class="year-title">(\d{4})<\/h2>|href="\/([a-z])\/"/g)].map((m) => m[1] || m[2]), ["2026", "b", "c", "2025", "a"]);
  assert.equal(renderArchive(manyPosts(25)).match(/<li /g).length, 25, "the archive must not stop at 10");
  assert.equal(renderArchive([]), "No posts yet.");
});

test("the 'all posts' link appears only when the home page cannot show every post", () => {
  // HTMLRewriter exists only inside Cloudflare. This stand-in just remembers what would be changed.
  globalThis.HTMLRewriter = class { changes = new Map(); on(selector, handler) { this.changes.set(selector, handler); return this; } };
  try {
    const showsLink = (n) => buildRewriter({ origin: "https://dailybrief.cc", posts: manyPosts(n) }).changes.has("#more");
    assert.deepEqual([showsLink(10), showsLink(11)], [false, true]);
    assert.ok(!buildRewriter({ origin: "https://dailybrief.cc" }).changes.has("noscript"), "a page without posts keeps its notes");
  } finally {
    delete globalThis.HTMLRewriter;
  }
});

test("the RSS feed is escaped, absolute and in the right order", () => {
  const xml = renderFeed(validatePosts([
    { slug: "a", title: "Fish & <Chips>", date: "2026-11-19", summary: "5 > 3 & \"quotes\"" },
    { slug: "b", title: "Older", date: "2026-10-01" },
  ]), "https://dailybrief.cc");
  assert.ok(xml.includes("Fish &amp; &lt;Chips&gt;"));
  assert.ok(xml.includes("5 &gt; 3 &amp; &quot;quotes&quot;"));
  assert.ok(!xml.includes("<Chips>"));
  assert.ok(xml.includes("<link>https://dailybrief.cc/a/</link>"));
  assert.ok(xml.includes("Thu, 19 Nov 2026 00:00:00 GMT"));
  assert.ok(xml.indexOf("/a/") < xml.indexOf("/b/"));
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
});

test("the sitemap lists the pages and every post", () => {
  const xml = renderSitemap(validatePosts(real), "https://dailybrief.cc");
  for (const u of ["/", "/archive/", "/about/", ...real.map((p) => `/${p.slug}/`)]) assert.ok(xml.includes(`<loc>https://dailybrief.cc${u}</loc>`), u);
  assert.ok(!xml.includes("/drafts/") && !xml.includes("/bots"), "traps and the report must not be in the sitemap");
});

test("the trap markup is invisible to people and points only at maze entrances", () => {
  const html = trapMarkup();
  assert.match(html, /<div hidden aria-hidden="true">/);
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= MAZE_PREFIXES.length);
  for (const h of hrefs) assert.ok(MAZE_PREFIXES.some((p) => h.startsWith(p)), `${h} is not a maze entrance`);
  assert.ok(html.includes('rel="nofollow noindex"'));
  assert.ok(html.includes('tabindex="-1"'), "must not be reachable by keyboard");
  assert.ok(!/<script|style=|onclick/i.test(html), "must not need inline script or style");
});

test("robots.txt disallows every maze entrance and the AI crawlers", async () => {
  const robots = await readFile(new URL("../dailybrief/robots.txt", import.meta.url), "utf8");
  for (const p of MAZE_PREFIXES) assert.ok(robots.includes(`Disallow: ${p}`), `robots.txt must disallow ${p}`);
  for (const bot of ["GPTBot", "ClaudeBot", "CCBot", "Bytespider", "Google-Extended"]) assert.ok(robots.includes(`User-agent: ${bot}`), bot);
  assert.ok(!/Disallow:\s*\/\s*$/m.test(robots.split(/^User-agent: \*$/m)[1].split(/\n\s*\n/)[0]), "the * group must not block the whole site");
  assert.ok(robots.includes("Sitemap: https://dailybrief.cc/sitemap.xml"));
});

test("getConfig: safe defaults, and a bad setting falls back instead of breaking", () => {
  const d = getConfig({});
  assert.deepEqual([d.badBots, d.aiCrawlers, d.automation], ["block", "block", "allow"]);
  assert.equal(d.origin, "https://dailybrief.cc");
  const c = getConfig({ POLICY_BAD_BOTS: "maze", POLICY_AI_CRAWLERS: "nonsense", POLICY_AUTOMATION: "block", SITE_ORIGIN: "http://evil.example", OWNER_IPS: " 1.2.3.4 , ::1 " });
  assert.deepEqual([c.badBots, c.aiCrawlers, c.automation], ["maze", "block", "block"]);
  assert.equal(c.origin, "https://dailybrief.cc", "a non-https origin is refused");
  assert.deepEqual(c.ownerIps, ["1.2.3.4", "::1"]);
  assert.equal(getConfig({ SITE_ORIGIN: "https://example.org/some/path" }).origin, "https://example.org");
});
