import { describe, expect, it } from "vitest";

import {
  createPublicPreviewIntentToken,
  isValidOptionalPublicPreviewIntentToken,
  isValidPublicPreviewIntentToken,
} from "../src/security/publicPreviewIntentToken.js";

describe("public Preview intent token helpers", () => {
  it("generates the exact local UI transport token shape accepted by validators", () => {
    const token = createPublicPreviewIntentToken();

    expect(token).toMatch(/^preview_[A-Za-z0-9_-]{43}$/u);
    expect(isValidPublicPreviewIntentToken(token)).toBe(true);
    expect(isValidOptionalPublicPreviewIntentToken(token)).toBe(true);
  });

  it("rejects missing, short, long, or credential-shaped values", () => {
    expect(isValidPublicPreviewIntentToken(undefined)).toBe(false);
    expect(isValidOptionalPublicPreviewIntentToken(undefined)).toBe(true);
    expect(isValidPublicPreviewIntentToken(`preview_${"a".repeat(42)}`)).toBe(false);
    expect(isValidPublicPreviewIntentToken(`preview_${"a".repeat(44)}`)).toBe(false);
    expect(isValidPublicPreviewIntentToken("private key hunter2")).toBe(false);
  });
});
