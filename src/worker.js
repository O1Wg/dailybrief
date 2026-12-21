// The front door. Every request to the site passes through here before any file is served.
//
//   request ─► method gate ─► classify ─► rate limit ─► ban list ─► act on the verdict ─► serve the site
//                                                                        │
//                          decoy page · maze page · 403 · real page ◄────┘
//
// Design rules:
//  1. FAIL OPEN. If anything in the defense breaks, visitors still get the site (see
//     `failOpen`). A bug in the guard must never lock the owner out.
//  2. Humans never wait for the notebook. Writing to the ledger happens in the background
//     (ctx.waitUntil) after the response is on its way.
//  3. Cheap checks first (method, pattern matching, in-memory counters), storage last.

import { BotLedger } from "./ledger.js";
import { getConfig, LIMITS, RESERVED_SLUGS } from "./config.js";
import { classify } from "./classify.js";
import { mazePage, tarpitDelay } from "./maze.js";
import { decoyFor, FORBIDDEN_BODY } from "./decoys.js";
import { applySecurityHeaders, secure, DECOY_CSP } from "./security.js";
import { FixedWindowLimiter, TokenBucket } from "./limiter.js";
import { ipKey, makeHasher, parseBasicAuth, safeEqual, sleep } from "./util.js";
import { buildRewriter, loadPosts, renderFeed, renderSitemap, SLUG_RE } from "./content.js";
import { withByteRanges } from "./range.js";
import { renderAdminPage, renderStatsPage, summarize } from "./pages.js";

export { BotLedger }; // Cloudflare finds the Durable Object class through this export

// ---- per-instance memory ------------------------------------------------------------------
// Module-level variables live as long as this Worker instance does (seconds to hours). Cloudflare
// runs many instances, so these are fast local caches, not the source of truth. The ledger is.
const requestLimiter = new FixedWindowLimiter({ windowMs: LIMITS.windowMs, max: LIMITS.requestsPerWindow });
const mazeLimiter = new FixedWindowLimiter({ windowMs: LIMITS.windowMs, max: LIMITS.mazeRequestsPerWindow });
const authLimiter = new FixedWindowLimiter({ windowMs: 60_000, max: LIMITS.authFailuresPerMinute });
const ledgerBudget = new TokenBucket({ capacity: LIMITS.ledgerBurst, refillPerSec: LIMITS.ledgerPerSecond });
const localBans = new Map();   // client key -> ban expiry (ms). Filled as soon as the ledger answers.
let backlog = {};              // event kind -> how many found no room in the ledger budget. Sent with the next event.
const snapshot = { at: 0, salt: null, hash: null, bans: new Map(), inflight: null }; // bans: anonymous id -> ban expiry (ms)
let statsCache = { at: 0, data: null };

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch (err) {
      console.error("defense error, failing open:", err && err.stack ? err.stack : err);
      return failOpen(request, env, ctx);
    }
  },
};

/**
 * The guard broke: serve the site without it. The page still goes through `serve`, because that is
 * what puts the posts in it. If that fails too, hand out the plain file.
 */
async function failOpen(request, env, ctx) {
  try {
    const unjudged = { kind: "unjudged" }; // no verdict, so the visit is served but not counted
    return await serve(request, env, ctx, getConfig(env), new URL(request.url), unjudged, "unjudged");
  } catch (err) {
    console.error("could not build the page, sending the plain file:", err && err.stack ? err.stack : err);
  }
  try {
    return secure(await env.ASSETS.fetch(request));
  } catch {
    return reply(500, "Something went wrong.\n");
  }
}

// ---- small helpers --------------------------------------------------------------------------

function reply(status, body, { type = "text/plain; charset=utf-8", headers = {}, csp, method } = {}) {
  const h = new Headers({ "Content-Type": type, "Cache-Control": "no-store", ...headers });
  applySecurityHeaders(h, csp ? { csp } : undefined);
  const empty = method === "HEAD" || status === 204 || status === 301;
  return new Response(empty ? null : body, { status, headers: h });
}

const ledgerStub = (env) => env.LEDGER.get(env.LEDGER.idFromName("main"));

/**
 * Send one event to the ledger in the background. If the budget is empty, the event is only added
 * up, and the next one takes the sum along: the totals stay right, the details are lost. An event
 * that carries strikes is always sent, so that no ban is missed. Those stay few, because a banned
 * client earns no more strikes.
 */
function record(env, ctx, evt) {
  if (!env.LEDGER) return;
  if (!ledgerBudget.take() && !evt.weight) {
    backlog[evt.kind] = (backlog[evt.kind] || 0) + 1;
    return;
  }
  const payload = { ...evt, backlog };
  backlog = {};
  ctx.waitUntil(
    ledgerStub(env).record(payload)
      .then((res) => {
        if (res && res.bannedUntil && evt.ip) {
          if (localBans.size > 5000) for (const [k, until] of localBans) if (until < Date.now()) localBans.delete(k);
          localBans.set(ipKey(evt.ip), res.bannedUntil);
        }
      })
      .catch((err) => console.error("ledger.record failed:", err && err.message)),
  );
}

function refreshSnapshot(env) {
  if (snapshot.inflight) return snapshot.inflight;
  snapshot.inflight = (async () => {
    try {
      const s = await ledgerStub(env).snapshot();
      if (s.salt !== snapshot.salt) { snapshot.salt = s.salt; snapshot.hash = makeHasher(s.salt); }
      snapshot.bans = new Map(s.bans);
      snapshot.at = Date.now();
    } catch (err) {
      console.error("ban list refresh failed:", err && err.message);
      snapshot.at = Date.now() - LIMITS.snapshotTtlMs + 5000; // try again in 5 seconds
    } finally {
      snapshot.inflight = null;
    }
  })();
  return snapshot.inflight;
}

/** Is this client on the ban list? Quick local check first, then the shared list from the ledger. */
async function isBanned(key, env, ctx, mustWait) {
  if (!env.LEDGER) return false;
  const now = Date.now();
  const local = localBans.get(key);
  if (local) {
    if (local > now) return true;
    localBans.delete(key);
  }
  if (now - snapshot.at > LIMITS.snapshotTtlMs) {
    const refreshing = refreshSnapshot(env);
    // A cold instance has no list yet. Suspicious requests wait for it; normal ones never do.
    if (mustWait && !snapshot.salt) await refreshing;
    else ctx.waitUntil(refreshing);
  }
  if (!snapshot.hash || snapshot.bans.size === 0) return false;
  const until = snapshot.bans.get(await snapshot.hash(key)); // even an old copy of the list knows when a ban ends
  return until !== undefined && until > now;
}

function eventFor(kind, verdict, url, ip, cf, extra = {}) {
  return {
    kind, ip, ua: verdict.ua, family: verdict.family, rule: verdict.rule,
    path: url.pathname + url.search, country: cf.country, asn: cf.asn, ...extra,
  };
}

const NOINDEX = { "X-Robots-Tag": "noindex, nofollow, noarchive" };

// ---- the pipeline ---------------------------------------------------------------------------

async function handle(request, env, ctx) {
  const cfg = getConfig(env);
  const url = new URL(request.url);
  const method = request.method;
  const cf = request.cf || {};
  const ip = request.headers.get("cf-connecting-ip") || "";
  const key = ipKey(ip);
  const isOwner = cfg.ownerIps.some((o) => ipKey(o) === key);
  // A link can be a trap for people too. Another website can load a trap URL in a visitor's browser
  // (<img src=".../wp-login.php">), or somebody posts the link in a chat, to get whoever opens it
  // banned. Browsers label such requests "cross-site" and "none" (opened from an app, or typed);
  // scanners hardly ever send this header. So they are still answered, but never cost strikes, and
  // like every page view they are only counted: whoever opened the link is probably a person.
  // Links followed inside this site ("same-origin") do: that is how a robot walks into the maze.
  const fromOutside = ["cross-site", "none"].includes(request.headers.get("sec-fetch-site"));

  if (method === "OPTIONS") return reply(204, "", { headers: { Allow: "GET, HEAD, OPTIONS" } });

  // 1. Judge the request.
  let verdict = classify({ pathname: url.pathname, search: url.search, headers: request.headers, cf });

  // Safety net: a real post must always be served, even if its slug happens to look like a
  // scanner path (a post about "grafana", "shadow" or "console"). Only an exact, published
  // slug is exempt (its page and its text file), and slugs are limited to a-z 0-9 and "-", so
  // no attack payload fits.
  if (verdict.kind === "scanner") {
    const slug = url.pathname.match(/^\/(?:posts\/)?([a-z0-9-]{1,80})(?:\.md|\/)?$/);
    if (slug && (await loadPosts(env, request.url)).some((p) => p.slug === slug[1])) {
      // Judge the visitor again as if it had asked for "/": the path no longer counts against
      // it, but its User-Agent and headers still do (AhrefsBot is still AhrefsBot).
      verdict = { ...classify({ pathname: "/", headers: request.headers, cf }), path: verdict.path };
    }
  }
  if (env.LOG_DECISIONS && verdict.kind !== "human") {
    console.log(JSON.stringify({ kind: verdict.kind, rule: verdict.rule, family: verdict.family, path: verdict.path.slice(0, 80) }));
  }

  // 2. Method gate: the site is read-only. The one exception is POST to a decoy login page.
  const reading = method === "GET" || method === "HEAD";
  if (!reading && !(method === "POST" && verdict.kind === "scanner")) {
    return reply(405, "Method Not Allowed\n", { headers: { Allow: "GET, HEAD, OPTIONS" } });
  }

  // 3. Rate limit (the owner is exempt, but everything else about the owner is treated normally).
  if (!isOwner) {
    const limiter = verdict.kind === "maze" ? mazeLimiter : requestLimiter;
    const rl = limiter.hit(key);
    if (!rl.allowed) {
      // No strikes: a whole class behind one address can get here. Being refused is enough.
      if (rl.justExceeded) record(env, ctx, eventFor("ratelimited", verdict, url, ip, cf));
      return reply(429, "Too Many Requests\n", { headers: { "Retry-After": String(rl.retryAfterSec) } });
    }
  }

  // 4. Ban list. A banned client gets the maze instead of the site. robots.txt stays readable
  //    so polite robots can still learn the rules.
  if (!isOwner && url.pathname !== "/robots.txt") {
    const suspicious = verdict.kind !== "human" && verdict.kind !== "good_bot";
    if (await isBanned(key, env, ctx, suspicious)) {
      record(env, ctx, eventFor("trapped", verdict, url, ip, cf, { weight: 0 }));
      return mazeResponse(url, method);
    }
  }

  // 5. Act on the verdict.
  switch (verdict.kind) {
    case "scanner": {
      // A decoy hit: counts strikes, answers with a fake page after a short stall.
      record(env, ctx, fromOutside ? { kind: "honeypot" } : eventFor("honeypot", verdict, url, ip, cf, { weight: verdict.weight, method }));
      await sleep(500 + Math.floor(Math.random() * 1000));
      const d = decoyFor(verdict.decoy, { method, path: verdict.path });
      return reply(d.status, d.body, { type: d.contentType, method, csp: d.form ? DECOY_CSP : undefined, headers: NOINDEX });
    }

    case "maze":
      record(env, ctx, fromOutside ? { kind: "maze" } : eventFor("maze", verdict, url, ip, cf, { weight: verdict.weight }));
      return mazeResponse(url, method);

    case "bad_bot":
    case "ai_crawler":
    case "automation": {
      const policy = verdict.kind === "bad_bot" ? cfg.badBots : verdict.kind === "ai_crawler" ? cfg.aiCrawlers : cfg.automation;
      if (policy === "block") {
        record(env, ctx, eventFor(verdict.kind === "ai_crawler" ? "blocked_ai" : "blocked_bad", verdict, url, ip, cf));
        return reply(403, FORBIDDEN_BODY, { method, headers: NOINDEX });
      }
      if (policy === "maze") {
        record(env, ctx, eventFor("maze", verdict, url, ip, cf, { weight: 0 }));
        return mazeResponse(url, method);
      }
      record(env, ctx, eventFor("automation", verdict, url, ip, cf)); // let through, only counted
      break;
    }

    case "good_bot":
      record(env, ctx, eventFor("good_bot", verdict, url, ip, cf));
      break;
  }

  // 6. Nothing suspicious: serve the site.
  return serve(request, env, ctx, cfg, url, verdict, key);
}

// ---- the maze -------------------------------------------------------------------------------

async function mazeResponse(url, method) {
  const page = mazePage(url.pathname);
  await sleep(tarpitDelay(page.depth)); // the deeper the robot goes, the slower we answer
  return reply(200, page.html, { type: "text/html; charset=utf-8", method, headers: NOINDEX });
}

// ---- the site itself -----------------------------------------------------------------------

async function serve(request, env, ctx, cfg, url, verdict, key) {
  const method = request.method;
  const path = url.pathname;

  // Old links: /post.html?p=dalil (and /post?p=dalil) now live at /dalil/.
  if (path === "/post.html" || path === "/post" || path === "/post/") {
    const slug = url.searchParams.get("p") || "";
    const target = SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug) ? `/${slug}/` : "/";
    return reply(301, "", { headers: { Location: target, "Cache-Control": "public, max-age=3600" } });
  }

  if (path === "/feed.xml" || path === "/sitemap.xml") {
    const posts = await loadPosts(env, request.url);
    const isFeed = path === "/feed.xml";
    return reply(200, isFeed ? renderFeed(posts, cfg.origin) : renderSitemap(posts, cfg.origin), {
      type: isFeed ? "application/rss+xml; charset=utf-8" : "application/xml; charset=utf-8",
      method,
      headers: { "Cache-Control": "public, max-age=900" },
    });
  }

  if (path === "/bots" || path === "/bots/") return botReport(env, method, false);
  if (path === "/bots.json") return botReport(env, method, true);
  if (path === "/bots/admin") return botAdmin(request, env, key);

  const readAsset = (name) => env.ASSETS.fetch(new Request(new URL(name, request.url))); // no client headers on purpose

  // The home page and the archive, with their post lists filled in.
  if (path === "/" || path === "/archive/") {
    const [shell, posts] = await Promise.all([readAsset(path), loadPosts(env, request.url)]);
    if (shell.ok) return finishPage(fillPage(shell, { origin: cfg.origin, posts }), ctx, env, verdict, method);
  }

  // Clean post URLs: /dalil/ is served from the one template at /post/, with its own tags and text filled in.
  const m = path.match(/^\/([a-z0-9-]{1,80})\/?$/);
  if (m && !RESERVED_SLUGS.has(m[1])) {
    const posts = await loadPosts(env, request.url);
    const post = posts.find((p) => p.slug === m[1]);
    if (post) {
      const [shell, text] = await Promise.all([readAsset("/post/"), readAsset(`/posts/${post.slug}.md`)]);
      if (shell.ok && text.ok) { // a post whose file is missing falls through to the 404 page
        return finishPage(fillPage(shell, { origin: cfg.origin, post, source: await text.text() }), ctx, env, verdict, method);
      }
    }
  }

  // Everything else: a static file from the dailybrief/ folder. We ask for the plain, uncompressed
  // file because HTMLRewriter must read the HTML text (to add the trap links). Cloudflare's edge
  // compresses the final response for the visitor anyway.
  const wanted = new Headers(request.headers);
  wanted.delete("accept-encoding");
  const asset = await env.ASSETS.fetch(new Request(request.url, { method: method, headers: wanted }));
  if ((method === "GET" || method === "HEAD") && path.startsWith("/media/")) {
    return secure(await withByteRanges(asset, request.headers.get("range"))); // the background video needs byte ranges (Safari, looping)
  }
  const type = asset.headers.get("content-type") || "";
  if (method === "GET" && type.includes("text/html") && (asset.status === 200 || asset.status === 404)) {
    const res = secure(buildRewriter({ origin: cfg.origin }).transform(asset));
    res.headers.delete("content-length"); // the trap links make the page longer than the original file
    return finishPage(res, ctx, env, verdict, method);
  }
  return secure(asset);
}

/** Put posts into a template (see buildRewriter) and get the page ready to send. */
function fillPage(shell, content) {
  const res = secure(buildRewriter(content).transform(shell));
  res.headers.delete("etag");           // the body changes with the posts, so the template's ETag would lie
  res.headers.delete("last-modified");
  res.headers.delete("content-length"); // the rewritten body has a different length
  res.headers.set("Cache-Control", "no-cache");
  return res;
}

/** Count a human page view (and nothing else about the visitor) when a normal page is served. */
function finishPage(res, ctx, env, verdict, method) {
  if (verdict.kind === "human" && method === "GET" && res.status === 200) {
    record(env, ctx, { kind: "human" });
  }
  return res;
}

// ---- the bot report -----------------------------------------------------------------------

async function botReport(env, method, asJson) {
  if (!env.LEDGER) return reply(503, "The bot report is not available yet.\n");
  try {
    if (!statsCache.data || Date.now() - statsCache.at > 15_000) {
      statsCache = { at: Date.now(), data: await ledgerStub(env).stats() };
    }
    const stats = statsCache.data;
    if (asJson) {
      return reply(200, JSON.stringify({ ...stats, summary: summarize(stats) }, null, 2), {
        type: "application/json; charset=utf-8", method, headers: { "Cache-Control": "public, max-age=30" },
      });
    }
    return reply(200, renderStatsPage(stats), {
      type: "text/html; charset=utf-8", method, headers: { "Cache-Control": "public, max-age=30" },
    });
  } catch (err) {
    console.error("bot report failed:", err && err.message);
    return reply(503, "The bot report is temporarily unavailable.\n");
  }
}

/** The owner's detailed view. Basic auth with the STATS_PASSWORD secret; disabled until it is set. */
async function botAdmin(request, env, key) {
  if (!env.STATS_PASSWORD || !env.LEDGER) return secure(await env.ASSETS.fetch(request)); // looks like any missing page
  if (!authLimiter.hit(key).allowed) return reply(429, "Too many attempts.\n", { headers: { "Retry-After": "60" } });

  const cred = parseBasicAuth(request.headers.get("authorization"));
  // Both comparisons always run, so the time taken does not reveal which part was wrong.
  const [userOk, passOk] = await Promise.all([
    safeEqual(cred ? cred.user : "", "admin"),
    safeEqual(cred ? cred.pass : "", env.STATS_PASSWORD),
  ]);
  if (!cred || !userOk || !passOk) {
    return reply(401, "Authentication required.\n", { headers: { "WWW-Authenticate": 'Basic realm="bot admin", charset="UTF-8"' } });
  }
  return reply(200, renderAdminPage(await ledgerStub(env).admin()), {
    type: "text/html; charset=utf-8",
    method: request.method,
    headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
}
