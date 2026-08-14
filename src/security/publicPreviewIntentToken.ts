import { randomBytes } from "node:crypto";

const publicPreviewIntentTokenPattern = /^preview_[A-Za-z0-9_-]{43}$/u;

export function createPublicPreviewIntentToken(): string {
  return `preview_${randomBytes(32).toString("base64url")}`;
}

export function isValidPublicPreviewIntentToken(value: unknown): value is string {
  return typeof value === "string" && publicPreviewIntentTokenPattern.test(value);
}

export function isValidOptionalPublicPreviewIntentToken(value: unknown): boolean {
  return value === undefined || isValidPublicPreviewIntentToken(value);
}
