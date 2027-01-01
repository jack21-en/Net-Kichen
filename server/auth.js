import crypto from 'node:crypto';

export const SESSION_COOKIE = 'nk_session';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
export const ROLE_TABS = {
  chef: ['board'],
  waiter: ['qr'],
  manager: ['board', 'qr', 'finance', 'inventory', 'menu', 'loyalty', 'settings']
};

export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPin(pin, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(String(pin), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function createSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function extractToken(req) {
  const auth = req.headers.authorization;
  if (auth && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE] || '';
}

export function buildSessionCookie(token, maxAgeSec, req) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  const isSecure =
    process.env.COOKIE_SECURE === 'true' ||
    (process.env.COOKIE_SECURE !== 'false' &&
      String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(req) {
  return buildSessionCookie('', 0, req);
}

/**
 * Simple in-memory rate limiter for PIN sign-in attempts per IP.
 */
export function createLoginLimiter({ maxAttempts = 10, windowMs = 5 * 60 * 1000 } = {}) {
  const buckets = new Map();
  return {
    check(ip) {
      const now = Date.now();
      const entry = buckets.get(ip);
      if (!entry || entry.resetAt <= now) {
        return { allowed: true, retryAfterSec: 0 };
      }
      if (entry.count >= maxAttempts) {
        return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
      }
      return { allowed: true, retryAfterSec: 0 };
    },
    fail(ip) {
      const now = Date.now();
      const entry = buckets.get(ip);
      if (!entry || entry.resetAt <= now) {
        buckets.set(ip, { count: 1, resetAt: now + windowMs });
      } else {
        entry.count += 1;
      }
    },
    reset(ip) {
      buckets.delete(ip);
    }
  };
}
