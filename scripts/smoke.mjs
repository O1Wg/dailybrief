// End-to-end check of the running site, the way a visitor (or a bot) would see it.
//
//   1. start the site:   npx wrangler dev --var STATS_PASSWORD:local-test-password-123
//   2. in another shell: node scripts/smoke.mjs http://127.0.0.1:8787
//
// It pretends to be many different visitors by setting the CF-Connecting-IP header. That only
// works locally: on the real internet Cloudflare overwrites that header, so nobody can fake it.
// Needs Node 22. The counter checks at the end use ">=", so it also passes on a server that
// has already seen traffic.

import { DECOY_CSP, SITE_CSP } from "../src/security.js";
import { MAZE_PREFIXES } from "../src/config.js";

const BASE = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const PASSWORD = process.env.STATS_PASSWORD || "local-test-password-123";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const BROWSER = {
  "user-agent": CHROME,
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "sec-fetch-mode": "navigate",
  "sec-fetch-dest": "document",
  "sec-fetch-site": "none",
};
// A scanner that copied a browser's name, but not the "sec-fetch" labels that real browsers add.
const SCANNER = { "user-agent": CHROME, accept: "*/*" };
// A robot that runs a real browser and follows the links it finds on the site.
const CRAWLER = { ...BROWSER, "sec-fetch-site": "same-origin" };

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${name}${!ok && detail ? `\n         -> ${detail}` : ""}`);
}
const section = (title) => console.log(`\n== ${title}`);

// Every visitor gets its own IPv6 /64 from the documentation range (2001:db8::/32), never a real
// person. The random run id means bans left over from an earlier run cannot affect this one.
const RUN = Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0");
let nextClient = 1;
const newIp = () => `2001:db8:${RUN}:${(nextClient++).toString(16)}::1`;

async function get(path, { ip = newIp(), headers = BROWSER, method = "GET", redirect = "manual", body } = {}) {
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, redirect, body, headers: { ...headers, "cf-connecting-ip": ip } });
  const text = method === "HEAD" ? "" : await res.text();
  return { res, text, ms: performance.now() - t0, ip, status: res.status, h: (n) => res.headers.get(n) };
}

const stats = async () => (await (await fetch(`${BASE}/bots.json`, { headers: { "cf-connecting-ip": newIp(), ...BROWSER } })).json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------------------------------
section("1. normal visitors get the real site, fast, with every security header");
{
  const r = await get("/");
  check("home page is 200 HTML", r.status === 200 && /text\/html/.test(r.h("content-type")));
  check("it is the real page (post list container, terminal theme)", r.text.includes('id="post-list"') && r.text.includes("cat intro.txt"));
  check("the post list is already in the page", /<ul id="post-list" class="post-list"><li class="post-row"><time /.test(r.text) && !r.text.includes("loading…") && !r.text.includes("JavaScript is off"));
  const again = await get("/", { headers: { ...BROWSER, "if-none-match": r.h("etag") || '"any"' } });
  check("a repeat visit gets the page again, never an old list (no ETag, no 304)", !r.h("etag") && again.status === 200 && /no-cache/.test(r.h("cache-control") || ""), `${again.status} ${r.h("etag")}`);
  check("humans are not slowed down (no tarpit)", r.ms < 500, `${r.ms.toFixed(0)} ms`);
  check("Content-Security-Policy is exactly the strict policy", r.h("content-security-policy") === SITE_CSP, r.h("content-security-policy"));
  for (const [name, expect] of [
    ["x-content-type-options", "nosniff"], ["x-frame-options", "DENY"], ["referrer-policy", "strict-origin-when-cross-origin"],
    ["cross-origin-opener-policy", "same-origin"], ["cross-origin-resource-policy", "same-origin"],
  ]) check(`header ${name}: ${expect}`, r.h(name) === expect, String(r.h(name)));
  check("HSTS header", /max-age=\d{7,}/.test(r.h("strict-transport-security") || ""));
  check("Permissions-Policy header", /camera=\(\)/.test(r.h("permissions-policy") || ""));
  check("hidden trap links were added to the page", /<div hidden aria-hidden="true">/.test(r.text) && r.text.includes('href="/drafts/archive-2019/"'));
  check("the page is still well formed (</body></html> intact)", /<\/body>\s*<\/html>\s*$/.test(r.text));
  check("no inline script in the served page", !/<script(?![^>]*\ssrc=)[^>]*>/i.test(r.text));
  check("no stale Content-Length on a page the Worker rewrote", r.h("content-length") === null, String(r.h("content-length")));

  const css = await get("/style.css");
  check("static file /style.css: 200, text/css, security headers", css.status === 200 && /text\/css/.test(css.h("content-type")) && css.h("x-content-type-options") === "nosniff");
  const robots = await get("/robots.txt");
  check("/robots.txt disallows every maze entrance", MAZE_PREFIXES.every((p) => robots.text.includes(`Disallow: ${p}`)));
  const head = await get("/", { method: "HEAD" });
  check("HEAD works and sends no body", head.status === 200 && head.text === "");
}

// ------------------------------------------------------------------------------------------
section("2. clean URLs, share tags, redirects, 404, feeds");
{
  const post = await get("/dalil/");
  check("/dalil/ serves the post template", post.status === 200 && post.text.includes('id="post"'));
  check("title filled in for link previews", post.text.includes("<title>What&#39;s new? · The-Daily-Brief</title>") || post.text.includes("<title>What's new? · The-Daily-Brief</title>"), (post.text.match(/<title>.*<\/title>/) || [])[0]);
  check("canonical URL uses the configured origin", post.text.includes('href="https://dailybrief.cc/dalil/"'));
  check("og:title and og:description filled in", /property="og:title" content="What(&#39;|')s new\?"/.test(post.text) && post.text.includes("An update on Dalil"));
  check("the text shows without JavaScript, so the 'JavaScript is off' note is gone", !post.text.includes("JavaScript is off"));
  const list = JSON.parse((await get("/posts/index.json")).text);
  const everyPost = await Promise.all(list.map((p) => get(`/${p.slug}/`)));
  const empty = everyPost.filter((p) => p.status !== 200 || p.text.includes("loading…") || !/<div class="prose" dir="auto"><\w/.test(p.text));
  check("every post arrives with its text already in the page", everyPost.length > 0 && empty.length === 0, `${empty.length} of ${everyPost.length} without text`);
  check("post page: no ETag (the body differs per post), no-cache", !post.h("etag") && /no-cache/.test(post.h("cache-control") || ""));
  check("post page has the trap links too", post.text.includes('<div hidden aria-hidden="true">'));
  const discord = await get("/dalil/", { headers: { ...BROWSER, "user-agent": "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)" } });
  check("a Discord link preview bot gets the page", discord.status === 200 && discord.text.includes("An update on Dalil"));

  const old = await get("/post.html?p=dalil");
  check("old link /post.html?p=dalil -> 301 /dalil/", old.status === 301 && old.h("location") === "/dalil/", `${old.status} ${old.h("location")}`);
  const oldBad = await get("/post?p=NOT_A_SLUG");
  check("old link with a bad slug -> 301 /", oldBad.status === 301 && oldBad.h("location") === "/", `${oldBad.status} ${oldBad.h("location")}`);
  const traversal = await get("/post?p=../../etc/passwd");
  check("...but a path-traversal payload in that link is treated as an attack, not redirected", traversal.status !== 301, String(traversal.status));

  const nope = await get("/this-post-does-not-exist/");
  check("unknown page: real 404 with the site's 404 page", nope.status === 404 && nope.text.includes("Page not found"));
  check("404 still has security headers", nope.h("content-security-policy") === SITE_CSP);

  const feed = await get("/feed.xml");
  check("/feed.xml is RSS", feed.status === 200 && /rss\+xml/.test(feed.h("content-type")) && feed.text.includes("<item>") && feed.text.includes("https://dailybrief.cc/dalil/"));
  const map = await get("/sitemap.xml");
  check("/sitemap.xml lists posts, not traps", map.status === 200 && map.text.includes("/dalil/") && !map.text.includes("/drafts/"));
  const about = await get("/about/");
  check("/about/ is served", about.status === 200 && about.text.includes("About this site"));
  const archive = await get("/archive/");
  check("/archive/ is served", archive.status === 200 && archive.text.includes('id="archive"'));
  check("/archive/ arrives with every post in it, and no ETag", list.every((p) => archive.text.includes(`<a href="/${p.slug}/"`)) && !archive.text.includes("loading…") && !archive.h("etag"));
}

// ------------------------------------------------------------------------------------------
section("3. decoys (honeypot): scanners get convincing fakes after a short stall");
const decoyIps = {};
{
  const [login, env, git, zip, php, attack, post] = await Promise.all([
    get("/wp-login.php", { ip: (decoyIps.login = newIp()), headers: SCANNER }),
    get("/.env", { ip: (decoyIps.env = newIp()), headers: SCANNER }),
    get("/.git/config", { ip: newIp(), headers: SCANNER }),
    get("/backup.zip", { ip: newIp(), headers: SCANNER }),
    get("/some/dir/index.php", { ip: newIp(), headers: SCANNER }),
    get("/?q=%3Cscript%3Ealert(1)%3C/script%3E", { ip: newIp(), headers: SCANNER }),
    get("/wp-login.php", { ip: newIp(), headers: SCANNER, method: "POST", body: "log=admin&pwd=hunter2" }),
  ]);
  check("/wp-login.php: a fake login form", login.status === 200 && login.text.includes('name="pwd"'));
  check("login decoy uses the decoy CSP (form posts to itself only)", login.h("content-security-policy") === DECOY_CSP);
  check("the decoy is stalled on purpose (tarpit)", login.ms >= 400, `${login.ms.toFixed(0)} ms`);
  check("decoy is told not to be indexed", /noindex/.test(login.h("x-robots-tag") || ""));
  check("/.env: fake secrets, text/plain", env.status === 200 && /text\/plain/.test(env.h("content-type")) && /APP_KEY=base64:/.test(env.text));
  check("/.git/config: a fake repository config", git.status === 200 && git.text.includes('[remote "origin"]'));
  check("/backup.zip: an nginx-style 404", zip.status === 404 && zip.text.includes("nginx"));
  check("/some/dir/index.php: handled as a scanner (answered with the fake login)", php.status === 200 && php.text.includes('name="pwd"'), `${php.status}`);
  check("an XSS payload in the query: caught, not reflected", attack.status === 404 && !attack.text.includes("alert(1)"));
  check("POST to the fake login: 'incorrect' (the password is never read or stored)", post.status === 200 && post.text.includes("incorrect") && !post.text.includes("hunter2"));
}

// ------------------------------------------------------------------------------------------
section("4. a scanner is banned and then sees only the maze");
{
  const ip = newIp();
  await get("/wp-login.php", { ip, headers: SCANNER });     // 3 strikes: banned
  await sleep(300);
  const home = await get("/", { ip });
  check("banned client asking for / gets a maze page, not the site", home.status === 200 && !home.text.includes('id="post-list"') && /noindex, nofollow, noarchive/.test(home.text), (home.text.match(/<title>.*<\/title>/) || [])[0]);
  const about = await get("/about/", { ip });
  check("...and the same for /about/", !about.text.includes("About this site") && about.text.includes('class="post-list"'));
  const robots = await get("/robots.txt", { ip });
  check("...but robots.txt stays readable (polite robots can still learn the rules)", robots.text.includes("Disallow: /drafts/"));
  const other = await get("/", {});
  check("a different visitor is unaffected", other.text.includes('id="post-list"'));
  const links = [...home.text.matchAll(/<li class="post-row"><a href="([^"]+)"/g)].map((m) => m[1]);
  check("the maze page has 6-10 links, all inside the maze", links.length >= 6 && links.length <= 10 && links.every((l) => MAZE_PREFIXES.some((p) => l.startsWith(p))), links.join(" "));
  check("the maze page never links back to the real site", !/href="\/(about|archive|dalil|hello-world)?\/?"/.test(home.text.replace(/href="\/style\.css"/, "")));
}

// ------------------------------------------------------------------------------------------
section("4b. a link cannot get your visitors banned");
{
  // A page on evil.example could contain <img src="https://dailybrief.cc/wp-login.php">.
  // The visitor's browser then makes the request, and labels it "cross-site".
  const ip = newIp();
  const embedded = { ...BROWSER, "sec-fetch-site": "cross-site", "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" };
  const answers = [];
  for (let i = 0; i < 3; i++) answers.push(await get("/wp-login.php", { ip, headers: embedded }));
  await sleep(300);
  const home = await get("/", { ip });
  check("cross-site requests to a trap are still answered with the decoy", answers.every((a) => a.status === 200 && a.text.includes('name="pwd"')));
  check("...but cost no strikes: the visitor still gets the real site", home.text.includes('id="post-list"'));
  const maze = [];
  for (let i = 0; i < 3; i++) maze.push(await get("/drafts/", { ip, headers: embedded }));
  await sleep(300);
  check("...and the same for maze entrances embedded by another site", (await get("/", { ip })).text.includes('id="post-list"'));
  // Somebody posts a trap link in a chat, and three people on the same network open it.
  const network = newIp();
  const opened = [];
  for (let i = 0; i < 3; i++) opened.push(await get("/wp-login.php", { ip: network }));
  await get("/drafts/", { ip: network });
  await sleep(300);
  check("a trap link opened from a chat still shows the decoy", opened.every((a) => a.status === 200 && a.text.includes('name="pwd"')));
  check("...but nobody on that network is banned", (await get("/", { ip: network })).text.includes('id="post-list"'));
  const messy = await get("/?utm_source=news&amp;id=3");
  check("a link that a newsletter broke (&amp;id=3) still opens the page", messy.status === 200 && messy.text.includes('id="post-list"'), String(messy.status));
  // Control: the same three requests WITHOUT a browser's label (a real scanner) do ban.
  const scanner = newIp();
  for (let i = 0; i < 3; i++) await get("/wp-login.php", { ip: scanner, headers: SCANNER });
  await sleep(300);
  check("control: the same hits from a client that is not a browser DO ban it", !(await get("/", { ip: scanner })).text.includes('id="post-list"'));
}

// ------------------------------------------------------------------------------------------
section("5. the maze: endless, slow, and it ends in a ban");
{
  const ip = newIp();
  const first = await get("/drafts/", { ip, headers: CRAWLER });
  check("/drafts/ is a maze page", first.status === 200 && first.text.includes('class="post-list"') && first.text.includes("noindex"));
  const links = [...first.text.matchAll(/<li class="post-row"><a href="([^"]+)"/g)].map((m) => m[1]);
  const second = await get(links[0], { ip, headers: CRAWLER });
  const links2 = [...second.text.matchAll(/<li class="post-row"><a href="([^"]+)"/g)].map((m) => m[1]);
  check("following a link gives another page of links (it goes on forever)", second.status === 200 && links2.length >= 6 && links2[0] !== links[0]);
  const again = await get(links[0], { ip: newIp() });
  check("the same URL always gives the same page (looks like a real static site)", again.text === second.text);
  check("deeper pages are slower (tarpit grows with depth)", second.ms >= first.ms - 200 && second.ms >= 450, `${first.ms.toFixed(0)} ms -> ${second.ms.toFixed(0)} ms`);
  await get(links2[0], { ip, headers: CRAWLER });            // third maze page: 3 strikes total
  await sleep(300);
  const home = await get("/", { ip });
  check("three maze pages = banned: now even / is the maze", !home.text.includes('id="post-list"'));
  const upper = await get("/DRAFTS/Whatever", { ip: newIp() });
  check("any capitalisation / junk path under a prefix is still the maze", upper.status === 200 && upper.text.includes('class="post-list"'));
}

// ------------------------------------------------------------------------------------------
section("6. known bad bots and AI crawlers are refused; good bots are welcome");
{
  const ua = (s) => ({ ...BROWSER, "user-agent": s });
  const r = await Promise.all([
    get("/", { headers: ua("Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)") }),
    get("/", { headers: ua("Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)") }),
    get("/", { headers: ua("Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)") }),
    get("/", { headers: ua("Mozilla/5.00 (Nikto/2.1.6)") }),
    get("/", { headers: ua("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)") }),
    get("/", { headers: ua("curl/8.4.0") }),
    get("/", { headers: ua("python-requests/2.31.0") }),
  ]);
  check("AhrefsBot -> 403", r[0].status === 403 && r[0].text.includes("403"));
  check("GPTBot -> 403", r[1].status === 403);
  check("ClaudeBot -> 403", r[2].status === 403);
  check("Nikto scanner -> 403", r[3].status === 403);
  check("blocked answers still carry security headers", r[0].h("x-content-type-options") === "nosniff");
  check("Googlebot -> the real site", r[4].status === 200 && r[4].text.includes('id="post-list"'));
  check("curl -> let through (counted as a scripted client)", r[5].status === 200);
  check("python-requests -> let through (counted)", r[6].status === 200);
}

// ------------------------------------------------------------------------------------------
section("7. the site is read-only");
{
  const post = await get("/", { method: "POST", body: "x=1" });
  check("POST / -> 405 with an Allow header", post.status === 405 && /GET/.test(post.h("allow") || ""));
  const put = await get("/about/", { method: "PUT", body: "x" });
  const del = await get("/dalil/", { method: "DELETE" });
  check("PUT and DELETE -> 405", put.status === 405 && del.status === 405);
  const opt = await get("/", { method: "OPTIONS" });
  check("OPTIONS -> 204", opt.status === 204);
}

// ------------------------------------------------------------------------------------------
section("8. rate limiting");
{
  const ip = newIp();
  const results = await Promise.all(Array.from({ length: 140 }, () => get("/style.css", { ip })));
  const limited = results.filter((r) => r.status === 429);
  check("a flood from one client is cut off with 429 (limit is 100 per 10 s)", limited.length >= 20 && limited.length <= 40, `${limited.length} of 140 refused`);
  check("429 tells the client when to retry", limited[0] && /^\d+$/.test(limited[0].h("retry-after") || ""));
  const other = await get("/style.css");
  check("other visitors are not affected", other.status === 200);
  // Twice as many trap visits at once as the ledger writes one by one. Section 10 checks that none is lost.
  const labelled = { ...BROWSER, "sec-fetch-site": "cross-site" };
  const [a, b] = [newIp(), newIp()];
  const burst = await Promise.all(Array.from({ length: 120 }, (_, i) => get("/wp-login.php", { ip: i % 2 ? a : b, headers: labelled })));
  check("120 trap visits at once all get the decoy", burst.every((r) => r.status === 200 && r.text.includes('name="pwd"')));
}

// ------------------------------------------------------------------------------------------
section("9. the admin page is locked");
{
  const noAuth = await get("/bots/admin");
  check("no password -> 401 with a Basic challenge", noAuth.status === 401 && /Basic/.test(noAuth.h("www-authenticate") || ""));
  const basic = (pw, user = "admin") => ({ ...BROWSER, authorization: "Basic " + Buffer.from(`${user}:${pw}`).toString("base64") });
  const wrong = await get("/bots/admin", { headers: basic("wrong-password") });
  check("wrong password -> 401", wrong.status === 401);
  const wrongUser = await get("/bots/admin", { headers: basic(PASSWORD, "root") });
  check("right password, wrong user name -> 401", wrongUser.status === 401, `status ${wrongUser.status}: ${wrongUser.text.slice(0, 80)}`);
  const evilUa = `"><script>alert('xss')</script>`;
  await get("/wp-login.php", { ip: newIp(), headers: { ...SCANNER, "user-agent": evilUa } });
  const ok = await get("/bots/admin", { headers: basic(PASSWORD) });
  check("right password -> the admin report", ok.status === 200 && ok.text.includes("admin: latest events"));
  check("admin page is private (no-store, noindex)", /no-store/.test(ok.h("cache-control") || "") && /noindex/.test(ok.h("x-robots-tag") || ""));
  check("a hostile User-Agent is shown as harmless text", !ok.text.includes("<script>alert('xss')") && ok.text.includes("&lt;script&gt;alert(&#39;xss&#39;)"));
  check("no raw IP address anywhere on the admin page", !/2001:db8|2001:0db8/i.test(ok.text));
  const bruteIp = newIp();
  const attempts = [];
  for (let i = 0; i < 12; i++) attempts.push((await get("/bots/admin", { ip: bruteIp, headers: basic("guess-" + i) })).status);
  check("password guessing is throttled (429 after 8 tries)", attempts.includes(429) && attempts.slice(0, 8).every((s) => s === 401), attempts.join(","));
}

// ------------------------------------------------------------------------------------------
section("10. the public bot report agrees with what just happened");
{
  console.log("   (waiting up to 30 s for the 15-second report cache to refresh)");
  let s;
  for (let i = 0; i < 30; i++) {
    await get("/"); // a visit, because counts that had to wait travel with the next event
    s = await stats();
    if (s.totals.ratelimited >= 1 && s.totals.blocked_bad >= 2 && s.totals.honeypot >= 130) break;
    await sleep(1000);
  }
  const t = s.totals;
  console.log("   totals:", JSON.stringify(t));
  console.log("   unique:", JSON.stringify(s.unique), " summary:", JSON.stringify(s.summary));
  check("decoy hits counted (>= 10 scanner requests were made)", t.honeypot >= 10, String(t.honeypot));
  check("maze pages counted", t.maze >= 3, String(t.maze));
  check("banned clients were sent into the maze (trapped)", t.trapped >= 4, String(t.trapped));
  check("blocked bad bots counted (AhrefsBot, Nikto)", t.blocked_bad >= 2, String(t.blocked_bad));
  check("blocked AI crawlers counted (GPTBot, ClaudeBot)", t.blocked_ai >= 2, String(t.blocked_ai));
  check("good bots counted (Googlebot, Discordbot)", t.good_bot >= 2, String(t.good_bot));
  check("scripted clients counted (curl, python-requests)", t.automation >= 2, String(t.automation));
  check("rate limiting counted", t.ratelimited >= 1, String(t.ratelimited));
  check("human page views counted", t.human >= 5, String(t.human));
  check("unique bad bots counted", s.unique.badBots >= 8, String(s.unique.badBots));
  check("some clients are banned right now", s.unique.bannedNow >= 3, String(s.unique.bannedNow));
  check("a burst bigger than the ledger budget is still counted in full", t.honeypot >= 130, String(t.honeypot));
  check("the summary adds up", s.summary.badRequests === t.honeypot + t.maze + t.trapped + t.blocked_bad + t.blocked_ai + t.ratelimited);

  const page = await (await fetch(`${BASE}/bots/`, { headers: { ...BROWSER, "cf-connecting-ip": newIp() } })).text();
  check("the public page is HTML with the chart", page.includes("bot report") && page.includes('<svg class="chart"'));
  check("the public page shows no paths, user-agents or addresses", !/wp-login|ahrefs|gptbot|2001:db8/i.test(page));
}

console.log(`\n${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ""}`);
process.exit(failures ? 1 : 0);
