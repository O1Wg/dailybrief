import { test } from "node:test";
import assert from "node:assert/strict";
import { renderAdminPage, renderStatsPage, summarize } from "../src/pages.js";
import { LedgerCore } from "../src/ledger-core.js";
import { createSql } from "./helpers/sqlite.js";

async function sample() {
  const clock = { t: Date.UTC(2026, 10, 19, 12) };
  const core = new LedgerCore(createSql(), { now: () => clock.t });
  core.init();
  await core.record({ kind: "human" });
  await core.record({ kind: "human" });
  await core.record({ kind: "honeypot", ip: "203.0.113.7", weight: 3, path: "/wp-login.php", rule: "wordpress", ua: "bad/1.0", country: "NL", asn: 14061 });
  await core.record({ kind: "maze", ip: "203.0.113.7", weight: 0 });
  await core.record({ kind: "blocked_ai", ip: "198.51.100.9", family: "GPTBot" });
  await core.record({ kind: "good_bot", ip: "66.249.66.1", family: "Googlebot" });
  return core;
}

test("summarize adds the right kinds together", async () => {
  const core = await sample();
  const s = summarize(core.stats());
  assert.equal(s.badRequests, 3);      // 1 decoy + 1 maze + 1 blocked
  assert.equal(s.botRequests, 4);      // + 1 friendly bot
  assert.equal(s.humanPageViews, 2);
  assert.equal(s.mazePages, 1);
  assert.equal(s.blocked, 1);
});

test("the public report shows the numbers and no private detail", async () => {
  const core = await sample();
  const html = renderStatsPage(core.stats());
  assert.match(html, /bot report/);
  assert.match(html, /<b>3<\/b><span>bad-bot requests caught/);
  assert.match(html, /<svg class="chart"/);
  for (const secret of ["203.0.113", "wp-login", "bad/1.0", "GPTBot", "NL"]) {
    assert.ok(!html.includes(secret), `the public page must not reveal "${secret}"`);
  }
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), "no inline script");
  assert.ok(!/\sstyle=/i.test(html), "no inline style");
});

test("XSS: a hostile User-Agent or path shows up as harmless text on the admin page", async () => {
  const core = await sample();
  const evil = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;
  await core.record({ kind: "honeypot", ip: "192.0.2.66", weight: 0, path: "/" + evil, rule: evil, ua: evil, country: "<b>", asn: 1 });
  const html = renderAdminPage(core.admin());
  assert.ok(!html.includes("<script>alert"), "raw <script> leaked");
  assert.ok(!html.includes("<img src=x"), "raw <img> leaked");
  assert.ok(!html.includes(evil), "the payload appeared unescaped");
  assert.ok(!html.includes(`"><script>`), "an attribute break-out leaked");
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), "the payload should appear escaped");
  assert.ok(html.includes("&quot;&gt;&lt;script&gt;"), "quotes must be escaped too");
});

test("the admin page adds the private tables", async () => {
  const core = await sample();
  const html = renderAdminPage(core.admin());
  for (const heading of ["what they asked for", "who", "banned right now", "latest events"]) assert.ok(html.includes(heading), heading);
  assert.ok(html.includes("/wp-login.php") && html.includes("wordpress") && html.includes("NL"));
  assert.ok(!html.includes("203.0.113.7"), "even the admin page never shows a raw IP");
});

test("an empty ledger renders without errors", () => {
  const core = new LedgerCore(createSql());
  core.init();
  const html = renderAdminPage(core.admin());
  assert.ok(html.includes("Nothing yet."));
  assert.ok(renderStatsPage(core.stats()).includes("<b>0</b>"));
});
