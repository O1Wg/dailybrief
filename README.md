# The-Daily-Brief

My personal blog: plain HTML, CSS, JavaScript and Markdown, with a small guard at the door that keeps bad robots out.

**[Read the blog](https://dailybrief.cc)** · **[See which robots came by](https://dailybrief.cc/bots/)**

[![The home page in the dark theme: a short intro and a list of the latest posts](docs/home-dark.png)](https://dailybrief.cc)

There is no framework and no build step. The guard is a Cloudflare Worker, a small program that sees
every request before the site does. It blocks bad robots, sends scanners to fake pages and an endless
maze, counts every robot, and adds strict security headers.

## Run it on your computer

You need Node 22 or newer. There is nothing to install: `npx` downloads wrangler (Cloudflare's tool) when needed.

```powershell
npx wrangler dev
```

Open http://localhost:8787. A plain file server such as `python -m http.server` is not enough: the Worker is part of the site.

To try the admin page, copy `.dev.vars.example` to `.dev.vars` and open http://localhost:8787/bots/admin.
The user is `admin` and the password is in that file.

### Tests

The unit tests take a few seconds:

```powershell
npm test
```

The end-to-end test acts like many different visitors on a running site. Start the site with a test password:

```powershell
npx wrangler dev --var STATS_PASSWORD:local-test-password-123
```

Then, in a second terminal:

```powershell
node scripts/smoke.mjs http://127.0.0.1:8787
```

## Write a new post

1. Start it with one command:

   ```powershell
   npm run new -- "My post title"
   ```

   This makes `dailybrief/posts/my-post-title.md` and adds an entry with today's date to
   `dailybrief/posts/index.json`. The file name is also the web address: `https://dailybrief.cc/my-post-title/`.
   A title with no a-z letters, such as an Arabic one, needs an address after it:
   `npm run new -- "عنوان المقال" my-post`.
2. Write the post in the `.md` file, in Markdown. Then fill in `summary` in `index.json`: one line,
   used for link previews and the RSS feed.
3. Run `npm test`. It checks that the entry is valid, that the file exists, and that the address
   is not a reserved name (`about`, `archive`, `bots`, `drafts` ... see `RESERVED_SLUGS` in `src/config.js`).
4. Publish: `git add .`, `git commit -m "new post: my post"`, `git push`. There is no draft mode:
   the post is public as soon as the site is deployed.

The old links `post.html?p=my-post` still work: they redirect to `/my-post/`.

## Deploy

The site is a Cloudflare **Worker with static assets** (not Pages). There are two ways to deploy:

- **From GitHub:** if the Worker is connected to the repo in the Cloudflare dashboard (Workers Builds),
  pushing to the connected branch builds and deploys it.
- **From your computer:** run `npm run deploy`. The first time, it asks you to log in to Cloudflare.

The first deploy also creates the ledger, the small database that keeps the counts and the ban list.
It is a SQLite Durable Object, which the free plan includes.

Set the secrets once. In the Cloudflare dashboard, open the Worker `the-daily-brief`, then Settings,
Variables and Secrets, type *Secret*. Or run `npx wrangler secret put NAME`.

| Secret | What it does |
|---|---|
| `STATS_PASSWORD` | Turns on `/bots/admin` (user `admin`). Without it the page does not exist. Use a long random password. |
| `HASH_SALT` | Optional. Used to turn IP addresses into anonymous ids. If you do not set it, the ledger makes its own. |
| `OWNER_IPS` | Optional. Your own IPs, comma separated. They are never banned or rate-limited, so you can test the traps. They are still counted. |

## What the guard does

```
request -> method gate -> judge -> rate limit -> ban list -> verdict -> your site
                           (classify)                         |
                                  decoy page / maze page / 403 / real page
```

Bad behaviour earns strikes. Three strikes is a ban: 15 minutes, then 2 hours, then 24 hours.
Strikes are forgotten after a quiet day.

| Visitor | How it is recognised | What happens |
|---|---|---|
| Scanner | asks for `/wp-login.php`, `/.env`, `.php`, `../../etc/passwd`, SQL/XSS payloads ... | gets a **decoy** (a fake page or a "not found") after a short stall, and 1 to 3 strikes. Most of these paths cost 3, so one request is a ban |
| Robot that ignores robots.txt | follows a hidden link or a `Disallow:` path (`/drafts/` ...) | gets the **maze**, 1 strike per page |
| Banned client | has reached 3 strikes | every page is the **maze**; `robots.txt` stays readable |
| Known bad bot | User-Agent: AhrefsBot, SemrushBot, Nikto, sqlmap, Scrapy ... | `403` (setting `POLICY_BAD_BOTS`) |
| AI-training crawler | User-Agent: GPTBot, ClaudeBot, CCBot, Bytespider ... | `403` (setting `POLICY_AI_CRAWLERS`) |
| Search engine, link preview, feed reader, uptime monitor | User-Agent: Googlebot, Discordbot, facebookexternalhit, UptimeRobot ... | welcome, counted |
| Scripted client | curl, python-requests, headless browsers, or a "browser" missing the headers real ones send | let through, counted (setting `POLICY_AUTOMATION`) |
| Flood | more than 100 requests in 10 seconds from one client (30 in the maze) | `429` ("too many requests"), no strikes |
| Everyone else | | the real site |

To change the rules:

- **Policies:** `vars` in `wrangler.jsonc`. Each of the three is `"block"`, `"maze"` or `"allow"`.
- **Lists of bots and bad paths:** `src/rules.js`.
- **Limits and ban times:** `src/config.js`.

Good to know:

- **If the guard breaks, the site stays up.** Visitors still get the site, even if the whole ledger fails.
- **A User-Agent can be faked**, so the name lists only stop lazy robots. The traps, the ban list and the
  rate limit catch others. Nothing here stops a determined attacker with many addresses: turn on
  Cloudflare's free **Bot Fight Mode** as an outer layer.
- **A real post is never trapped**, even if its address looks like a scanner path (a post called `shadow`).
- **A link cannot get your visitors banned.** Browsers say when an address was opened from another website, from
  an app, or by typing it. Such a visit still gets the fake page, but no strikes. A robot can fake that label:
  then it is not banned, but it still gets the fakes, the maze and the rate limit.
- **HTTPS is forced on every subdomain** (HSTS with `includeSubDomains`). If you ever host a subdomain over
  plain HTTP, remove that word in `src/security.js`.

### Testing the traps safely

Opening `/wp-login.php` in your browser only shows you the fake login. Sending that form, following three
links inside the maze, or asking for it with a script gets *you* banned for 15 minutes. That is the trap working.
Put your IP in `OWNER_IPS` first, or test from your phone on mobile data.

## Reading the numbers

- `/bots/`: the public report, with totals and the last 14 days. It shows no address, path or visitor's User-Agent.
- `/bots.json`: the same numbers as JSON.
- `/bots/admin`: private. What scanners asked for, top User-Agents, countries, networks, banned clients, latest events.

The counter starts at zero on the first deploy. Every number is a *request*, not a person.

## Privacy

- **People** are only counted ("one more page view"). Nothing else about them is stored.
- **Robots** leave a record: an anonymous id, country and network, and for some requests the path and User-Agent.
- **IP addresses are never stored.** The id is a keyed hash (HMAC-SHA-256, cut to 16 characters). A robot's
  record is deleted after 30 days of silence. The event log keeps about the latest 500 entries, whatever their age.
- **No cookies, no analytics scripts, no third-party requests.** The Content-Security-Policy only lets pages load files from this site.
- **Fake login pages never read what is sent**, so a password typed into one is never seen.

## Limits (free plan)

Every request runs the Worker first, and Cloudflare's free plan allows 100,000 Worker requests a day
([limits](https://developers.cloudflare.com/workers/platform/limits/)). One page view is about 6 requests,
so this is plenty for a personal blog, but a flood can use it up.

Under heavy load the ledger adds requests up and writes them in one go, so it slows nobody down and stays
inside the free plan. The totals stay right, but details about single robots can be missing.
For floods, put Cloudflare's own rate limiting in front.

## Where everything is

```
dailybrief/        the public site (only files in here are served)
  index.html  archive/  about/  post/  404.html      pages (post/ is the template for every post)
  style.css  app.js  theme.js  peek.js  favicon.svg  robots.txt
  media/           the background video (peek.js plays it), share.png (the picture on shared links)
  posts/           your writing: one .md file per post + index.json
src/               the Worker (the guard). One file, one job:
  worker.js          the front door: runs every request through the steps above
  classify.js        the judge: human, good bot, bad bot, scanner ...
  rules.js           the rule book: lists of bad paths, bad bots, good bots (plain data)
  maze.js            the endless maze          decoys.js   the fake login / .env / .git
  ledger-core.js     counting + ban list       ledger.js   the Durable Object that stores it
  limiter.js         rate limiting             security.js the security headers
  pages.js           the /bots report          content.js  clean URLs, RSS, sitemap
  config.js          every setting and limit   markdown.js turns post text into HTML
  range.js           sends the video in pieces util.js     small shared helpers
test/              unit tests (node --test)
scripts/           smoke.mjs     the end-to-end test
                   new-post.mjs  starts a new post
                   share.html    the drawing behind media/share.png
.github/           runs the tests on GitHub for every pull request and every change to main
wrangler.jsonc     Cloudflare config
```
