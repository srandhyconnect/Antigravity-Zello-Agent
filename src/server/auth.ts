import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ServerEnv } from './env.js';

export const SESSION_COOKIE_NAME = 'mz_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILED_LOGINS_PER_IP = 5;
export const MAX_FAILED_LOGINS_GLOBAL = 20;
const MAX_RATE_BUCKETS = 5000;

interface RateBucket {
  count: number;
  resetAt: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
  scope?: 'ip' | 'global';
}

export class LoginRateLimiter {
  private readonly ipBuckets = new Map<string, RateBucket>();
  private globalBucket: RateBucket | null = null;

  constructor(
    private readonly maxPerIp = MAX_FAILED_LOGINS_PER_IP,
    private readonly maxGlobal = MAX_FAILED_LOGINS_GLOBAL,
    private readonly windowMs = LOGIN_RATE_WINDOW_MS
  ) {}

  private pruneExpired(now: number): void {
    if (this.globalBucket && this.globalBucket.resetAt <= now) {
      this.globalBucket = null;
    }
    if (this.ipBuckets.size < 200) return;
    for (const [key, bucket] of this.ipBuckets) {
      if (bucket.resetAt <= now) {
        this.ipBuckets.delete(key);
      }
    }
    while (this.ipBuckets.size >= MAX_RATE_BUCKETS) {
      const oldestKey = this.ipBuckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.ipBuckets.delete(oldestKey);
    }
  }

  check(ip: string): RateLimitResult {
    const now = Date.now();
    if (this.globalBucket && this.globalBucket.resetAt > now && this.globalBucket.count >= this.maxGlobal) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((this.globalBucket.resetAt - now) / 1000)),
        scope: 'global'
      };
    }

    const bucket = this.ipBuckets.get(ip);
    if (!bucket || bucket.resetAt <= now) {
      if (bucket) this.ipBuckets.delete(ip);
      return { allowed: true, retryAfterSec: 0 };
    }
    if (bucket.count >= this.maxPerIp) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
        scope: 'ip'
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(ip: string): void {
    const now = Date.now();
    this.pruneExpired(now);

    const bucket = this.ipBuckets.get(ip);
    if (!bucket || bucket.resetAt <= now) {
      this.ipBuckets.set(ip, { count: 1, resetAt: now + this.windowMs });
    } else {
      bucket.count += 1;
    }

    if (!this.globalBucket || this.globalBucket.resetAt <= now) {
      this.globalBucket = { count: 1, resetAt: now + this.windowMs };
    } else {
      this.globalBucket.count += 1;
    }
  }

  clearIp(ip: string): void {
    this.ipBuckets.delete(ip);
  }
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, RateBucket>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  consume(key: string): RateLimitResult {
    const now = Date.now();
    if (this.buckets.size >= 200) {
      for (const [k, b] of this.buckets) {
        if (b.resetAt <= now) this.buckets.delete(k);
      }
      while (this.buckets.size >= MAX_RATE_BUCKETS) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }

    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }

    if (bucket.count >= this.maxRequests) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
        scope: 'ip'
      };
    }

    bucket.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }
}

const defaultLoginRateLimiter = new LoginRateLimiter();

export function verifyAdminPassword(candidate: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function createSessionToken(appSecret: string): string {
  const exp = Date.now() + SESSION_TTL_MS;
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = `${exp}.${nonce}`;
  const sig = crypto.createHmac('sha256', appSecret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string | undefined, appSecret: string): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now() || !nonce || !sig) return false;

  const payload = `${expStr}.${nonce}`;
  const expectedSig = crypto.createHmac('sha256', appSecret).update(payload).digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function checkLoginRateLimit(ip: string): RateLimitResult {
  return defaultLoginRateLimiter.check(ip);
}

export function recordFailedLogin(ip: string): void {
  defaultLoginRateLimiter.recordFailure(ip);
}

export function clearLoginFailures(ip: string): void {
  defaultLoginRateLimiter.clearIp(ip);
}

export function makeRequireAuth(env: ServerEnv) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    const token = request.cookies[SESSION_COOKIE_NAME];
    if (!verifySessionToken(token, env.appSecret)) {
      return reply.code(401).send({ error: 'Authentication required.' });
    }
  };
}
