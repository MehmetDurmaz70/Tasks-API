// Mehmet Durmaz, 2024502045

interface FailEntry {
  count: number;
  resetAt: number;
}

/**
 * In-memory per-email failed-login rate limiter (Bonus 15).
 * Blocks after `maxFailures` within `windowMs` and reports `Retry-After` in seconds.
 */
export class LoginRateLimiter {
  #fails = new Map<string, FailEntry>();
  #maxFailures: number;
  #windowMs: number;

  constructor(maxFailures = 5, windowMs = 60_000) {
    this.#maxFailures = maxFailures;
    this.#windowMs = windowMs;
  }

  check(
    email: string,
    now = Date.now(),
  ): { blocked: boolean; retryAfterSeconds: number } {
    const key = email.toLowerCase();
    const entry = this.#fails.get(key);
    if (!entry) return { blocked: false, retryAfterSeconds: 0 };
    if (entry.resetAt <= now) {
      this.#fails.delete(key);
      return { blocked: false, retryAfterSeconds: 0 };
    }
    if (entry.count >= this.#maxFailures) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      return { blocked: true, retryAfterSeconds };
    }
    return { blocked: false, retryAfterSeconds: 0 };
  }

  recordFailure(email: string, now = Date.now()): void {
    const key = email.toLowerCase();
    const entry = this.#fails.get(key);
    if (!entry || entry.resetAt <= now) {
      this.#fails.set(key, { count: 1, resetAt: now + this.#windowMs });
    } else {
      entry.count += 1;
    }
  }

  reset(email: string): void {
    this.#fails.delete(email.toLowerCase());
  }
}
