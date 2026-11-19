// Two tiny rate-limiting tools. Both live in memory inside one running Worker instance,
// so they are fast (no network) but approximate: different instances do not share counts.
// That is fine here. The goal is to slow a flood, not to count to the exact request.

/**
 * Fixed window: "at most `max` hits per `windowMs` per key".
 * hit() says whether the request is allowed, and `justExceeded` is true only for the FIRST
 * rejected hit of a window, so a flood is reported once instead of ten thousand times.
 */
export class FixedWindowLimiter {
  constructor({ windowMs, max, maxKeys = 5000, now = Date.now }) {
    this.windowMs = windowMs;
    this.max = max;
    this.maxKeys = maxKeys;
    this.now = now;
    this.entries = new Map(); // key -> { start, count, reported }
  }

  hit(key) {
    const now = this.now();
    let e = this.entries.get(key);
    if (!e || now - e.start >= this.windowMs) {
      e = { start: now, count: 0, reported: false };
      this.entries.set(key, e);
      if (this.entries.size > this.maxKeys) this.#evict(now);
    }
    e.count++;
    if (e.count <= this.max) return { allowed: true, justExceeded: false, retryAfterSec: 0 };

    const justExceeded = !e.reported;
    e.reported = true;
    return {
      allowed: false,
      justExceeded,
      retryAfterSec: Math.max(1, Math.ceil((e.start + this.windowMs - now) / 1000)),
    };
  }

  // Memory is bounded: first drop expired windows, then the oldest entries.
  #evict(now) {
    for (const [k, e] of this.entries) {
      if (now - e.start >= this.windowMs) this.entries.delete(k);
    }
    let excess = this.entries.size - this.maxKeys;
    for (const k of this.entries.keys()) {
      if (excess-- <= 0) break;
      this.entries.delete(k);
    }
  }
}

/**
 * Token bucket: holds up to `capacity` tokens and refills `refillPerSec` per second.
 * Each ledger write takes one token. When the bucket is empty the write is dropped
 * ("load shedding"), so an attack can never turn into an unbounded bill of storage writes.
 */
export class TokenBucket {
  constructor({ capacity, refillPerSec, now = Date.now }) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.now = now;
    this.tokens = capacity;
    this.last = now();
  }

  take() {
    const now = this.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.refillPerSec);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
