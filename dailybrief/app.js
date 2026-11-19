// The-Daily-Brief: browser script. No framework, no build step.
// The Worker in src/worker.js guards the door; this file only draws pages.
"use strict";

const SLUG_RE = /^[a-z0-9-]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------- 1. escaping ----------
// Everything that comes from a file is escaped before it goes into innerHTML.
// Quotes MUST be escaped too: the old version skipped them, so a Markdown link like
// [x](https://a.com/"onmouseover="...) could break out of the href="..." attribute.
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------- 2. theme toggle (theme.js already applied the saved theme) ----------
function setupThemeToggle() {
  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  const root = document.documentElement;
  const label = () => { btn.textContent = "theme: " + root.dataset.theme; };
  label();
  btn.addEventListener("click", () => {
    const next = root.dataset.theme === "light" ? "dark" : "light";
    root.dataset.theme = next;
    try { localStorage.setItem("theme", next); } catch (e) { /* ignore */ }
    label();
  });
}

// ---------- 3. tiny Markdown renderer ----------
function inline(s) {
  // Split on `code` first, so **bold** or *italic* inside a code span stays literal.
  return s
    .split(/(`[^`]+`)/)
    .map((part) => {
      if (/^`[^`]+`$/.test(part)) return "<code>" + esc(part.slice(1, -1)) + "</code>";
      let t = esc(part);
      t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      t = t.replace(/\*([^*]+)\*/g, "<em>$1</em>");
      // Only http(s) links are turned into anchors (no javascript: URLs).
      t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" rel="noopener noreferrer">$1</a>');
      return t;
    })
    .join("");
}

function markdown(src, skipTitle) {
  const lines = src.replace(/\r/g, "").split("\n");
  const out = [];
  let i = 0;
  const startsBlock = /^(#{1,3}\s|```|>|[-*]\s|\d+\.\s)/;

  while (i < lines.length) {
    const l = lines[i];
    let m;

    if (/^```/.test(l)) {
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) { code.push(lines[i]); i++; }
      i++;
      out.push("<pre><code>" + esc(code.join("\n")) + "</code></pre>");
      continue;
    }
    if ((m = l.match(/^(#{1,3})\s+(.*)/))) {
      // A leading "# Title" that repeats the post title is dropped (the page already shows it).
      if (m[1].length === 1 && skipTitle && m[2].trim() === skipTitle.trim() && out.length === 0) { i++; continue; }
      const level = m[1].length + 1; // the post title is the h1, so "#" becomes h2
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^>\s?/.test(l)) {
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) { q.push(lines[i].replace(/^>\s?/, "")); i++; }
      out.push("<blockquote>" + inline(q.join(" ")) + "</blockquote>");
      continue;
    }
    if (/^[-*]\s+/.test(l)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push("<li>" + inline(lines[i].replace(/^[-*]\s+/, "")) + "</li>");
        i++;
      }
      out.push("<ul>" + items.join("") + "</ul>");
      continue;
    }
    if (/^\d+\.\s+/.test(l)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push("<li>" + inline(lines[i].replace(/^\d+\.\s+/, "")) + "</li>");
        i++;
      }
      out.push("<ol>" + items.join("") + "</ol>");
      continue;
    }
    if (l.trim() === "") { i++; continue; }

    const para = [];
    while (i < lines.length && lines[i].trim() !== "" && !startsBlock.test(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    out.push("<p>" + inline(para.join(" ")) + "</p>");
  }
  return out.join("\n");
}

// ---------- 4. data ----------
async function loadIndex() {
  const res = await fetch("/posts/index.json", { cache: "no-cache" });
  if (!res.ok) throw new Error("Could not load posts/index.json");
  const posts = await res.json();
  if (!Array.isArray(posts)) throw new Error("posts/index.json must be a list");
  return posts
    .filter((p) => p && SLUG_RE.test(p.slug || "") && typeof p.title === "string" && DATE_RE.test(p.date || ""))
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

// "/dalil/" -> "dalil". The old "?p=dalil" links still work (the Worker redirects them,
// and this is the fallback if it ever doesn't).
function currentSlug() {
  const fromPath = location.pathname.match(/^\/([a-z0-9-]+)\/?$/);
  if (fromPath && fromPath[1] !== "post") return fromPath[1];
  const fromQuery = new URLSearchParams(location.search).get("p") || "";
  return SLUG_RE.test(fromQuery) ? fromQuery : "";
}

function postRow(p) {
  const li = document.createElement("li");
  li.className = "post-row";

  const time = document.createElement("time");
  time.dateTime = p.date;
  time.textContent = p.date;

  const a = document.createElement("a");
  a.href = "/" + p.slug + "/";
  a.textContent = p.title;
  a.dir = "auto";
  if (p.summary) a.title = p.summary;

  li.append(time, a);
  return li;
}

// ---------- 5. pages ----------
async function renderHome() {
  const list = document.getElementById("post-list");
  try {
    const posts = await loadIndex();
    list.replaceChildren();
    if (!posts.length) {
      const li = document.createElement("li");
      li.className = "post-row";
      li.textContent = "No posts yet.";
      list.append(li);
      return;
    }
    posts.slice(0, 10).forEach((p) => list.append(postRow(p)));
    if (posts.length > 10) document.getElementById("more").hidden = false;
  } catch (e) {
    list.textContent = "Couldn't load posts. Run the site with `npx wrangler dev` (see README).";
  }
}

async function renderArchive() {
  const box = document.getElementById("archive");
  try {
    const posts = await loadIndex();
    box.replaceChildren();
    if (!posts.length) { box.textContent = "No posts yet."; return; }

    const years = [...new Set(posts.map((p) => p.date.slice(0, 4)))];
    years.forEach((year) => {
      const h = document.createElement("h2");
      h.className = "year-title";
      h.textContent = year;
      const ul = document.createElement("ul");
      ul.className = "post-list";
      posts.filter((p) => p.date.startsWith(year)).forEach((p) => ul.append(postRow(p)));
      box.append(h, ul);
    });
  } catch (e) {
    box.textContent = "Couldn't load the archive.";
  }
}

async function renderPost() {
  const box = document.getElementById("post");
  const missing = () => { box.innerHTML = "<p>Post not found. <a href=\"/\">Back to the front page.</a></p>"; };

  const slug = currentSlug();
  if (!slug) return missing();

  try {
    const posts = await loadIndex();
    const meta = posts.find((p) => p.slug === slug);
    if (!meta) return missing();

    const res = await fetch(`/posts/${slug}.md`, { cache: "no-cache" });
    if (!res.ok) throw new Error("missing file");
    const body = await res.text();

    document.title = meta.title + " · The-Daily-Brief";
    box.innerHTML =
      `<h1 class="article-title" dir="auto">${esc(meta.title)}</h1>` +
      `<div class="article-meta"><time datetime="${esc(meta.date)}">${esc(meta.date)}</time></div>` +
      `<div class="prose" dir="auto">${markdown(body, meta.title)}</div>`;
  } catch (e) {
    box.textContent = "Couldn't load this post.";
  }
}

// ---------- 6. start ----------
setupThemeToggle();
const page = document.body.dataset.page;
if (page === "home") renderHome();
else if (page === "archive") renderArchive();
else if (page === "post") renderPost();
