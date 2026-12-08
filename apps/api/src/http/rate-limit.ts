/**
 * In-memory fixed-window rate limiting. One process serves the app, so memory is enough; a restart
 * forgets the counts, which only ever errs towards letting someone through.
 */

import type { Context } from 'hono';
import { ApiError } from '../errors.ts';

export interface RateRule {
  limit: number;
  windowMs: number;
}

export interface RateLimits {
  /** State-changing API requests, per person. */
  writes: RateRule;
  /** Sign-in, callback, code exchange and dev sign-in, per IP. */
  signIn: RateRule;
  /** Location reports, per person. Left out, `DEFAULT_RATE_LIMITS.location` applies. */
  location?: RateRule;
}

// A phone reports when the app opens and when someone asks it to; this is many times that.
const LOCATION_RULE: RateRule = { limit: 20, windowMs: 10 * 60_000 };

export const DEFAULT_RATE_LIMITS: RateLimits & { location: RateRule } = {
  writes: { limit: 120, windowMs: 60_000 },
  signIn: { limit: 30, windowMs: 60_000 },
  location: LOCATION_RULE,
};

export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly rule: RateRule,
    private readonly now: () => number,
  ) {}

  /** Counts one hit for `key`. False when the key is over its limit in the current window. */
  hit(key: string): boolean {
    const now = this.now();
    let window = this.windows.get(key);
    if (!window || now - window.start >= this.rule.windowMs) {
      window = { start: now, count: 0 };
      this.windows.set(key, window);
      if (this.windows.size > 50_000) this.sweep(now);
    }
    window.count++;
    return window.count <= this.rule.limit;
  }

  /** Throws `RateLimited` when over the limit. */
  check(key: string): void {
    if (!this.hit(key)) throw new ApiError('RateLimited', 'You are doing that too often. Wait a minute and try again.');
  }

  private sweep(now: number): void {
    for (const [key, window] of this.windows) {
      if (now - window.start >= this.rule.windowMs) this.windows.delete(key);
    }
  }
}

/**
 * The client's IP. Fly puts the real one in `Fly-Client-IP`; elsewhere the first `X-Forwarded-For`
 * hop is used. Only for rate limiting, never for authorization.
 */
export function clientIp(c: Context): string {
  return (
    c.req.header('fly-client-ip')?.trim() ||
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    c.req.header('x-real-ip')?.trim() ||
    'local'
  );
}
