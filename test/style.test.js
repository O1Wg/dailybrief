// Checks on dailybrief/style.css: the colours stay readable in both themes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const css = await readFile(new URL("../dailybrief/style.css", import.meta.url), "utf8");

function palette(selector) {
  const start = css.indexOf(selector + " {");
  assert.ok(start >= 0, `${selector} is missing`);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const dark = palette(":root");
const themes = { dark, light: { ...dark, ...palette(':root[data-theme="light"]') } };

for (const [name, colours] of Object.entries(themes)) {
  test(`${name} theme: text colours pass WCAG AA (4.5:1) on the page and on code boxes`, () => {
    for (const text of ["fg", "fg-strong", "muted", "accent"]) {
      for (const back of ["bg", "surface"]) {
        const ratio = contrast(colours[text], colours[back]);
        assert.ok(ratio >= 4.5, `--${text} on --${back} is ${ratio.toFixed(2)}:1`);
      }
    }
  });
}

test("both kinds of chart bar stand out from the page (3:1) in both themes", () => {
  // The human bars use --accent-dim in the dark theme and --fg-strong in the light one.
  assert.match(css, /\[data-theme="light"\]\s*\.chart \.bar-humans\s*\{\s*fill:\s*var\(--fg-strong\)/);
  const bars = [[dark, "accent"], [dark, "accent-dim"], [themes.light, "accent"], [themes.light, "fg-strong"]];
  for (const [colours, bar] of bars) {
    const ratio = contrast(colours[bar], colours.bg);
    assert.ok(ratio >= 3, `--${bar} on ${colours.bg} is ${ratio.toFixed(2)}:1`);
  }
});
