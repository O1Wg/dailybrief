// ---------- theme ----------
(function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem("theme"); } catch (e) {}
  const prefersDark = window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.dataset.theme = saved || (prefersDark ? "dark" : "light");

  document.addEventListener("DOMContentLoaded", () => {
    const btn = document.getElementById("theme-toggle");
    if (!btn) return;
    btn.addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("theme", next); } catch (e) {}
    });
  });
})();

// ---------- tiny markdown renderer ----------
function esc(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function inline(s) {
  s = esc(s);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');
  return s;
}

function markdown(src) {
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
      const level = m[1].length + 1; // post title is h1, so "#" becomes h2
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

// ---------- pages ----------
async function loadIndex() {
  const res = await fetch("posts/index.json", { cache: "no-cache" });
  if (!res.ok) throw new Error("Could not load posts/index.json");
  const posts = await res.json();
  return posts.sort((a, b) => b.date.localeCompare(a.date));
}

function formatDate(iso) {
  const d = new Date(iso + "T00:00:00");
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

async function renderHome() {
  const list = document.getElementById("post-list");
  try {
    const posts = await loadIndex();
    if (!posts.length) { list.innerHTML = "<li>No posts yet.</li>"; return; }
    list.innerHTML = posts.map(p => `
      <li>
        <a class="title" dir="auto" href="post.html?p=${encodeURIComponent(p.slug)}">${esc(p.title)}</a>
        <span class="meta">${formatDate(p.date)}</span>
        ${p.summary ? `<p dir="auto">${esc(p.summary)}</p>` : ""}
      </li>`).join("");
  } catch (e) {
    list.innerHTML = "<li>Couldn't load posts. Run the site with a local server (see README).</li>";
  }
}

async function renderPost() {
  const box = document.getElementById("post");
  const slug = new URLSearchParams(location.search).get("p") || "";
  if (!/^[a-z0-9-]+$/.test(slug)) { box.innerHTML = "<p>Post not found.</p>"; return; }

  try {
    const posts = await loadIndex();
    const meta = posts.find(p => p.slug === slug);
    if (!meta) { box.innerHTML = "<p>Post not found.</p>"; return; }

    const res = await fetch(`posts/${slug}.md`, { cache: "no-cache" });
    if (!res.ok) throw new Error("missing file");
    const body = await res.text();

    document.title = meta.title + " – Daily Brief";
    box.innerHTML =
      `<h1 dir="auto">${esc(meta.title)}</h1>` +
      `<div class="meta">${formatDate(meta.date)}</div>` +
      `<div dir="auto">${markdown(body)}</div>`;
  } catch (e) {
    box.innerHTML = "<p>Couldn't load this post.</p>";
  }
}
