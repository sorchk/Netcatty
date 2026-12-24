"use strict";

const crypto = require("node:crypto");

const COOKIE_NAME = "netcatty_web_session";
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const FAILURE_WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 10;

function hashToken(value) {
  return crypto.createHash("sha256").update(value).digest();
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (typeof cookieHeader !== "string" || cookieHeader.length === 0) {
    return cookies;
  }
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    if (!name) continue;
    cookies[name] = part.slice(separator + 1).trim();
  }
  return cookies;
}

function createAuth({ token, ttlMs = DEFAULT_TTL_MS, now = Date.now } = {}) {
  const sessions = new Map();
  const failures = new Map();

  function verifyToken(candidate) {
    if (
      typeof token !== "string" ||
      token.length === 0 ||
      typeof candidate !== "string" ||
      candidate.length === 0
    ) {
      return false;
    }
    const expected = hashToken(token);
    const actual = hashToken(candidate);
    return crypto.timingSafeEqual(expected, actual);
  }

  function createSession() {
    const sid = crypto.randomBytes(32).toString("hex");
    sessions.set(sid, now() + ttlMs);
    return sid;
  }

  function getSession(cookieHeader) {
    const cookies = parseCookies(cookieHeader);
    const sid = cookies[COOKIE_NAME];
    if (!sid) return null;
    const expiry = sessions.get(sid);
    if (expiry === undefined) return null;
    if (now() >= expiry) {
      sessions.delete(sid);
      return null;
    }
    return sid;
  }

  function destroySession(sid) {
    sessions.delete(sid);
  }

  function cookieHeader(sid, { secure = false } = {}) {
    const attributes = ["HttpOnly", "SameSite=Lax", "Path=/"];
    if (secure) attributes.push("Secure");
    return `${COOKIE_NAME}=${sid}; ${attributes.join("; ")}`;
  }

  function clearCookieHeader({ secure = false } = {}) {
    const attributes = ["HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=0"];
    if (secure) attributes.push("Secure");
    return `${COOKIE_NAME}=; ${attributes.join("; ")}`;
  }

  function recordFailure(ip) {
    const current = now();
    const entry = failures.get(ip);
    if (!entry || current >= entry.resetAt) {
      failures.set(ip, { count: 1, resetAt: current + FAILURE_WINDOW_MS });
      return;
    }
    entry.count += 1;
  }

  function isRateLimited(ip) {
    const entry = failures.get(ip);
    if (!entry) return false;
    if (now() >= entry.resetAt) {
      failures.delete(ip);
      return false;
    }
    return entry.count >= MAX_FAILURES;
  }

  function clearFailures(ip) {
    failures.delete(ip);
  }

  return {
    cookieName: COOKIE_NAME,
    verifyToken,
    createSession,
    getSession,
    destroySession,
    cookieHeader,
    clearCookieHeader,
    recordFailure,
    isRateLimited,
    clearFailures,
  };
}

module.exports = { createAuth };
