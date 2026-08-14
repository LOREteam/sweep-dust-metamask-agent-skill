import { createHash, createPrivateKey, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { readBoundedRegularFile } from "../storage/boundedFile.js";
import { maxTokenRegistryBytes } from "./tokenRegistry.js";

export interface SignTokenRegistryFileInput {
  registryPath: string;
  signaturePath: string;
  privateKeyPem: string;
  signedAtUnixSeconds?: number;
}

export interface SignTokenRegistryFileResult {
  registryPath: string;
  signaturePath: string;
  alg: "ed25519";
  sha256: string;
  byteLength: number;
  signedAtUnixSeconds: number;
}

export function signTokenRegistryFile(input: SignTokenRegistryFileInput): SignTokenRegistryFileResult {
  const rawRegistry = readBoundedRegularFile(input.registryPath, {
    maxBytes: maxTokenRegistryBytes,
    description: "Token registry file",
  });
  const privateKey = createPrivateKey(input.privateKeyPem);
  const signature = sign(null, rawRegistry, privateKey).toString("base64");
  const sha256 = createHash("sha256").update(rawRegistry).digest("hex");
  const signedAtUnixSeconds = input.signedAtUnixSeconds ?? Math.floor(Date.now() / 1000);

  mkdirSync(dirname(input.signaturePath), { recursive: true });
  writeFileSync(
    input.signaturePath,
    `${JSON.stringify({
      alg: "ed25519",
      registrySha256: sha256,
      registryByteLength: rawRegistry.byteLength,
      signedAtUnixSeconds,
      signature,
    }, null, 2)}\n`,
    "utf8",
  );

  return {
    registryPath: input.registryPath,
    signaturePath: input.signaturePath,
    alg: "ed25519",
    sha256,
    byteLength: rawRegistry.byteLength,
    signedAtUnixSeconds,
  };
}
