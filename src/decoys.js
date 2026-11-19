// Decoys: the fake things a scanner is hoping to find.
// A scanner asks for /wp-login.php or /.env. We answer with something that looks real enough
// to keep it busy, and nothing here is dangerous: it is all fixed text or random fake values.
// IMPORTANT: no decoy ever repeats anything from the request (that would be an XSS hole),
// and none of them reads the request body (a POSTed password is never even looked at).

import { randomToken } from "./util.js";

const HTML = "text/html; charset=utf-8";
const TEXT = "text/plain; charset=utf-8";

const LOGIN_FORM = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Log In</title><meta name="robots" content="noindex, nofollow"></head>
<body>
<form name="loginform" id="loginform" method="post" action="">
<p><label>Username or Email Address<br><input type="text" name="log" id="user_login" autocomplete="off"></label></p>
<p><label>Password<br><input type="password" name="pwd" id="user_pass" autocomplete="off"></label></p>
<p><input type="submit" name="wp-submit" id="wp-submit" value="Log In"></p>
</form>
</body></html>
`;

const LOGIN_FAILED = LOGIN_FORM.replace(
  "<form ",
  "<div id=\"login_error\"><strong>Error</strong>: The username or password you entered is incorrect.</div>\n<form ",
);

const NOT_FOUND = `<html>
<head><title>404 Not Found</title></head>
<body>
<center><h1>404 Not Found</h1></center>
<hr><center>nginx</center>
</body>
</html>
`;

// A fake .env: random-looking but worthless values, generated fresh at runtime (never stored in git).
function fakeEnv() {
  const b64 = btoa(randomToken(24)).slice(0, 44);
  return [
    "APP_NAME=Laravel",
    "APP_ENV=production",
    `APP_KEY=base64:${b64}`,
    "APP_DEBUG=false",
    "APP_URL=https://example.invalid",
    "",
    "DB_CONNECTION=mysql",
    "DB_HOST=127.0.0.1",
    "DB_PORT=3306",
    "DB_DATABASE=app",
    "DB_USERNAME=app",
    `DB_PASSWORD=${randomToken(10)}`,
    "",
    "MAIL_HOST=smtp.example.invalid",
    "MAIL_PORT=587",
    "MAIL_USERNAME=mailer",
    `MAIL_PASSWORD=${randomToken(8)}`,
    "",
  ].join("\n");
}

const FAKE_GIT_CONFIG = `[core]
\trepositoryformatversion = 0
\tfilemode = true
\tbare = false
\tlogallrefupdates = true
[remote "origin"]
\turl = https://example.invalid/site.git
\tfetch = +refs/heads/*:refs/remotes/origin/*
[branch "main"]
\tremote = origin
\tmerge = refs/heads/main
`;

/**
 * @param {string} kind    "login" | "env" | "git" | "notfound" (from the matching rule)
 * @param {{ method: string, path: string }} req
 * @returns {{ status: number, contentType: string, body: string, form: boolean }}
 *   `form` is true when the page contains a form, so the caller must use the DECOY_CSP policy.
 */
export function decoyFor(kind, { method, path }) {
  switch (kind) {
    case "login":
      return { status: 200, contentType: HTML, body: method === "POST" ? LOGIN_FAILED : LOGIN_FORM, form: true };
    case "env":
      return { status: 200, contentType: TEXT, body: fakeEnv(), form: false };
    case "git":
      return {
        status: 200,
        contentType: TEXT,
        body: String(path).endsWith("/head") ? "ref: refs/heads/main\n" : FAKE_GIT_CONFIG,
        form: false,
      };
    default:
      return { status: 404, contentType: HTML, body: NOT_FOUND, form: false };
  }
}

/** The plain refusal for blocked robots. Short and boring on purpose. */
export const FORBIDDEN_BODY = "403 Forbidden\n";
