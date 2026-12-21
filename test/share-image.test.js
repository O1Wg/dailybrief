// The link preview picture: the file has the size the tags promise, all four pages point to it,
// and the home, about and archive pages each describe themselves in link previews.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../dailybrief/", import.meta.url);
const PAGES = ["index.html", "about/index.html", "archive/index.html", "post/index.html"];
const WIDTH = 1200;
const HEIGHT = 630;

/** Read a page's <head> (without comments) and look up its <meta> tags, each allowed only once. */
async function readHead(page) {
  const html = await readFile(new URL(page, root), "utf8");
  const head = html.slice(0, html.indexOf("</head>")).replace(/<!--[\s\S]*?-->/g, "");
  const tags = [...head.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)">/g)];
  const meta = (key) => {
    const values = tags.filter((t) => t[1] === key).map((t) => t[2]);
    assert.equal(values.length, 1, `${page}: ${key} should be there exactly once`);
    return values[0];
  };
  return { head, meta };
}

test("the share picture is a 1200x630 PNG under 300 KB", async () => {
  const png = await readFile(new URL("media/share.png", root));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "not a PNG file");
  assert.equal(png.readUInt32BE(16), WIDTH, "width");
  assert.equal(png.readUInt32BE(20), HEIGHT, "height");
  assert.ok(png.length < 300_000, `share.png is ${png.length} bytes`);
});

test("all four pages point to the share picture and ask for a large card", async () => {
  for (const page of PAGES) {
    const { head, meta } = await readHead(page);
    assert.equal(meta("og:image"), "https://dailybrief.cc/media/share.png", page);
    assert.equal(meta("og:image:width"), String(WIDTH), page);
    assert.equal(meta("og:image:height"), String(HEIGHT), page);
    assert.match(meta("og:image:alt"), /The-Daily-Brief/, page);
    assert.equal(meta("twitter:card"), "summary_large_image", page);
    // The width, height and alt text belong to the og:image tag before them, so it must come first.
    assert.ok(head.indexOf('"og:image"') < head.indexOf('"og:image:'), `${page}: og:image must come first`);
  }
});

test("home, about and archive use their own title, description and address in link previews", async () => {
  const addresses = new Set();
  for (const page of ["index.html", "about/index.html", "archive/index.html"]) {
    const { head, meta } = await readHead(page);
    assert.equal(meta("og:site_name"), "The-Daily-Brief", page);
    assert.equal(meta("og:type"), "website", page);
    assert.ok(head.match(/<title>([^<]+)<\/title>/)[1].startsWith(meta("og:title")), `${page}: og:title`);
    assert.equal(meta("og:description"), meta("description"), page);
    assert.equal(meta("og:url"), head.match(/<link rel="canonical" href="([^"]+)">/)[1], page);
    addresses.add(meta("og:url"));
  }
  assert.equal(addresses.size, 3, "each page has its own address");
});
