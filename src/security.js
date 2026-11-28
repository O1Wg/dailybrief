// Security headers, added to EVERY response the Worker sends (pages, JSON, errors, decoys).
// They tell the browser what it may and may not do with the page.

// Content-Security-Policy: a whitelist of where the page may load things from.
// The site has no inline scripts or styles and no third-party resources, so the policy
// can say "only from this site". Even if an attacker managed to inject HTML, the browser
// would refuse to run their script.
export const SITE_CSP = [
  "default-src 'none'",          // start from "nothing is allowed" ...
  "script-src 'self'",           // ... then allow scripts only from our own files
  "style-src 'self'",
  "img-src 'self'",
  "media-src 'self'",           // the background video
  "font-src 'self'",
  "connect-src 'self'",          // fetch() may only talk to us
  "manifest-src 'self'",
  "base-uri 'none'",             // stops <base> tag injection
  "form-action 'none'",          // the real site has no forms
  "frame-ancestors 'none'",      // nobody may put us in an iframe (clickjacking)
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

// The fake login pages need a form that posts back to themselves; nothing else.
export const DECOY_CSP = "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const BASE_HEADERS = {
  // Always use HTTPS for a year (includeSubDomains: every subdomain too).
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  // Do not guess a file's type: a .txt must never be run as a script.
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",                       // older browsers' version of frame-ancestors
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
  "Cross-Origin-Opener-Policy": "same-origin",     // isolate this page from other windows
  "Cross-Origin-Resource-Policy": "same-origin",   // other sites may not embed our files
};

/** Set the security headers on a Headers object. A header the caller already set is kept. */
export function applySecurityHeaders(headers, { csp = SITE_CSP } = {}) {
  for (const [name, value] of Object.entries(BASE_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", csp);
  return headers;
}

/** Copy a Response (so its headers can be changed) and add the security headers. */
export function secure(response, opts) {
  const copy = new Response(response.body, response);
  applySecurityHeaders(copy.headers, opts);
  return copy;
}
