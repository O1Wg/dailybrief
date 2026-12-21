// Checks on the files that are served to visitors (the dailybrief/ folder).
// These are the rules that let the strict Content-Security-Policy work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const root = new URL("../dailybrief/", import.meta.url);

async function walk(dir, found = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
    if (entry.isDirectory()) await walk(url, found);
    else found.push(url);
  }
  return found;
}

const files = await walk(root);
const htmlFiles = files.filter((f) => f.pathname.endsWith(".html"));
const rel = (u) => u.pathname.slice(root.pathname.length);

test("the site has the pages we expect, and nothing from Ghost or the old layout is left behind", () => {
  const names = files.map(rel).sort();
  for (const n of ["404.html", "about/index.html", "app.js", "archive/index.html", "favicon.svg", "index.html", "post/index.html", "robots.txt", "style.css", "theme.js", "posts/index.json"]) {
    assert.ok(names.includes(n), `missing ${n}`);
  }
  assert.ok(!names.includes("post.html"), "post.html was replaced by post/index.html");
  assert.ok(!names.some((n) => /readme/i.test(n)), "documentation must not be inside the public folder");
  assert.ok(!names.some((n) => n.startsWith("assets/") || n.startsWith("public/")), "no Ghost assets");
});

test("no page has inline script, inline style, <style> blocks or event-handler attributes", async () => {
  for (const f of htmlFiles) {
    const html = await readFile(f, "utf8");
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    for (const [, attrs, body] of scripts) {
      assert.match(attrs, /\bsrc="\/[^"]+"/, `${rel(f)}: a <script> without src`);
      assert.equal(body.trim(), "", `${rel(f)}: inline script content`);
    }
    assert.ok(!/<style\b/i.test(html), `${rel(f)} has a <style> block`);
    assert.ok(!/\sstyle\s*=/i.test(html), `${rel(f)} has an inline style attribute`);
    assert.ok(!/\son[a-z]+\s*=/i.test(html), `${rel(f)} has an inline event handler`);
    assert.ok(!/javascript:/i.test(html), `${rel(f)} has a javascript: URL`);
  }
});

test("no page loads anything from another site", async () => {
  for (const f of htmlFiles) {
    const html = await readFile(f, "utf8");
    const urls = [...html.matchAll(/\s(?:src|href)="(https?:\/\/[^"]+)"/gi)].map((m) => m[1]);
    for (const u of urls) assert.ok(u.startsWith("https://dailybrief.cc/"), `${rel(f)} references ${u}`);
    assert.ok(!/@import|url\(\s*["']?https?:/i.test(html));
  }
  const css = await readFile(new URL("style.css", root), "utf8");
  assert.ok(!/@import|url\(\s*["']?https?:|url\(\s*["']?\/\//i.test(css), "style.css loads something external");
});

test("every page has a title, a language, a viewport, the stylesheet and the theme script", async () => {
  for (const f of htmlFiles) {
    const html = await readFile(f, "utf8");
    const name = rel(f);
    assert.match(html, /<html lang="en">/, name);
    assert.match(html, /<title>[^<]+<\/title>/, name);
    assert.match(html, /<meta name="viewport"/, name);
    assert.match(html, /<link rel="stylesheet" href="\/style\.css">/, name);
    assert.match(html, /<script src="\/theme\.js"><\/script>/, name);
    assert.match(html, /<a class="skip" href="#main">/, `${name}: skip link`);
    assert.match(html, /<main id="main">/, name);
  }
});

test("the post template carries the tags the Worker fills in", async () => {
  const html = await readFile(new URL("post/index.html", root), "utf8");
  for (const hook of ['meta name="description"', 'rel="canonical"', 'property="og:title"', 'property="og:description"', 'property="og:url"', 'id="post-noscript"', 'id="post"']) {
    assert.ok(html.includes(hook), `post/index.html lost ${hook}`);
  }
});

test("the home page and the archive keep the places the Worker fills with posts", async () => {
  const home = await readFile(new URL("index.html", root), "utf8");
  assert.match(home, /<ul id="post-list"/);
  assert.match(home, /<p id="more"[^>]*\shidden>/);
  assert.match(await readFile(new URL("archive/index.html", root), "utf8"), /<div id="archive">/);
});

test("all internal links start with a slash (they work from any page)", async () => {
  for (const f of htmlFiles) {
    const html = await readFile(f, "utf8");
    for (const [, href] of html.matchAll(/\shref="([^"]*)"/g)) {
      assert.ok(href.startsWith("/") || href.startsWith("#") || href.startsWith("https://dailybrief.cc"), `${rel(f)}: relative link ${href}`);
    }
  }
});
