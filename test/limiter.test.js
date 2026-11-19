import { test } from "node:test";
import assert from "node:assert/strict";
import { FixedWindowLimiter, TokenBucket } from "../src/limiter.js";

test("allows up to the limit, then refuses, then recovers when the window ends", () => {
  let t = 1000;
  const l = new FixedWindowLimiter({ windowMs: 10_000, max: 3, now: () => t });
  assert.ok(l.hit("a").allowed && l.hit("a").allowed && l.hit("a").allowed);
  const refused = l.hit("a");
  assert.equal(refused.allowed, false);
  assert.ok(refused.retryAfterSec >= 1 && refused.retryAfterSec <= 10);
  t += 10_000;
  assert.equal(l.hit("a").allowed, true);
});

test("each client has its own counter", () => {
  const l = new FixedWindowLimiter({ windowMs: 10_000, max: 1 });
  assert.equal(l.hit("a").allowed, true);
  assert.equal(l.hit("b").allowed, true);
  assert.equal(l.hit("a").allowed, false);
});

test("justExceeded is true once per window, so a flood is reported once", () => {
  let t = 0;
  const l = new FixedWindowLimiter({ windowMs: 1000, max: 1, now: () => t });
  l.hit("a");
  const flags = Array.from({ length: 5 }, () => l.hit("a").justExceeded);
  assert.deepEqual(flags, [true, false, false, false, false]);
  t += 1000;
  l.hit("a");
  assert.equal(l.hit("a").justExceeded, true, "a new window reports again");
});

test("memory stays bounded when an attacker uses a million different keys", () => {
  const l = new FixedWindowLimiter({ windowMs: 10_000, max: 5, maxKeys: 100 });
  for (let i = 0; i < 5000; i++) l.hit("k" + i);
  assert.ok(l.entries.size <= 101, `size ${l.entries.size}`);
});

test("TokenBucket allows a burst, then limits to the refill rate, then refills", () => {
  let t = 0;
  const b = new TokenBucket({ capacity: 3, refillPerSec: 1, now: () => t });
  assert.deepEqual([b.take(), b.take(), b.take(), b.take()], [true, true, true, false]);
  t += 2000;
  assert.deepEqual([b.take(), b.take(), b.take()], [true, true, false]);
  t += 60_000;
  assert.equal(b.tokens < 4, true);
  assert.ok(b.take());
  assert.ok(b.tokens <= 3, "never above capacity");
});
