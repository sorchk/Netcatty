const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createAuth } = require("./auth.cjs");

test("cookieName is netcatty_web_session", () => {
  const auth = createAuth({ token: "secret" });

  assert.equal(auth.cookieName, "netcatty_web_session");
});

test("verifyToken accepts the configured token and rejects everything else", () => {
  const auth = createAuth({ token: "secret-token" });

  assert.equal(auth.verifyToken("secret-token"), true);
  assert.equal(auth.verifyToken("wrong-token"), false);
  assert.equal(auth.verifyToken("secret-token-longer"), false);
  assert.equal(auth.verifyToken(""), false);
  assert.equal(auth.verifyToken(undefined), false);
  assert.equal(auth.verifyToken(null), false);
});

test("verifyToken rejects every candidate when the configured token is empty", () => {
  const auth = createAuth({ token: "" });

  assert.equal(auth.verifyToken(""), false);
  assert.equal(auth.verifyToken("anything"), false);
  assert.equal(auth.verifyToken(undefined), false);
});

test("creates, validates and destroys sessions", () => {
  const auth = createAuth({ token: "secret" });
  const sid = auth.createSession();

  assert.match(sid, /^[0-9a-f]{64}$/);
  assert.equal(
    auth.getSession(`${auth.cookieName}=${sid}`),
    sid,
  );

  auth.destroySession(sid);
  assert.equal(auth.getSession(`${auth.cookieName}=${sid}`), null);
});

test("getSession parses a cookie header containing several cookies", () => {
  const auth = createAuth({ token: "secret" });
  const sid = auth.createSession();

  assert.equal(
    auth.getSession(`theme=dark; ${auth.cookieName}=${sid}; lang=zh-CN`),
    sid,
  );
  assert.equal(auth.getSession(`theme=dark; other=${sid}; lang=zh-CN`), null);
  assert.equal(auth.getSession(undefined), null);
  assert.equal(auth.getSession(""), null);
  assert.equal(auth.getSession(`${auth.cookieName}=not-a-real-session`), null);
});

test("sessions expire after ttl and expired entries are deleted", () => {
  let current = 1_000;
  const auth = createAuth({
    token: "secret",
    ttlMs: 100,
    now: () => current,
  });
  const sid = auth.createSession();

  current += 99;
  assert.equal(auth.getSession(`${auth.cookieName}=${sid}`), sid);

  current += 2;
  assert.equal(auth.getSession(`${auth.cookieName}=${sid}`), null);

  current = 1_000;
  assert.equal(auth.getSession(`${auth.cookieName}=${sid}`), null);
});

test("builds the session cookie header and a clearing header", () => {
  const auth = createAuth({ token: "secret" });

  assert.equal(
    auth.cookieHeader("abc123"),
    "netcatty_web_session=abc123; HttpOnly; SameSite=Lax; Path=/",
  );

  const cleared = auth.clearCookieHeader();
  assert.match(cleared, /^netcatty_web_session=;/);
  assert.match(cleared, /Max-Age=0/);
  assert.match(cleared, /Path=\//);
});

test("cookie headers add Secure only when the request came over HTTPS", () => {
  const auth = createAuth({ token: "secret" });

  assert.equal(
    auth.cookieHeader("abc123", { secure: true }),
    "netcatty_web_session=abc123; HttpOnly; SameSite=Lax; Path=/; Secure",
  );
  assert.equal(
    auth.clearCookieHeader({ secure: true }),
    "netcatty_web_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure",
  );
});

test("rate limits an IP on the attempt after 10 failures within 5 minutes", () => {
  let current = 10_000;
  const auth = createAuth({ token: "secret", now: () => current });
  const ip = "127.0.0.1";

  for (let i = 0; i < 9; i += 1) {
    auth.recordFailure(ip);
  }
  assert.equal(auth.isRateLimited(ip), false);

  auth.recordFailure(ip);
  assert.equal(auth.isRateLimited(ip), true);
  assert.equal(auth.isRateLimited("10.0.0.1"), false);

  current += 5 * 60 * 1000;
  assert.equal(auth.isRateLimited(ip), false);
});

test("failure counters reset after the 5 minute window", () => {
  let current = 10_000;
  const auth = createAuth({ token: "secret", now: () => current });
  const ip = "127.0.0.1";

  for (let i = 0; i < 10; i += 1) {
    auth.recordFailure(ip);
  }
  assert.equal(auth.isRateLimited(ip), true);

  current += 5 * 60 * 1000;
  auth.recordFailure(ip);
  assert.equal(auth.isRateLimited(ip), false);
});

test("clearFailures resets the failure counter for an IP", () => {
  const auth = createAuth({ token: "secret" });
  const ip = "127.0.0.1";

  for (let i = 0; i < 10; i += 1) {
    auth.recordFailure(ip);
  }
  assert.equal(auth.isRateLimited(ip), true);

  auth.clearFailures(ip);
  assert.equal(auth.isRateLimited(ip), false);
});
