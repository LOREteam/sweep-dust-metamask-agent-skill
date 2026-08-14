import { describe, expect, it } from "vitest";

import {
  createConfiguredAgentWalletAdapter,
  agentWalletAdapterMode,
} from "../src/agentWallet/agentWalletFactory.js";
import { NativeAgentWalletAdapter, type NativeMetaMaskAgentWalletClient } from "../src/agentWallet/nativeAgentWalletAdapter.js";
import type { AgentWalletExecuteBinding } from "../src/agentWallet/gateway.js";
import { SweepDustError } from "../src/domain/errors.js";

describe("NativeAgentWalletAdapter", () => {
  const createNativeClient = (
    overrides: Partial<NativeMetaMaskAgentWalletClient> = {},
  ): NativeMetaMaskAgentWalletClient => ({
    async walletAddress() {
      return "0x1111111111111111111111111111111111111111";
    },
    async authStatus() {
      return "authenticated: true";
    },
    async initShow() {
      return "mode: guard";
    },
    async walletBalance() {
      return "balances: []";
    },
    async quoteSwap(input) {
      return {
        quoteId: "native-quote-1",
        fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        slippagePercent: input.slippagePercent,
        destAssetAmountRaw: "1537358822780",
        minDestAssetAmountRaw: "1520000000000",
        estimatedFeesUsd: "0.01",
        raw: "native quote handle",
      };
    },
    async executeQuote() {
      return {
        pollingId: "native-poll-1",
        status: "AWAITING_MFA",
        intent: "Execute native MetaMask quote",
      };
    },
    async watchRequest(pollingId) {
      return {
        pollingId,
        status: "CONFIRMED",
        intent: "Watch native MetaMask request",
      };
    },
    async swapStatus() {
      return "status: CONFIRMED";
    },
    ...overrides,
  });
  const validExecuteBinding: AgentWalletExecuteBinding = {
    previewIntentHash: "a".repeat(64),
    tokenRegistryHash: "b".repeat(64),
    executionProvider: "metamask-agent-wallet" as const,
    serviceFee: { enabled: false as const, bps: "0" as const, recipient: null, capUsd: "0" as const },
    userAccount: "0x1111111111111111111111111111111111111111",
    recipient: "0x1111111111111111111111111111111111111111",
    sweepMode: "single-destination",
    policyExpiresAtUnixSeconds: 2_000,
    sourceChainIds: [59144],
    nativeGasFundingChainIds: [59144],
    destinationChainId: 59144,
    destinationAsset: "native" as const,
    destinationSymbol: "ETH",
    tokenPermissions: [{
      chainId: 59144,
      token: "0x2222222222222222222222222222222222222222",
      maxAmountRaw: "1000000",
      maxUsdValue: "1",
    }],
    nativeGasReserveUsd: "0.50",
    maxTotalSweepUsd: "25",
    maxDustUsdPerToken: "1",
    maxGasAndFeesUsd: "2",
    allowUneconomicSwaps: false,
    slippagePercent: "0.5",
    maxSlippagePercent: "1",
    quoteStrategy: [],
  };

  it("fails closed when selected without a typed native MetaMask client", async () => {
    const adapter = new NativeAgentWalletAdapter();

    await expect(adapter.walletAddress()).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      message: expect.stringContaining("Native MetaMask Agent Wallet API is not configured"),
      details: {
        adapter: "native",
        configured: false,
      },
    });
  });

  it("delegates to an injected typed native client", async () => {
    const calls: string[] = [];
    const client: NativeMetaMaskAgentWalletClient = {
      async walletAddress() {
        calls.push("walletAddress");
        return "0x1111111111111111111111111111111111111111";
      },
      async authStatus() {
        calls.push("authStatus");
        return "authenticated: true";
      },
      async initShow() {
        calls.push("initShow");
        return "mode: guard";
      },
      async walletBalance(chainIds, currency) {
        calls.push(`walletBalance:${chainIds.join(",")}:${currency}`);
        return "balances: []";
      },
      async quoteSwap(input) {
        calls.push(`quoteSwap:${input.fromSymbol}`);
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
        toSymbol: input.toSymbol,
        fromChainId: input.fromChainId,
        toChainId: input.toChainId,
        amount: input.amount,
        slippagePercent: input.slippagePercent,
        destAssetAmountRaw: "1537358822780",
        minDestAssetAmountRaw: "1520000000000",
        estimatedFeesUsd: "0.01",
        raw: "native quote handle",
      };
    },
      async executeQuote(quoteId) {
        calls.push(`executeQuote:${quoteId}`);
        return {
          pollingId: "native-poll-1",
          status: "AWAITING_MFA",
          intent: "Execute native MetaMask quote",
        };
      },
      async watchRequest(pollingId) {
        calls.push(`watchRequest:${pollingId}`);
        return {
          pollingId,
          status: "CONFIRMED",
          intent: "Watch native MetaMask request",
        };
      },
      async swapStatus(quoteId) {
        calls.push(`swapStatus:${quoteId}`);
        return "status: CONFIRMED";
      },
    };
    const adapter = new NativeAgentWalletAdapter(client);

    await expect(adapter.walletAddress()).resolves.toBe("0x1111111111111111111111111111111111111111");
    await expect(adapter.authStatus()).resolves.toContain("authenticated");
    await expect(adapter.initShow()).resolves.toContain("guard");
    await expect(adapter.walletBalance([59144], "usd")).resolves.toContain("balances");
    await expect(adapter.quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).resolves.toMatchObject({ quoteId: "native-quote-1" });
    await expect(adapter.executeQuote("native-quote-1", validExecuteBinding)).resolves.toMatchObject({
      pollingId: "native-poll-1",
      status: "AWAITING_MFA",
    });
    await expect(adapter.watchRequest("native-poll-1")).resolves.toMatchObject({ status: "CONFIRMED" });
    await expect(adapter.swapStatus("native-quote-1")).resolves.toContain("CONFIRMED");

    expect(calls).toEqual([
      "walletAddress",
      "authStatus",
      "initShow",
      "walletBalance:59144:usd",
      "quoteSwap:LINEA",
      "executeQuote:native-quote-1",
      "watchRequest:native-poll-1",
      "swapStatus:native-quote-1",
    ]);
  });

  it("rejects invalid wallet addresses returned by the native client without echoing them", async () => {
    const client = createNativeClient({
      walletAddress: (async () => {
        return "not-an-address";
      }) as never,
    });

    await expect(new NativeAgentWalletAdapter(client).walletAddress()).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned an invalid wallet address",
      details: {
        adapter: "native",
        field: "walletAddress",
      },
    });
    await expect(new NativeAgentWalletAdapter(client).walletAddress()).rejects.not.toMatchObject({
      details: expect.objectContaining({
        address: "not-an-address",
      }),
    });
  });

  it("rejects unsafe ids returned by the native client", async () => {
    const client = createNativeClient({
      async quoteSwap() {
        return {
          quoteId: "--unsafe",
          fromSymbol: "LINEA",
          toSymbol: "ETH",
          fromChainId: 59144,
          toChainId: 59144,
          amount: "1",
          raw: "native quote handle",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toBeInstanceOf(SweepDustError);
  });

  it("rejects native quote handles whose route fields drift from the requested quote input", async () => {
    const client = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: "USDC",
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: "native quote handle",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned a quote handle with mismatched route fields",
      details: {
        adapter: "native",
        field: "quote",
      },
    });
  });

  it("rejects native quote handles whose slippage drifts from the requested quote input", async () => {
    const client = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          slippagePercent: "1",
          raw: "native quote handle",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned a quote handle with mismatched slippage",
      details: {
        adapter: "native",
        field: "quote",
      },
    });
  });

  it("rejects native quote handles that omit the requested slippage binding", async () => {
    const client = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: "native quote handle",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned a quote handle with mismatched slippage",
      details: {
        adapter: "native",
        field: "quote",
      },
    });
  });

  it("rejects native quote handles that omit bounded economics metadata", async () => {
    const client = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          slippagePercent: input.slippagePercent,
          raw: "native quote handle",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned a quote handle with invalid economics",
      details: {
        adapter: "native",
        field: "quote",
      },
    });
  });

  it("rejects native quote amounts outside the EVM uint256 range", async () => {
    const client = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          slippagePercent: input.slippagePercent,
          destAssetAmountRaw: (1n << 256n).toString(),
          minDestAssetAmountRaw: "1",
          estimatedFeesUsd: "0.01",
          raw: "native quote handle",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned a quote handle with invalid economics",
    });
  });

  it.each([
    ["zero destination output", { destAssetAmountRaw: "0", minDestAssetAmountRaw: "1" }],
    ["zero minimum output", { destAssetAmountRaw: "1", minDestAssetAmountRaw: "0" }],
  ])("rejects native quote handles with %s", async (_label, rawAmounts) => {
    const client = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          slippagePercent: input.slippagePercent,
          ...rawAmounts,
          estimatedFeesUsd: "0.01",
          raw: "quoteId: quote-secret\ncalldata: 0xdeadbeef",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned a quote handle with invalid economics",
      details: {
        adapter: "native",
        field: "quote",
      },
    });
  });

  it("rejects native pending requests with unknown lifecycle status", async () => {
    const client = createNativeClient({
      executeQuote: (async () => {
        return {
          pollingId: "native-poll-1",
          status: "WAITING_FOR_MAGIC",
          intent: "Execute native MetaMask quote",
        };
      }) as never,
    });

    await expect(new NativeAgentWalletAdapter(client).executeQuote("native-quote-1", validExecuteBinding)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned an unknown request status",
      details: {
        adapter: "native",
        field: "status",
      },
    });
  });

  it("rejects unsafe native read-only text outputs without echoing host diagnostics", async () => {
    const client = createNativeClient({
      async authStatus() {
        return "authenticated: true\nprivate key hunter2\nquoteId: native-quote-secret";
      },
    });

    await expect(new NativeAgentWalletAdapter(client).authStatus()).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned unsafe read-only text",
      details: {
        adapter: "native",
        field: "authStatus",
      },
    });
    await expect(new NativeAgentWalletAdapter(client).authStatus()).rejects.not.toMatchObject({
      details: expect.objectContaining({
        output: expect.any(String),
      }),
    });
  });

  it("rejects oversized native read-only text outputs before they can enter logs or API responses", async () => {
    const client = createNativeClient({
      async walletBalance() {
        return "balance\n".repeat(3_000);
      },
    });

    await expect(new NativeAgentWalletAdapter(client).walletBalance([59144], "usd")).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned oversized read-only text",
      details: {
        adapter: "native",
        field: "walletBalance",
        maxLength: 16384,
      },
    });
  });

  it("rejects oversized native quote text before quote parsing", async () => {
    const client = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          slippagePercent: input.slippagePercent,
          destAssetAmountRaw: "1",
          minDestAssetAmountRaw: "1",
          estimatedFeesUsd: "0.01",
          raw: "q".repeat(16_385),
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: {
        adapter: "native",
        field: "quote.raw",
        maxLength: 16_384,
      },
    });
  });

  it("passes reviewed execute binding context to the native client", async () => {
    const calls: unknown[] = [];
    const client = createNativeClient({
      async executeQuote(quoteId, binding) {
        calls.push({ quoteId, binding });
        return {
          pollingId: "native-poll-1",
          status: "AWAITING_MFA",
          intent: "Execute native MetaMask quote",
        };
      },
    });
    const binding = validExecuteBinding;

    await expect(new NativeAgentWalletAdapter(client).executeQuote("native-quote-1", binding)).resolves.toMatchObject({
      pollingId: "native-poll-1",
      status: "AWAITING_MFA",
    });
    expect(calls).toEqual([{ quoteId: "native-quote-1", binding }]);
  });

  it("rejects native execute calls without reviewed binding metadata before calling the native client", async () => {
    const calls: unknown[] = [];
    const client = createNativeClient({
      async executeQuote(quoteId, binding) {
        calls.push({ quoteId, binding });
        return {
          pollingId: "native-poll-1",
          status: "AWAITING_MFA",
          intent: "Execute native MetaMask quote",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).executeQuote("native-quote-1")).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native Agent Wallet execute binding is required",
      details: {
        adapter: "native",
        field: "executeBinding",
      },
    });
    expect(calls).toEqual([]);
  });

  it("rejects unsafe native execute binding metadata before calling the native client", async () => {
    const calls: unknown[] = [];
    const client = createNativeClient({
      async executeQuote(quoteId, binding) {
        calls.push({ quoteId, binding });
        return {
          pollingId: "native-poll-1",
          status: "AWAITING_MFA",
          intent: "Execute native MetaMask quote",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).executeQuote("native-quote-1", {
      ...validExecuteBinding,
      previewIntentHash: "../unsafe",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native Agent Wallet execute binding has an invalid preview intent hash",
    });
    expect(calls).toEqual([]);
  });

  it("rejects native execute binding without reviewed native gas reserve before calling the native client", async () => {
    const calls: unknown[] = [];
    const client = createNativeClient({
      async executeQuote(quoteId, binding) {
        calls.push({ quoteId, binding });
        return {
          pollingId: "native-poll-1",
          status: "AWAITING_MFA",
          intent: "Execute native MetaMask quote",
        };
      },
    });

    const { nativeGasReserveUsd: _nativeGasReserveUsd, ...bindingWithoutReserve } = validExecuteBinding;

    await expect(new NativeAgentWalletAdapter(client).executeQuote("native-quote-1", bindingWithoutReserve as never)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native Agent Wallet execute binding has unexpected fields",
      details: {
        adapter: "native",
        field: "executeBinding",
      },
    });
    expect(calls).toEqual([]);
  });

  it.each([
    ["execution provider", { executionProvider: "external-router" }],
    ["enabled service fee", { serviceFee: { enabled: true, bps: "25", recipient: null, capUsd: "1" } }],
    ["slippage drift", { slippagePercent: "1", maxSlippagePercent: "0.5" }],
    ["raw provider request", { providerRequest: { method: "eth_sendTransaction" } }],
  ])("rejects native execute binding %s drift before calling the native client", async (_name, patch) => {
    const calls: unknown[] = [];
    const client = createNativeClient({
      async executeQuote(quoteId, binding) {
        calls.push({ quoteId, binding });
        return {
          pollingId: "native-poll-1",
          status: "AWAITING_MFA",
          intent: "Execute native MetaMask quote",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(client).executeQuote("native-quote-1", {
      ...validExecuteBinding,
      ...patch,
    } as never)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { adapter: "native", field: "executeBinding" },
    });
    expect(calls).toEqual([]);
  });

  it("rejects native quote or pending handles that include raw execution payload fields", async () => {
    const quoteClient = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: "native quote handle",
          calldata: "0xdeadbeef",
          target: "0x1111111111111111111111111111111111111111",
        };
      },
    });
    const pendingClient = createNativeClient({
      async executeQuote() {
        return {
          pollingId: "native-poll-1",
          status: "AWAITING_MFA",
          intent: "Execute native MetaMask quote",
          transactionHash: "0xdeadbeef",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(quoteClient).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned raw execution payload fields",
      details: {
        adapter: "native",
        field: "quote",
        unsafeFieldCount: 2,
      },
    });
    await expect(new NativeAgentWalletAdapter(pendingClient).executeQuote("native-quote-1", validExecuteBinding)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned raw execution payload fields",
      details: {
        adapter: "native",
        field: "pendingRequest",
        unsafeFieldCount: 1,
      },
    });
  });

  it("rejects inherited raw execution payload fields on native handles", async () => {
    const inheritedPayload = { calldata: "0xdeadbeef" };
    const quoteClient = createNativeClient({
      async quoteSwap(input) {
        return Object.assign(Object.create(inheritedPayload), {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: "native quote handle",
        });
      },
    });

    await expect(new NativeAgentWalletAdapter(quoteClient).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned raw execution payload fields",
      details: {
        adapter: "native",
        field: "quote",
        unsafeFieldCount: 1,
      },
    });
  });

  it("rejects common raw execution container fields on native handles", async () => {
    const quoteClient = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: "native quote handle",
          calls: [],
          userOperation: {},
          authorizationList: [],
          txData: "0xdeadbeef",
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(quoteClient).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned raw execution payload fields",
      details: {
        adapter: "native",
        field: "quote",
        unsafeFieldCount: 4,
      },
    });
  });

  it("rejects case-variant raw execution payload fields on native handles", async () => {
    const quoteClient = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: "native quote handle",
          CallData: "0xdeadbeef",
          metadata: {
            TransactionRequest: { To: "0x1111111111111111111111111111111111111111" },
          },
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(quoteClient).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned raw execution payload fields",
      details: {
        adapter: "native",
        field: "quote",
        unsafeFieldCount: 3,
      },
    });
  });

  it("rejects nested raw execution payload fields on native handles", async () => {
    const quoteClient = createNativeClient({
      async quoteSwap(input) {
        return {
          quoteId: "native-quote-1",
          fromSymbol: input.fromSymbol,
          toSymbol: input.toSymbol,
          fromChainId: input.fromChainId,
          toChainId: input.toChainId,
          amount: input.amount,
          raw: "native quote handle",
          metadata: {
            calldata: "0xdeadbeef",
            route: [{ transactionRequest: { to: "0x1111111111111111111111111111111111111111" } }],
          },
        };
      },
    });

    await expect(new NativeAgentWalletAdapter(quoteClient).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned raw execution payload fields",
      details: {
        adapter: "native",
        field: "quote",
        unsafeFieldCount: 3,
      },
    });
  });

  it("rejects non-object native handles with a controlled parse failure", async () => {
    const quoteClient = createNativeClient({
      async quoteSwap() {
        return null as never;
      },
    });

    await expect(new NativeAgentWalletAdapter(quoteClient).quoteSwap({
      fromSymbol: "LINEA",
      toSymbol: "ETH",
      amount: "1",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "Native MetaMask Agent Wallet API returned an invalid handle",
      details: {
        adapter: "native",
        field: "quote",
      },
    });
  });

  it("rejects native clients that expose raw signing or calldata execution methods", async () => {
    const client = {
      async walletAddress() {
        throw new Error("native client should not be called");
      },
      async sendTransaction() {
        return "0xtransaction";
      },
      async executeCalldata() {
        return "0xtransaction";
      },
    } as unknown as NativeMetaMaskAgentWalletClient;

    await expect(new NativeAgentWalletAdapter(client).walletAddress()).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      message: expect.stringContaining("must expose quote-handle execution only"),
      details: {
        adapter: "native",
        unsafeMethodCount: 2,
      },
    });
  });

  it("rejects incomplete native clients before calling host methods", async () => {
    const client = {
      async walletAddress() {
        throw new Error("native client should not be called");
      },
    } as unknown as NativeMetaMaskAgentWalletClient;

    await expect(new NativeAgentWalletAdapter(client).walletAddress()).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      message: "Native MetaMask Agent Wallet API must expose the complete typed quote-handle gateway",
      details: {
        adapter: "native",
        missingMethodCount: 7,
      },
    });
  });
});

describe("agent wallet adapter factory", () => {
  it("defaults to the CLI adapter mode", () => {
    expect(agentWalletAdapterMode({})).toBe("cli");
    expect(createConfiguredAgentWalletAdapter({ env: {} }).constructor.name).toBe("AgentWalletAdapter");
  });

  it("selects the native adapter only when explicitly configured", async () => {
    const adapter = createConfiguredAgentWalletAdapter({
      env: { SWEEP_DUST_AGENT_WALLET_ADAPTER: "native" },
    });

    expect(agentWalletAdapterMode({ SWEEP_DUST_AGENT_WALLET_ADAPTER: "native" })).toBe("native");
    await expect(adapter.authStatus()).rejects.toMatchObject({ code: "AGENT_WALLET_NOT_READY" });
  });
});
