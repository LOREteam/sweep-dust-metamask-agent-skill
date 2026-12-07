import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import type {
  BalanceScanCoverage,
  DustBalance,
  HexAddress,
  NativeBalance,
  SweepPlan,
} from "../domain/types.js";
import { isBoundedUnsignedDecimalString } from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import { validateStoredSweepPlan } from "../executor/executionPlanValidator.js";
import { compareDecimalStrings } from "../planner/profitability.js";
import { SUPPORTED_CHAINS } from "../config/chains.js";
import { SUPPORTED_CHAIN_IDS } from "../config/supportedChains.js";
import { NATIVE_TOKEN_FILTER_ADDRESS } from "../config/tokenFilters.js";
import type { SweepPreview } from "../output/sweepPresenter.js";
import type { SweepPipelineSettings } from "../service/sweepPipeline.js";
import type { AgentWalletInventoryStats } from "../scanner/scanner.js";
import type { PreviewIntent } from "../security/previewIntent.js";
import { previewIntentTokenHash } from "../security/previewIntent.js";
import { isValidOptionalPublicPreviewIntentToken } from "../security/publicPreviewIntentToken.js";
import { parseMaybeEncryptedJson, serializeMaybeEncryptedJson } from "../storage/encryptedJson.js";
import { readBoundedRegularFile } from "../storage/boundedFile.js";
import { hardenPrivateLocalPath } from "../storage/privateLocalPath.js";

export interface LocalPreviewSessionRecord {
  schemaVersion: 2;
  runtimeBindingHash: string;
  publicPreviewIntentToken?: string;
  previewIntent: PreviewIntent;
  settings: SweepPipelineSettings;
  plan: SweepPlan;
  preview: SweepPreview;
  tokenRegistryHash: string;
  consent: Record<string, unknown>;
  consentAuthorization?: LocalPreviewConsentAuthorization;
  assetSelection?: LocalPreviewAssetSelection[];
  inventorySnapshot?: LocalPreviewInventorySnapshot;
  previewMode?: "inventory" | "quote";
  autoMaxTotalSweepUsd?: boolean;
  autoNativeGasReserveUsd?: boolean;
  createdAtUnixSeconds: number;
  expiresAtUnixSeconds: number;
}

export interface LocalPreviewConsentAuthorization {
  proofHash: string;
  issuedAtUnixSeconds: number;
  expiresAtUnixSeconds: number;
}

export interface LocalPreviewAssetSelection {
  kind: "erc20" | "native";
  selectionId: string;
  chainId: number;
  token: HexAddress;
}

export interface LocalPreviewInventorySnapshot {
  account: HexAddress;
  sourceChainIds: number[];
  nativeChainIds: number[];
  maxDustUsdPerToken: string;
  balances: DustBalance[];
  nativeBalances: NativeBalance[];
  scanCoverage?: BalanceScanCoverage;
  inventoryStats?: AgentWalletInventoryStats;
}

export interface LocalPreviewSessionStoreOptions {
  directory: string;
  encryptionKey: string;
  runtimeBindingHash: string;
  maxSessions?: number;
  maxFileBytes?: number;
}

export interface LocalPreviewSessionReservation {
  record: LocalPreviewSessionRecord;
  commit(): void;
  rollback(): void;
}

const sessionFormat = "sweep-dust-preview-session-v1";
const defaultMaxSessions = 50;
const defaultMaxFileBytes = 4 * 1024 * 1024;
const maxPreviewSessionTtlSeconds = 60 * 60;
const maxPreviewSessionClockSkewSeconds = 30;
const maxConsentAuthorizationTtlSeconds = 5 * 60;

export class LocalPreviewSessionStore {
  private readonly maxSessions: number;
  private readonly maxFileBytes: number;

  constructor(private readonly options: LocalPreviewSessionStoreOptions) {
    if (options.encryptionKey.trim().length < 16) {
      throw new SweepDustError("Local Preview session encryption is not configured", "INVARIANT_FAILED");
    }
    if (!/^[a-f0-9]{64}$/u.test(options.runtimeBindingHash)) {
      throw new SweepDustError("Local Preview runtime binding is invalid", "INVARIANT_FAILED");
    }
    this.maxSessions = options.maxSessions ?? defaultMaxSessions;
    this.maxFileBytes = options.maxFileBytes ?? defaultMaxFileBytes;
    if (!Number.isSafeInteger(this.maxSessions) || this.maxSessions <= 0) {
      throw new SweepDustError("Local Preview session limit is invalid", "INVARIANT_FAILED");
    }
    if (!Number.isSafeInteger(this.maxFileBytes) || this.maxFileBytes < 1_024) {
      throw new SweepDustError("Local Preview session file limit is invalid", "INVARIANT_FAILED");
    }
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    const directoryStats = lstatSync(options.directory);
    if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) {
      throw new SweepDustError("Local Preview session directory is invalid", "INVARIANT_FAILED");
    }
    hardenPrivateLocalPath(options.directory, "directory");
  }

  get runtimeBindingHash(): string {
    return this.options.runtimeBindingHash;
  }

  save(record: LocalPreviewSessionRecord, nowUnixSeconds: number): void {
    assertSessionRecord(record, sessionPublicToken(record), nowUnixSeconds, false, this.options.runtimeBindingHash);
    this.pruneExpired(nowUnixSeconds);
    this.pruneTransientArtifacts(nowUnixSeconds);
    const activeCount = this.sessionArtifactCount();
    if (activeCount >= this.maxSessions) {
      throw new SweepDustError("Too many active local Preview sessions", "RATE_LIMITED", {
        maxSessions: this.maxSessions,
      });
    }

    const serialized = serializeMaybeEncryptedJson(encodeBigInts(record), encryptionOptions(this.options.encryptionKey));
    const byteLength = Buffer.byteLength(serialized, "utf8");
    if (byteLength > this.maxFileBytes) {
      throw new SweepDustError("Local Preview session exceeds the bounded file limit", "INVARIANT_FAILED", {
        maxFileBytes: this.maxFileBytes,
      });
    }

    const path = this.sessionPath(sessionPublicToken(record));
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    let linked = false;
    try {
      writeFlushedExclusiveFile(temporaryPath, `${serialized}\n`);
      publishExclusiveFile(temporaryPath, path);
      linked = true;
      hardenPrivateLocalPath(path, "file");
      if (this.sessionArtifactCount() > this.maxSessions) {
        rmSync(path, { force: true });
        throw new SweepDustError("Too many active local Preview sessions", "RATE_LIMITED", {
          maxSessions: this.maxSessions,
        });
      }
    } catch (error) {
      if (linked) {
        rmSync(path, { force: true });
      }
      if (isNodeErrorWithCode(error, "EEXIST")) {
        throw new SweepDustError("Local Preview session already exists", "PREVIEW_INTENT_REPLAYED");
      }
      throw error;
    } finally {
      rmSync(temporaryPath, { force: true });
    }
  }

  read(token: string, nowUnixSeconds: number): LocalPreviewSessionRecord {
    this.pruneTransientArtifacts(nowUnixSeconds);
    return this.readPath(this.sessionPath(token), token, nowUnixSeconds);
  }

  singlePendingConsentToken(nowUnixSeconds: number): string {
    return this.singleSessionToken(
      nowUnixSeconds,
      (record) => record.previewMode !== "inventory" && record.consentAuthorization === undefined,
      "Bundled skill consent requires exactly one active quote Preview session or --preview-intent-token",
    );
  }

  singleInventoryToken(nowUnixSeconds: number): string {
    return this.singleSessionToken(
      nowUnixSeconds,
      (record) => record.previewMode === "inventory",
      "Bundled skill refine requires exactly one active inventory session or --preview-intent-token",
    );
  }

  singleRefinementToken(nowUnixSeconds: number): string {
    return this.singleSessionToken(
      nowUnixSeconds,
      (record) => record.consentAuthorization === undefined,
      "Bundled skill refine requires exactly one active local Preview session or --preview-intent-token",
    );
  }

  singleAuthorizedExecutionToken(nowUnixSeconds: number): string {
    return this.singleSessionToken(
      nowUnixSeconds,
      (record) => record.previewMode !== "inventory" && record.consentAuthorization !== undefined,
      "Bundled skill execute requires exactly one authorized Preview session or --preview-intent-token",
    );
  }

  authorizeConsent(
    token: string,
    authorization: LocalPreviewConsentAuthorization,
    nowUnixSeconds: number,
  ): LocalPreviewSessionRecord {
    this.pruneTransientArtifacts(nowUnixSeconds);
    const path = this.sessionPath(token);
    const reservedPath = `${path}.${process.pid}.${randomUUID()}.consenting`;
    try {
      renameSync(path, reservedPath);
    } catch (error) {
      if (isNodeErrorWithCode(error, "ENOENT")) {
        throw sessionUnavailable();
      }
      throw error;
    }

    let replacementPath: string | undefined;
    let linked = false;
    try {
      const record = this.readPath(reservedPath, token, nowUnixSeconds);
      if (record.previewMode === "inventory") {
        throw new SweepDustError(
          "Inventory session cannot be authorized for execution",
          "PREVIEW_INTENT_INVALID",
        );
      }
      if (record.consentAuthorization) {
        throw new SweepDustError("Local Preview consent was already issued", "PREVIEW_INTENT_REPLAYED");
      }
      const nextRecord: LocalPreviewSessionRecord = {
        ...record,
        consentAuthorization: authorization,
      };
      assertSessionRecord(
        nextRecord,
        token,
        nowUnixSeconds,
        false,
        this.options.runtimeBindingHash,
      );
      const serialized = serializeMaybeEncryptedJson(
        encodeBigInts(nextRecord),
        encryptionOptions(this.options.encryptionKey),
      );
      if (Buffer.byteLength(serialized, "utf8") > this.maxFileBytes) {
        throw new SweepDustError("Local Preview session exceeds the bounded file limit", "INVARIANT_FAILED", {
          maxFileBytes: this.maxFileBytes,
        });
      }
      replacementPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
      writeFlushedExclusiveFile(replacementPath, `${serialized}\n`);
      publishExclusiveFile(replacementPath, path);
      linked = true;
      hardenPrivateLocalPath(path, "file");
      rmSync(reservedPath, { force: true });
      return nextRecord;
    } catch (error) {
      if (linked) {
        rmSync(path, { force: true });
      }
      if (isNodeErrorWithCode(error, "EEXIST")) {
        rmSync(reservedPath, { force: true });
        throw new SweepDustError("Local Preview consent update conflicted", "PREVIEW_INTENT_REPLAYED");
      }
      restoreReservedSession(reservedPath, path);
      throw error;
    } finally {
      if (replacementPath) {
        rmSync(replacementPath, { force: true });
      }
    }
  }

  reserveForRefinement(token: string, nowUnixSeconds: number): LocalPreviewSessionReservation {
    this.pruneTransientArtifacts(nowUnixSeconds);
    const path = this.sessionPath(token);
    const reservedPath = `${path}.${process.pid}.${randomUUID()}.refining`;
    try {
      renameSync(path, reservedPath);
    } catch (error) {
      if (isNodeErrorWithCode(error, "ENOENT")) {
        throw sessionUnavailable();
      }
      throw error;
    }

    let record: LocalPreviewSessionRecord;
    try {
      record = this.readPath(reservedPath, token, nowUnixSeconds);
      if (record.consentAuthorization) {
        throw new SweepDustError(
          "Local Preview selection cannot be refined after execution consent was issued",
          "PREVIEW_INTENT_REPLAYED",
        );
      }
    } catch (error) {
      restoreReservedSession(reservedPath, path);
      throw error;
    }

    let settled = false;
    return {
      record,
      commit: () => {
        if (settled) return;
        rmSync(reservedPath, { force: true });
        settled = true;
      },
      rollback: () => {
        if (settled) return;
        restoreReservedSession(reservedPath, path);
        settled = true;
      },
    };
  }

  consume(token: string, nowUnixSeconds: number): LocalPreviewSessionRecord {
    this.pruneTransientArtifacts(nowUnixSeconds);
    const path = this.sessionPath(token);
    const consumedPath = `${path}.${process.pid}.${randomUUID()}.consumed`;
    try {
      renameSync(path, consumedPath);
    } catch (error) {
      if (isNodeErrorWithCode(error, "ENOENT")) {
        throw sessionUnavailable();
      }
      throw error;
    }
    try {
      return this.readPath(consumedPath, token, nowUnixSeconds);
    } finally {
      rmSync(consumedPath, { force: true });
    }
  }

  pruneExpired(nowUnixSeconds: number): number {
    let removed = 0;
    for (const fileName of this.sessionFileNames()) {
      const path = join(this.options.directory, fileName);
      try {
        const record = this.readPath(path, undefined, nowUnixSeconds, true);
        if (record.expiresAtUnixSeconds <= nowUnixSeconds) {
          rmSync(path, { force: true });
          removed += 1;
        }
      } catch (error) {
        if (
          error instanceof SweepDustError &&
          (error.code === "PREVIEW_INTENT_EXPIRED" || error.code === "PREVIEW_INTENT_INVALID")
        ) {
          rmSync(path, { force: true });
          removed += 1;
          continue;
        }
        if (error instanceof SweepDustError && error.code === "PREVIEW_INTENT_REPLAYED") {
          continue;
        }
        throw error;
      }
    }
    return removed;
  }

  pruneTransientArtifacts(nowUnixSeconds: number): number {
    const cutoffMilliseconds = (nowUnixSeconds - 15 * 60) * 1_000;
    let removed = 0;
    for (const entry of readdirSync(this.options.directory, { withFileTypes: true })) {
      const match = /^([a-f0-9]{64}\.json)\.\d+\.[a-f0-9-]+\.(tmp|consenting|consumed|refining)$/u.exec(entry.name);
      if (!match) {
        continue;
      }
      const path = join(this.options.directory, entry.name);
      let stats;
      try {
        stats = lstatSync(path);
      } catch (error) {
        if (isNodeErrorWithCode(error, "ENOENT")) {
          continue;
        }
        throw error;
      }
      if (!entry.isFile() || stats.isSymbolicLink() || stats.mtimeMs > cutoffMilliseconds) {
        continue;
      }
      if (match[2] === "consenting" || match[2] === "refining") {
        const restoredPath = join(this.options.directory, match[1]!);
        try {
          const record = this.readPath(path, undefined, nowUnixSeconds, true);
          if (record.expiresAtUnixSeconds > nowUnixSeconds) {
            restoreReservedSession(path, restoredPath);
            continue;
          }
        } catch {
          // Invalid or obsolete reservations are removed below.
        }
      }
      rmSync(path, { force: true });
      removed += 1;
    }
    return removed;
  }

  private readPath(
    path: string,
    expectedToken: string | undefined,
    nowUnixSeconds: number,
    allowExpired = false,
  ): LocalPreviewSessionRecord {
    let decoded: unknown;
    try {
      decoded = decodeBigInts(parseMaybeEncryptedJson(
        readBoundedRegularFile(path, {
          maxBytes: this.maxFileBytes,
          description: "Local Preview session file",
        }).toString("utf8"),
        encryptionOptions(this.options.encryptionKey),
      ));
    } catch (error) {
      if (isNodeErrorWithCode(error, "ENOENT")) {
        throw sessionUnavailable();
      }
      throw new SweepDustError("Local Preview session integrity check failed", "PREVIEW_INTENT_INVALID");
    }
    const record = assertSessionRecord(
      decoded,
      expectedToken,
      nowUnixSeconds,
      allowExpired,
      this.options.runtimeBindingHash,
    );
    return record;
  }

  private sessionPath(token: string): string {
    assertBoundedToken(token);
    return join(this.options.directory, `${previewIntentTokenHash(token)}.json`);
  }

  private sessionFileNames(): string[] {
    return readdirSync(this.options.directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.json$/u.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  }

  private sessionArtifactCount(): number {
    return readdirSync(this.options.directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && (
        /^[a-f0-9]{64}\.json$/u.test(entry.name) ||
        /^[a-f0-9]{64}\.json\.\d+\.[a-f0-9-]+\.refining$/u.test(entry.name)
      ))
      .length;
  }

  private singleSessionToken(
    nowUnixSeconds: number,
    predicate: (record: LocalPreviewSessionRecord) => boolean,
    message: string,
  ): string {
    this.pruneExpired(nowUnixSeconds);
    this.pruneTransientArtifacts(nowUnixSeconds);
    const matches: Array<{ token: string; createdAtUnixSeconds: number }> = [];
    for (const fileName of this.sessionFileNames()) {
      const record = this.readPath(join(this.options.directory, fileName), undefined, nowUnixSeconds);
      if (predicate(record)) {
        matches.push({
          token: sessionPublicToken(record),
          createdAtUnixSeconds: record.createdAtUnixSeconds,
        });
      }
    }
    if (matches.length !== 1) {
      throw new SweepDustError(message, "PREVIEW_INTENT_INVALID", {
        matchingSessionCount: matches.length,
      });
    }
    return matches[0]!.token;
  }
}

function writeFlushedExclusiveFile(path: string, contents: string): void {
  const descriptor = openSync(path, "wx", 0o600);
  try {
    writeFileSync(descriptor, contents, "utf8");
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function publishExclusiveFile(temporaryPath: string, destinationPath: string): void {
  if (process.platform === "win32") {
    const contents = readBoundedRegularFile(temporaryPath, {
      maxBytes: defaultMaxFileBytes,
      description: "Local Preview staging file",
    });
    const descriptor = openSync(destinationPath, "wx", 0o600);
    try {
      writeFileSync(descriptor, contents);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    return;
  }
  linkSync(temporaryPath, destinationPath);
}

function encryptionOptions(encryptionKey: string) {
  return {
    encryptionKey,
    format: sessionFormat,
    missingKeyMessage: "Local Preview session encryption is not configured",
    wrongKeyMessage: "Local Preview session integrity check failed",
  };
}

function assertSessionRecord(
  value: unknown,
  expectedToken: string | undefined,
  nowUnixSeconds: number,
  allowExpired = false,
  expectedRuntimeBindingHash: string,
): LocalPreviewSessionRecord {
  if (!isRecord(value)) {
    throw malformedSession("record_shape");
  }
  const previewIntent = value["previewIntent"];
  const tokenRegistryHash = value["tokenRegistryHash"];
  const createdAtUnixSeconds = value["createdAtUnixSeconds"];
  const expiresAtUnixSeconds = value["expiresAtUnixSeconds"];
  const runtimeBindingHash = value["runtimeBindingHash"];
  if (
    value["schemaVersion"] !== 2 ||
    typeof runtimeBindingHash !== "string" ||
    runtimeBindingHash !== expectedRuntimeBindingHash ||
    !isRecord(previewIntent) ||
    typeof previewIntent["token"] !== "string" ||
    !isValidOptionalPublicPreviewIntentToken(value["publicPreviewIntentToken"]) ||
    (expectedToken !== undefined && sessionPublicToken(value as unknown as LocalPreviewSessionRecord) !== expectedToken) ||
    typeof tokenRegistryHash !== "string" ||
    !/^[a-f0-9]{64}$/u.test(tokenRegistryHash) ||
    previewIntent["tokenRegistryHash"] !== tokenRegistryHash ||
    !Number.isSafeInteger(createdAtUnixSeconds) ||
    (createdAtUnixSeconds as number) < 0 ||
    !Number.isSafeInteger(expiresAtUnixSeconds) ||
    (expiresAtUnixSeconds as number) <= (createdAtUnixSeconds as number) ||
    (expiresAtUnixSeconds as number) - (createdAtUnixSeconds as number) > maxPreviewSessionTtlSeconds ||
    previewIntent["expiresAtUnixSeconds"] !== expiresAtUnixSeconds ||
    !isValidSessionSettings(value["settings"]) ||
    !isRecord(value["plan"]) ||
    !isRecord(value["preview"]) ||
    !isRecord(value["consent"]) ||
    !isValidConsentAuthorization(
      value["consentAuthorization"],
      createdAtUnixSeconds as number,
      expiresAtUnixSeconds as number,
      nowUnixSeconds,
    ) ||
    (value["autoMaxTotalSweepUsd"] !== undefined && typeof value["autoMaxTotalSweepUsd"] !== "boolean") ||
    (value["autoNativeGasReserveUsd"] !== undefined && typeof value["autoNativeGasReserveUsd"] !== "boolean") ||
    (value["previewMode"] !== undefined && value["previewMode"] !== "inventory" && value["previewMode"] !== "quote") ||
    !isValidAssetSelection(value["assetSelection"]) ||
    !isValidInventorySnapshot(value["inventorySnapshot"]) ||
    (value["previewMode"] === "inventory" && value["inventorySnapshot"] === undefined) ||
    (value["previewMode"] !== "inventory" && value["inventorySnapshot"] !== undefined)
  ) {
    throw malformedSession("record_fields");
  }
  if (nowUnixSeconds + maxPreviewSessionClockSkewSeconds < (createdAtUnixSeconds as number)) {
    throw new SweepDustError("Local Preview session clock is invalid", "PREVIEW_INTENT_INVALID");
  }
  if (!allowExpired && (expiresAtUnixSeconds as number) <= nowUnixSeconds) {
    throw new SweepDustError("Local Preview session has expired", "PREVIEW_INTENT_EXPIRED");
  }
  const plan = value["plan"] as unknown as SweepPlan;
  try {
    validateStoredSweepPlan(plan);
  } catch (error) {
    throw malformedSession(storedPlanMalformedCheck(error));
  }
  try {
    assertSessionBindings(value["settings"] as unknown as SweepPipelineSettings, plan, value["preview"]);
  } catch {
    throw malformedSession("settings_preview_binding");
  }
  try {
    assertInventorySnapshotBindings(value as unknown as LocalPreviewSessionRecord);
  } catch {
    throw malformedSession("inventory_snapshot_binding");
  }
  return value as unknown as LocalPreviewSessionRecord;
}

function sessionPublicToken(record: LocalPreviewSessionRecord): string {
  return record.publicPreviewIntentToken ?? record.previewIntent.token;
}

function malformedSession(check: string): SweepDustError {
  return new SweepDustError(`Local Preview session is malformed: ${check}`, "PREVIEW_INTENT_INVALID", { check });
}

function storedPlanMalformedCheck(error: unknown): string {
  if (error instanceof SweepDustError && typeof error.details["check"] === "string") {
    return `stored_plan_${error.details["check"]}`;
  }
  return "stored_plan";
}

function isValidConsentAuthorization(
  value: unknown,
  previewCreatedAtUnixSeconds: number,
  previewExpiresAtUnixSeconds: number,
  nowUnixSeconds: number,
): boolean {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  const issuedAtUnixSeconds = value["issuedAtUnixSeconds"];
  const expiresAtUnixSeconds = value["expiresAtUnixSeconds"];
  return typeof value["proofHash"] === "string" &&
    /^[a-f0-9]{64}$/u.test(value["proofHash"]) &&
    Number.isSafeInteger(issuedAtUnixSeconds) &&
    Number.isSafeInteger(expiresAtUnixSeconds) &&
    (issuedAtUnixSeconds as number) >= previewCreatedAtUnixSeconds &&
    (issuedAtUnixSeconds as number) <= nowUnixSeconds + maxPreviewSessionClockSkewSeconds &&
    (expiresAtUnixSeconds as number) > (issuedAtUnixSeconds as number) &&
    (expiresAtUnixSeconds as number) - (issuedAtUnixSeconds as number) <= maxConsentAuthorizationTtlSeconds &&
    (expiresAtUnixSeconds as number) <= previewExpiresAtUnixSeconds;
}

function isValidSessionSettings(value: unknown): value is SweepPipelineSettings {
  if (!isRecord(value)) {
    return false;
  }
  const sourceChainIds = value["sourceChainIds"];
  const fundingChainIds = value["nativeGasFundingChainIds"];
  const sweepMode = value["sweepMode"];
  const destinationChainId = value["destinationChainId"];
  const destination = sweepMode === "single-destination"
    ? SUPPORTED_CHAINS.find((chain) => chain.chainId === destinationChainId && chain.executionSafe)
    : undefined;
  const decimalFields = [
    "minDustUsdPerToken",
    "maxDustUsdPerToken",
    "minNetProfitUsd",
    "maxTotalSweepUsd",
    "maxGasAndFeesUsd",
  ] as const;
  const optionalDecimalFields = [
    "maxTotalFeesUsd",
    "nativeGasReserveUsd",
    "nativeMinBridgeUsd",
    "destinationNativeTargetUsd",
    "nativeSweepPercent",
    "slippagePercent",
    "maxSlippagePercent",
    "maxExecutableQuoteDeltaBps",
  ] as const;
  const rawDestinationToken = value["destinationToken"];
  const rawDestinationSymbol = value["destinationSymbol"];
  const validDestinationTarget = sweepMode !== "single-destination" || (
    Boolean(destination) &&
    typeof rawDestinationSymbol === "string" &&
    /^[A-Za-z0-9._-]{1,32}$/u.test(rawDestinationSymbol) &&
    (
      rawDestinationToken === undefined ||
      rawDestinationToken === "native" ||
      (
        typeof rawDestinationToken === "string" &&
        (/^0x[0-9a-fA-F]{40}$/u.test(rawDestinationToken) || /^[A-Za-z0-9._-]{1,32}$/u.test(rawDestinationToken))
      )
    ) &&
    (
      (rawDestinationToken ?? "native") !== "native" ||
      rawDestinationSymbol === destination!.nativeTokenSymbol
    )
  );
  if (
    !isSupportedChainList(sourceChainIds, false) ||
    (fundingChainIds !== undefined && !isSupportedChainList(fundingChainIds, true)) ||
    (sweepMode !== "single-destination" && sweepMode !== "per-chain-native") ||
    !validDestinationTarget ||
    (sweepMode === "per-chain-native" && (destinationChainId !== undefined || rawDestinationToken !== undefined || rawDestinationSymbol !== undefined)) ||
    decimalFields.some((field) => !isSessionDecimal(value[field])) ||
    optionalDecimalFields.some((field) =>
      value[field] !== undefined && !isSessionDecimal(value[field])
    ) ||
    (value["riskMode"] !== undefined && value["riskMode"] !== "safe-only" && value["riskMode"] !== "include-unknown") ||
    (value["compareProviders"] !== undefined && (!Array.isArray(value["compareProviders"]) || value["compareProviders"].length > 0)) ||
    !isValidTokenFilters(value["includeTokens"]) ||
    !isValidTokenFilters(value["ignoreTokens"])
  ) {
    return false;
  }
  if (compareDecimalStrings(value["minDustUsdPerToken"] as string, value["maxDustUsdPerToken"] as string) > 0) {
    return false;
  }
  const baseSlippage = value["slippagePercent"];
  const maxSlippage = value["maxSlippagePercent"];
  return baseSlippage === undefined || maxSlippage === undefined ||
    compareDecimalStrings(baseSlippage as string, maxSlippage as string) <= 0;
}

function isSessionDecimal(value: unknown): value is string {
  return typeof value === "string" && isBoundedUnsignedDecimalString(value);
}

function assertSessionBindings(
  settings: SweepPipelineSettings,
  plan: SweepPlan,
  previewValue: unknown,
): void {
  const preview = previewValue as Record<string, unknown>;
  const destination = preview["destination"];
  const policyScope = preview["policyScope"];
  const sweepMode = plan.policy.sweepMode;
  if (
    (sweepMode !== "single-destination" && sweepMode !== "per-chain-native") ||
    !sameNumberSet(settings.sourceChainIds, plan.policy.sourceChainIds) ||
    settings.maxTotalSweepUsd !== plan.policy.maxTotalSweepUsd ||
    settings.maxGasAndFeesUsd !== plan.policy.maxGasAndFeesUsd ||
    settings.minNetProfitUsd !== plan.policy.minNetProfitUsd ||
    preview["userAccount"] !== plan.policy.userAccount ||
    !isRecord(policyScope) ||
    !sameNumberSet(policyScope["sourceChainIds"], plan.policy.sourceChainIds) ||
    policyScope["sweepMode"] !== sweepMode ||
    policyScope["executableProvider"] !== "metamask-agent-wallet"
  ) {
    throw new Error("Local Preview session bindings do not match");
  }
  if (
    plan.policy.maxTotalFeesUsd !== undefined &&
    settings.maxTotalFeesUsd !== plan.policy.maxTotalFeesUsd
  ) {
    throw new Error("Local Preview session bindings do not match");
  }
  if (sweepMode === "single-destination") {
    const expectedDestinationToken = plan.policy.destinationAsset;
    const settingsDestinationToken = settings.destinationToken ?? "native";
    const destinationTokenMatches =
      settingsDestinationToken === "native" || /^0x[0-9a-fA-F]{40}$/u.test(settingsDestinationToken)
        ? settingsDestinationToken.toLowerCase() === expectedDestinationToken.toLowerCase()
        : settingsDestinationToken.toUpperCase() === plan.policy.destinationSymbol.toUpperCase();
    if (
      settings.destinationChainId !== plan.policy.destinationChainId ||
      !destinationTokenMatches ||
      settings.destinationSymbol !== plan.policy.destinationSymbol ||
      !isRecord(destination) ||
      destination["chainId"] !== plan.policy.destinationChainId ||
      (destination["token"] !== undefined && destination["token"] !== expectedDestinationToken) ||
      destination["symbol"] !== plan.policy.destinationSymbol ||
      policyScope["destinationChainId"] !== plan.policy.destinationChainId ||
      policyScope["destinationToken"] !== expectedDestinationToken ||
      policyScope["destinationSymbol"] !== plan.policy.destinationSymbol
    ) {
      throw new Error("Local Preview session bindings do not match");
    }
    return;
  }
  if (
    settings.destinationChainId !== undefined ||
    settings.destinationToken !== undefined ||
    settings.destinationSymbol !== undefined ||
    destination !== undefined ||
    policyScope["destinationChainId"] !== undefined ||
    policyScope["destinationToken"] !== undefined ||
    policyScope["destinationSymbol"] !== undefined
  ) {
    throw new Error("Local Preview session bindings do not match");
  }
}

function isSupportedChainList(value: unknown, allowEmpty: boolean): value is number[] {
  return Array.isArray(value) &&
    value.length <= SUPPORTED_CHAIN_IDS.length &&
    (allowEmpty || value.length > 0) &&
    value.every((chainId) => Number.isSafeInteger(chainId) && SUPPORTED_CHAIN_IDS.includes(chainId)) &&
    new Set(value).size === value.length;
}

function isValidTokenFilters(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!Array.isArray(value) || value.length > 512) {
    return false;
  }
  const keys = new Set<string>();
  for (const item of value) {
    if (
      !isRecord(item) ||
      !Number.isSafeInteger(item["chainId"]) ||
      !SUPPORTED_CHAIN_IDS.includes(item["chainId"] as number) ||
      typeof item["token"] !== "string" ||
      !/^0x[0-9a-fA-F]{40}$/u.test(item["token"])
    ) {
      return false;
    }
    const key = `${String(item["chainId"])}:${item["token"].toLowerCase()}`;
    if (keys.has(key)) {
      return false;
    }
    keys.add(key);
  }
  return true;
}

function sameNumberSet(left: unknown, right: number[]): boolean {
  return Array.isArray(left) && left.length === right.length &&
    left.every((value) => typeof value === "number" && right.includes(value));
}

function isValidAssetSelection(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!Array.isArray(value) || value.length > 512) {
    return false;
  }
  const ids = new Set<string>();
  const tokens = new Set<string>();
  for (const item of value) {
    if (
      !isRecord(item) ||
      (item["kind"] !== "erc20" && item["kind"] !== "native") ||
      typeof item["selectionId"] !== "string" ||
      !/^asset_[A-Za-z0-9_-]{16,64}$/u.test(item["selectionId"]) ||
      !Number.isSafeInteger(item["chainId"]) ||
      (item["chainId"] as number) <= 0 ||
      typeof item["token"] !== "string" ||
      !/^0x[0-9a-fA-F]{40}$/u.test(item["token"])
    ) {
      return false;
    }
    const tokenKey = `${item["chainId"]}:${item["token"].toLowerCase()}`;
    if (ids.has(item["selectionId"]) || tokens.has(tokenKey)) {
      return false;
    }
    ids.add(item["selectionId"]);
    tokens.add(tokenKey);
  }
  return true;
}

function isValidInventorySnapshot(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (!isRecord(value)) {
    return false;
  }
  const balances = value["balances"];
  const nativeBalances = value["nativeBalances"];
  return (
    typeof value["account"] === "string" &&
    /^0x[0-9a-fA-F]{40}$/u.test(value["account"]) &&
    isSupportedChainList(value["sourceChainIds"], false) &&
    isSupportedChainList(value["nativeChainIds"], false) &&
    isSessionDecimal(value["maxDustUsdPerToken"]) &&
    Array.isArray(balances) &&
    balances.length <= 512 &&
    balances.every(isValidRetainedDustBalance) &&
    uniqueRetainedTokenBalances(balances) &&
    Array.isArray(nativeBalances) &&
    nativeBalances.length <= SUPPORTED_CHAIN_IDS.length &&
    nativeBalances.every(isValidRetainedNativeBalance) &&
    new Set(nativeBalances.map((balance) => balance.chainId)).size === nativeBalances.length &&
    isValidRetainedCoverage(value["scanCoverage"]) &&
    isValidRetainedInventoryStats(value["inventoryStats"])
  );
}

function isValidRetainedDustBalance(value: unknown): value is DustBalance {
  if (!isRecord(value)) {
    return false;
  }
  return (
    Number.isSafeInteger(value["chainId"]) &&
    SUPPORTED_CHAIN_IDS.includes(value["chainId"] as number) &&
    typeof value["token"] === "string" &&
    /^0x[0-9a-fA-F]{40}$/u.test(value["token"]) &&
    isBoundedDisplayLabel(value["symbol"]) &&
    Number.isSafeInteger(value["decimals"]) &&
    (value["decimals"] as number) >= 0 &&
    (value["decimals"] as number) <= 36 &&
    typeof value["balanceRaw"] === "bigint" &&
    (value["balanceRaw"] as bigint) >= 0n &&
    (value["rawBalanceState"] === undefined || value["rawBalanceState"] === "resolved" || value["rawBalanceState"] === "unavailable") &&
    (
      value["rawBalanceUnavailableReason"] === undefined ||
      value["rawBalanceUnavailableReason"] === "balance_of_unavailable" ||
      value["rawBalanceUnavailableReason"] === "decimals_unavailable" ||
      value["rawBalanceUnavailableReason"] === "decimals_and_balance_of_unavailable" ||
      value["rawBalanceUnavailableReason"] === "displayed_amount_rounds_to_zero" ||
      value["rawBalanceUnavailableReason"] === "metadata_resolver_unavailable" ||
      value["rawBalanceUnavailableReason"] === "deferred_until_quote"
    ) &&
    (value["executionEvidenceState"] === undefined || value["executionEvidenceState"] === "verified" || value["executionEvidenceState"] === "unverified") &&
    (
      value["executionEvidenceUnavailableReason"] === undefined ||
      value["executionEvidenceUnavailableReason"] === "discovery_valuation_unverified"
    ) &&
    isSessionDecimal(value["humanAmount"]) &&
    isSessionDecimal(value["usdValue"]) &&
    typeof value["isDust"] === "boolean"
  );
}

function isValidRetainedNativeBalance(value: unknown): value is NativeBalance {
  if (!isRecord(value)) {
    return false;
  }
  return (
    Number.isSafeInteger(value["chainId"]) &&
    SUPPORTED_CHAIN_IDS.includes(value["chainId"] as number) &&
    isBoundedDisplayLabel(value["symbol"]) &&
    isSessionDecimal(value["amount"]) &&
    isSessionDecimal(value["usdValue"]) &&
    typeof value["assetId"] === "string" &&
    value["assetId"].length > 0 &&
    value["assetId"].length <= 256 &&
    (value["nativePriceUsd"] === undefined || isSessionDecimal(value["nativePriceUsd"])) &&
    (value["amountRaw"] === undefined || (
      typeof value["amountRaw"] === "string" && /^(?:0|[1-9]\d{0,77})$/u.test(value["amountRaw"])
    ))
  );
}

function isValidRetainedCoverage(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  return isRecord(value) &&
    isSupportedChainList(value["requestedChainIds"], false) &&
    isSupportedChainList(value["completedChainIds"], true) &&
    isSupportedChainList(value["failedChainIds"], true) &&
    isSupportedChainList(value["uncoveredChainIds"], true) &&
    typeof value["complete"] === "boolean";
}

function isValidRetainedInventoryStats(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  return isRecord(value) && [
    value["agentWalletInventoryCount"],
    value["agentWalletErc20Count"],
    value["agentWalletNativeCount"],
  ].every((count) => Number.isSafeInteger(count) && (count as number) >= 0 && (count as number) <= 100_000);
}

function uniqueRetainedTokenBalances(balances: DustBalance[]): boolean {
  const keys = balances.map((balance) => `${balance.chainId}:${balance.token.toLowerCase()}`);
  return new Set(keys).size === keys.length;
}

function isBoundedDisplayLabel(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64 && /^[\x20-\x7e]+$/u.test(value);
}

function assertInventorySnapshotBindings(record: LocalPreviewSessionRecord): void {
  const snapshot = record.inventorySnapshot;
  if (!snapshot) {
    return;
  }
  const expectedNativeChainIds = [...new Set([
    ...(record.settings.destinationChainId !== undefined ? [record.settings.destinationChainId] : []),
    ...record.settings.sourceChainIds,
  ])];
  const selectionKeys = new Set((record.assetSelection ?? []).map((item) =>
    `${item.kind}:${item.chainId}:${item.token.toLowerCase()}`
  ));
  const snapshotKeys = new Set([
    ...snapshot.balances.map((balance) => `erc20:${balance.chainId}:${balance.token.toLowerCase()}`),
    ...snapshot.nativeBalances.map((balance) =>
      `native:${balance.chainId}:${NATIVE_TOKEN_FILTER_ADDRESS.toLowerCase()}`
    ),
  ]);
  if (
    (record.previewMode === "inventory" && record.plan.steps.length > 0) ||
    snapshot.account.toLowerCase() !== record.plan.policy.userAccount.toLowerCase() ||
    !sameNumberSet(snapshot.sourceChainIds, record.settings.sourceChainIds) ||
    !sameNumberSet(snapshot.nativeChainIds, expectedNativeChainIds) ||
    snapshot.maxDustUsdPerToken !== record.settings.maxDustUsdPerToken ||
    selectionKeys.size !== snapshotKeys.size ||
    [...selectionKeys].some((key) => !snapshotKeys.has(key)) ||
    snapshot.balances.some((balance) => !record.settings.sourceChainIds.includes(balance.chainId)) ||
    snapshot.nativeBalances.some((balance) => !expectedNativeChainIds.includes(balance.chainId)) ||
    (snapshot.scanCoverage !== undefined &&
      !sameNumberSet(snapshot.scanCoverage.requestedChainIds, record.settings.sourceChainIds))
  ) {
    throw new Error("Local Preview inventory snapshot bindings do not match");
  }
}

function assertBoundedToken(token: string): void {
  if (token.length < 32 || token.length > 4_096 || !/^[A-Za-z0-9_.-]+$/u.test(token)) {
    throw new SweepDustError("Local Preview session token is invalid", "PREVIEW_INTENT_INVALID");
  }
}

function encodeBigInts(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (_key, nested) =>
    typeof nested === "bigint" ? { $sweepDustBigInt: nested.toString() } : nested)) as unknown;
}

function decodeBigInts(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value), (_key, nested) => {
    if (
      isRecord(nested) &&
      Object.keys(nested).length === 1 &&
      typeof nested["$sweepDustBigInt"] === "string" &&
      /^(?:0|[1-9]\d{0,77})$/u.test(nested["$sweepDustBigInt"])
    ) {
      return BigInt(nested["$sweepDustBigInt"]);
    }
    return nested;
  }) as unknown;
}

function sessionUnavailable(): SweepDustError {
  return new SweepDustError(
    "Local Preview session is unavailable or already consumed; create a fresh Preview",
    "PREVIEW_INTENT_REPLAYED",
  );
}

function restoreReservedSession(reservedPath: string, sessionPath: string): void {
  try {
    renameSync(reservedPath, sessionPath);
  } catch (error) {
    if (isNodeErrorWithCode(error, "ENOENT")) {
      throw sessionUnavailable();
    }
    if (isNodeErrorWithCode(error, "EEXIST")) {
      throw new SweepDustError("Local Preview session reservation recovery conflicted", "PREVIEW_INTENT_INVALID");
    }
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
