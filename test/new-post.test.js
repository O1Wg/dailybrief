import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendEntry, localDate, run, slugFromTitle } from "../scripts/new-post.mjs";
import { RESERVED_SLUGS } from "../src/config.js";
import { SLUG_RE } from "../src/content.js";

const INDEX = `[
  {
    "slug": "maze",
    "title": "War Against Bots",
    "date": "2026-11-20",
    "summary": "A maze."
  }
]
`;
const date = "2026-12-22";

/** A throwaway posts folder, removed when the test ends. The real one is never used. */
async function folder(t, index = INDEX) {
  const postsDir = await mkdtemp(join(tmpdir(), "new-post-"));
  t.after(() => rm(postsDir, { recursive: true, force: true }));
  await writeFile(join(postsDir, "index.json"), index);
  await writeFile(join(postsDir, "maze.md"), "my writing\n");
  return postsDir;
}

/** Run the command, expect it to stop, and check that no file was added or changed. */
async function stops(postsDir, args, message) {
  const snapshot = async () => Promise.all((await readdir(postsDir)).sort()
    .map(async (name) => [name, await readFile(join(postsDir, name), "utf8")]));
  const before = await snapshot();
  const { code, output } = await run(args, { postsDir, date });
  assert.equal(code, 1);
  assert.match(output, message);
  assert.deepEqual(await snapshot(), before);
}

test("new post: makes the file, adds the entry and keeps the rest of the list as it was", async (t) => {
  const postsDir = await folder(t);
  const { code, output } = await run(["What's new, Café?"], { postsDir, date });
  assert.equal(code, 0);
  assert.ok((await readFile(join(postsDir, "whats-new-cafe.md"), "utf8")).length > 0);
  assert.equal(await readFile(join(postsDir, "index.json"), "utf8"), INDEX.replace("  }\n]\n", `  },
  {
    "slug": "whats-new-cafe",
    "title": "What's new, Café?",
    "date": "2026-12-22",
    "summary": ""
  }
]
`));
  assert.match(output, /whats-new-cafe\.md/);
  assert.match(output, /public as soon as the site is deployed/);
});

test("new post: Windows line endings and an empty list survive too", () => {
  const entry = { slug: "a", title: "A", date, summary: "" };
  const crlf = appendEntry(INDEX.replaceAll("\n", "\r\n"), entry);
  assert.ok(!/[^\r]\n/.test(crlf));
  assert.equal(JSON.parse(crlf).length, 2);
  assert.deepEqual(JSON.parse(appendEntry("[]\n", entry)), [entry]);
});

test("new post: an Arabic title asks for a slug, and works with one", async (t) => {
  const postsDir = await folder(t);
  await stops(postsDir, ["مرحبا بالعالم"], /no a-z letters[\s\S]*npm run new -- "مرحبا بالعالم" my-post/);
  await stops(postsDir, ["مرحبا 2026"], /no a-z letters/);
  assert.equal((await run(["مرحبا بالعالم", "marhaba"], { postsDir, date })).code, 0);
  assert.equal(JSON.parse(await readFile(join(postsDir, "index.json"), "utf8"))[1].title, "مرحبا بالعالم");
});

test("new post: a taken slug stops, whether it is in the list or only a file", async (t) => {
  const postsDir = await folder(t);
  await writeFile(join(postsDir, "Loose-File.md"), "not in the list\n");
  await stops(postsDir, ["Maze"], /"maze" is taken/);
  await stops(postsDir, ["Loose file"], /"loose-file" is taken/);
});

test("new post: reserved, malformed and missing input stops with a plain message", async (t) => {
  const postsDir = await folder(t);
  for (const slug of RESERVED_SLUGS) await stops(postsDir, ["Any title", slug], /reserved/);
  await stops(postsDir, ["About"], /"about" is reserved/);
  for (const slug of ["Big-Letters", "two words", "../up", ""]) await stops(postsDir, ["Title", slug], /small letters/);
  await stops(postsDir, ["x".repeat(201)], /200 characters/);
  await stops(postsDir, [], /Give the post a title/);
  await stops(postsDir, ["  "], /Give the post a title/);
  await stops(postsDir, ["My", "post", "title"], /whole title in quotes/);
});

test("new post: a broken index.json stops before anything is made", async (t) => {
  await stops(await folder(t, "[ { oops ]"), ["Fine title"], /index\.json is broken/);
});

test("new post: long titles get a valid slug cut between words, and dates are local", () => {
  const slug = slugFromTitle("word ".repeat(30));
  assert.match(slug, SLUG_RE);
  assert.ok(slug.endsWith("-word"));
  assert.match(slugFromTitle("x".repeat(150)), SLUG_RE);
  assert.equal(localDate(new Date(2026, 0, 5, 0, 30)), "2026-01-05");
  assert.equal(localDate(new Date(2026, 0, 5, 23, 30)), "2026-01-05");
});
