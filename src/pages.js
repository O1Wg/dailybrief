// The two pages the Worker draws itself: the public bot report and the private admin view.
// Every value that came from outside (paths, user-agents, countries) goes through escapeHtml.
// A malicious User-Agent such as  "><script>alert(1)</script>  must show up as harmless text.

import { SITE_NAME } from "./config.js";
import { escapeHtml as e } from "./util.js";

const numberFormat = new Intl.NumberFormat("en-US");
const n = (value) => numberFormat.format(Number(value) || 0);

/** The headline numbers, computed once so the page and /bots.json always agree. */
export function summarize(stats) {
  const t = stats.totals;
  const badRequests = t.honeypot + t.maze + t.trapped + t.blocked_bad + t.blocked_ai + t.ratelimited;
  return {
    badRequests,                                  // every request that was clearly hostile
    botRequests: badRequests + t.good_bot + t.automation,
    decoyHits: t.honeypot,
    mazePages: t.maze + t.trapped,
    blocked: t.blocked_bad + t.blocked_ai,
    rateLimited: t.ratelimited,
    friendlyBots: t.good_bot,
    scripted: t.automation,
    humanPageViews: t.human,
  };
}

const badOf = (d) => d.honeypot + d.maze + d.trapped + d.blocked_bad + d.blocked_ai + d.ratelimited;

function shell({ title, description, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${e(title)}</title>
  <meta name="description" content="${e(description)}">
  <meta name="color-scheme" content="dark light">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css">
  <script src="/theme.js"></script>
</head>
<body data-page="bots">
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-header">
    <a class="brand" href="/">${e(SITE_NAME)}</a>
    <nav aria-label="Main">
      <ul class="nav">
        <li><a href="/">home</a></li>
        <li><a href="/archive/">archive</a></li>
        <li><a href="/about/">about</a></li>
        <li><a href="/feed.xml">rss</a></li>
        <li><button id="theme-toggle" type="button" aria-label="Switch between dark and light theme">theme</button></li>
      </ul>
    </nav>
  </header>
  <main id="main">
${body}
  </main>
  <footer class="site-footer">
    <span class="who">${e(SITE_NAME)}</span>
    <span><a href="/bots/">bot report</a> · <a href="/feed.xml">rss</a></span>
  </footer>
  <script src="/app.js" defer></script>
</body>
</html>
`;
}

function chart(days) {
  const base = 105, bw = 13, step = 39, left = 12, tall = 90;
  const max = Math.max(1, ...days.flatMap((d) => [badOf(d), d.human]));
  const bars = days.map((d, i) => {
    const x = left + i * step;
    const bad = badOf(d);
    const hb = Math.round((bad / max) * tall);
    const hh = Math.round((d.human / max) * tall);
    return `<g><title>${e(d.day)}: ${n(bad)} bad-bot requests, ${n(d.human)} human page views</title>`
      + `<rect class="bar-bots" x="${x}" y="${base - hb}" width="${bw}" height="${hb}"/>`
      + `<rect class="bar-humans" x="${x + bw + 2}" y="${base - hh}" width="${bw}" height="${hh}"/>`
      + `<text class="axis" x="${x + bw}" y="${base + 14}" text-anchor="middle">${e(d.day.slice(8))}</text></g>`;
  }).join("");
  return `<svg class="chart" viewBox="0 0 560 124" role="img" aria-label="Bad-bot requests and human page views per day, last ${days.length} days">${bars}</svg>`;
}

function table(headers, rows) {
  if (!rows.length) return `<p class="note">Nothing yet.</p>`;
  const head = headers.map((h) => `<th>${e(h)}</th>`).join("");
  const body = rows.map((r) => `<tr>${r.map((c) => `<td>${e(c)}</td>`).join("")}</tr>`).join("");
  return `<table class="data"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

const stamp = (ms) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);

function statTile(value, label) {
  return `<div class="stat"><b>${n(value)}</b><span>${e(label)}</span></div>`;
}

function report(stats) {
  const s = summarize(stats);
  const dropped = stats.totals.dropped;
  return `    <p class="prompt">$ bots --report</p>
    <h1 class="section-title">bot report</h1>
    <p class="note">Counting since ${e(stats.since)}. Every number is a request, not a person.
      No IP address is stored: only anonymous hashes that expire.</p>

    <div class="stats">
      ${statTile(s.badRequests, "bad-bot requests caught")}
      ${statTile(stats.unique.badBots, "different bad bots")}
      ${statTile(s.decoyHits, "fell for a decoy")}
      ${statTile(s.mazePages, "maze pages served")}
      ${statTile(s.blocked, "blocked at the door")}
      ${statTile(s.rateLimited, "slowed down (rate limit)")}
      ${statTile(s.friendlyBots, "friendly bots (search, previews)")}
      ${statTile(s.scripted, "scripted clients (let through)")}
      ${statTile(s.humanPageViews, "human page views")}
    </div>

    <h2 class="section-title">last ${stats.days.length} days</h2>
    ${chart(stats.days)}
    <p class="legend"><span><i class="l-bots"></i>bad-bot requests</span> &nbsp; <span><i class="l-humans"></i>human page views</span></p>

    <h2 class="section-title">what the numbers mean</h2>
    <ul class="note">
      <li><b>Decoy</b>: a fake page (a WordPress login, a .env file) that real visitors never ask for.</li>
      <li><b>Maze</b>: an endless set of pages that only robots can find. They are slowed down on purpose.</li>
      <li><b>Blocked</b>: a known scraper or AI-training crawler, refused by name.</li>
      <li><b>Different bad bots</b>: distinct anonymous ids. One bot behind a changing address counts more than once.</li>
      <li><b>Scripted clients</b>: curl, python and similar. They are only counted, never blocked.</li>
    </ul>
    ${dropped > 0 ? `<p class="note">${n(dropped)} events were skipped while the site was under heavy load, so the totals are a lower bound.</p>` : ""}
    <p class="note">JSON: <a href="/bots.json">/bots.json</a></p>`;
}

export function renderStatsPage(stats) {
  return shell({
    title: `Bot report · ${SITE_NAME}`,
    description: "How many robots have visited, and what happened to them.",
    body: report(stats),
  });
}

export function renderAdminPage(data) {
  const events = data.events.map((ev) => [stamp(ev.ts), ev.kind, ev.rule || "", ev.path || "", ev.ua || "", ev.country || "", ev.h]);
  const body = `${report(data)}
    <h2 class="section-title">admin: what they asked for</h2>
    ${table(["rule", "hits"], data.topRules.map((r) => [r.key, n(r.n)]))}
    ${table(["path", "hits"], data.topPaths.map((r) => [r.key, n(r.n)]))}
    <h2 class="section-title">admin: who</h2>
    ${table(["user-agent", "requests"], data.topUas.map((r) => [r.key, n(r.n)]))}
    ${table(["country", "bad bots"], data.countries.map((r) => [r.key, n(r.n)]))}
    ${table(["network (ASN)", "bad bots"], data.asns.map((r) => [r.key, n(r.n)]))}
    <h2 class="section-title">admin: banned right now</h2>
    ${table(["id", "until (UTC)", "times banned"], data.banned.map((b) => [b.h, stamp(b.banned_until), n(b.bans)]))}
    <h2 class="section-title">admin: latest events</h2>
    ${table(["time (UTC)", "kind", "rule", "path", "user-agent", "country", "id"], events)}`;
  return shell({ title: `Bot admin · ${SITE_NAME}`, description: "Private bot report.", body });
}
