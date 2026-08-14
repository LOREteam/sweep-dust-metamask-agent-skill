import { SweepDustError } from "../domain/errors.js";

const minLocalApiTokenLength = 32;

export function localApiTokenFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fallback: string,
): string {
  const configured = env["SWEEP_DUST_API_TOKEN"]?.trim();
  if (!configured) {
    return fallback;
  }
  validateConfiguredLocalApiTokenValue(configured);
  return configured;
}

export function validateConfiguredLocalApiToken(
  env: NodeJS.ProcessEnv = process.env,
): { configured: boolean } {
  const configured = env["SWEEP_DUST_API_TOKEN"]?.trim();
  if (!configured) {
    return { configured: false };
  }
  validateConfiguredLocalApiTokenValue(configured);
  return { configured: true };
}

function validateConfiguredLocalApiTokenValue(value: string): void {
  if (value.length < minLocalApiTokenLength) {
    throw new SweepDustError(
      "SWEEP_DUST_API_TOKEN must be at least 32 characters",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_API_TOKEN" },
    );
  }
  if (/\s/.test(value)) {
    throw new SweepDustError(
      "SWEEP_DUST_API_TOKEN must not contain whitespace",
      "INVARIANT_FAILED",
      { env: "SWEEP_DUST_API_TOKEN" },
    );
  }
}
