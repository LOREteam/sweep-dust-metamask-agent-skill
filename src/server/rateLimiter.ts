import { performance } from "node:perf_hooks";

export interface LocalRateLimiter {
  check(clientKey: string): { allowed: true } | { allowed: false; retryAfterSeconds: number };
}

interface CreateLocalRateLimiterInput {
  limitPerMinute: number;
  nowMs?: () => number;
}

interface Bucket {
  windowStartedMs: number;
  count: number;
}

const windowMs = 60_000;
const maxBuckets = 1_024;

export function createLocalRateLimiter(input: CreateLocalRateLimiterInput): LocalRateLimiter {
  const limit = Math.floor(input.limitPerMinute);
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new RangeError("Local rate limit must be a non-negative safe integer");
  }
  const nowMs = input.nowMs ?? (() => performance.now());
  const buckets = new Map<string, Bucket>();

  return {
    check(clientKey: string) {
      if (limit <= 0) {
        return { allowed: true };
      }

      const now = nowMs();
      if (!Number.isFinite(now)) {
        throw new RangeError("Local rate limiter clock must be finite");
      }
      const existing = buckets.get(clientKey);
      if (!existing || now < existing.windowStartedMs || now - existing.windowStartedMs >= windowMs) {
        if (!existing && buckets.size >= maxBuckets) {
          pruneExpiredBuckets(buckets, now);
          while (buckets.size >= maxBuckets) {
            const oldest = buckets.keys().next().value;
            if (oldest === undefined) {
              break;
            }
            buckets.delete(oldest);
          }
        }
        buckets.set(clientKey, { windowStartedMs: now, count: 1 });
        return { allowed: true };
      }

      if (existing.count >= limit) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - existing.windowStartedMs)) / 1_000)),
        };
      }

      existing.count += 1;
      return { allowed: true };
    },
  };
}

function pruneExpiredBuckets(buckets: Map<string, Bucket>, now: number): void {
  for (const [key, bucket] of buckets) {
    if (now < bucket.windowStartedMs || now - bucket.windowStartedMs >= windowMs) {
      buckets.delete(key);
    }
  }
}
