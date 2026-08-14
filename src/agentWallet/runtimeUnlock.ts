/**
 * Narrow boundary for the password held by the local BYOK runtime. Callers
 * must never serialize, log, or expose the returned value.
 */
export function encryptedByokRuntimePassword(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const password = env.MM_PASSWORD;
  return typeof password === "string" && password.trim().length > 0 ? password : undefined;
}

export function hasEncryptedByokRuntimeUnlock(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return encryptedByokRuntimePassword(env) !== undefined;
}
