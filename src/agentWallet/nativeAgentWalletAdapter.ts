import type {
  AgentWalletPendingRequest,
  AgentWalletQuote,
  HexAddress,
} from "../domain/types.js";
import { parseUint256DecimalString } from "../domain/decimal.js";
import { SweepDustError } from "../domain/errors.js";
import { containsUnsafeLogText } from "../security/redaction.js";
import type {
  AgentWalletExecuteBinding,
  AgentWalletExecuteOptions,
  AgentWalletHost,
  AgentWalletReadOnlyOptions,
  QuoteSwapInput,
} from "./gateway.js";
import { assertAgentWalletExecuteBinding, isSafeAgentWalletHumanAmount } from "./executeBindingValidation.js";
import { assertSafeAgentWalletId } from "./idValidation.js";

export interface NativeMetaMaskAgentWalletClient extends AgentWalletHost {}

const notConfiguredMessage =
  "Native MetaMask Agent Wallet API is not configured. Use the CLI adapter for the local MVP or inject a typed native MetaMask client.";
const evmAddressPattern = /^0x[0-9a-fA-F]{40}$/;
const maxNativeReadOnlyTextLength = 16_384;
const unsafeNativeMethodNames = [
  "sendTransaction",
  "signTransaction",
  "signMessage",
  "signTypedData",
  "executeCalldata",
  "executeTransaction",
  "sendRawTransaction",
  "request",
  "provider",
] as const;
const requiredNativeMethodNames = [
  "walletAddress",
  "authStatus",
  "initShow",
  "walletBalance",
  "quoteSwap",
  "executeQuote",
  "watchRequest",
  "swapStatus",
] as const;
const unsafeNativePayloadFieldNames = new Set([
  "approvalData",
  "bridgeData",
  "authorizationList",
  "call",
  "callData",
  "calls",
  "calldata",
  "data",
  "permit",
  "permitData",
  "recipient",
  "request",
  "selector",
  "spender",
  "target",
  "to",
  "transaction",
  "transactionData",
  "transactionHash",
  "transactionRequest",
  "tx",
  "txData",
  "txHash",
  "unsignedTransaction",
  "userOp",
  "userOperation",
  "value",
]);
const normalizedUnsafeNativePayloadFieldNames = new Set(
  [...unsafeNativePayloadFieldNames].map((field) => field.toLowerCase()),
);
const allowedPendingStatuses = new Set<AgentWalletPendingRequest["status"]>([
  "PENDING",
  "AWAITING_MFA",
  "BROADCASTED",
  "APPROVED",
  "CONFIRMED",
  "REJECTED",
  "FAILED",
  "EXPIRED",
  "COMPLETED",
]);

export class NativeAgentWalletAdapter implements AgentWalletHost {
  constructor(private readonly client?: NativeMetaMaskAgentWalletClient) {}

  async walletAddress(): Promise<HexAddress> {
    const address = await this.configuredClient().walletAddress();
    if (!evmAddressPattern.test(address)) {
      throw new SweepDustError("Native MetaMask Agent Wallet API returned an invalid wallet address", "AGENT_WALLET_PARSE_FAILED", {
        adapter: "native",
        field: "walletAddress",
      });
    }
    return address;
  }

  async authStatus(): Promise<string> {
    return assertSafeNativeReadOnlyText(await this.configuredClient().authStatus(), "authStatus");
  }

  async initShow(): Promise<string> {
    return assertSafeNativeReadOnlyText(await this.configuredClient().initShow(), "initShow");
  }

  async walletBalance(
    chainIds: number[],
    currency?: string,
    options?: AgentWalletReadOnlyOptions,
  ): Promise<string> {
    return assertSafeNativeReadOnlyText(
      await this.configuredClient().walletBalance(chainIds, currency, options),
      "walletBalance",
    );
  }

  async quoteSwap(input: QuoteSwapInput, options?: AgentWalletReadOnlyOptions): Promise<AgentWalletQuote> {
    const quote = await this.configuredClient().quoteSwap(input, options);
    assertNoRawExecutionPayloadFields(quote, "quote");
    assertSafeNativeQuoteRaw(quote.raw);
    assertSafeAgentWalletId(quote.quoteId, "quoteId");
    assertQuoteMatchesInput(quote, input);
    return quote;
  }

  async executeQuote(
    quoteId: string,
    binding?: AgentWalletExecuteBinding,
    options?: AgentWalletExecuteOptions,
  ): Promise<AgentWalletPendingRequest> {
    assertSafeAgentWalletId(quoteId, "quoteId");
    if (!binding) {
      throw new SweepDustError("Native Agent Wallet execute binding is required", "AGENT_WALLET_PARSE_FAILED", {
        adapter: "native",
        field: "executeBinding",
      });
    }
    assertAgentWalletExecuteBinding(binding, "native");
    await options?.assertCanExecute?.();
    const pending = await this.configuredClient().executeQuote(quoteId, binding, options);
    assertNoRawExecutionPayloadFields(pending, "pendingRequest");
    if (!pending.pollingId) {
      throw new SweepDustError("Native Agent Wallet execute output did not include pollingId", "AGENT_WALLET_PARSE_FAILED");
    }
    assertSafeAgentWalletId(pending.pollingId, "pollingId");
    assertKnownPendingStatus(pending);
    return pending;
  }

  async watchRequest(pollingId: string): Promise<AgentWalletPendingRequest> {
    assertSafeAgentWalletId(pollingId, "pollingId");
    const pending = await this.configuredClient().watchRequest(pollingId);
    assertNoRawExecutionPayloadFields(pending, "pendingRequest");
    if (!pending.pollingId) {
      throw new SweepDustError("Native Agent Wallet watch output did not include pollingId", "AGENT_WALLET_PARSE_FAILED");
    }
    assertSafeAgentWalletId(pending.pollingId, "pollingId");
    assertKnownPendingStatus(pending);
    return pending;
  }

  async swapStatus(quoteId: string): Promise<string> {
    assertSafeAgentWalletId(quoteId, "quoteId");
    return assertSafeNativeReadOnlyText(await this.configuredClient().swapStatus(quoteId), "swapStatus");
  }

  private configuredClient(): NativeMetaMaskAgentWalletClient {
    if (!this.client) {
      throw new SweepDustError(notConfiguredMessage, "AGENT_WALLET_NOT_READY", {
        adapter: "native",
        configured: false,
      });
    }
    const unsafeMethods = unsafeNativeMethodNames.filter((method) =>
      method in (this.client as unknown as Record<string, unknown>)
    );
    if (unsafeMethods.length > 0) {
      throw new SweepDustError(
        "Native MetaMask Agent Wallet API must expose quote-handle execution only",
        "AGENT_WALLET_NOT_READY",
        {
          adapter: "native",
          unsafeMethodCount: unsafeMethods.length,
        },
      );
    }
    const missingMethods = requiredNativeMethodNames.filter((method) =>
      typeof (this.client as unknown as Record<string, unknown>)[method] !== "function"
    );
    if (missingMethods.length > 0) {
      throw new SweepDustError(
        "Native MetaMask Agent Wallet API must expose the complete typed quote-handle gateway",
        "AGENT_WALLET_NOT_READY",
        {
          adapter: "native",
          missingMethodCount: missingMethods.length,
        },
      );
    }
    return this.client;
  }
}

function assertSafeNativeQuoteRaw(value: unknown): asserts value is string {
  if (typeof value !== "string" || value.length > maxNativeReadOnlyTextLength) {
    throw new SweepDustError("Native MetaMask Agent Wallet API returned invalid or oversized quote text", "AGENT_WALLET_PARSE_FAILED", {
      adapter: "native",
      field: "quote.raw",
      maxLength: maxNativeReadOnlyTextLength,
    });
  }
}

function assertSafeNativeReadOnlyText(
  value: string,
  field: "authStatus" | "initShow" | "walletBalance" | "swapStatus",
): string {
  if (typeof value !== "string") {
    throw new SweepDustError("Native MetaMask Agent Wallet API returned invalid read-only text", "AGENT_WALLET_PARSE_FAILED", {
      adapter: "native",
      field,
    });
  }
  if (value.length > maxNativeReadOnlyTextLength) {
    throw new SweepDustError("Native MetaMask Agent Wallet API returned oversized read-only text", "AGENT_WALLET_PARSE_FAILED", {
      adapter: "native",
      field,
      maxLength: maxNativeReadOnlyTextLength,
    });
  }
  if (containsUnsafeLogText(value)) {
    throw new SweepDustError("Native MetaMask Agent Wallet API returned unsafe read-only text", "AGENT_WALLET_PARSE_FAILED", {
      adapter: "native",
      field,
    });
  }
  return value;
}

function assertNoRawExecutionPayloadFields(
  value: AgentWalletQuote | AgentWalletPendingRequest,
  field: "quote" | "pendingRequest",
): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SweepDustError("Native MetaMask Agent Wallet API returned an invalid handle", "AGENT_WALLET_PARSE_FAILED", {
      adapter: "native",
      field,
    });
  }
  const record = value as unknown as Record<string, unknown>;
  const unsafeFieldCount = countUnsafePayloadFields(record, new Set<object>());
  if (unsafeFieldCount > 0) {
    throw new SweepDustError(
      "Native MetaMask Agent Wallet API returned raw execution payload fields",
      "AGENT_WALLET_PARSE_FAILED",
      {
        adapter: "native",
        field,
        unsafeFieldCount,
      },
    );
  }
}

function countUnsafePayloadFields(value: unknown, seen: Set<object>): number {
  if (typeof value !== "object" || value === null) {
    return 0;
  }
  if (seen.has(value)) {
    return 0;
  }
  seen.add(value);

  let count = 0;
  const record = value as Record<string, unknown>;
  for (const key in record) {
    if (normalizedUnsafeNativePayloadFieldNames.has(key.toLowerCase())) {
      count += 1;
    }
    count += countUnsafePayloadFields(record[key], seen);
  }
  return count;
}

function assertQuoteMatchesInput(quote: AgentWalletQuote, input: QuoteSwapInput): void {
  if (
    quote.fromSymbol !== input.fromSymbol ||
    quote.toSymbol !== input.toSymbol ||
    quote.fromChainId !== input.fromChainId ||
    quote.toChainId !== input.toChainId ||
    quote.amount !== input.amount
  ) {
    throw new SweepDustError(
      "Native MetaMask Agent Wallet API returned a quote handle with mismatched route fields",
      "AGENT_WALLET_PARSE_FAILED",
      {
        adapter: "native",
        field: "quote",
      },
    );
  }
  if (quote.slippagePercent !== input.slippagePercent) {
    throw new SweepDustError(
      "Native MetaMask Agent Wallet API returned a quote handle with mismatched slippage",
      "AGENT_WALLET_PARSE_FAILED",
      {
        adapter: "native",
        field: "quote",
      },
    );
  }
  const expectedStrategy = input.quoteStrategy ?? [];
  const returnedStrategy = quote.quoteStrategy ?? [];
  if (
    returnedStrategy.length !== expectedStrategy.length
    || returnedStrategy.some((criterion, index) => criterion !== expectedStrategy[index])
  ) {
    throw new SweepDustError(
      "Native MetaMask Agent Wallet API returned a quote handle with mismatched quote strategy",
      "AGENT_WALLET_PARSE_FAILED",
      {
        adapter: "native",
        field: "quote",
      },
    );
  }
  assertNativeQuoteEconomics(quote);
}

function assertNativeQuoteEconomics(quote: AgentWalletQuote): void {
  const destAssetAmountRaw = safeNativeRawAmount(quote.destAssetAmountRaw);
  const minDestAssetAmountRaw = safeNativeRawAmount(quote.minDestAssetAmountRaw);
  if (
    destAssetAmountRaw === undefined ||
    minDestAssetAmountRaw === undefined ||
    destAssetAmountRaw <= 0n ||
    minDestAssetAmountRaw <= 0n ||
    minDestAssetAmountRaw > destAssetAmountRaw ||
    !isSafeAgentWalletHumanAmount(quote.estimatedFeesUsd ?? "")
  ) {
    throw new SweepDustError(
      "Native MetaMask Agent Wallet API returned a quote handle with invalid economics",
      "AGENT_WALLET_PARSE_FAILED",
      {
        adapter: "native",
        field: "quote",
      },
    );
  }
}

function safeNativeRawAmount(value: unknown): bigint | undefined {
  return parseUint256DecimalString(value);
}

function assertKnownPendingStatus(pending: AgentWalletPendingRequest): void {
  if (!allowedPendingStatuses.has(pending.status)) {
    throw new SweepDustError(
      "Native MetaMask Agent Wallet API returned an unknown request status",
      "AGENT_WALLET_PARSE_FAILED",
      {
        adapter: "native",
        field: "status",
      },
    );
  }
}
