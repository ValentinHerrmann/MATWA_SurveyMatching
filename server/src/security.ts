import type { Context } from 'hono';
import type { Config } from './config';

// ---------------------------------------------------------------------------------------------
// Rate limiting (fixed window, in-memory, size-capped LRU)
// ---------------------------------------------------------------------------------------------

interface Bucket {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();
  constructor(
    private readonly now: () => number,
    private readonly maxEntries = 50_000,
  ) {}

  /** Returns remaining seconds until reset if the limit is exceeded, otherwise 0. Does not count. */
  check(key: string, limit: number): number {
    const b = this.buckets.get(key);
    const t = this.now();
    if (!b || b.resetAt <= t) return 0;
    return b.count >= limit ? Math.ceil((b.resetAt - t) / 1000) : 0;
  }

  hit(key: string, windowMs: number): void {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b || b.resetAt <= t) {
      b = { count: 0, resetAt: t + windowMs };
    }
    b.count++;
    this.buckets.delete(key);
    this.buckets.set(key, b);
    if (this.buckets.size > this.maxEntries) {
      const oldest = this.buckets.keys().next().value;
      if (oldest !== undefined) this.buckets.delete(oldest);
    }
  }

  /** Check and count in one step. Returns retry-after seconds if limited. */
  consume(key: string, limit: number, windowMs: number): number {
    const r = this.check(key, limit);
    if (r > 0) return r;
    this.hit(key, windowMs);
    return 0;
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  sweep(): void {
    const t = this.now();
    for (const [k, b] of this.buckets) if (b.resetAt <= t) this.buckets.delete(k);
  }
}

export const LIMITS = {
  create: { limit: 5, windowMs: 3_600_000 },
  adminLoginIp: { limit: 30, windowMs: 600_000 },
  demoLoginIp: { limit: 300, windowMs: 600_000 },
  codeFailIpSurvey: { limit: 30, windowMs: 600_000 },
  codeFailSurvey: { limit: 300, windowMs: 600_000 },
  submitIp: { limit: 120, windowMs: 600_000 },
  pinMaxFails: 5,
  pinLockMs: 15 * 60_000,
} as const;

// ---------------------------------------------------------------------------------------------
// Client IP
// ---------------------------------------------------------------------------------------------

/**
 * The reverse proxy (Caddy) sets a trusted header (default X-Client-IP) derived from CF-Connecting-IP only for
 * requests coming from Cloudflare ranges. The container port must only be reachable from the proxy.
 */
export function clientIp(c: Context, config: Config): string {
  if (config.clientIpHeader) {
    const h = c.req.header(config.clientIpHeader);
    if (h) return h.split(',')[0]!.trim().slice(0, 64);
  }
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? 'unknown';
}

// ---------------------------------------------------------------------------------------------
// Turnstile
// ---------------------------------------------------------------------------------------------

export type TurnstileVerifier = (token: string, ip: string) => Promise<boolean>;

export function createTurnstileVerifier(config: Config, fetchImpl: typeof fetch = fetch): TurnstileVerifier | null {
  if (!config.turnstileSecret) return null;
  return async (token, ip) => {
    if (!token || token.length > 2048) return false;
    try {
      const body = new URLSearchParams({ secret: config.turnstileSecret, response: token, remoteip: ip });
      const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { success?: boolean; hostname?: string; action?: string };
      return data.success === true && data.hostname === config.publicHost && (data.action === undefined || data.action === 'create');
    } catch {
      return false; // fail closed
    }
  };
}

// ---------------------------------------------------------------------------------------------
// Security headers
// ---------------------------------------------------------------------------------------------

export function appCsp(config: Config, scriptHashes: string[]): string {
  const matws = new URL(config.matwsUrl).origin;
  const hashes = scriptHashes.map((h) => `'${h}'`).join(' ');
  return [
    "default-src 'self'",
    `script-src 'self' ${hashes} https://challenges.cloudflare.com`.replace(/\s+/g, ' '),
    `connect-src 'self' ${matws}`,
    "frame-src 'self' https://challenges.cloudflare.com",
    "img-src 'self' data: blob: https:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function baseSecurityHeaders(): Record<string, string> {
  return {
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  };
}
