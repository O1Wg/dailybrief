// The ledger: the part of the defense that REMEMBERS.
// It counts bots, keeps the ban list and keeps a short log. This file holds the logic and
// talks to SQLite through a tiny interface, `sql.exec(query, ...values)`, so the same code
// runs inside a Cloudflare Durable Object (src/ledger.js) and in plain Node for the tests.
//
// Privacy rules built into the design:
//   * An IP address is never stored. It is hashed with a secret salt, and the hash is cut
//     to 16 hex characters. The salt never leaves the Worker.
//   * Humans are only counted ("one more page view"). Nothing about them is stored at all.
//   * Everything has a size limit and an expiry, because attackers choose what we store.

import { LIMITS } from "./config.js";
import { cleanText, ipKey, isoDay, makeHasher, randomToken } from "./util.js";

const DAY_MS = 86_400_000;

// The kinds of event the Worker can report.
export const KINDS = [
  "human",       // a normal page view
  "good_bot",    // search engine, link preview, feed reader ... let through
  "automation",  // scripted client (curl, python ...) let through, only counted
  "blocked_bad", // known bad bot, refused with 403
  "blocked_ai",  // AI-training crawler, refused with 403
  "honeypot",    // asked for a decoy (wp-login.php, .env ...)
  "maze",        // walked into the maze
  "trapped",     // already banned, served the maze instead of the site
  "ratelimited", // too many requests too fast (reported once per burst)
];
const KIND_SET = new Set(KINDS);

// Kinds that make a client a "bad bot" in the unique-bots count.
const BAD_KINDS = new Set(["blocked_bad", "blocked_ai", "honeypot", "maze", "trapped", "ratelimited"]);
// Kinds that are rare and interesting enough to keep as a log line.
const LOGGED_KINDS = new Set(["honeypot", "blocked_bad", "blocked_ai", "ratelimited"]);

// Size limits. An attacker picks the strings we store, so every table has a ceiling.
const MAX_CLIENTS = 50_000;
const TOP_HARD_CAP = 2000;   // new keys are refused above this until the next cleanup
const TOP_KEEP = 300;        // cleanup keeps the busiest 300 per list
const EVENTS_KEEP = 500;
const CLIENT_TTL_DAYS = 30;

export class LedgerCore {
  /**
   * @param {{ exec: (query: string, ...values: any[]) => { toArray(): any[] } }} sql
   * @param {{ now?: () => number, salt?: string|null, banThreshold?: number, banMinutes?: number[] }} options
   */
  constructor(sql, options = {}) {
    this.sql = sql;
    this.now = options.now || Date.now;
    this.saltFromEnv = options.salt || null;
    this.banThreshold = options.banThreshold ?? LIMITS.banThreshold;
    this.banMinutes = options.banMinutes ?? LIMITS.banMinutes;
    this.clientCount = 0;
    this.unique = { bad: 0, good: 0, auto: 0 };
    this.totals = {};
    this.topCounts = {};
    this.eventsSinceTrim = 0;
  }

  init() {
    const x = (q) => this.sql.exec(q);
    x(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    // One row per (day, kind): the whole "how many bots" answer lives here. It stays tiny.
    x(`CREATE TABLE IF NOT EXISTS daily (day TEXT NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, kind))`);
    // One row per anonymous bot (hash of its address).
    x(`CREATE TABLE IF NOT EXISTS clients (
         h TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
         hits INTEGER NOT NULL DEFAULT 0, strikes INTEGER NOT NULL DEFAULT 0, bans INTEGER NOT NULL DEFAULT 0,
         banned_until INTEGER NOT NULL DEFAULT 0,
         is_bad INTEGER NOT NULL DEFAULT 0, is_good INTEGER NOT NULL DEFAULT 0, is_auto INTEGER NOT NULL DEFAULT 0,
         country TEXT, asn INTEGER)`);
    x(`CREATE INDEX IF NOT EXISTS clients_banned ON clients (banned_until)`);
    // Leaderboards: kind is "path" | "rule" | "ua".
    x(`CREATE TABLE IF NOT EXISTS top (kind TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL, PRIMARY KEY (kind, key))`);
    // The last few hundred notable events, for the admin page.
    x(`CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, path TEXT, ua TEXT, h TEXT, country TEXT, rule TEXT)`);

    // The salt: from the HASH_SALT secret if you set one, otherwise generated once and kept here.
    let salt = this.saltFromEnv;
    if (!salt) {
      const row = this.sql.exec(`SELECT v FROM meta WHERE k = 'salt'`).toArray()[0];
      if (row) salt = row.v;
      else {
        salt = randomToken(32);
        this.sql.exec(`INSERT INTO meta (k, v) VALUES ('salt', ?)`, salt);
      }
    }
    this.salt = salt;
    this.hash = makeHasher(salt);

    this.#recount();
  }

  /**
   * Numbers kept in memory and updated with every event. Without them each look at the public
   * report would read every stored robot, and the free plan allows only so many reads a day.
   */
  #recount() {
    const c = this.sql.exec(
      `SELECT COUNT(*) AS n, COALESCE(SUM(is_bad), 0) AS bad, COALESCE(SUM(is_good), 0) AS good, COALESCE(SUM(is_auto), 0) AS auto
       FROM clients`,
    ).toArray()[0];
    this.clientCount = c.n;
    this.unique = { bad: c.bad, good: c.good, auto: c.auto };
    const byKind = (query) => Object.fromEntries(this.sql.exec(query).toArray().map((r) => [r.kind, r.n]));
    this.totals = byKind(`SELECT kind, SUM(n) AS n FROM daily GROUP BY kind`);
    this.topCounts = byKind(`SELECT kind, COUNT(*) AS n FROM top GROUP BY kind`);
  }

  // ---- writing ----------------------------------------------------------------------------

  /**
   * Record one event. Returns { bannedUntil } when the client is (now) banned.
   * @param {{ kind: string, ip?: string, ua?: string, family?: string, path?: string, rule?: string,
   *           weight?: number, country?: string, asn?: number, backlog?: Record<string, number> }} evt
   *        backlog: earlier events that the Worker had no room to send one by one (kind -> how many)
   */
  async record(evt) {
    if (!evt || !KIND_SET.has(evt.kind)) return {};
    const now = this.now();
    const day = isoDay(now);
    const kind = evt.kind;

    const counts = { ...evt.backlog };
    counts[kind] = (counts[kind] || 0) + 1;
    for (const [k, n] of Object.entries(counts)) {
      if (KIND_SET.has(k) && n > 0) this.#bumpDaily(day, k, Math.min(Math.floor(n), 1_000_000));
    }

    // Humans: count only. We never learn anything about them.
    if (kind === "human" || !evt.ip) return {};

    const result = await this.#touchClient(evt, kind, now);

    const family = cleanText(evt.family || evt.ua || "", 80);
    if (kind === "honeypot") {
      this.#bumpTop("path", cleanText(evt.path, 100), now);
      this.#bumpTop("rule", cleanText(evt.rule, 60), now);
    }
    if (kind !== "maze" && kind !== "trapped" && kind !== "ratelimited" && family) {
      this.#bumpTop("ua", family, now); // maze traffic is high volume: no extra writes for it
    }
    if (LOGGED_KINDS.has(kind) || result.newlyFlagged) {
      this.#logEvent(evt, kind, result.h, now);
    }
    return result.bannedUntil ? { bannedUntil: result.bannedUntil } : {};
  }

  #bumpDaily(day, kind, by) {
    this.sql.exec(
      `INSERT INTO daily (day, kind, n) VALUES (?, ?, ?) ON CONFLICT(day, kind) DO UPDATE SET n = n + excluded.n`,
      day, kind, by,
    );
    this.totals[kind] = (this.totals[kind] || 0) + by;
  }

  async #touchClient(evt, kind, now) {
    const h = await this.hash(ipKey(evt.ip)); // the same key as the front door uses, or it would never find the ban
    const row = this.sql.exec(
      `SELECT last_seen, strikes, bans, banned_until, is_bad, is_good, is_auto FROM clients WHERE h = ?`, h,
    ).toArray()[0];

    const weight = Math.max(0, Math.min(3, Math.floor(Number(evt.weight) || 0)));
    // Strikes are forgiven after a quiet day.
    let strikes = row && now - row.last_seen < DAY_MS ? row.strikes : 0;
    let bans = row ? row.bans : 0;
    let bannedUntil = row ? row.banned_until : 0;

    strikes += weight;
    if (weight > 0 && strikes >= this.banThreshold && bannedUntil <= now) {
      // Each repeat offence is banned for longer: 15 min, 2 h, then 24 h.
      const minutes = this.banMinutes[Math.min(bans, this.banMinutes.length - 1)];
      bannedUntil = now + minutes * 60_000;
      bans += 1;
      strikes = 0;
    }

    const isBad = BAD_KINDS.has(kind) ? 1 : 0;
    const isGood = kind === "good_bot" ? 1 : 0;
    const isAuto = kind === "automation" ? 1 : 0;
    const newlyFlagged = isBad === 1 && !(row && row.is_bad);

    // Table full? Keep counting, but stop adding new clients (so no new bans either: fail open).
    if (!row && this.clientCount >= MAX_CLIENTS) return { h, newlyFlagged: false, bannedUntil: 0 };

    this.sql.exec(
      `INSERT INTO clients (h, first_seen, last_seen, hits, strikes, bans, banned_until, is_bad, is_good, is_auto, country, asn)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(h) DO UPDATE SET
         last_seen = excluded.last_seen, hits = hits + 1,
         strikes = excluded.strikes, bans = excluded.bans, banned_until = excluded.banned_until,
         is_bad = MAX(is_bad, excluded.is_bad), is_good = MAX(is_good, excluded.is_good), is_auto = MAX(is_auto, excluded.is_auto),
         country = COALESCE(excluded.country, country), asn = COALESCE(excluded.asn, asn)`,
      h, now, now, strikes, bans, bannedUntil,
      isBad, isGood, isAuto,
      evt.country ? cleanText(evt.country, 8) : null,
      Number.isFinite(Number(evt.asn)) && evt.asn ? Math.floor(Number(evt.asn)) : null,
    );
    if (!row) this.clientCount++;
    if (newlyFlagged) this.unique.bad++;
    if (isGood && !(row && row.is_good)) this.unique.good++;
    if (isAuto && !(row && row.is_auto)) this.unique.auto++;

    return { h, newlyFlagged, bannedUntil: bannedUntil > now ? bannedUntil : 0 };
  }

  #bumpTop(kind, key, now) {
    if (!key) return;
    const exists = this.sql.exec(`SELECT 1 AS x FROM top WHERE kind = ? AND key = ?`, kind, key).toArray().length > 0;
    if (exists) {
      this.sql.exec(`UPDATE top SET n = n + 1, last_seen = ? WHERE kind = ? AND key = ?`, now, kind, key);
    } else if ((this.topCounts[kind] || 0) < TOP_HARD_CAP) {
      this.sql.exec(`INSERT INTO top (kind, key, n, last_seen) VALUES (?, ?, 1, ?)`, kind, key, now);
      this.topCounts[kind] = (this.topCounts[kind] || 0) + 1;
    }
  }

  #logEvent(evt, kind, h, now) {
    this.sql.exec(
      `INSERT INTO events (ts, kind, path, ua, h, country, rule) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      now, kind, cleanText(evt.path, 160), cleanText(evt.ua, 160), h || null,
      evt.country ? cleanText(evt.country, 8) : null, cleanText(evt.rule, 80),
    );
    if (++this.eventsSinceTrim >= 50) {
      this.eventsSinceTrim = 0;
      this.sql.exec(`DELETE FROM events WHERE id <= (SELECT MAX(id) FROM events) - ?`, EVENTS_KEEP);
    }
  }

  // ---- reading ----------------------------------------------------------------------------

  /** What a Worker instance needs to enforce bans: the salt (to hash IPs itself) and the active bans, each with its end. */
  snapshot() {
    const now = this.now();
    const bans = this.sql.exec(
      `SELECT h, banned_until FROM clients WHERE banned_until > ? ORDER BY banned_until DESC LIMIT 2000`, now,
    ).toArray().map((r) => [r.h, r.banned_until]);
    return { salt: this.salt, bans };
  }

  /** The public numbers. Contains no address, no user-agent, no path. */
  stats(days = 14) {
    const now = this.now();
    const dayList = Array.from({ length: days }, (_, i) => isoDay(now - (days - 1 - i) * DAY_MS));

    // "dropped": events that an earlier version lost under heavy load. Nothing adds to it any more.
    const empty = () => Object.fromEntries([...KINDS, "dropped"].map((k) => [k, 0]));
    const totals = { ...empty(), ...this.totals };

    const perDay = Object.fromEntries(dayList.map((d) => [d, empty()]));
    for (const r of this.sql.exec(`SELECT day, kind, n FROM daily WHERE day >= ?`, dayList[0]).toArray()) {
      if (perDay[r.day]) perDay[r.day][r.kind] = r.n;
    }

    const first = this.sql.exec(`SELECT MIN(day) AS d FROM daily`).toArray()[0];
    const banned = this.sql.exec(`SELECT COUNT(*) AS n FROM clients WHERE banned_until > ?`, now).toArray()[0].n;

    return {
      generatedAt: now,
      since: (first && first.d) || isoDay(now),
      totals,
      unique: { badBots: this.unique.bad, goodBots: this.unique.good, automation: this.unique.auto, bannedNow: banned },
      days: dayList.map((d) => ({ day: d, ...perDay[d] })),
    };
  }

  /** Everything in stats(), plus the detail that only the owner may see. */
  admin() {
    const now = this.now();
    const top = (kind, limit) => this.sql.exec(
      `SELECT key, n FROM top WHERE kind = ? ORDER BY n DESC, last_seen DESC LIMIT ?`, kind, limit,
    ).toArray();
    return {
      ...this.stats(),
      events: this.sql.exec(`SELECT ts, kind, path, ua, h, country, rule FROM events ORDER BY id DESC LIMIT 200`).toArray()
        .map((e) => ({ ...e, h: e.h ? e.h.slice(0, 8) : "" })),
      topPaths: top("path", 15),
      topRules: top("rule", 15),
      topUas: top("ua", 20),
      countries: this.sql.exec(
        `SELECT country AS key, COUNT(*) AS n FROM clients WHERE is_bad = 1 AND country IS NOT NULL GROUP BY country ORDER BY n DESC LIMIT 10`,
      ).toArray(),
      asns: this.sql.exec(
        `SELECT asn AS key, COUNT(*) AS n FROM clients WHERE is_bad = 1 AND asn IS NOT NULL GROUP BY asn ORDER BY n DESC LIMIT 10`,
      ).toArray(),
      banned: this.sql.exec(
        `SELECT h, banned_until, bans FROM clients WHERE banned_until > ? ORDER BY banned_until DESC LIMIT 50`, now,
      ).toArray().map((b) => ({ ...b, h: b.h.slice(0, 8) })),
    };
  }

  // ---- housekeeping (run by a timer, every few hours) ---------------------------------------

  prune() {
    const now = this.now();
    this.sql.exec(`DELETE FROM clients WHERE last_seen < ? AND banned_until < ?`, now - CLIENT_TTL_DAYS * DAY_MS, now);
    this.sql.exec(`DELETE FROM events WHERE id <= (SELECT COALESCE(MAX(id), 0) FROM events) - ?`, EVENTS_KEEP);
    for (const kind of ["path", "rule", "ua"]) {
      this.sql.exec(
        `DELETE FROM top WHERE kind = ? AND key NOT IN (SELECT key FROM top WHERE kind = ? ORDER BY n DESC, last_seen DESC LIMIT ?)`,
        kind, kind, TOP_KEEP,
      );
    }
    this.#recount();
  }
}
