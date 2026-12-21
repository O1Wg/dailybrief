// Starts a new post: makes the .md file and adds the entry to posts/index.json.
//
//   npm run new -- "My post title"
//   npm run new -- "عنوان المقال" my-slug     (a title without a-z letters needs a slug)

import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SLUG_RE, validatePosts } from "../src/content.js";
import { RESERVED_SLUGS } from "../src/config.js";

const POSTS_DIR = fileURLToPath(new URL("../dailybrief/posts/", import.meta.url));
const MAX_SLUG = 80; // the length SLUG_RE allows
const STARTER = "Write your post here.\n";

/** A problem to explain to the writer in plain words, without a stack trace. */
class Stop extends Error {}

/** "What's new, Café?" -> "whats-new-cafe". Empty when the title has no a-z letters. */
export function slugFromTitle(title) {
  const slug = title
    .normalize("NFKD").replace(/\p{M}/gu, "") // é -> e
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!/[a-z]/.test(slug)) return "";
  if (slug.length <= MAX_SLUG) return slug;
  const cut = slug.slice(0, MAX_SLUG + 1);
  return cut.includes("-") ? cut.slice(0, cut.lastIndexOf("-")) : slug.slice(0, MAX_SLUG);
}

/** Today on this computer's calendar, as YYYY-MM-DD. */
export function localDate(now = new Date()) {
  const two = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** Add an entry at the end of the list without touching any other character of the file. */
export function appendEntry(text, entry) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const end = text.lastIndexOf("]");
  const before = text.slice(0, end).trimEnd();
  const block = JSON.stringify(entry, null, 2).split("\n").map((line) => `  ${line}`).join(eol);
  return `${before}${before.endsWith("[") ? "" : ","}${eol}${block}${eol}${text.slice(end)}`;
}

export async function createPost({ title, slug, postsDir = POSTS_DIR, date = localDate() }) {
  title = String(title ?? "").replace(/\s+/g, " ").trim();
  if (!title) {
    throw new Stop('Give the post a title, in quotes:\n\n  npm run new -- "My post title"');
  }

  if (slug === undefined) {
    slug = slugFromTitle(title);
    if (!slug) {
      throw new Stop("This title has no a-z letters, so I can't make a web address from it.\n"
        + "Add a short one yourself after the title:\n\n"
        + `  npm run new -- "${title}" my-post\n\n`
        + "The post will then live at https://dailybrief.cc/my-post/");
    }
  } else if (!SLUG_RE.test(slug)) {
    throw new Stop(`"${slug}" can't be a web address. Use only small letters a-z, numbers and dashes, `
      + `${MAX_SLUG} characters at most.\n`
      + "If that was part of the title, put the whole title in quotes.");
  }
  if (RESERVED_SLUGS.has(slug)) {
    throw new Stop(`"${slug}" is reserved: the site already uses that address for something else.\n${pickAnother(title)}`);
  }

  const entry = { slug, title, date, summary: "" };
  if (validatePosts([entry]).length !== 1) {
    throw new Stop("The site would not accept this post. The title can be 200 characters at most.");
  }

  const indexFile = join(postsDir, "index.json");
  const text = await readFile(indexFile, "utf8");
  let list;
  try { list = JSON.parse(text); } catch { /* explained just below */ }
  if (!Array.isArray(list)) {
    throw new Stop("posts/index.json is broken (often a missing or extra comma). Fix it first, then try again.");
  }

  const mdName = `${slug}.md`;
  const taken = new Stop(`"${slug}" is taken: there is already a post with that address.\n${pickAnother(title)}`);
  // Compared in small letters: Windows sees Maze.md and maze.md as one file, the website does not.
  const files = (await readdir(postsDir)).map((name) => name.toLowerCase());
  if (list.some((p) => p?.slug === slug) || files.includes(mdName)) throw taken;

  const mdFile = join(postsDir, mdName);
  try {
    await writeFile(mdFile, STARTER, { flag: "wx" }); // "wx" refuses to overwrite
  } catch (err) {
    throw err.code === "EEXIST" ? taken : err;
  }
  try {
    await writeFile(indexFile, appendEntry(text, entry));
  } catch (err) {
    await rm(mdFile, { force: true }); // no half-made post: this file is the one made just above
    throw err;
  }
  return entry;
}

function pickAnother(title) {
  return `Pick another one and add it after the title:\n\n  npm run new -- "${title}" another-address`;
}

/** The whole command. Returns the exit code and the text to print. */
export async function run(args, options = {}) {
  try {
    if (args.length > 2) {
      throw new Stop('Put the whole title in quotes:\n\n  npm run new -- "My post title"');
    }
    const { slug, title, date } = await createPost({ title: args[0], slug: args[1], ...options });
    return {
      code: 0,
      output: `New post started: "${title}" (${date})

What to do next:
  1. Write the post in      dailybrief/posts/${slug}.md
  2. Fill in "summary" in   dailybrief/posts/index.json
     (one line, shown in link previews; if it stays empty, the title is used)
  3. Check it with          npm test

Careful: there is no draft mode. The post is public as soon as the site is deployed,
at https://dailybrief.cc/${slug}/`,
    };
  } catch (err) {
    if (err instanceof Stop) return { code: 1, output: `${err.message}\n\nNothing was changed.` };
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const { code, output } = await run(process.argv.slice(2));
  (code ? console.error : console.log)(`\n${output}\n`);
  process.exitCode = code;
}
