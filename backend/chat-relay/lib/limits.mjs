// Per-user message limits. Every chat write reaches Core as ONE principal (the relay key), so
// one sender must not be able to spend the whole app's request budget.

/** A token bucket per user: `burst` messages at once, refilled at `perMinute`. */
export function createLimiter({ perMinute = 30, burst = 10, now = Date.now } = {}) {
  const buckets = new Map();
  const rate = perMinute / 60_000;
  return {
    take(userId) {
      const t = now();
      const b = buckets.get(userId) ?? { tokens: burst, at: t };
      b.tokens = Math.min(burst, b.tokens + (t - b.at) * rate);
      b.at = t;
      buckets.set(userId, b);
      if (b.tokens >= 1) {
        b.tokens -= 1;
        return { ok: true };
      }
      return { ok: false, retryAfter: Math.ceil((1 - b.tokens) / rate / 1000) };
    },
  };
}
