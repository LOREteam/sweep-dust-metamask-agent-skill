import { createCipheriv, createHash, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  isEncryptedJsonEnvelope,
  parseMaybeEncryptedJson,
  serializeMaybeEncryptedJson,
} from "../src/storage/encryptedJson.js";

const encryptionKey = "test-encryption-key-with-enough-length";
const format = "sweep-dust-test-format";
const options = {
  encryptionKey,
  format,
  missingKeyMessage: "missing key",
  wrongKeyMessage: "wrong key or malformed envelope",
};

describe("encrypted JSON envelope", () => {
  it("writes salted scrypt v2 envelopes and round-trips their contents", () => {
    const first = serializeMaybeEncryptedJson({ secret: "value" }, options);
    const second = serializeMaybeEncryptedJson({ secret: "value" }, options);
    const firstEnvelope = JSON.parse(first);
    const secondEnvelope = JSON.parse(second);

    expect(firstEnvelope).toMatchObject({
      version: 2,
      format,
      encryption: {
        algorithm: "aes-256-gcm",
        kdf: "scrypt",
        n: 16_384,
        r: 8,
        p: 1,
        keyLength: 32,
      },
    });
    expect(firstEnvelope.encryption.salt).not.toBe(secondEnvelope.encryption.salt);
    expect(firstEnvelope.ciphertext).not.toBe(secondEnvelope.ciphertext);
    expect(isEncryptedJsonEnvelope(firstEnvelope, format)).toBe(true);
    expect(parseMaybeEncryptedJson(first, options)).toEqual({ secret: "value" });
  });

  it("binds format and KDF metadata and fails closed on envelope tampering", () => {
    const envelope = JSON.parse(serializeMaybeEncryptedJson({ secret: "value" }, options));
    envelope.format = "other-format";
    expect(() => parseMaybeEncryptedJson(JSON.stringify(envelope), {
      ...options,
      format: "other-format",
    })).toThrow("wrong key or malformed envelope");

    const kdfTampered = JSON.parse(serializeMaybeEncryptedJson({ secret: "value" }, options));
    kdfTampered.encryption.n = 8_192;
    expect(() => parseMaybeEncryptedJson(JSON.stringify(kdfTampered), options))
      .toThrow("wrong key or malformed envelope");
  });

  it("fails closed when the v2 key is missing or incorrect", () => {
    const serialized = serializeMaybeEncryptedJson({ secret: "value" }, options);

    expect(() => parseMaybeEncryptedJson(serialized, {
      format,
      missingKeyMessage: options.missingKeyMessage,
      wrongKeyMessage: options.wrongKeyMessage,
    }))
      .toThrow("missing key");
    expect(() => parseMaybeEncryptedJson(serialized, { ...options, encryptionKey: "different-key-with-enough-length" }))
      .toThrow("wrong key or malformed envelope");
  });

  it("continues to read legacy SHA-256 v1 envelopes", () => {
    const legacy = legacyEnvelope({ secret: "legacy" }, encryptionKey, format);

    expect(isEncryptedJsonEnvelope(legacy, format)).toBe(true);
    expect(parseMaybeEncryptedJson(JSON.stringify(legacy), options)).toEqual({ secret: "legacy" });
  });

  it("rejects plaintext JSON when an encryption key is configured", () => {
    expect(() => parseMaybeEncryptedJson(JSON.stringify({ plaintext: true }), options))
      .toThrow("wrong key or malformed envelope");
    expect(parseMaybeEncryptedJson(JSON.stringify({ plaintext: true }), {
      format,
      missingKeyMessage: options.missingKeyMessage,
      wrongKeyMessage: options.wrongKeyMessage,
    })).toEqual({ plaintext: true });
  });
});

function legacyEnvelope(value: unknown, key: string, envelopeFormat: string): object {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    createHash("sha256").update(key, "utf8").digest(),
    iv,
  );
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final(),
  ]);
  return {
    version: 1,
    format: envelopeFormat,
    encryption: {
      algorithm: "aes-256-gcm",
      kdf: "sha256",
      iv: iv.toString("base64url"),
      tag: cipher.getAuthTag().toString("base64url"),
    },
    ciphertext: ciphertext.toString("base64url"),
  };
}
