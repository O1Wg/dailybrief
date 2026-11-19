// Small helpers used by every other module.
// Nothing here needs Cloudflare-only APIs, so Node can run the unit tests.

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escape text for HTML: safe as element text AND inside a quoted attribute. */
export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

const XML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

export function escapeXml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
}

// Control characters, line separators and the "right-to-left override" family.
// Checked by code point (no regex), so the source never needs invisible characters in it.
function isUnsafeChar(code) {
  return code < 32 || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029
    || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
}

/**
 * Make text that an attacker controls (User-Agent, URL) safe to store and show:
 * newlines and other control characters could forge log lines, and the "right-to-left
 * override" characters could make a path read backwards on the admin page.
 */
export function cleanText(value, max = 200) {
  let out = "";
  for (const ch of String(value ?? "").slice(0, max * 2)) out += isUnsafeChar(ch.codePointAt(0)) ? " " : ch;
  return out.trim().slice(0, max);
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The identity we rate-limit and ban on. IPv4 is used as is. IPv6 is cut to its /64 prefix,
 * because one household or phone owns a whole /64, and a bot could otherwise hop between
 * billions of addresses inside it.
 */
export function ipKey(ip) {
  if (!ip) return "unknown";
  let s = String(ip).trim().toLowerCase().replace(/%.*$/, ""); // drop a zone id like %eth0
  if (!s.includes(":")) return s; // IPv4

  const mapped = s.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/); // IPv4 inside IPv6
  if (mapped) return mapped[1];

  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail === undefined ? [] : tail ? tail.split(":") : [];
  const fill = tail === undefined ? [] : Array(Math.max(8 - h.length - t.length, 0)).fill("0");
  const groups = [...h, ...fill, ...t].slice(0, 4).map((g) => g.padStart(4, "0"));
  return groups.join(":") + "::/64";
}

export function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

const encoder = new TextEncoder();

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Returns an async function that turns an IP into a short anonymous id: HMAC-SHA-256 with a
 * secret salt, cut to 16 hex characters. Same IP gives the same id (so we can count unique
 * bots), but nobody can turn the id back into an IP without the salt.
 */
export function makeHasher(secret) {
  let keyPromise = null;
  return async (message) => {
    keyPromise ??= crypto.subtle.importKey(
      "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    );
    const key = await keyPromise;
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(String(message)));
    return toHex(signature).slice(0, 16);
  };
}

export function randomToken(bytes = 32) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(String(text))));
}

/**
 * Compare two secrets without leaking, through timing, how many leading characters matched.
 * Hashing both first makes the inputs the same length, then every byte is always compared.
 */
export async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Parse an "Authorization: Basic ..." header into { user, pass }, or null. */
export function parseBasicAuth(header) {
  if (!header || !/^basic /i.test(header)) return null;
  try {
    const bytes = Uint8Array.from(atob(header.slice(6).trim()), (c) => c.charCodeAt(0));
    const decoded = new TextDecoder().decode(bytes);
    const i = decoded.indexOf(":");
    if (i < 0) return null;
    return { user: decoded.slice(0, i), pass: decoded.slice(i + 1) };
  } catch {
    return null;
  }
}
