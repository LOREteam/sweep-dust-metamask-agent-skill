import { describe, expect, it } from "vitest";

import {
  addUniqueTransactionHashes,
  parseSwapStatusState,
  parseTransactionHashes,
} from "../src/agentWallet/swapStatusParser.js";

describe("swapStatusParser", () => {
  it("parses one bounded Agent Wallet status and normalizes COMPLETE and SUBMITTED", () => {
    expect(parseSwapStatusState("ok: true\nstatus: COMPLETE\n")).toBe("COMPLETED");
    expect(parseSwapStatusState("ok: true\nstatus: SUBMITTED\n")).toBe("BROADCASTED");
    expect(parseSwapStatusState("ok: true\ndata:\n  status: submitted\n  transactions:\n    - kind: trade\n      status: submitted\n")).toBe("BROADCASTED");
    expect(parseSwapStatusState("status: BROADCASTED\n")).toBe("BROADCASTED");
    expect(parseSwapStatusState("requestStatus: awaiting_mfa\n")).toBe("AWAITING_MFA");
    expect(parseSwapStatusState("swapStatus: confirmed\n")).toBe("CONFIRMED");
  });

  it("rejects missing, conflicting, or unsupported status values", () => {
    expect(() => parseSwapStatusState("ok: true\n")).toThrow("one supported status");
    expect(() => parseSwapStatusState("status: PENDING\nstatus: COMPLETED\n")).toThrow("one supported status");
    expect(() => parseSwapStatusState("requestStatus: PENDING\nswapStatus: COMPLETED\n")).toThrow("one supported status");
    expect(() => parseSwapStatusState("status: UNKNOWN\n")).toThrow("one supported status");
    expect(() => parseSwapStatusState("status:\nCOMPLETED\n")).toThrow("one supported status");
  });

  it("does not confuse nested transaction statuses with the swap status", () => {
    expect(parseSwapStatusState(`ok: true
data:
  status: COMPLETE
  transactions[2]:
    - kind: approval
      status: confirmed
    - kind: trade
      status: confirmed
`)).toBe("COMPLETED");
  });

  it("rejects conflicting root and direct data status aliases", () => {
    expect(() => parseSwapStatusState(`requestStatus: PENDING
data:
  swapStatus: COMPLETED
  requestStatus: CONFIRMED
`)).toThrow("one supported status");
  });

  it("rejects a root non-terminal status that conflicts with direct data completion", () => {
    expect(() => parseSwapStatusState(`status: PENDING
data:
  status: COMPLETED
  transactions[1]:
    - status: confirmed
    `)).toThrow("one supported status");
  });

  it("accepts matching root and direct data statuses", () => {
    expect(parseSwapStatusState(`status: COMPLETED
data:
  status: COMPLETE
  transactions[1]:
    - status: confirmed
`)).toBe("COMPLETED");
  });

  it("rejects transaction-only nested statuses without a swap-level status", () => {
    expect(() => parseSwapStatusState(`ok: true
data:
  transactions[1]:
    - kind: trade
      status: confirmed
`)).toThrow("one supported status");
  });

  it("parses txHash, transactionHash, and hash fields from Agent Wallet status output", () => {
    const output = `ok: true
data:
  txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  transactionHash: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
  hash: 0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
`;

    expect(parseTransactionHashes(output)).toEqual([
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    ]);
  });

  it("does not treat a hash on the next line as transaction evidence", () => {
    expect(parseTransactionHashes(
      "transactionHash:\n0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
    )).toEqual([]);
  });

  it("deduplicates parsed hashes when appending to an existing list", () => {
    const hashes = [
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    ] as `0x${string}`[];

    addUniqueTransactionHashes(hashes, `
txHash: 0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
transactionHash: 0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
`);

    expect(hashes).toEqual([
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    ]);
  });

  it("is deterministic and fail-closed for a seeded bounded corpus", () => {
    const random = seededRandom(0x5eedc0de);
    for (let index = 0; index < 500; index += 1) {
      const output = randomText(random, 4_096);
      const firstHashes = parseTransactionHashes(output);
      const secondHashes = parseTransactionHashes(output);
      expect(secondHashes).toEqual(firstHashes);
      expect(firstHashes.length).toBeLessThanOrEqual(128);
      expect(firstHashes.every((hash) => /^0x[0-9a-fA-F]{64}$/u.test(hash))).toBe(true);

      let firstStatus: string;
      let secondStatus: string;
      try {
        firstStatus = `ok:${parseSwapStatusState(output)}`;
      } catch (error) {
        firstStatus = `error:${error instanceof Error ? error.name : "unknown"}`;
      }
      try {
        secondStatus = `ok:${parseSwapStatusState(output)}`;
      } catch (error) {
        secondStatus = `error:${error instanceof Error ? error.name : "unknown"}`;
      }
      expect(secondStatus).toBe(firstStatus);
    }
  });

  it("rejects oversized transaction-hash evidence without scanning unbounded output", () => {
    const hash = `0x${"a".repeat(64)}`;
    expect(parseTransactionHashes(`${"x".repeat(256 * 1024)}\ntxHash: ${hash}`)).toEqual([]);
    expect(parseTransactionHashes(`${"x\n".repeat(4_096)}txHash: ${hash}`)).toEqual([]);
  });
});

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomText(random: () => number, maxLength: number): string {
  const vocabulary = [
    "status: COMPLETED\n",
    "status: PENDING\n",
    "data:\n  status: FAILED\n",
    `txHash: 0x${"a".repeat(64)}\n`,
    `transactionHash: 0x${"b".repeat(64)}\n`,
    "transactionHash:\n",
    "status: UNKNOWN\n",
    "{}[]<>\\\"'\r\n\0",
  ];
  let output = "";
  const chunks = Math.floor(random() * 80);
  for (let index = 0; index < chunks && output.length < maxLength; index += 1) {
    output += vocabulary[Math.floor(random() * vocabulary.length)] ?? "";
  }
  return output.slice(0, maxLength);
}
