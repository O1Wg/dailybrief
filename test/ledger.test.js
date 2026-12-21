import { test } from "node:test";
import assert from "node:assert/strict";
import { LedgerCore } from "../src/ledger-core.js";
import { ipKey, makeHasher } from "../src/util.js";
import { createSql } from "./helpers/sqlite.js";

const START = Date.UTC(2026, 10, 19, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;

function setup(options = {}) {
  const clock = { t: START };
  const sql = createSql();
  const core = new LedgerCore(sql, { now: () => clock.t, ...options });
  core.init();
  return { core, sql, clock };
}

const hit = (over = {}) => ({ kind: "honeypot", ip: "203.0.113.7", weight: 3, path: "/wp-login.php", rule: "wordpress", ua: "bad/1.0", country: "NL", asn: 14061, ...over });

test("humans are only counted: nothing about them is stored", async () => {
  const { core, sql } = setup();
  for (let i = 0; i < 5; i++) await core.record({ kind: "human", ip: "198.51.100.1", ua: "Mozilla/5.0", path: "/" });
  assert.equal(core.stats().totals.human, 5);
  assert.equal(sql.exec("SELECT COUNT(*) AS n FROM clients").one().n, 0);
  assert.equal(sql.exec("SELECT COUNT(*) AS n FROM events").one().n, 0);
  assert.ok(!sql.dump().includes("198.51.100.1"));
});

test("a raw IP address is never written to the database", async () => {
  const { core, sql } = setup();
  await core.record(hit());
  await core.record(hit({ kind: "maze", weight: 1 }));
  await core.record(hit({ kind: "blocked_ai", weight: 0, family: "GPTBot" }));
  const dump = sql.dump();
  assert.ok(!dump.includes("203.0.113.7"), "the raw IP leaked into storage");
  assert.ok(!dump.includes("203.0.113"), "part of the IP leaked into storage");
});

test("a certain-bot decoy hit (3 strikes) bans at once for 15 minutes", async () => {
  const { core } = setup();
  const res = await core.record(hit());
  assert.equal(res.bannedUntil, START + 15 * MIN);
  const snap = core.snapshot();
  assert.equal(snap.bans.length, 1);
  const [id, until] = snap.bans[0];
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(until, res.bannedUntil, "the front door must know when the ban ends");
  assert.ok(snap.salt.length >= 32);
});

test("an IPv6 visitor is known by its network, in the ledger and at the front door", async () => {
  const { core } = setup();
  // A robot on IPv6 can take a new address from its own block for every request.
  for (const end of ["1", "2", "3"]) await core.record(hit({ ip: `2001:db8:1:2::${end}`, weight: 1 }));
  const { salt, bans } = core.snapshot();
  assert.equal(bans.length, 1, "three strikes from one network make one ban");
  assert.equal(bans[0][0], await makeHasher(salt)(ipKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")), "the front door must find that ban");
  assert.equal(core.stats().unique.badBots, 1);
});

test("weak signals add up: three single-strike hits ban, two do not", async () => {
  const { core } = setup();
  const weak = hit({ weight: 1, rule: "login-pages", path: "/admin" });
  assert.deepEqual(await core.record(weak), {});
  assert.deepEqual(await core.record(weak), {});
  assert.ok((await core.record(weak)).bannedUntil > START);
});

test("repeat offenders are banned for longer: 15 min, 2 h, 24 h, then 24 h again", async () => {
  const { core, clock } = setup();
  const lengths = [];
  for (let i = 0; i < 4; i++) {
    const res = await core.record(hit());
    lengths.push((res.bannedUntil - clock.t) / MIN);
    clock.t = res.bannedUntil + 1; // wait out the ban
  }
  assert.deepEqual(lengths, [15, 120, 1440, 1440]);
});

test("while a ban is active, new hits do not extend or restart it", async () => {
  const { core, clock } = setup();
  const first = await core.record(hit());
  clock.t += 5 * MIN;
  const again = await core.record(hit());
  assert.equal(again.bannedUntil, first.bannedUntil);
});

test("strikes are forgiven after a quiet day", async () => {
  const { core, clock } = setup();
  await core.record(hit({ weight: 2 }));
  clock.t += 25 * HOUR;
  assert.deepEqual(await core.record(hit({ weight: 2 })), {}, "2 + 2 strikes across 25 hours must not ban");
});

test("an expired ban disappears from the snapshot", async () => {
  const { core, clock } = setup();
  const { bannedUntil } = await core.record(hit());
  assert.equal(core.snapshot().bans.length, 1);
  clock.t = bannedUntil + 1;
  assert.equal(core.snapshot().bans.length, 0);
});

test("the same IP always maps to the same id, so unique bots are counted correctly", async () => {
  const { core } = setup();
  for (let i = 0; i < 3; i++) await core.record(hit({ weight: 0, kind: "maze" }));
  await core.record(hit({ ip: "198.51.100.5", weight: 0, kind: "maze" }));
  assert.equal(core.stats().unique.badBots, 2);
});

test("the salt is generated once and survives a restart; a HASH_SALT secret overrides it", async () => {
  const { core, sql, clock } = setup();
  await core.record(hit({ weight: 0, kind: "maze" }));
  const id = core.snapshot().salt;

  const restarted = new LedgerCore(sql, { now: () => clock.t });
  restarted.init();
  assert.equal(restarted.snapshot().salt, id);

  const custom = new LedgerCore(createSql(), { now: () => clock.t, salt: "my-own-secret" });
  custom.init();
  assert.equal(custom.snapshot().salt, "my-own-secret");
});

test("stats: totals, per-day numbers, unique counts and the 14-day window", async () => {
  const { core, clock } = setup();
  await core.record({ kind: "human" });
  await core.record({ kind: "good_bot", ip: "66.249.0.1", family: "Googlebot" });
  await core.record({ kind: "automation", ip: "192.0.2.1", family: "curl" });
  await core.record(hit({ weight: 0 }));
  await core.record(hit({ weight: 0, kind: "maze" }));
  clock.t += 24 * HOUR;
  await core.record({ kind: "human" });
  await core.record({ kind: "blocked_bad", ip: "192.0.2.77", family: "AhrefsBot" });
  await core.record({ kind: "human" });

  const s = core.stats();
  assert.equal(s.days.length, 14);
  assert.equal(s.days.at(-1).day, "2026-11-20");
  assert.equal(s.days.at(-2).day, "2026-11-19");
  assert.equal(s.totals.human, 3);
  assert.equal(s.totals.honeypot, 1);
  assert.equal(s.totals.maze, 1);
  assert.equal(s.totals.blocked_bad, 1);
  assert.equal(s.days.at(-1).human, 2);
  assert.equal(s.days.at(-2).human, 1);
  assert.equal(s.since, "2026-11-19");
  assert.equal(s.unique.goodBots, 1);
  assert.equal(s.unique.automation, 1);
  assert.equal(s.unique.badBots, 2); // 203.0.113.7 (decoy + maze) and 192.0.2.77
});

test("events that found no room in the budget are added to the totals later", async () => {
  const { core } = setup();
  await core.record(hit({ kind: "maze", weight: 0, backlog: { maze: 40, trapped: 3, "drop table": 5 } }));
  await core.record({ kind: "human", backlog: { honeypot: 2 } });
  const { totals, days } = core.stats();
  assert.deepEqual([totals.maze, totals.trapped, totals.honeypot, totals.human], [41, 3, 2, 1]);
  assert.equal(days.at(-1).maze, 41);
  assert.ok(!("drop table" in totals), "unknown kinds are ignored here too");
});

test("the numbers kept in memory agree with the database, also after a restart and a cleanup", async () => {
  const { core, sql, clock } = setup();
  const afterRestart = () => { const c = new LedgerCore(sql, { now: () => clock.t }); c.init(); return c.stats(); };
  for (const kind of ["maze", "good_bot", "automation", "honeypot", "maze"]) {
    for (const ip of ["192.0.2.1", "192.0.2.2", "2001:db8::1"]) await core.record(hit({ ip, kind, weight: 0 }));
  }
  assert.deepEqual(core.stats().unique, { badBots: 3, goodBots: 3, automation: 3, bannedNow: 0 });
  assert.deepEqual(core.stats(), afterRestart());
  clock.t += 31 * 24 * HOUR;
  core.prune();
  assert.equal(core.stats().unique.badBots, 0);
  assert.deepEqual(core.stats(), afterRestart());
});

test("reading the report never goes through the whole list of robots", async () => {
  const { core, sql } = setup();
  const asked = [];
  const exec = sql.exec;
  sql.exec = (query, ...values) => { asked.push([query, values]); return exec(query, ...values); };
  core.stats();
  assert.ok(asked.length > 0);
  for (const [query, values] of asked) {
    const plan = sql.db.prepare(`EXPLAIN QUERY PLAN ${query}`).all(...values).map((r) => r.detail).join("; ");
    assert.doesNotMatch(plan, /SCAN clients/, query);
  }
});

test("unknown event kinds are ignored", async () => {
  const { core } = setup();
  assert.deepEqual(await core.record({ kind: "drop table", ip: "1.2.3.4" }), {});
  assert.deepEqual(await core.record(null), {});
  assert.equal(Object.values(core.stats().totals).reduce((a, b) => a + b, 0), 0);
});

test("the admin view shows the top probed paths and rules", async () => {
  const { core } = setup();
  for (let i = 0; i < 3; i++) await core.record(hit({ ip: `198.51.100.${i}`, weight: 0 }));
  await core.record(hit({ path: "/.env", rule: "env", weight: 0 }));
  const a = core.admin();
  assert.equal(a.topPaths[0].key, "/wp-login.php");
  assert.equal(a.topPaths[0].n, 3);
  assert.equal(a.topRules[0].key, "wordpress");
  assert.equal(a.countries[0].key, "NL");
  assert.equal(a.asns[0].key, 14061);
  assert.ok(a.events.length >= 1);
  assert.ok(a.events[0].h.length <= 8, "only a short prefix of the id is shown");
});

test("attacker-controlled text is cleaned before it is stored", async () => {
  const { core } = setup();
  const rlo = String.fromCharCode(0x202e); // "right-to-left override": makes text read backwards
  await core.record(hit({ ua: "evil\nFAKE LOG LINE" + rlo, path: "/x\r\ny", weight: 0 }));
  const e = core.admin().events[0];
  assert.ok(!/[\n\r]/.test(e.ua + e.path));
  assert.ok(!(e.ua + e.path).includes(rlo));
});

test("the event log keeps only the latest events", async () => {
  const { core, sql } = setup();
  for (let i = 0; i < 700; i++) await core.record(hit({ ip: `10.0.${i >> 8}.${i & 255}`, weight: 0, path: "/p" + i }));
  assert.ok(sql.exec("SELECT COUNT(*) AS n FROM events").one().n <= 560);
  core.prune();
  assert.ok(sql.exec("SELECT COUNT(*) AS n FROM events").one().n <= 500);
});

test("leaderboards cannot be flooded with unique junk", async () => {
  const { core, sql } = setup();
  for (let i = 0; i < 2100; i++) await core.record(hit({ ip: "10.9.9.9", weight: 0, path: "/junk-" + i, rule: "r" + (i % 5) }));
  assert.ok(sql.exec("SELECT COUNT(*) AS n FROM top WHERE kind = 'path'").one().n <= 2000);
  core.prune();
  assert.ok(sql.exec("SELECT COUNT(*) AS n FROM top WHERE kind = 'path'").one().n <= 300);
});

test("cleanup removes stale clients but never one that is still banned", async () => {
  const { core, sql, clock } = setup();
  await core.record(hit({ weight: 0, kind: "maze" }));                        // stale, not banned
  const banned = await core.record(hit({ ip: "198.51.100.200" }));            // banned for 15 min
  assert.ok(banned.bannedUntil);
  clock.t += 31 * 24 * HOUR;
  core.prune();
  assert.equal(sql.exec("SELECT COUNT(*) AS n FROM clients").one().n, 0, "everything has expired by now");

  await core.record(hit({ ip: "198.51.100.201" }));
  await core.record(hit({ ip: "198.51.100.201" })); // second ban: 2 hours
  clock.t += 30 * 24 * HOUR;
  core.prune();
  assert.equal(sql.exec("SELECT COUNT(*) AS n FROM clients").one().n, 1, "a currently banned client survives cleanup");
});
