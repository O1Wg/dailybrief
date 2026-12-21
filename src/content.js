// Everything about the blog's own content: reading the post list, clean URLs, RSS, sitemap,
// the text and share tags of each post, and the hidden trap links added to every page.

import { MAZE_PREFIXES, RESERVED_SLUGS, SITE_NAME } from "./config.js";
import { markdown } from "./markdown.js";
import { escapeHtml, escapeXml } from "./util.js";

export const SLUG_RE = /^[a-z0-9-]{1,80}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Keep only well-formed posts, newest first. A broken entry is skipped, never trusted. */
export function validatePosts(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => p && typeof p.slug === "string" && SLUG_RE.test(p.slug) && !RESERVED_SLUGS.has(p.slug)
      && typeof p.title === "string" && p.title.length > 0 && p.title.length <= 200
      && typeof p.date === "string" && DATE_RE.test(p.date) && !Number.isNaN(Date.parse(p.date)))
    .map((p) => ({
      slug: p.slug,
      title: p.title,
      date: p.date,
      summary: typeof p.summary === "string" ? p.summary.slice(0, 300) : "",
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

let cache = { at: 0, posts: [] };

/** Read posts/index.json through the assets binding, remembered for 30 seconds. */
export async function loadPosts(env, baseUrl) {
  if (Date.now() - cache.at < 30_000) return cache.posts;
  try {
    const res = await env.ASSETS.fetch(new Request(new URL("/posts/index.json", baseUrl)));
    if (!res.ok) throw new Error(`posts/index.json answered ${res.status}`);
    cache = { at: Date.now(), posts: validatePosts(await res.json()) };
  } catch (err) {
    console.error("could not load the post list:", err && err.message);
    cache = { at: Date.now() - 25_000, posts: cache.posts }; // keep the old list, retry in 5 s
  }
  return cache.posts;
}

/** The visible part of a post page: title, date and text. `source` is the post's Markdown file. */
export function renderPost(post, source) {
  const date = escapeHtml(post.date);
  return `<h1 class="article-title" dir="auto">${escapeHtml(post.title)}</h1>`
    + `<div class="article-meta"><time datetime="${date}">${date}</time></div>`
    + `<div class="prose" dir="auto">${markdown(source, post.title)}</div>`;
}

export function renderFeed(posts, origin) {
  const o = escapeXml(origin);
  const items = posts.slice(0, 30).map((p) => `    <item>
      <title>${escapeXml(p.title)}</title>
      <link>${o}/${p.slug}/</link>
      <guid isPermaLink="true">${o}/${p.slug}/</guid>
      <pubDate>${new Date(`${p.date}T00:00:00Z`).toUTCString()}</pubDate>
      <description>${escapeXml(p.summary || p.title)}</description>
    </item>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(SITE_NAME)}</title>
    <link>${o}/</link>
    <description>Thoughts, stories and ideas.</description>
    <language>en</language>
    <atom:link href="${o}/feed.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;
}

export function renderSitemap(posts, origin) {
  const o = escapeXml(origin);
  const latest = posts[0] ? posts[0].date : null;
  const urls = [
    { loc: `${o}/`, lastmod: latest },
    { loc: `${o}/archive/`, lastmod: latest },
    { loc: `${o}/about/`, lastmod: null },
    ...posts.map((p) => ({ loc: `${o}/${p.slug}/`, lastmod: p.date })),
  ];
  const body = urls.map((u) => `  <url><loc>${u.loc}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}
</urlset>
`;
}

/**
 * The bait. Hidden from people (the `hidden` attribute, aria-hidden, tabindex=-1: not drawn,
 * not read aloud, not reachable with the keyboard) but plain as day to any robot that just
 * reads the HTML and follows every link. Also an HTML comment that scanners love to grep.
 */
export function trapMarkup() {
  const links = MAZE_PREFIXES.map((p) => {
    const href = p === "/drafts/" ? "/drafts/archive-2019/" : p;
    return `<a href="${href}" rel="nofollow noindex" tabindex="-1">${p.replaceAll("/", "")}</a>`;
  }).join(" ");
  return `\n<!-- old drafts were moved to /internal/ -->\n<div hidden aria-hidden="true">${links}</div>\n`;
}

/**
 * HTMLRewriter edits a page while it streams through the Worker, without buffering it.
 * It always adds the trap links. For a post it also fills in the title, description and
 * share-card tags, so a link pasted into Discord/WhatsApp/X shows the right preview, and
 * the text itself (`source`, the Markdown file), so there is nothing left to load.
 */
export function buildRewriter({ origin, post = null, source = "" }) {
  const rewriter = new HTMLRewriter();
  if (post) {
    const title = `${post.title} · ${SITE_NAME}`;
    const description = post.summary || post.title;
    const url = `${origin}/${post.slug}/`;
    const setAttr = (name, value) => ({ element(el) { el.setAttribute(name, value); } });
    rewriter
      .on("title", { element(el) { el.setInnerContent(title); } })
      .on('meta[name="description"]', setAttr("content", description))
      .on('link[rel="canonical"]', setAttr("href", url))
      .on('meta[property="og:title"]', setAttr("content", post.title))
      .on('meta[property="og:description"]', setAttr("content", description))
      .on('meta[property="og:url"]', setAttr("content", url))
      .on("#post", { element(el) { el.setInnerContent(renderPost(post, source), { html: true }); } })
      .on("#post-noscript", { element(el) { el.remove(); } }); // the text is there with or without JavaScript
  }
  rewriter.on("body", { element(el) { el.append(trapMarkup(), { html: true }); } });
  return rewriter;
}
