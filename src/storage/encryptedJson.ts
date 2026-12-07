import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";

export interface EncryptedJsonOptions {
  encryptionKey?: string;
  format: string;
  missingKeyMessage: string;
  wrongKeyMessage: string;
}

interface EncryptedJsonEnvelopeV1 {
  version: 1;
  format: string;
  encryption: {
    algorithm: "aes-256-gcm";
    kdf: "sha256";
    iv: string;
    tag: string;
  };
  ciphertext: string;
}

interface EncryptedJsonEnvelopeV2 {
  version: 2;
  format: string;
  encryption: {
    algorithm: "aes-256-gcm";
    kdf: "scrypt";
    salt: string;
    iv: string;
    tag: string;
    n: 16384;
    r: 8;
    p: 1;
    keyLength: 32;
  };
  ciphertext: string;
}

type EncryptedJsonEnvelope = EncryptedJsonEnvelopeV1 | EncryptedJsonEnvelopeV2;

const scryptN = 16_384;
const scryptR = 8;
const scryptP = 1;
const encryptionKeyLength = 32;
const scryptMaxMemoryBytes = 64 * 1024 * 1024;

export function serializeMaybeEncryptedJson(value: unknown, options: EncryptedJsonOptions): string {
  const plaintext = JSON.stringify(value);
  if (options.encryptionKey === undefined) {
    return plaintext;
  }
  return JSON.stringify(encryptJson(plaintext, options.encryptionKey, options.format));
}

export function parseMaybeEncryptedJson(raw: string, options: EncryptedJsonOptions): unknown {
  if (options.encryptionKey !== undefined) {
    assertUsableEncryptionKey(options.encryptionKey);
  }
  const parsed = JSON.parse(raw) as unknown;
  if (!isEncryptedJsonEnvelope(parsed, options.format)) {
    if (options.encryptionKey !== undefined || looksLikeEncryptedJsonEnvelope(parsed)) {
      throw new Error(options.wrongKeyMessage);
    }
    return parsed;
  }
  return JSON.parse(decryptJson(parsed, options)) as unknown;
}

function encryptJson(
  plaintext: string,
  encryptionKey: string,
  format: string,
): EncryptedJsonEnvelopeV2 {
  assertUsableEncryptionKey(encryptionKey);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const encryption = {
    algorithm: "aes-256-gcm" as const,
    kdf: "scrypt" as const,
    salt: salt.toString("base64url"),
    iv: iv.toString("base64url"),
    tag: "",
    n: scryptN as 16384,
    r: scryptR as 8,
    p: scryptP as 1,
    keyLength: encryptionKeyLength as 32,
  };
  const cipher = createCipheriv("aes-256-gcm", deriveScryptEncryptionKey(encryptionKey, salt), iv);
  cipher.setAAD(encryptionAad(2, format, encryption));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    version: 2,
    format,
    encryption: {
      ...encryption,
      tag: tag.toString("base64url"),
    },
    ciphertext: ciphertext.toString("base64url"),
  };
}

function decryptJson(envelope: EncryptedJsonEnvelope, options: EncryptedJsonOptions): string {
  if (!options.encryptionKey) {
    throw new Error(options.missingKeyMessage);
  }
  assertUsableEncryptionKey(options.encryptionKey);
  try {
    const key = envelope.version === 2
      ? deriveScryptEncryptionKey(options.encryptionKey, Buffer.from(envelope.encryption.salt, "base64url"))
      : deriveLegacyEncryptionKey(options.encryptionKey);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(envelope.encryption.iv, "base64url"),
    );
    if (envelope.version === 2) {
      decipher.setAAD(encryptionAad(2, envelope.format, envelope.encryption));
    }
    decipher.setAuthTag(Buffer.from(envelope.encryption.tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error(options.wrongKeyMessage);
  }
}

function deriveLegacyEncryptionKey(encryptionKey: string): Buffer {
  return createHash("sha256").update(encryptionKey, "utf8").digest();
}

function deriveScryptEncryptionKey(encryptionKey: string, salt: Buffer): Buffer {
  return scryptSync(encryptionKey, salt, encryptionKeyLength, {
    N: scryptN,
    r: scryptR,
    p: scryptP,
    maxmem: scryptMaxMemoryBytes,
  });
}

function encryptionAad(
  version: 2,
  format: string,
  encryption: Pick<EncryptedJsonEnvelopeV2["encryption"], "algorithm" | "kdf" | "n" | "r" | "p" | "keyLength">,
): Buffer {
  return Buffer.from(JSON.stringify({
    version,
    format,
    algorithm: encryption.algorithm,
    kdf: encryption.kdf,
    n: encryption.n,
    r: encryption.r,
    p: encryption.p,
    keyLength: encryption.keyLength,
  }), "utf8");
}

function assertUsableEncryptionKey(encryptionKey: string): void {
  if (encryptionKey.trim().length < 16) {
    throw new Error("SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY must be at least 16 characters");
  }
}

export function isEncryptedJsonEnvelope(value: unknown, format?: string): value is EncryptedJsonEnvelope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as {
    version?: unknown;
    format?: unknown;
    encryption?: unknown;
    ciphertext?: unknown;
  };
  if (
    (record.version !== 1 && record.version !== 2) ||
    typeof record.format !== "string" ||
    (format !== undefined && record.format !== format) ||
    typeof record.ciphertext !== "string" ||
    typeof record.encryption !== "object" ||
    record.encryption === null ||
    Array.isArray(record.encryption)
  ) {
    return false;
  }
  const encryption = record.encryption as Record<string, unknown>;
  if (
    typeof encryption.iv !== "string" ||
    typeof encryption.tag !== "string" ||
    !isBase64UrlBytes(encryption.iv, 12) ||
    !isBase64UrlBytes(encryption.tag, 16)
  ) {
    return false;
  }
  if (record.version === 1) {
    return (
      encryption.algorithm === "aes-256-gcm" &&
      encryption.kdf === "sha256"
    );
  }
  return (
    encryption.algorithm === "aes-256-gcm" &&
    encryption.kdf === "scrypt" &&
    typeof encryption.salt === "string" &&
    isBase64UrlBytes(encryption.salt, 16) &&
    encryption.n === scryptN &&
    encryption.r === scryptR &&
    encryption.p === scryptP &&
    encryption.keyLength === encryptionKeyLength
  );
}

function isBase64UrlBytes(value: string, expectedBytes: number): boolean {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) {
    return false;
  }
  try {
    const decoded = Buffer.from(value, "base64url");
    return decoded.byteLength === expectedBytes && decoded.toString("base64url") === value;
  } catch {
    return false;
  }
}

function looksLikeEncryptedJsonEnvelope(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return "ciphertext" in record && "encryption" in record && "format" in record;
}
