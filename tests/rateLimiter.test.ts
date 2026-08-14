import { describe, expect, it } from "vitest";

import { createLocalRateLimiter } from "../src/server/rateLimiter.js";

describe("createLocalRateLimiter", () => {
  it("allows requests up to the configured per-minute limit", () => {
    const limiter = createLocalRateLimiter({ limitPerMinute: 2, nowMs: () => 1_000 });

    expect(limiter.check("127.0.0.1")).toEqual({ allowed: true });
    expect(limiter.check("127.0.0.1")).toEqual({ allowed: true });
    expect(limiter.check("127.0.0.1")).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    });
  });

  it("resets a client bucket after the window passes", () => {
    let nowMs = 1_000;
    const limiter = createLocalRateLimiter({ limitPerMinute: 1, nowMs: () => nowMs });

    expect(limiter.check("127.0.0.1")).toEqual({ allowed: true });
    expect(limiter.check("127.0.0.1")).toEqual({
      allowed: false,
      retryAfterSeconds: 60,
    });

    nowMs += 60_000;

    expect(limiter.check("127.0.0.1")).toEqual({ allowed: true });
  });

  it("is disabled when the configured limit is not positive", () => {
    const limiter = createLocalRateLimiter({ limitPerMinute: 0, nowMs: () => 1_000 });

    expect(limiter.check("127.0.0.1")).toEqual({ allowed: true });
    expect(limiter.check("127.0.0.1")).toEqual({ allowed: true });
  });

  it("starts a fresh window when the supplied clock moves backwards", () => {
    let nowMs = 10_000;
    const limiter = createLocalRateLimiter({ limitPerMinute: 1, nowMs: () => nowMs });

    expect(limiter.check("127.0.0.1")).toEqual({ allowed: true });
    expect(limiter.check("127.0.0.1")).toEqual({ allowed: false, retryAfterSeconds: 60 });

    nowMs = 5_000;

    expect(limiter.check("127.0.0.1")).toEqual({ allowed: true });
  });

  it("rejects invalid limits and non-finite clocks", () => {
    expect(() => createLocalRateLimiter({ limitPerMinute: Number.NaN }))
      .toThrow("non-negative safe integer");
    const limiter = createLocalRateLimiter({ limitPerMinute: 1, nowMs: () => Number.NaN });
    expect(() => limiter.check("127.0.0.1")).toThrow("clock must be finite");
  });
});
