import { test } from "node:test";
import assert from "node:assert/strict";
import { DECOY_CSP, SITE_CSP, applySecurityHeaders, secure } from "../src/security.js";
import { decoyFor } from "../src/decoys.js";

const directive = (csp, name) => (csp.split(";").map((s) => s.trim()).find((s) => s.startsWith(name + " ") || s === name) || "");

test("the site policy is a strict whitelist: no inline code, no eval, no wildcards, no framing", () => {
  assert.ok(!/unsafe-inline|unsafe-eval|\*|data:|http:/.test(SITE_CSP), SITE_CSP);
  assert.equal(directive(SITE_CSP, "default-src"), "default-src 'none'");
  assert.equal(directive(SITE_CSP, "script-src"), "script-src 'self'");
  assert.equal(directive(SITE_CSP, "media-src"), "media-src 'self'");
  assert.equal(directive(SITE_CSP, "frame-ancestors"), "frame-ancestors 'none'");
  assert.equal(directive(SITE_CSP, "object-src"), "object-src 'none'");
  assert.equal(directive(SITE_CSP, "base-uri"), "base-uri 'none'");
  assert.equal(directive(SITE_CSP, "form-action"), "form-action 'none'");
  assert.ok(SITE_CSP.includes("upgrade-insecure-requests"));
});

test("the decoy policy allows only what the fake login form needs", () => {
  assert.ok(!/script-src|unsafe/.test(DECOY_CSP));
  assert.equal(directive(DECOY_CSP, "form-action"), "form-action 'self'");
  assert.equal(directive(DECOY_CSP, "default-src"), "default-src 'none'");
});

test("applySecurityHeaders sets every protective header", () => {
  const h = applySecurityHeaders(new Headers());
  for (const name of ["content-security-policy", "strict-transport-security", "x-content-type-options", "x-frame-options",
    "referrer-policy", "permissions-policy", "cross-origin-opener-policy", "cross-origin-resource-policy"]) {
    assert.ok(h.has(name), `${name} is missing`);
  }
  assert.equal(h.get("x-content-type-options"), "nosniff");
  assert.match(h.get("strict-transport-security"), /max-age=\d{7,}/);
});

test("secure() keeps the status and body, adds headers, and respects a header that was set on purpose", async () => {
  const original = new Response("hello", { status: 404, headers: { "Content-Security-Policy": "default-src 'none'; form-action 'self'" } });
  const res = secure(original);
  assert.equal(res.status, 404);
  assert.equal(await res.text(), "hello");
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; form-action 'self'");
  assert.ok(res.headers.has("x-frame-options"));
  assert.equal(secure(new Response(null, { status: 304 })).status, 304);
});

test("decoys never echo the request, never use script, and the fake secrets are fresh each time", () => {
  const evil = "/<script>alert(1)</script>";
  for (const kind of ["login", "env", "git", "notfound"]) {
    const d = decoyFor(kind, { method: "GET", path: evil });
    assert.ok(!d.body.includes("<script"), kind);
    assert.ok(!d.body.includes("alert(1)"), kind);
  }
  const a = decoyFor("env", { method: "GET", path: "/.env" }).body;
  const b = decoyFor("env", { method: "GET", path: "/.env" }).body;
  assert.notEqual(a, b, "fake credentials should be random per request");
  assert.match(a, /DB_PASSWORD=[0-9a-f]{20}/);
  assert.ok(!/AKIA[0-9A-Z]{16}|ghp_|sk_live_/.test(a), "fake secrets must not look like real provider keys");
});

test("the login decoy is a form that posts to itself, and a POST gets 'incorrect'", () => {
  const get = decoyFor("login", { method: "GET", path: "/wp-login.php" });
  assert.equal(get.form, true);
  assert.match(get.body, /name="pwd"/);
  assert.ok(!get.body.includes("incorrect"));
  const post = decoyFor("login", { method: "POST", path: "/wp-login.php" });
  assert.ok(post.body.includes("incorrect"));
  assert.equal(post.status, 200);
  assert.equal(decoyFor("git", { method: "GET", path: "/.git/head" }).body, "ref: refs/heads/main\n");
  assert.match(decoyFor("git", { method: "GET", path: "/.git/config" }).body, /\[remote "origin"\]/);
  assert.equal(decoyFor("notfound", { method: "GET", path: "/x" }).status, 404);
});
