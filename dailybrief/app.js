// The-Daily-Brief: browser script. No framework, no build step.
// The Worker in src/worker.js guards the door and sends each post with its text in place;
// this file draws the post lists and the theme button.
"use strict";

const SLUG_RE = /^[a-z0-9-]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// ---------- 1. theme toggle (theme.js already applied the saved theme) ----------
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

// ---------- 2. data ----------
async function loadIndex() {
  const res = await fetch("/posts/index.json", { cache: "no-cache" });
  if (!res.ok) throw new Error("Could not load posts/index.json");
  const posts = await res.json();
  if (!Array.isArray(posts)) throw new Error("posts/index.json must be a list");
  return posts
    .filter((p) => p && SLUG_RE.test(p.slug || "") && typeof p.title === "string" && DATE_RE.test(p.date || ""))
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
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

// ---------- 3. pages ----------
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

// ---------- 4. start ----------
setupThemeToggle();
const page = document.body.dataset.page;
if (page === "home") renderHome();
else if (page === "archive") renderArchive();
