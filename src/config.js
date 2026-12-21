// Settings in one place. Read this file first: it shows every knob the defense has.

export const SITE_NAME = "The-Daily-Brief";
export const DEFAULT_ORIGIN = "https://dailybrief.cc";

// URL prefixes that real visitors never use. They are listed as "Disallow" in robots.txt,
// and a hidden link to them is added to every page. Anything that goes in is a robot that
// ignored the rules, so it gets the maze (src/maze.js).
export const MAZE_PREFIXES = ["/drafts/", "/internal/", "/private/", "/backup/"];

// Top-level names a post slug may not use: they are real pages, files or traps.
// (test/content.test.js checks posts/index.json against this list.)
export const RESERVED_SLUGS = new Set([
  "about", "archive", "post", "posts", "bots", "assets", "feed", "sitemap", "robots",
  "favicon", "style", "app", "theme", "404", "drafts", "internal", "private", "backup",
]);

export const LIMITS = {
  // Per client, per 10 seconds. One page view is about 6 requests, so humans stay far below.
  requestsPerWindow: 100,
  mazeRequestsPerWindow: 30,
  windowMs: 10_000,
  // Wrong admin passwords per client per minute.
  authFailuresPerMinute: 8,
  // Strikes: a decoy hit on a certain-bot path is worth 3, a maze page 1.
  banThreshold: 3,
  // First ban 15 minutes, then 2 hours, then 24 hours. Short on purpose: shared networks
  // (a university, a mobile carrier) mean one bot can sit behind the same address as a human.
  banMinutes: [15, 120, 1440],
  // How long a worker instance trusts its copy of the ban list.
  snapshotTtlMs: 30_000,
  // Load shedding: at most this many ledger events per second per worker instance, after a burst.
  // 0.15 a second is about 13,000 a day. One event writes up to 7 database rows, so even a flood that
  // lasts all day stays inside the 100,000 rows a day of Cloudflare's free plan. Events that find no
  // room still reach the totals (see `record` in worker.js).
  ledgerBurst: 60,
  ledgerPerSecond: 0.15,
};

const ACTIONS = ["block", "maze", "allow"];

function action(value, fallback) {
  return ACTIONS.includes(value) ? value : fallback;
}

/** Read the policy from environment variables, with safe defaults when they are missing. */
export function getConfig(env = {}) {
  let origin = DEFAULT_ORIGIN;
  try {
    const u = new URL(env.SITE_ORIGIN || DEFAULT_ORIGIN);
    if (u.protocol === "https:" || u.hostname === "localhost") origin = u.origin;
  } catch { /* keep the default */ }

  return {
    origin,
    // What to do with each class of robot:
    //   block = 403, maze = send it into the maze, allow = let it through (still counted)
    badBots: action(env.POLICY_BAD_BOTS, "block"),         // SEO scrapers, vulnerability scanners
    aiCrawlers: action(env.POLICY_AI_CRAWLERS, "block"),   // AI-training crawlers
    automation: action(env.POLICY_AUTOMATION, "allow"),    // curl, python-requests, headless browsers
    // Your own addresses (comma separated) are never rate-limited, banned or trapped.
    ownerIps: String(env.OWNER_IPS || "").split(",").map((s) => s.trim()).filter(Boolean),
  };
}
