import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parseAgentWalletAllQuotesResponse } from "../src/agentWallet/allQuotesResponse.js";
import { assertAgentWalletExecuteBinding } from "../src/agentWallet/executeBindingValidation.js";
import {
  AgentWalletExecutionBundleVerificationError,
  agentWalletExecutionBundlePublicKeyFingerprint,
  verifyAgentWalletExecutionBundle,
} from "../src/agentWallet/executionBundleVerifier.js";
import type { AgentWalletExecuteBinding, QuoteSwapInput } from "../src/agentWallet/gateway.js";
import { parseSwapStatusState, parseTransactionHashes } from "../src/agentWallet/swapStatusParser.js";
import { SweepDustError } from "../src/domain/errors.js";
import { parseAgentWalletBalanceOutput, parseAgentWalletNativeBalances } from "../src/scanner/scanner.js";

describe("bounded deterministic property fuzzing at untrusted Agent Wallet boundaries", () => {
  it("never crashes or retains unbounded data from quote, status, and scanner text", () => {
    const random = seededRandom(0x5eedc0de);
    const input = quoteInput();
    for (let index = 0; index < 400; index += 1) {
      const text = randomText(random, 2_048);
      assertBoundedParser(() => parseAgentWalletAllQuotesResponse(text, input), (value) => {
        expect(value.selectedRaw.length).toBeLessThanOrEqual(256 * 1024);
        expect(value.selection.candidateCount).toBeLessThanOrEqual(64);
      });
      assertBoundedParser(() => parseSwapStatusState(text), (value) => {
        expect(value).toMatch(/^(?:PENDING|AWAITING_MFA|BROADCASTED|APPROVED|CONFIRMED|REJECTED|FAILED|EXPIRED|COMPLETED)$/u);
      });
      expect(parseTransactionHashes(text).length).toBeLessThanOrEqual(4_096);
      assertBoundedParser(() => parseAgentWalletBalanceOutput(text), assertBoundedBalanceRows);
      assertBoundedParser(() => parseAgentWalletNativeBalances(text), assertBoundedBalanceRows);
    }
  });

  it("rejects arbitrary execute-binding mutations unless the exact reviewed binding survives", () => {
    const random = seededRandom(0xb1ad1a6);
    const valid = validBinding();
    expect(() => assertAgentWalletExecuteBinding(valid, "cli")).not.toThrow();
    for (let index = 0; index < 400; index += 1) {
      const candidate = randomValue(random, 0) as AgentWalletExecuteBinding;
      try {
        assertAgentWalletExecuteBinding(candidate, index % 2 === 0 ? "cli" : "native");
      } catch (error) {
        expect(error).toBeInstanceOf(SweepDustError);
        expect((error as Error).message.length).toBeLessThan(256);
        continue;
      }
      expect(candidate, `case=${index}`).toEqual(valid);
    }
  });

  it("rejects every seeded near-valid execute-binding mutation", () => {
    const random = seededRandom(0x51eed123);
    const valid = validBinding();
    for (let index = 0; index < 400; index += 1) {
      const mutationIndex = Math.floor(random() * bindingMutations.length);
      const candidate = bindingMutations[mutationIndex]!(structuredClone(valid));
      for (const adapter of ["cli", "native"] as const) {
        expect(
          () => assertAgentWalletExecuteBinding(candidate, adapter),
          `case=${index} mutation=${mutationIndex} adapter=${adapter}`,
        ).toThrow(SweepDustError);
      }
    }
  });

  it("fails closed on arbitrary signed-bundle manifests and signatures with bounded errors", () => {
    const root = mkdtempSync(join(tmpdir(), "execution-bundle-fuzz-"));
    const { publicKey } = generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const random = seededRandom(0xa77157);
    try {
      for (let index = 0; index < 250; index += 1) {
        const manifestBytes = randomText(random, 4_096);
        const signatureBase64 = Buffer.from(randomText(random, 96), "utf8").toString("base64");
        let verified = false;
        try {
          verifyAgentWalletExecutionBundle({
            bundleRoot: root,
            manifestBytes,
            signatureBase64,
            trustPolicy: {
              publicKeyPem,
              publicKeyFingerprintSha256: agentWalletExecutionBundlePublicKeyFingerprint(publicKeyPem),
              expectedPackageName: "@metamask/agent-wallet",
              expectedPackageVersion: "5.2.0",
              expectedPlatform: process.platform,
              expectedArchitecture: process.arch,
              expectedNodeRuntime: process.version,
              trustedKeyId: "reviewer-key-2026-01",
              revokedKeyIds: [],
              nowUnixSeconds: 1_800_000_100,
              minimumSequence: 1,
              expectedEntryPoint: "dist/index.js",
            },
          });
          verified = true;
        } catch (error) {
          expect(error, `case=${index}`).toBeInstanceOf(AgentWalletExecutionBundleVerificationError);
          expect((error as Error).message.length).toBeLessThan(512);
        }
        expect(verified, `case=${index}`).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function assertBoundedParser<T>(parse: () => T, assertValue: (value: T) => void): void {
  let value: T;
  try {
    value = parse();
  } catch (error) {
    expect(error).toBeInstanceOf(SweepDustError);
    expect((error as Error).message.length).toBeLessThan(512);
    return;
  }
  assertValue(value);
}

const bindingMutations: ReadonlyArray<(
  binding: AgentWalletExecuteBinding,
) => AgentWalletExecuteBinding> = [
  (binding) => ({ ...binding, unexpected: true } as unknown as AgentWalletExecuteBinding),
  (binding) => ({ ...binding, previewIntentHash: "not-a-digest" }),
  (binding) => ({ ...binding, tokenRegistryHash: "B".repeat(64) }),
  (binding) => ({ ...binding, userAccount: "0x1234" as AgentWalletExecuteBinding["userAccount"] }),
  (binding) => ({ ...binding, sourceChainIds: [8453, 8453] }),
  (binding) => ({
    ...binding,
    tokenPermissions: [{ ...binding.tokenPermissions[0]!, maxAmountRaw: "-1" }],
  }),
  (binding) => ({ ...binding, maxSlippagePercent: "11" }),
  (binding) => ({
    ...binding,
    serviceFee: { ...binding.serviceFee, enabled: true },
  } as unknown as AgentWalletExecuteBinding),
  (binding) => ({ ...binding, destinationAsset: "approve" } as unknown as AgentWalletExecuteBinding),
  (binding) => ({ ...binding, policyExpiresAtUnixSeconds: 0 }),
  (binding) => ({
    ...binding,
    quoteStrategy: ["unreviewed"],
  } as unknown as AgentWalletExecuteBinding),
  (binding) => ({
    ...binding,
    tokenPermissions: [{
      ...binding.tokenPermissions[0]!,
      rawCalldata: "0xdeadbeef",
    } as unknown as AgentWalletExecuteBinding["tokenPermissions"][number]],
  }),
];

function assertBoundedBalanceRows(value: unknown): void {
  expect(Array.isArray(value)).toBe(true);
  expect((value as unknown[]).length).toBeLessThanOrEqual(512);
  for (const row of value as Array<Record<string, unknown>>) {
    expect(Object.keys(row).length).toBeLessThanOrEqual(10);
  }
}

function quoteInput(): QuoteSwapInput {
  return {
    fromSymbol: "USDC",
    toSymbol: "ETH",
    amount: "1",
    fromChainId: 8453,
    toChainId: 59144,
    slippagePercent: "0.5",
  };
}

function validBinding(): AgentWalletExecuteBinding {
  return {
    previewIntentHash: "a".repeat(64),
    tokenRegistryHash: "b".repeat(64),
    executionProvider: "metamask-agent-wallet",
    serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
    userAccount: "0x1111111111111111111111111111111111111111",
    recipient: "0x1111111111111111111111111111111111111111",
    sweepMode: "single-destination",
    policyExpiresAtUnixSeconds: 2_000_000_000,
    sourceChainIds: [8453],
    nativeGasFundingChainIds: [8453],
    tokenPermissions: [{
      chainId: 8453,
      token: "0x2222222222222222222222222222222222222222",
      maxAmountRaw: "1000000",
      maxUsdValue: "1",
    }],
    nativeGasReserveUsd: "1",
    maxTotalSweepUsd: "100",
    maxDustUsdPerToken: "10",
    maxGasAndFeesUsd: "2",
    allowUneconomicSwaps: true,
    slippagePercent: "0.5",
    maxSlippagePercent: "1",
    quoteStrategy: [],
    destinationChainId: 59144,
    destinationAsset: "native",
    destinationSymbol: "ETH",
  };
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomText(random: () => number, maxLength: number): string {
  const alphabet = "{}[],:\\\"'\\r\\n\\t 0xabcdefABCDEFstatusquoteIdtransactionHashcalldata_-$";
  const length = Math.floor(random() * maxLength);
  let value = "";
  for (let index = 0; index < length; index += 1) {
    value += alphabet[Math.floor(random() * alphabet.length)];
  }
  return value;
}

function randomValue(random: () => number, depth: number): unknown {
  const choice = depth >= 4 ? Math.floor(random() * 5) : Math.floor(random() * 8);
  if (choice === 0) return null;
  if (choice === 1) return random() < 0.5;
  if (choice === 2) return Math.floor((random() - 0.5) * 1_000_000);
  if (choice === 3) return randomText(random, 128);
  if (choice === 4) return undefined;
  if (choice === 5) return Array.from({ length: Math.floor(random() * 8) }, () => randomValue(random, depth + 1));
  const record: Record<string, unknown> = {};
  for (let index = 0; index < Math.floor(random() * 8); index += 1) {
    record[randomText(random, 24)] = randomValue(random, depth + 1);
  }
  return record;
}
