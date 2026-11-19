// The judge. Looks at one request and decides what kind of visitor sent it.
// It is a pure function: no network, no storage, no clock. That makes it easy to test.
//
// Verdict kinds, strongest evidence first:
//   scanner     asked for a path or payload no honest visitor would (wp-login.php, .env, ../../etc/passwd)
//   maze        walked into a trap path (/drafts/, /internal/ ...) that robots.txt says to avoid
//   bad_bot     User-Agent is a known scraper / scanner
//   ai_crawler  User-Agent is an AI-training crawler
//   good_bot    User-Agent is a search engine, link preview, feed reader, uptime monitor
//   automation  looks scripted (curl, python-requests, headless browser, odd headers): counted only
//   human       everything else

import {
  SCANNER_RULES, ATTACK_URL_SIGNATURES, ATTACK_HEADER_SIGNATURES,
  BAD_BOTS, AI_CRAWLERS, GOOD_BOTS, AUTOMATION_UA, HEADLESS_UA, DATACENTER_ASNS,
} from "./rules.js";
import { MAZE_PREFIXES } from "./config.js";
import { cleanText } from "./util.js";

// Regexes only ever see this many characters. Real URLs are far shorter; long input is an attack.
const MAX_URL_CHARS = 2000;
const MAX_UA_CHARS = 300;
const MAX_REFERER_CHARS = 500;

// An unknown robot that still announces itself: "...bot/1.0", "+https://example.com/bot.html".
const SELF_DECLARED_BOT = /\b(?:bot|crawler|spider|scraper|fetcher)\b|[a-z]bot\/|\+https?:\/\//i;

/**
 * Turn the raw path into the single canonical string every rule looks at, so tricks like
 * /WP-Login.PHP, //wp-login.php, /a/..;/b or double encoding (%252e) cannot slip past.
 */
export function normalizePath(pathname) {
  const raw = String(pathname || "/").slice(0, MAX_URL_CHARS);
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return { ok: false, raw, decoded: raw, path: raw.toLowerCase() }; // broken %-encoding
  }
  let twice = decoded;
  try { twice = decodeURIComponent(decoded); } catch { /* one layer of encoding is normal */ }

  const path = twice
    .toLowerCase()
    .replace(/\\/g, "/")      // IIS-style backslashes
    .replace(/;[^/]*/g, "")   // path parameters such as ";jsessionid=..."
    .replace(/\/{2,}/g, "/"); // //a///b -> /a/b
  return { ok: true, raw, decoded: twice, path: path || "/" };
}

function decodeQuery(search) {
  const q = String(search || "").slice(0, MAX_URL_CHARS);
  try { return decodeURIComponent(q.replace(/\+/g, " ")); } catch { return q; }
}

function firstMatch(list, text) {
  for (const [name, re] of list) if (re.test(text)) return name;
  return null;
}

function findAttack(np, search, headers) {
  const rawUrl = np.raw + String(search || "").slice(0, MAX_URL_CHARS);
  const decodedUrl = np.decoded + decodeQuery(search);
  for (const sig of ATTACK_URL_SIGNATURES) {
    if (sig.re.test(rawUrl) || sig.re.test(decodedUrl)) return sig.id;
  }
  const headerText = [
    String(headers.get("user-agent") || "").slice(0, MAX_UA_CHARS),
    String(headers.get("referer") || "").slice(0, MAX_REFERER_CHARS),
  ];
  for (const sig of ATTACK_HEADER_SIGNATURES) {
    if (headerText.some((h) => sig.re.test(h))) return `header-${sig.id}`;
  }
  return null;
}

/** Add up small hints that a request comes from a script, not a person. */
export function automationHints(headers, ua, cf = {}) {
  let score = 0;
  const reasons = [];
  const add = (points, why) => { score += points; reasons.push(why); };

  if (!ua) add(3, "empty-user-agent");
  if (AUTOMATION_UA.test(ua)) add(3, "automation-library");
  if (HEADLESS_UA.test(ua)) add(3, "headless-browser");
  if (SELF_DECLARED_BOT.test(ua)) add(3, "self-declared-bot");

  const accept = headers.get("accept") || "";
  const wantsPage = accept.includes("text/html") || headers.get("sec-fetch-dest") === "document";

  // Modern Chrome and Firefox always send Sec-Fetch-* headers on HTTPS. A script that copied
  // a browser User-Agent string usually forgot them.
  const major = Number((ua.match(/chrome\/(\d+)/i) || ua.match(/firefox\/(\d+)/i) || [])[1] || 0);
  if (major >= 100 && !headers.has("sec-fetch-mode")) add(2, "browser-without-sec-fetch");
  if ((major > 0 && major < 60) || /msie [5-9]\./i.test(ua)) add(2, "ancient-browser");

  if (wantsPage && !headers.has("accept-language")) add(1, "no-accept-language");
  if (DATACENTER_ASNS.has(Number(cf.asn))) add(1, "datacenter-network");

  return { score, reasons };
}

function automationFamily(ua) {
  if (!ua) return "(no user-agent)";
  const m = ua.match(AUTOMATION_UA);
  if (m) return m[0].toLowerCase().replace(/\/\d.*$/, "");
  if (HEADLESS_UA.test(ua)) return "headless browser";
  if (SELF_DECLARED_BOT.test(ua)) return "unknown bot";
  return "scripted client";
}

/**
 * @param {{ pathname: string, search?: string, headers: Headers, cf?: object }} request
 * @returns {{ kind: string, rule: string|null, family: string|null, weight: number,
 *             decoy: string|null, score: number, path: string, ua: string }}
 */
export function classify({ pathname, search = "", headers, cf = {} }) {
  const np = normalizePath(pathname);
  const ua = cleanText(headers.get("user-agent") || "", MAX_UA_CHARS);
  const base = { rule: null, family: null, weight: 0, decoy: null, score: 0, path: np.path, ua };

  // 1. Broken encoding: browsers never send it.
  if (!np.ok) return { ...base, kind: "scanner", rule: "bad-encoding", weight: 2, decoy: "notfound" };

  // 2. Attack payloads inside the URL or headers.
  const attack = findAttack(np, search, headers);
  if (attack) return { ...base, kind: "scanner", rule: `attack:${attack}`, weight: 3, decoy: "notfound" };

  // 3. Paths that do not exist on this site and that only scanners ask for.
  for (const r of SCANNER_RULES) {
    if (r.re.test(np.path)) return { ...base, kind: "scanner", rule: r.id, weight: r.weight, decoy: r.decoy };
  }

  // 4. The maze entrances.
  if (MAZE_PREFIXES.some((p) => np.path.startsWith(p) || np.path === p.slice(0, -1))) {
    return { ...base, kind: "maze", rule: "maze-entry", weight: 1 };
  }

  // 5. Robots that name themselves.
  const bad = firstMatch(BAD_BOTS, ua);
  if (bad) return { ...base, kind: "bad_bot", family: bad };

  const ai = firstMatch(AI_CRAWLERS, ua);
  if (ai) return { ...base, kind: "ai_crawler", family: ai };

  const good = firstMatch(GOOD_BOTS, ua);
  if (good) return { ...base, kind: "good_bot", family: good };

  // 6. Everything else is judged by small hints.
  const hints = automationHints(headers, ua, cf);
  if (hints.score >= 3) {
    return { ...base, kind: "automation", family: automationFamily(ua), score: hints.score, rule: hints.reasons.join(",") };
  }
  return { ...base, kind: "human", score: hints.score };
}
