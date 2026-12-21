// The tiny Markdown renderer: turns the text of a post (dailybrief/posts/*.md) into HTML.
// It runs in the Worker, so a post reaches the visitor with its text already in the page.
//
// Everything that comes from a file is escaped before it becomes HTML.
// Quotes MUST be escaped too: the old version skipped them, so a Markdown link like
// [x](https://a.com/"onmouseover="...) could break out of the href="..." attribute.

import { escapeHtml } from "./util.js";

function inline(s) {
  // Split on `code` first, so **bold** or *italic* inside a code span stays literal.
  return s
    .split(/(`[^`]+`)/)
    .map((part) => {
      if (/^`[^`]+`$/.test(part)) return "<code>" + escapeHtml(part.slice(1, -1)) + "</code>";
      let t = escapeHtml(part);
      t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      t = t.replace(/\*([^*]+)\*/g, "<em>$1</em>");
      // Only http(s) links are turned into anchors (no javascript: URLs).
      t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" rel="noopener noreferrer">$1</a>');
      return t;
    })
    .join("");
}

/** Turn Markdown into safe HTML. `skipTitle` is the post title, which the page already shows. */
export function markdown(src, skipTitle) {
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
      out.push("<pre><code>" + escapeHtml(code.join("\n")) + "</code></pre>");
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
