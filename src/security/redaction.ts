const unsafePlaintextMarkers = [
  "seedphrase",
  "recoveryphrase",
  "secret",
  "password",
  "mnemonic",
  "privatekey",
  "quoteid",
  "pollingid",
  "requestid",
  "txhash",
  "transactionhash",
  "apikey",
  "accesstoken",
  "refreshtoken",
  "authorization",
  "bearer",
  "hunter2",
] as const;

const unsafeCredentialPatterns = [
  /\b(?:api[\s_-]?key|api[\s_-]?token|access[\s_-]?token|refresh[\s_-]?token|auth[\s_-]?token|session[\s_-]?token|token)\s*[:=]\s*\S+/i,
  /\bauthorization\s*:\s*\S+/i,
  /\bbearer\s+\S+/i,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/,
  /\bwhsec_[A-Za-z0-9]{8,}\b/,
  /\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/,
  /\bpreview_[A-Za-z0-9_-]{32,}\b/,
  /\b0x[0-9a-fA-F]{64}\b/,
  /\b0x[0-9a-fA-F]{40}\b/,
  /\b[0-9a-fA-F]{64}\b/,
] as const;

export function containsUnsafeLogText(value: string): boolean {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return unsafePlaintextMarkers.some((marker) => normalized.includes(marker)) ||
    unsafeCredentialPatterns.some((pattern) => pattern.test(value));
}

export function containsAgentWalletIdentifierText(value: string): boolean {
  return /\bquote\s+(?:id\s+)?[A-Za-z0-9._:-]{4,256}\b/i.test(value) ||
    /\bpolling\s+(?:id\s+)?[A-Za-z0-9._:-]{4,256}\b/i.test(value) ||
    /\brequest\s+[A-Za-z0-9._:-]{4,256}\b/i.test(value) ||
    /\brequest[\s_-]*id\s*[:=]\s*[A-Za-z0-9._:-]{4,256}\b/i.test(value);
}
