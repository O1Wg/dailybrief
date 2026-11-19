import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanText, escapeHtml, escapeXml, ipKey, isoDay, makeHasher, parseBasicAuth, safeEqual } from "../src/util.js";

test("ipKey leaves IPv4 alone", () => {
  assert.equal(ipKey("203.0.113.7"), "203.0.113.7");
  assert.equal(ipKey(""), "unknown");
  assert.equal(ipKey(undefined), "unknown");
});

test("ipKey cuts IPv6 to the /64 the owner controls, however it is written", () => {
  const expected = "2001:0db8:0000:0042::/64";
  assert.equal(ipKey("2001:db8:0:42:aaaa:bbbb:cccc:dddd"), expected);
  assert.equal(ipKey("2001:DB8:0:42::1"), expected);
  assert.equal(ipKey("2001:db8:0:42:0:0:0:1"), expected);
  assert.equal(ipKey("2001:db8:0:42::"), expected);
  assert.equal(ipKey("2001:db8:0:42:1::5%eth0"), expected);
  assert.equal(ipKey("::1"), "0000:0000:0000:0000::/64");
  assert.equal(ipKey("2001:db8::1"), "2001:0db8:0000:0000::/64");
});

test("ipKey unwraps IPv4-mapped IPv6", () => {
  assert.equal(ipKey("::ffff:198.51.100.9"), "198.51.100.9");
});

test("two addresses in the same /64 share one key, and different /64s do not", () => {
  assert.equal(ipKey("2001:db8:1:1::a"), ipKey("2001:db8:1:1:ffff::b"));
  assert.notEqual(ipKey("2001:db8:1:1::a"), ipKey("2001:db8:1:2::a"));
});

test("escapeHtml neutralises every character that can break out of text or an attribute", () => {
  assert.equal(escapeHtml(`<script>alert("x")</script>`), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
  assert.equal(escapeHtml(`" onmouseover='x' &`), "&quot; onmouseover=&#39;x&#39; &amp;");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeXml(`a & <b> "c" 'd'`), "a &amp; &lt;b&gt; &quot;c&quot; &apos;d&apos;");
});

test("cleanText removes line breaks, control and direction-override characters, and caps the length", () => {
  assert.equal(cleanText("line1\nline2\r\n\ttab"), "line1 line2   tab");
  assert.equal(cleanText("abc" + String.fromCharCode(0x202e) + "def"), "abc def");
  assert.equal(cleanText("x".repeat(500), 50).length, 50);
  assert.equal(cleanText(undefined), "");
});

test("the anonymous id: stable, short, secret-dependent, and not reversible to the IP", async () => {
  const a = makeHasher("salt-one");
  const b = makeHasher("salt-two");
  const id = await a("203.0.113.7");
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(id, await a("203.0.113.7"));
  assert.notEqual(id, await a("203.0.113.8"));
  assert.notEqual(id, await b("203.0.113.7"));
  assert.ok(!id.includes("203"));
});

test("safeEqual compares secrets correctly", async () => {
  assert.equal(await safeEqual("correct horse", "correct horse"), true);
  assert.equal(await safeEqual("correct horse", "correct horsf"), false);
  assert.equal(await safeEqual("short", "a much longer password"), false);
  assert.equal(await safeEqual("", "x"), false);
});

test("parseBasicAuth handles good and bad headers", () => {
  const good = "Basic " + Buffer.from("admin:p@ss:word").toString("base64");
  assert.deepEqual(parseBasicAuth(good), { user: "admin", pass: "p@ss:word" });
  assert.equal(parseBasicAuth("Basic !!!not-base64!!!"), null);
  assert.equal(parseBasicAuth("Basic " + Buffer.from("nocolon").toString("base64")), null);
  assert.equal(parseBasicAuth("Bearer abc"), null);
  assert.equal(parseBasicAuth(null), null);
  const utf8 = "Basic " + Buffer.from("admin:كلمة").toString("base64");
  assert.equal(parseBasicAuth(utf8).pass, "كلمة");
});

test("isoDay is a UTC date", () => {
  assert.equal(isoDay(Date.UTC(2026, 10, 19, 23, 59)), "2026-11-19");
});
