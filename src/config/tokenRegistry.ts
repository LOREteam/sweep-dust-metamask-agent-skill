import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { SweepDustError } from "../domain/errors.js";
import type { HexAddress, RiskLevel, TokenGovernanceMetadata, TokenMetadata } from "../domain/types.js";
import type { RiskTokenEntry } from "../risk/riskEngine.js";
import { readBoundedUtf8File } from "../storage/boundedFile.js";
import { SUPPORTED_CHAIN_IDS } from "./supportedChains.js";

export const DEFAULT_TOKEN_REGISTRY_PATH = join(process.cwd(), "config", "token-registry.json");

const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const riskLevels = new Set<RiskLevel>(["safe", "unknown", "suspicious", "spam", "unsellable"]);
export const maxTokenRegistryBytes = 4 * 1024 * 1024;
const maxTokenRegistrySignatureBytes = 64 * 1024;
export const maxTokenRegistryKeyBytes = 64 * 1024;

export interface TokenRegistryMetadata {
  sourcePath: string;
  sha256: string;
  tokenCount: number;
  signature: TokenRegistrySignatureMetadata;
}

export interface LoadedTokenRegistry {
  tokens: TokenMetadata[];
  metadata: TokenRegistryMetadata;
}

export interface TokenRegistryRiskSummary {
  safe: number;
  unknown: number;
  suspicious: number;
  spam: number;
  unsellable: number;
  executableByDefault: number;
  blockedByDefault: number;
}

export interface TokenRegistryGovernanceFinding {
  token: HexAddress;
  chainId: number;
  symbol: string;
  message: string;
}

export interface TokenRegistrySignatureOptions {
  publicKeyPem?: string | undefined;
  signaturePath?: string | undefined;
}

export interface TokenRegistrySignatureMetadata {
  verified: boolean;
  alg?: "ed25519";
  signaturePath?: string;
  publicKeyFingerprint?: string;
  registrySha256?: string;
  registryByteLength?: number;
  signedAtUnixSeconds?: number;
}

export function signedTokenRegistryRequiredForExecute(_env: NodeJS.ProcessEnv = process.env): boolean {
  return true;
}

export function assertSignedTokenRegistryForExecute(
  metadata: TokenRegistryMetadata | undefined,
  _env: NodeJS.ProcessEnv,
): void {
  if (metadata?.signature.verified) {
    return;
  }
  throw new SweepDustError("Real execution requires a verified signed token registry", "INVARIANT_FAILED");
}

export function assertTokenRegistryGovernanceForExecute(tokens: TokenMetadata[], _env: NodeJS.ProcessEnv): void {
  const findings = tokenRegistryGovernanceFindings(tokens);
  if (findings.length > 0) {
    throw new SweepDustError("Real execution requires governed executable token registry metadata", "INVARIANT_FAILED", {
      findings,
    });
  }
}

export function loadTokenRegistry(
  filePath = process.env["SWEEP_DUST_TOKEN_REGISTRY_PATH"] || DEFAULT_TOKEN_REGISTRY_PATH,
): TokenMetadata[] {
  return loadTokenRegistryWithMetadata(filePath).tokens;
}

export function loadTokenRegistryWithMetadata(
  filePath = process.env["SWEEP_DUST_TOKEN_REGISTRY_PATH"] || DEFAULT_TOKEN_REGISTRY_PATH,
  signatureOptions?: TokenRegistrySignatureOptions,
  env: NodeJS.ProcessEnv = process.env,
): LoadedTokenRegistry {
  if (!existsSync(filePath)) {
    throw new SweepDustError("Token registry file does not exist", "INVARIANT_FAILED", {
      filePath,
    });
  }

  const rawRegistry = readBoundedUtf8File(filePath, {
    maxBytes: maxTokenRegistryBytes,
    description: "Token registry file",
  });
  const signature = verifyTokenRegistrySignature(rawRegistry, filePath, signatureOptions ?? signatureOptionsFromEnv(filePath, env));
  const tokens = parseTokenRegistry(JSON.parse(rawRegistry));
  return {
    tokens,
    metadata: createTokenRegistryMetadata(tokens, rawRegistry, filePath, signature),
  };
}

export function createTokenRegistryMetadata(
  tokens: TokenMetadata[],
  rawRegistry = JSON.stringify(tokens),
  sourcePath = "in-memory",
  signature: TokenRegistrySignatureMetadata = { verified: false },
): TokenRegistryMetadata {
  return {
    sourcePath,
    sha256: createHash("sha256").update(rawRegistry).digest("hex"),
    tokenCount: tokens.length,
    signature,
  };
}

export function parseTokenRegistry(value: unknown): TokenMetadata[] {
  if (!Array.isArray(value)) {
    throw invalidEntry("Token registry must be a JSON array", value);
  }

  const seen = new Set<string>();
  return value.map((entry) => {
    if (!isRecord(entry)) {
      throw invalidEntry("Invalid token registry entry", entry);
    }

    const chainId = entry["chainId"];
    const token = entry["token"];
    const symbol = entry["symbol"];
    const decimals = entry["decimals"];
    const riskLevel = entry["riskLevel"];
    const riskReasons = entry["riskReasons"];
    const executableByDefault = entry["executableByDefault"];
    const governance = parseGovernanceMetadata(entry);

    if (
      typeof chainId !== "number" ||
      !Number.isSafeInteger(chainId) ||
      chainId <= 0 ||
      typeof token !== "string" ||
      !evmAddressPattern.test(token) ||
      typeof symbol !== "string" ||
      !/^[A-Za-z0-9._-]{1,32}$/.test(symbol) ||
      typeof decimals !== "number" ||
      !Number.isSafeInteger(decimals) ||
      decimals < 0 ||
      decimals > 36
    ) {
      throw invalidEntry("Invalid token registry entry", entry);
    }
    const riskMetadata = parseRiskMetadata(entry);
    if (
      riskMetadata.executableByDefault === true &&
      riskMetadata.riskLevel !== undefined &&
      riskMetadata.riskLevel !== "safe"
    ) {
      throw invalidEntry("Unsafe token registry executable default", entry);
    }

    if (!SUPPORTED_CHAIN_IDS.includes(chainId)) {
      throw new SweepDustError("Unsupported chain id in token registry", "INVARIANT_FAILED", {
        chainId,
        supportedChainIds: SUPPORTED_CHAIN_IDS,
      });
    }

    const normalizedToken = token.toLowerCase() as HexAddress;
    const dedupeKey = `${chainId}:${normalizedToken}`;
    if (seen.has(dedupeKey)) {
      throw new SweepDustError("Duplicate token registry entry", "INVARIANT_FAILED", {
        chainId,
        token: normalizedToken,
      });
    }
    seen.add(dedupeKey);

    const parsedEntry: TokenMetadata = {
      chainId,
      token: normalizedToken,
      symbol,
      decimals,
    };
    if (riskMetadata.riskLevel !== undefined) {
      parsedEntry.riskLevel = riskMetadata.riskLevel;
    }
    if (riskMetadata.riskReasons !== undefined) {
      parsedEntry.riskReasons = [...riskMetadata.riskReasons];
    }
    if (riskMetadata.executableByDefault !== undefined) {
      parsedEntry.executableByDefault = riskMetadata.executableByDefault;
    }
    if (governance !== undefined) {
      parsedEntry.governance = governance;
    }
    return parsedEntry;
  });
}

export function tokenRiskEntries(registry: TokenMetadata[]): RiskTokenEntry[] {
  return registry.map((metadata) => ({
    chainId: metadata.chainId,
    token: metadata.token,
    level: metadata.riskLevel ?? "safe",
    reasons: metadata.riskReasons ?? ["Token is allowlisted"],
    executableByDefault: metadata.executableByDefault ?? (metadata.riskLevel ?? "safe") === "safe",
  }));
}

export function tokenRegistryRiskSummary(tokens: TokenMetadata[]): TokenRegistryRiskSummary {
  const summary: TokenRegistryRiskSummary = {
    safe: 0,
    unknown: 0,
    suspicious: 0,
    spam: 0,
    unsellable: 0,
    executableByDefault: 0,
    blockedByDefault: 0,
  };
  for (const token of tokens) {
    const level = token.riskLevel ?? "safe";
    summary[level] += 1;
    const executable = token.executableByDefault ?? level === "safe";
    if (executable) {
      summary.executableByDefault += 1;
    } else {
      summary.blockedByDefault += 1;
    }
  }
  return summary;
}

export function tokenRegistryGovernanceFindings(tokens: TokenMetadata[]): TokenRegistryGovernanceFinding[] {
  const findings: TokenRegistryGovernanceFinding[] = [];
  for (const token of tokens) {
    const level = token.riskLevel ?? "safe";
    const executable = token.executableByDefault ?? level === "safe";
    if (!executable) {
      continue;
    }
    const prefix = `${token.chainId}:${token.symbol}`;
    if (token.riskLevel !== "safe") {
      findings.push(governanceFinding(token, `${prefix} executable entry must explicitly set riskLevel "safe"`));
    }
    if (token.executableByDefault !== true) {
      findings.push(governanceFinding(token, `${prefix} executable entry must explicitly set executableByDefault true`));
    }
    if (!token.riskReasons || token.riskReasons.length === 0) {
      findings.push(governanceFinding(token, `${prefix} executable entry must include explicit riskReasons`));
    }
    if (!token.governance) {
      findings.push(governanceFinding(token, `${prefix} executable entry must include governance evidence`));
      continue;
    }
    if (!token.governance.reviewedAt) {
      findings.push(governanceFinding(token, `${prefix} executable entry must include governance.reviewedAt`));
    }
    if (!token.governance.reviewer) {
      findings.push(governanceFinding(token, `${prefix} executable entry must include governance.reviewer`));
    }
    if (token.governance.evidence.length === 0) {
      findings.push(governanceFinding(token, `${prefix} executable entry must include governance.evidence`));
    }
    if (!token.governance.rollbackTrigger) {
      findings.push(governanceFinding(token, `${prefix} executable entry must include governance.rollbackTrigger`));
    }
  }
  return findings;
}

export function tokenRegistryCurationFindings(tokens: TokenMetadata[]): TokenRegistryGovernanceFinding[] {
  const findings: TokenRegistryGovernanceFinding[] = [];
  for (const token of tokens) {
    const prefix = `${token.chainId}:${token.symbol}`;
    if (token.executableByDefault === false && token.riskLevel === "safe") {
      findings.push(governanceFinding(token, `${prefix} disabled metadata-only entry must use a non-safe riskLevel`));
    }
    if (token.riskLevel === undefined) {
      findings.push(governanceFinding(token, `${prefix} registry entry must explicitly set riskLevel`));
    }
    if (token.executableByDefault === undefined) {
      findings.push(governanceFinding(token, `${prefix} registry entry must explicitly set executableByDefault`));
    }
    if (!token.riskReasons || token.riskReasons.length === 0) {
      findings.push(governanceFinding(token, `${prefix} registry entry must include explicit riskReasons`));
    }
    if (!token.governance) {
      findings.push(governanceFinding(token, `${prefix} registry entry must include governance evidence`));
      continue;
    }
    if (!token.governance.reviewedAt) {
      findings.push(governanceFinding(token, `${prefix} registry entry must include governance.reviewedAt`));
    }
    if (!token.governance.reviewer) {
      findings.push(governanceFinding(token, `${prefix} registry entry must include governance.reviewer`));
    }
    if (token.governance.evidence.length === 0) {
      findings.push(governanceFinding(token, `${prefix} registry entry must include governance.evidence`));
    }
    if (!token.governance.rollbackTrigger) {
      findings.push(governanceFinding(token, `${prefix} registry entry must include governance.rollbackTrigger`));
    }
  }
  return findings;
}

function governanceFinding(token: TokenMetadata, message: string): TokenRegistryGovernanceFinding {
  return {
    chainId: token.chainId,
    token: token.token,
    symbol: token.symbol,
    message,
  };
}

function parseRiskMetadata(entry: Record<string, unknown>): Pick<
  TokenMetadata,
  "riskLevel" | "riskReasons" | "executableByDefault"
> {
  const riskLevel = entry["riskLevel"];
  const riskReasons = entry["riskReasons"];
  const executableByDefault = entry["executableByDefault"];
  if (
    riskLevel !== undefined &&
    (typeof riskLevel !== "string" || !riskLevels.has(riskLevel as RiskLevel))
  ) {
    throw invalidEntry("Invalid token registry risk metadata", entry);
  }
  if (
    riskReasons !== undefined &&
    (!Array.isArray(riskReasons) ||
      riskReasons.length > 5 ||
      !riskReasons.every(isSafeRiskReason))
  ) {
    throw invalidEntry("Invalid token registry risk metadata", entry);
  }
  if (executableByDefault !== undefined && typeof executableByDefault !== "boolean") {
    throw invalidEntry("Invalid token registry risk metadata", entry);
  }

  return {
    ...(riskLevel === undefined ? {} : { riskLevel: riskLevel as RiskLevel }),
    ...(riskReasons === undefined ? {} : { riskReasons: [...riskReasons] as string[] }),
    ...(executableByDefault === undefined ? {} : { executableByDefault }),
  };
}

function parseGovernanceMetadata(entry: Record<string, unknown>): TokenGovernanceMetadata | undefined {
  const governance = entry["governance"];
  if (governance === undefined) {
    return undefined;
  }
  if (!isRecord(governance)) {
    throw invalidEntry("Invalid token registry governance metadata", entry);
  }

  const reviewedAt = governance["reviewedAt"];
  const reviewer = governance["reviewer"];
  const evidence = governance["evidence"];
  const rollbackTrigger = governance["rollbackTrigger"];
  if (
    typeof reviewedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(reviewedAt) ||
    typeof reviewer !== "string" ||
    !isSafeGovernanceText(reviewer, 80) ||
    !Array.isArray(evidence) ||
    evidence.length === 0 ||
    evidence.length > 8 ||
    !evidence.every((item) => isSafeGovernanceText(item, 180)) ||
    typeof rollbackTrigger !== "string" ||
    !isSafeGovernanceText(rollbackTrigger, 180)
  ) {
    throw invalidEntry("Invalid token registry governance metadata", entry);
  }

  return {
    reviewedAt,
    reviewer,
    evidence: [...evidence],
    rollbackTrigger,
  };
}

function isSafeRiskReason(reason: unknown): reason is string {
  return typeof reason === "string" &&
    reason.trim().length > 0 &&
    reason.length <= 160 &&
    !reason.includes("<") &&
    !reason.includes(">");
}

function isSafeGovernanceText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxLength &&
    !value.includes("<") &&
    !value.includes(">");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidEntry(message: string, entry: unknown): SweepDustError {
  return new SweepDustError(message, "INVARIANT_FAILED", { entry });
}

function signatureOptionsFromEnv(filePath: string, env: NodeJS.ProcessEnv = process.env): TokenRegistrySignatureOptions {
  const publicKeyPem = nonEmptyEnvValue(env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY"]) ??
    readTokenRegistryPublicKeyFile(env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"]);
  return {
    publicKeyPem,
    signaturePath: env["SWEEP_DUST_TOKEN_REGISTRY_SIGNATURE_PATH"] ?? `${filePath}.sig.json`,
  };
}

function nonEmptyEnvValue(value: string | undefined): string | undefined {
  return value?.trim() ? value : undefined;
}

export function readTokenRegistryPublicKeyFile(publicKeyPath: string | undefined): string | undefined {
  if (!publicKeyPath) {
    return undefined;
  }
  return readBoundedUtf8File(publicKeyPath, {
    maxBytes: maxTokenRegistryKeyBytes,
    description: "Token registry public key file",
  });
}

function verifyTokenRegistrySignature(
  rawRegistry: string,
  filePath: string,
  options: TokenRegistrySignatureOptions,
): TokenRegistrySignatureMetadata {
  if (!options.publicKeyPem) {
    return { verified: false };
  }

  const signaturePath = options.signaturePath ?? `${filePath}.sig.json`;
  if (!existsSync(signaturePath)) {
    throw new SweepDustError("Token registry signature file does not exist", "INVARIANT_FAILED", {
      signaturePath,
    });
  }

  const signatureFile = parseSignatureFile(readBoundedUtf8File(signaturePath, {
    maxBytes: maxTokenRegistrySignatureBytes,
    description: "Token registry signature file",
  }), signaturePath);
  const registrySha256 = createHash("sha256").update(rawRegistry).digest("hex");
  const registryByteLength = Buffer.byteLength(rawRegistry);
  if (signatureFile.registrySha256 !== registrySha256) {
    throw new SweepDustError("Token registry signature hash does not match registry bytes", "INVARIANT_FAILED", {
      signaturePath,
      registrySha256,
      signatureRegistrySha256: signatureFile.registrySha256,
    });
  }
  if (signatureFile.registryByteLength !== registryByteLength) {
    throw new SweepDustError("Token registry signature byte length does not match registry bytes", "INVARIANT_FAILED", {
      signaturePath,
      registryByteLength,
      signatureRegistryByteLength: signatureFile.registryByteLength,
    });
  }

  const publicKey = createPublicKey(options.publicKeyPem);
  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new SweepDustError("Token registry public key must use Ed25519", "INVARIANT_FAILED", {
      asymmetricKeyType: publicKey.asymmetricKeyType ?? "unknown",
    });
  }
  const verified = verify(
    null,
    Buffer.from(rawRegistry),
    publicKey,
    Buffer.from(signatureFile.signature, "base64"),
  );
  if (!verified) {
    throw new SweepDustError("Token registry signature verification failed", "INVARIANT_FAILED", {
      signaturePath,
    });
  }

  return {
    verified: true,
    alg: "ed25519",
    signaturePath,
    publicKeyFingerprint: createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex"),
    registrySha256: signatureFile.registrySha256,
    registryByteLength: signatureFile.registryByteLength,
    signedAtUnixSeconds: signatureFile.signedAtUnixSeconds,
  };
}

interface TokenRegistrySignatureFile {
  alg: "ed25519";
  registrySha256: string;
  registryByteLength: number;
  signedAtUnixSeconds: number;
  signature: string;
}

function parseSignatureFile(rawSignatureFile: string, signaturePath: string): TokenRegistrySignatureFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawSignatureFile);
  } catch {
    throw new SweepDustError("Token registry signature file is malformed", "INVARIANT_FAILED", {
      signaturePath,
    });
  }
  if (
    !isRecord(parsed) ||
    parsed["alg"] !== "ed25519" ||
    typeof parsed["registrySha256"] !== "string" ||
    !/^[a-f0-9]{64}$/.test(parsed["registrySha256"]) ||
    typeof parsed["registryByteLength"] !== "number" ||
    !Number.isSafeInteger(parsed["registryByteLength"]) ||
    parsed["registryByteLength"] < 0 ||
    typeof parsed["signedAtUnixSeconds"] !== "number" ||
    !Number.isSafeInteger(parsed["signedAtUnixSeconds"]) ||
    parsed["signedAtUnixSeconds"] <= 0 ||
    typeof parsed["signature"] !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(parsed["signature"])
  ) {
    throw new SweepDustError("Token registry signature file is invalid", "INVARIANT_FAILED", {
      signaturePath,
    });
  }
  return {
    alg: "ed25519",
    registrySha256: parsed["registrySha256"],
    registryByteLength: parsed["registryByteLength"],
    signedAtUnixSeconds: parsed["signedAtUnixSeconds"],
    signature: parsed["signature"],
  };
}
