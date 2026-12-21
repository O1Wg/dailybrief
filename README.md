# The-Daily-Brief

My personal blog: plain HTML, CSS, JavaScript and Markdown, with a small guard at the door that keeps bad robots out.

**[Read the blog](https://dailybrief.cc)** · **[See which robots came by](https://dailybrief.cc/bots/)**

[![The home page in the dark theme: a short intro and a list of the latest posts](docs/home-dark.png)](https://dailybrief.cc)

There is no framework and no build step. The guard is a Cloudflare Worker, a small program that sees
every request before the site does. It blocks bad robots, sends scanners to fake pages and an endless
maze, counts every robot, and adds strict security headers.

```
dailybrief/        the public site (only files in here are served)
  index.html  archive/  about/  post/  404.html      pages (post/ is the template for every post)
  style.css  app.js  theme.js  favicon.svg  robots.txt
  posts/           your writing: one .md file per post + index.json
src/               the Worker (the guard). One file, one job:
  worker.js          the front door: runs every request through the steps below
  classify.js        the judge: human, good bot, bad bot, scanner ...
  rules.js           the rule book: lists of bad paths, bad bots, good bots (plain data)
  maze.js            the endless maze          decoys.js   the fake login / .env / .git
  ledger-core.js     counting + ban list       ledger.js   the Durable Object that stores it
  limiter.js         rate limiting             security.js the security headers
  pages.js           the /bots report          content.js  clean URLs, RSS, sitemap
  config.js          every setting and limit   markdown.js turns post text into HTML
test/              unit tests (node --test)      scripts/smoke.mjs   end-to-end test
wrangler.jsonc     Cloudflare config
```

## Run it on your computer

You need Node 22 or newer. There is nothing to install: `npx` downloads wrangler on demand.

```powershell
npx wrangler dev
```

Open http://localhost:8787. (Plain `python -m http.server` no longer works: the Worker is part of the site.)
To try the admin page, copy `.dev.vars.example` to `.dev.vars` and open http://localhost:8787/bots/admin
(user `admin`, password from the file).

Tests:

```powershell
npm test                              # 102 unit tests, a few seconds
node scripts/smoke.mjs http://127.0.0.1:8787   # ~100 end-to-end checks against a running `wrangler dev`
```

## Write a new post

1. Create `dailybrief/posts/my-post.md` and write in Markdown. The file name is the slug:
   lowercase letters, numbers and dashes only. It becomes `https://dailybrief.cc/my-post/`.
2. Add an entry to `dailybrief/posts/index.json`:

   ```json
   {
     "slug": "my-post",
     "title": "My post",
     "date": "2026-11-20",
     "summary": "One line used for link previews and the RSS feed."
   }
   ```

3. Run `npm test`. It checks that the entry is valid, that the file exists, and that the slug
   is not a reserved name (`about`, `archive`, `bots`, `drafts` ... see `RESERVED_SLUGS` in `src/config.js`).
4. Publish: `git add .`, `git commit -m "new post: my post"`, `git push`.

The old links `post.html?p=my-post` still work: they redirect to `/my-post/`.

## Deploy

The repo is a Cloudflare **Worker with static assets** (not Pages). If the Worker is connected to
GitHub in the Cloudflare dashboard (Workers Builds), pushing to the connected branch builds and deploys it.
Otherwise run `npm run deploy` (it asks you to log in to Cloudflare the first time).
The first deploy also creates the ledger database (a SQLite Durable Object, which the free plan includes).

Set the secrets once (Cloudflare dashboard, Worker `the-daily-brief`, Settings, Variables and Secrets, type *Secret*;
or `npx wrangler secret put NAME`):

| Secret | What it does |
|---|---|
| `STATS_PASSWORD` | Turns on `/bots/admin` (user `admin`). Without it the page does not exist. Use a long random password. |
| `HASH_SALT` | Optional. Secret used to turn IP addresses into anonymous ids. If you do not set it, the ledger makes its own. |
| `OWNER_IPS` | Optional. Your own IPs, comma separated. They are never banned or rate-limited, so you can test the traps (they are still counted). |

## What the guard does

```
request -> method gate -> judge -> rate limit -> ban list -> verdict -> your site
                           (classify)                         |
                                  decoy page / maze page / 403 / real page
```

| Visitor | How it is recognised | What happens |
|---|---|---|
| Scanner | asks for `/wp-login.php`, `/.env`, `.php`, `../../etc/passwd`, SQL/XSS payloads ... | gets a **decoy** after a short stall, earns strikes (3 = banned) |
| Robot that ignores robots.txt | follows a hidden link or a `Disallow:` path (`/drafts/` ...) | gets the **maze**, 1 strike per page |
| Banned client | strikes reached 3: 15 minutes, then 2 hours, then 24 hours | every page is the **maze**; `robots.txt` stays readable |
| Known bad bot | User-Agent: AhrefsBot, SemrushBot, Nikto, sqlmap, Scrapy ... | `403` (setting `POLICY_BAD_BOTS`) |
| AI-training crawler | User-Agent: GPTBot, ClaudeBot, CCBot, Bytespider ... | `403` (setting `POLICY_AI_CRAWLERS`) |
| Search engine, link preview, feed reader | Googlebot, Discordbot, facebookexternalhit, UptimeRobot ... | welcome, counted |
| Scripted client | curl, python-requests, headless browsers, browser-looking requests missing the headers real browsers send | let through, counted (setting `POLICY_AUTOMATION`) |
| Flood | more than 100 requests in 10 seconds from one client | `429`, 1 strike |
| Everyone else | | the real site |

Settings are in `wrangler.jsonc` (`vars`): each of the three policies is `"block"`, `"maze"` or `"allow"`.
Lists of bots and bad paths are in `src/rules.js`; limits and ban times are in `src/config.js`.

Good to know:

- **It fails open.** If anything in the guard breaks (even the whole ledger), visitors still get the site.
- **A User-Agent can be faked**, so the name lists only stop lazy robots. The traps, the ban list and the
  rate limit are what catch the others. Nothing here stops a determined attacker with many addresses:
  turn on Cloudflare's own **Bot Fight Mode** (free) as an outer layer.
- **A real post is never trapped**, even if its slug looks like a scanner path (a post called `shadow`).
- **Third-party pages cannot get your visitors banned**: requests a browser marks `cross-site` never earn strikes.
- **HSTS** is sent with `includeSubDomains`. If you ever host a subdomain over plain HTTP, remove that word in `src/security.js`.

## Reading the numbers

- `/bots/` public report (totals, last 14 days). No address, path or User-Agent is shown.
- `/bots.json` the same numbers as JSON.
- `/bots/admin` private: what scanners asked for, top User-Agents, countries, networks, banned clients, latest events.

The counter starts at zero when you deploy. Every number is a *request*, not a person.

## Privacy

- IP addresses are never stored: only a keyed hash (HMAC-SHA-256, cut to 16 characters) that expires after 30 days of silence.
- Human visitors are only counted ("one more page view"); nothing about them is stored.
- No cookies, no analytics scripts, no third-party requests (the Content-Security-Policy forbids them).
- Fake login pages never read the request body, so a password typed into one is never seen.

## Limits (free plan)

Every request now runs the Worker first, and Cloudflare's free plan allows 100,000 Worker requests a day
([limits](https://developers.cloudflare.com/workers/platform/limits/)). One page view is about 6 requests,
so this is plenty for a personal blog, but a flood can use it up. The ledger sheds load (it skips counting
rather than slowing anyone down) and says so on the report. For floods, use Cloudflare's own rate limiting in front.

## Testing the traps safely

Hitting `/wp-login.php` from your own computer three times gets *you* banned for 15 minutes, which is the
trap working. Put your IP in `OWNER_IPS` first, or test from your phone on mobile data.
