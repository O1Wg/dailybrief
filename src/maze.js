// The maze: an endless website that only robots can find.
//
// Any URL under a maze prefix (/drafts/, /internal/ ...) returns a believable page that links
// to 6-10 more pages, each of which links to more, forever. There is nothing to store: a page
// is computed from its own URL using a seeded pseudo-random generator, so the same URL always
// gives the same page (like a real site) and the maze costs no database and no memory.
//
// Humans never see the entrances (hidden links, robots.txt "Disallow" lines). A crawler that
// follows them wastes its time and ends up in our logs. Search engines obey robots.txt and
// never come in. Every page says noindex/nofollow as a second safety net.

import { MAZE_PREFIXES } from "./config.js";
import { escapeHtml } from "./util.js";

const MAX_DEPTH = 8;      // path segments; deeper links hop back near the root so URLs stay short
const MAX_SEGMENTS = 12;

// Word banks. Plain, harmless words: the pages must read like dull archive notes.
const ADJ = ["quiet", "early", "late", "old", "new", "partial", "final", "draft", "weekly", "daily", "brief", "annual", "local", "minor", "major", "spare", "northern", "coastal", "urban", "rural"];
const NOUN = ["notes", "report", "index", "digest", "summary", "review", "log", "memo", "ledger", "bulletin", "column", "outline", "roundup", "survey", "agenda", "minutes", "register", "catalog", "handbook", "timeline"];
const TOPIC = ["weather", "markets", "transit", "schools", "harbour", "orchards", "libraries", "festivals", "bridges", "clinics", "roadworks", "gardens", "museums", "rivers", "stations", "councils", "bakeries", "tides", "trails", "workshops"];
const PERIOD = ["week", "month", "quarter", "season", "year"];

const TEMPLATES = [
  "The {adj} {noun} covers {topic} and {topic}.",
  "Readers asked about {topic} again this {period}.",
  "A {adj} {noun} on {topic} is due next {period}.",
  "Notes on {topic} were moved to the {adj} {noun}.",
  "See the {noun} for {topic} before the {adj} review.",
  "Several {topic} items stayed open through the {period}.",
  "The {adj} {noun} replaces last {period}'s version.",
];

// ---- seeded randomness ------------------------------------------------------------------
// FNV-1a turns a string into a 32-bit number; mulberry32 turns that number into a stream of
// repeatable "random" values between 0 and 1. Same seed, same stream, same page.
function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Lowercase, keep only a-z 0-9 - and /, so any URL (even junk) maps to one clean maze path. */
export function canonicalMazePath(pathname) {
  let p = String(pathname || "/").slice(0, 400);
  try { p = decodeURIComponent(p); } catch { /* keep as is */ }
  const segs = p.toLowerCase().replace(/[^a-z0-9\-\/]+/g, "-").split("/").filter(Boolean).slice(0, MAX_SEGMENTS);
  const root = segs.length && MAZE_PREFIXES.includes(`/${segs[0]}/`) ? segs : [MAZE_PREFIXES[0].replaceAll("/", ""), ...segs];
  return "/" + root.join("/") + "/";
}

const cap = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Build the maze page for a URL.
 * @returns {{ html: string, links: string[], depth: number, title: string }}
 */
export function mazePage(pathname) {
  const path = canonicalMazePath(pathname);
  const segs = path.split("/").filter(Boolean);
  const rng = mulberry32(hash32(path));
  const pick = (list) => list[Math.floor(rng() * list.length)];

  const title = `${cap(pick(ADJ))} ${pick(NOUN)} on ${pick(TOPIC)}`;

  const sentence = () => TEMPLATES[Math.floor(rng() * TEMPLATES.length)].replace(/\{(adj|noun|topic|period)\}/g, (_, k) =>
    pick({ adj: ADJ, noun: NOUN, topic: TOPIC, period: PERIOD }[k]));
  const paragraphs = Array.from({ length: 2 + Math.floor(rng() * 2) }, () =>
    Array.from({ length: 3 + Math.floor(rng() * 3) }, sentence).join(" "));

  const root = `/${segs[0]}/`;
  const links = [];
  const count = 6 + Math.floor(rng() * 5);
  for (let i = 0; i < count; i++) {
    const slug = `${pick(ADJ)}-${pick(NOUN)}-${pick(TOPIC)}`;
    let target;
    if (segs.length >= MAX_DEPTH) target = `${root}${slug}/`;               // too deep: hop up
    else if (rng() < 0.2 && segs.length > 1) target = `/${segs.slice(0, -1).join("/")}/${slug}/`; // sideways
    else target = `${path}${slug}/`;                                        // one level down
    links.push(target);
  }

  const items = links.map((href) => {
    const text = href.split("/").filter(Boolean).pop().split("-").map(cap).join(" ");
    return `<li class="post-row"><a href="${escapeHtml(href)}">${escapeHtml(text)}</a></li>`;
  }).join("\n      ");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="robots" content="noindex, nofollow, noarchive">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header class="site-header"><span class="brand">The-Daily-Brief</span></header>
  <main>
    <article class="prose">
      <h1 class="article-title">${escapeHtml(title)}</h1>
      ${paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n      ")}
      <h2>Related</h2>
      <ul class="post-list">
      ${items}
      </ul>
    </article>
  </main>
</body>
</html>
`;
  return { html, links, depth: segs.length, title };
}

/** How long to stall a robot (ms): deeper in the maze means slower, capped at 4 seconds. */
export function tarpitDelay(depth, random = Math.random) {
  return Math.min(4000, 300 + depth * 250 + Math.floor(random() * 600));
}
