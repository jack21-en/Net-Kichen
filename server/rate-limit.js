/**
 * Persistent SQLite-backed rate limiter (survives server restarts).
 */
export function createPersistentRateLimiter(db, { maxAttempts = 10, windowMs = 5 * 60 * 1000 } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rate_limit_buckets (
      bucket_key TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      reset_at INTEGER NOT NULL
    );
  `);

  function purgeExpired() {
    db.prepare('DELETE FROM rate_limit_buckets WHERE reset_at <= ?').run(Date.now());
  }

  return {
    check(key) {
      const now = Date.now();
      const row = db.prepare('SELECT attempts, reset_at FROM rate_limit_buckets WHERE bucket_key = ?').get(String(key));
      if (!row || row.reset_at <= now) return { allowed: true, remaining: maxAttempts, retryAfterSec: 0 };
      if (row.attempts >= maxAttempts) {
        return { allowed: false, remaining: 0, retryAfterSec: Math.ceil((row.reset_at - now) / 1000) };
      }
      return { allowed: true, remaining: Math.max(0, maxAttempts - row.attempts), retryAfterSec: 0 };
    },
    fail(key) {
      const now = Date.now();
      const k = String(key);
      const row = db.prepare('SELECT attempts, reset_at FROM rate_limit_buckets WHERE bucket_key = ?').get(k);
      if (!row || row.reset_at <= now) {
        db.prepare('INSERT INTO rate_limit_buckets (bucket_key, attempts, reset_at) VALUES (?, 1, ?) ON CONFLICT(bucket_key) DO UPDATE SET attempts = 1, reset_at = excluded.reset_at')
          .run(k, now + windowMs);
      } else {
        db.prepare('UPDATE rate_limit_buckets SET attempts = attempts + 1 WHERE bucket_key = ?').run(k);
      }
    },
    reset(key) {
      db.prepare('DELETE FROM rate_limit_buckets WHERE bucket_key = ?').run(String(key));
    },
    purgeExpired
  };
}
