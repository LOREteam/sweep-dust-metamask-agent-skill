import { describe, expect, it } from "vitest";

import {
  AgentWalletAdapter,
  hasCommandCapability,
  hasTextCommandCapability,
  parseTransferOutput,
} from "../src/agentWallet/agentWalletAdapter.js";
import { createConfiguredAgentWalletAdapter } from "../src/agentWallet/agentWalletFactory.js";
import {
  CommandCancelledError,
  CommandPreSpawnRejectedError,
  type CommandResult,
  type CommandRunOptions,
  type CommandRunner,
} from "../src/agentWallet/commandRunner.js";
import type {
  AgentWalletExecuteBinding,
  QuoteSwapInput,
} from "../src/agentWallet/gateway.js";
import { parseAgentWalletCliVersion } from "../src/config/agentWalletCliContract.js";
import { minimumRawAmountForSlippage } from "../src/config/slippage.js";
import { SweepDustError } from "../src/domain/errors.js";

describe("parseAgentWalletCliVersion", () => {
  it.each([
    ["@metamask/agent-wallet/5.2.0 win32-x64 node-v24.5.0\n", "5.2.0"],
    ["mm v5.2.0\n", "5.2.0"],
  ])("parses one exact reviewed package version from %j", (output, expected) => {
    expect(parseAgentWalletCliVersion(output)).toBe(expected);
  });

  it.each([
    "@metamask/agent-wallet/not-semver",
    "@metamask/agentic-cli/5.2.0",
    "@metamask/agent-wallet/5.2.0 @metamask/agent-wallet/6.0.0",
  ])("rejects malformed, wrong-package, or ambiguous output: %j", (output) => {
    expect(parseAgentWalletCliVersion(output)).toBeUndefined();
  });
});

class FakeCommandRunner implements CommandRunner {
  readonly calls: string[][] = [];
  readonly postPreSpawnCalls: string[][] = [];
  readonly options: Array<CommandRunOptions | undefined> = [];

  constructor(
    private readonly results: Array<CommandResult | Error>,
    private readonly redactedSecrets: readonly string[] = [],
  ) {}

  async run(
    command: string,
    args: string[],
    options?: CommandRunOptions,
  ): Promise<CommandResult> {
    this.calls.push([command, ...args]);
    this.options.push(options);
    try {
      await options?.beforeSpawn?.();
    } catch (error) {
      throw new CommandPreSpawnRejectedError(error);
    }
    this.postPreSpawnCalls.push([command, ...args]);
    const result = this.results.shift();
    if (!result) {
      throw new Error("No fake command result configured");
    }
    if (result instanceof Error) {
      throw new Error(redactFakeSecrets(result.message, this.redactedSecrets));
    }
    return {
      ...result,
      stdout: redactFakeSecrets(result.stdout, this.redactedSecrets),
      stderr: redactFakeSecrets(result.stderr, this.redactedSecrets),
    };
  }
}

function redactFakeSecrets(value: string, secrets: readonly string[]): string {
  return secrets.reduce(
    (redacted, secret) => redacted.split(secret).join("[REDACTED]"),
    value,
  );
}

describe("AgentWalletAdapter", () => {
  it("authStatus calls mm auth status with toon output and returns authenticated stdout", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "status: AUTHENTICATED\n", stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    const status = await adapter.authStatus();

    expect(runner.calls).toEqual([["mm", "auth", "status", "--toon"]]);
    expect(runner.options).toEqual([{
      timeoutMs: 10_000,
      completeOnStructuredSuccessIdleMs: 500,
    }]);
    expect(status).toContain("AUTHENTICATED");
  });

  it("accepts authenticated status after the known Agent Wallet Windows shutdown assertion", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: true\ndata:\n  authenticated: true\n",
        stderr: "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 76\n",
        exitCode: 3221226505,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.authStatus()).resolves.toContain("authenticated: true");
    expect(runner.calls).toEqual([["mm", "auth", "status", "--toon"]]);
  });

  it("accepts the same shutdown assertion at the Node 24 libuv source line", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: true\ndata:\n  authenticated: true\n",
        stderr: "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 94\n",
        exitCode: 3221226505,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.authStatus()).resolves.toContain("authenticated: true");
  });

  it("accepts successful read-only output when the known shutdown assertion follows a CLI crash preamble", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: true\ndata:\n  address: 0xee6168555e90c11d3db3033cfe31b8ed76b88354\n",
        stderr: "Windows process shutdown\nlibuv cleanup\nAssertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 94\n",
        exitCode: 3221226505,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletAddress()).resolves.toBe("0xee6168555e90c11d3db3033cfe31b8ed76b88354");
  });

  it("does not mask a shutdown assertion from another libuv source file", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: true\ndata:\n  authenticated: true\n",
        stderr: "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\tcp.c, line 94\n",
        exitCode: 3221226505,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.authStatus()).rejects.toThrow("MetaMask Agent Wallet command failed");
  });

  it("does not mask the shutdown assertion when the CLI result is not successful", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: false\ndata:\n  ok: true\nerror:\n  code: AUTH_ERROR\n",
        stderr: "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 76\n",
        exitCode: 3221226505,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.authStatus()).rejects.toThrow("MetaMask Agent Wallet command failed");
    expect(runner.calls).toEqual([["mm", "auth", "status", "--toon"]]);
  });

  it("accepts other successful read-only output after the known shutdown assertion", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: true\ndata:\n  chains[1]:\n    - reference: 1\n",
        stderr: "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 76\n",
        exitCode: 3221226505,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.chainsList()).resolves.toContain("reference: 1");
    expect(runner.calls).toEqual([["mm", "chains", "list", "--toon"]]);
  });

  it("does not mask additional stderr output alongside the known shutdown assertion", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: true\n",
        stderr: "request failed\nAssertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 76\n",
        exitCode: 3221226505,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.chainsList()).rejects.toThrow("MetaMask Agent Wallet command failed");
  });

  it("does not mask a structured error before the known shutdown assertion", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: true\n",
        stderr: "error: request failed\nAssertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 94\n",
        exitCode: 3221226505,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.chainsList()).rejects.toThrow("MetaMask Agent Wallet command failed");
  });

  it("chainsList calls mm chains list with toon output", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "namespace: eip155\nreference: 1\n", stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    const output = await adapter.chainsList();

    expect(runner.calls).toEqual([["mm", "chains", "list", "--toon"]]);
    expect(output).toContain("eip155");
  });
  it("tokenAssets calls mm token assets with CAIP-19 asset ids and toon output", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "ok: true\ndata:\n  decimals: 6\n", stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    const output = await adapter.tokenAssets([
      "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
    ]);

    expect(runner.calls).toEqual([[
      "mm",
      "token",
      "assets",
      "--asset-ids",
      "eip155:8453/erc20:0x00000000000000000000000000000000000000aa",
      "--toon",
    ]]);
    expect(output).toContain("decimals");
  });

  it("quoteSwap builds quote command, parses quoteId, and returns an AgentWalletQuote", async () => {
    const quoteInput = {
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    };
    const runner = new FakeCommandRunner([
      ...v6AllQuotesCapabilityResults(),
      allQuotesCommandResult(quoteInput),
    ]);
    const adapter = new AgentWalletAdapter(runner);

    const quote = await adapter.quoteSwap(quoteInput);

    expect(runner.calls.at(-1)).toEqual([
      "mm",
      "swap",
      "quote",
      "--from",
      "USDC",
      "--to",
      "ETH",
      "--amount",
      "2.5",
      "--from-chain-id",
      "59144",
      "--slippage",
      "0.5",
      "--all-quotes",
      "--json",
    ]);
    expect(quote).toMatchObject({
      quoteId: "quote-1",
      fromSymbol: "USDC",
      toSymbol: "ETH",
      fromChainId: 59144,
      toChainId: 59144,
      amount: "2.5",
      slippagePercent: "0.5",
      sourceUsdValue: "2.5",
      estimatedFeesUsd: "0.12",
      selection: {
        mode: "all-quotes",
        candidateCount: 2,
        selectedIndex: 0,
        appliedStrategy: ["cost", "speed"],
      },
    });
  });

  it("quoteSwap normalizes array-shaped feeData entries before fee accounting", async () => {
    const quoteInput = {
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    };
    const quoteResult = allQuotesCommandResult(quoteInput);
    const payload = JSON.parse(quoteResult.stdout) as {
      data: {
        quote: { feeData: unknown };
        allQuotes: Array<{ feeData: unknown }>;
      };
    };
    payload.data.quote.feeData = [{ name: "metabridge", usd: "0.12" }];
    payload.data.allQuotes[0]!.feeData = [{ name: "metabridge", usd: "0.12" }];
    payload.data.allQuotes[1]!.feeData = [{ name: "metabridge", usd: "0.13" }];
    const runner = new FakeCommandRunner([
      ...v6AllQuotesCapabilityResults(),
      { ...quoteResult, stdout: JSON.stringify(payload) },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.quoteSwap(quoteInput)).resolves.toMatchObject({
      quoteId: "quote-1",
      estimatedFeesUsd: "0.12",
      gasEconomics: expect.objectContaining({
        serviceFeeUsd: "0.12",
        gaslessRelayFeeUsd: "0",
      }),
    });
  });

  it("rejects malformed source USD valuation in the selected quote", async () => {
    const quoteInput = {
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    };
    const quoteResult = allQuotesCommandResult(quoteInput);
    const payload = JSON.parse(quoteResult.stdout) as {
      data: {
        quote: { priceData: { totalFromAmountUsd: unknown } };
        allQuotes: Array<{ priceData: { totalFromAmountUsd: unknown } }>;
      };
    };
    payload.data.quote.priceData.totalFromAmountUsd = "1e309";
    payload.data.allQuotes[0]!.priceData.totalFromAmountUsd = "1e309";
    const adapter = new AgentWalletAdapter(new FakeCommandRunner([
      ...v6AllQuotesCapabilityResults(),
      { ...quoteResult, stdout: JSON.stringify(payload) },
    ]));

    await expect(adapter.quoteSwap(quoteInput)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { field: "priceData.totalFromAmountUsd" },
    });
  });

  it("quoteSwap passes exact ERC-20 contract addresses to CLI when asset ids are bound", async () => {
    const sourceToken = "0x1111111111111111111111111111111111111111";
    const quoteInput = {
      fromSymbol: "USDC",
      toSymbol: "ETH",
      fromAssetId: `eip155:59144/erc20:${sourceToken}`,
      toAssetId: "eip155:59144/slip44:60",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    };
    const runner = new FakeCommandRunner([
      ...v6AllQuotesCapabilityResults(),
      allQuotesCommandResult(quoteInput),
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.quoteSwap(quoteInput)).resolves.toMatchObject({ quoteId: "quote-1" });

    expect(runner.calls.at(-1)).toEqual([
      "mm",
      "swap",
      "quote",
      "--from",
      sourceToken,
      "--to",
      "ETH",
      "--amount",
      "2.5",
      "--from-chain-id",
      "59144",
      "--slippage",
      "0.5",
      "--all-quotes",
      "--json",
    ]);
  });

  it("retries quoteSwap after transient Agent Wallet fetch failures", async () => {
    const quoteInput = {
      fromSymbol: "ETH",
      toSymbol: "ETH",
      amount: "0.0001",
      fromChainId: 59144,
      toChainId: 42161,
      slippagePercent: "0.5",
    };
    const runner = new FakeCommandRunner([
      ...v6AllQuotesCapabilityResults(),
      {
        stdout: "ok: false\nerror:\n  code: AUTH_ERROR\n  message: fetch failed\n",
        stderr: "",
        exitCode: 1,
      },
      allQuotesCommandResult(quoteInput),
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.quoteSwap(quoteInput)).resolves.toMatchObject({ quoteId: "quote-1" });
    expect(runner.calls.slice(-2)).toEqual([
      expect.arrayContaining(["mm", "swap", "quote", "--all-quotes", "--json"]),
      expect.arrayContaining(["mm", "swap", "quote", "--all-quotes", "--json"]),
    ]);
  });

  it("walletAddress calls mm wallet address and parses the active EVM address", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: true\ndata:\n  address: 0xee6168555e90c11d3db3033cfe31b8ed76b88354\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletAddress()).resolves.toBe(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    );
    expect(runner.calls).toEqual([["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"]]);
  });

  it("retries read-only Agent Wallet commands once after transient auth fetch failures", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "",
        stderr: "ok: false\nerror:\n  code: AUTH_ERROR\n  message: fetch failed\n",
        exitCode: 1,
      },
      {
        stdout: "ok: true\ndata:\n  address: 0xee6168555e90c11d3db3033cfe31b8ed76b88354\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletAddress()).resolves.toBe(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    );
    expect(runner.calls).toEqual([
      ["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"],
      ["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"],
    ]);
  });

  it("retries read-only Agent Wallet commands after repeated transient auth fetch failures", async () => {
    const transientFailure = {
      stdout: "",
      stderr: "ok: false\nerror:\n  code: AUTH_ERROR\n  message: fetch failed\n",
      exitCode: 1,
    };
    const runner = new FakeCommandRunner([
      transientFailure,
      transientFailure,
      {
        stdout: "ok: true\ndata:\n  address: 0xee6168555e90c11d3db3033cfe31b8ed76b88354\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletAddress()).resolves.toBe(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    );
    expect(runner.calls).toEqual([
      ["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"],
      ["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"],
      ["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"],
    ]);
  });

  it("stops read-only Agent Wallet retries after the bounded transient attempt limit", async () => {
    const transientFailure = {
      stdout: "",
      stderr: "ok: false\nerror:\n  code: AUTH_ERROR\n  message: fetch failed\n",
      exitCode: 1,
    };
    const runner = new FakeCommandRunner([
      transientFailure,
      transientFailure,
      transientFailure,
      {
        stdout: "ok: true\ndata:\n  address: 0xee6168555e90c11d3db3033cfe31b8ed76b88354\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletAddress()).rejects.toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
    });
    expect(runner.calls).toEqual([
      ["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"],
      ["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"],
      ["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"],
    ]);
  });

  it("walletBalance scopes balance reads to selected chains", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: true\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletBalance([59144, 42161], "usd")).resolves.toBe("ok: true\n");
    expect(runner.calls).toEqual([
      [
        "mm",
        "wallet",
        "balance",
        "--currency",
        "usd",
        "--chain-ids",
        "59144,42161",
        "--toon",
      ],
    ]);
  });

  it("selects an Agent Wallet with the v6 positional address syntax", async () => {
    const runner = new FakeCommandRunner([{
      stdout: "ok: true\n",
      stderr: "",
      exitCode: 0,
    }]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.selectWalletByAddress(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    )).resolves.toBeUndefined();
    expect(runner.calls).toEqual([[
      "mm",
      "wallet",
      "select",
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
      "--chain-namespace",
      "evm",
      "--toon",
    ]]);
  });

  it("redacts the positional v6 wallet address from selection failures", async () => {
    const runner = new FakeCommandRunner([{
      stdout: "ok: false\nerror:\n  code: WALLET_NOT_FOUND\n",
      stderr: "",
      exitCode: 1,
    }]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.selectWalletByAddress(
      "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
    )).rejects.toMatchObject({
      details: {
        args: ["wallet", "select", "[REDACTED]", "--chain-namespace", "evm", "--toon"],
      },
    });
  });

  it("rejects an invalid wallet selection before invoking MetaMask", async () => {
    const runner = new FakeCommandRunner([]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.selectWalletByAddress("0x123" as never)).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
    });
    expect(runner.calls).toEqual([]);
  });

  it("maps a cancelled wallet balance command to the bounded Preview cancellation error", async () => {
    const controller = new AbortController();
    const runner: CommandRunner = {
      async run(_command, _args, options) {
        controller.abort();
        expect(options?.signal).toBe(controller.signal);
        throw new CommandCancelledError();
      },
    };
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletBalance([8453], "usd", { signal: controller.signal })).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { stage: "preview_cancelled" },
    });
  });

  it("does not retry a transient read-only failure after Preview cancellation", async () => {
    const controller = new AbortController();
    let calls = 0;
    const runner: CommandRunner = {
      async run() {
        calls += 1;
        controller.abort();
        return { stdout: "", stderr: "fetch failed", exitCode: 1 };
      },
    };
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletBalance([8453], "usd", { signal: controller.signal })).rejects.toMatchObject({
      details: { stage: "preview_cancelled" },
    });
    expect(calls).toBe(1);
  });

  it("retries walletBalance after transient Agent Wallet HTTP 429 rate limits", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout:
          "ok: false\nerror:\n  code: WALLET_ERROR\n  message: Accounts balances request failed with HTTP 429.\n",
        stderr: "",
        exitCode: 1,
      },
      {
        stdout: "ok: true\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletBalance([59144], "usd")).resolves.toBe("ok: true\n");
    expect(runner.calls).toEqual([
      ["mm", "wallet", "balance", "--currency", "usd", "--chain-ids", "59144", "--toon"],
      ["mm", "wallet", "balance", "--currency", "usd", "--chain-ids", "59144", "--toon"],
    ]);
  });

  it("retries walletBalance after transient wallet fetch failures", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "ok: false\nerror:\n  code: WALLET_ERROR\n  message: fetch failed\n",
        stderr: "",
        exitCode: 1,
      },
      {
        stdout: "ok: true\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletBalance([8453], "usd")).resolves.toBe("ok: true\n");
    expect(runner.calls).toEqual([
      ["mm", "wallet", "balance", "--currency", "usd", "--chain-ids", "8453", "--toon"],
      ["mm", "wallet", "balance", "--currency", "usd", "--chain-ids", "8453", "--toon"],
    ]);
  });

  it("blocks CLI execute before spawning a command because the CLI cannot enforce reviewed binding", async () => {
    const runner = new FakeCommandRunner([]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.executeQuote("quote-1")).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", executionSupported: false },
    });
    expect(runner.calls).toEqual([]);
  });

  it("executes a quote in explicit controlled mode only after validating the complete binding", async () => {
    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      {
        stdout: "pollingId: poll-1\nstatus: AWAITING_MFA\nintent: Controlled swap\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).resolves.toMatchObject({
      pollingId: "poll-1",
      status: "AWAITING_MFA",
    });
    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "swap", "execute", "--help"],
      ["mm", "wallet", "requests", "watch", "--help"],
      ["mm", "swap", "status", "--help"],
      ["mm", "swap", "quote", "--help"],
      ["mm", "transfer", "--help"],
      ["mm", "swap", "execute", "--quote-id", "quote-1", "--wallet-timeout", "600", "--toon"],
    ]);
    expect(runner.options.slice(0, 6).every(
      (options) => options?.completeOnStructuredSuccessIdleMs === 500,
    )).toBe(true);
    expect(runner.options[6]).toEqual({ timeoutMs: 615_000 });
  });

  it("accepts the exact reviewed bare CLI semantic version after the command contracts verify", async () => {
    const capabilities = controlledExecutionCapabilityResults();
    capabilities[0] = { stdout: "8.0.0\n", stderr: "", exitCode: 0 };
    const runner = new FakeCommandRunner([
      ...capabilities,
      { stdout: "status: COMPLETED\n", stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).resolves.toMatchObject({
      status: "COMPLETED",
    });
  });

  it("ignores CLI update warnings while enforcing the reviewed version stdout", async () => {
    const capabilities = controlledExecutionCapabilityResults();
    capabilities[0] = {
      stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n",
      stderr: [
        "Warning: @metamask/agent-wallet update available from 8.0.0 to 8.0.1.",
        "Run npm install -g @metamask/agent-wallet to update.",
      ].join("\n"),
      exitCode: 0,
    };
    const runner = new FakeCommandRunner([
      ...capabilities,
      { stdout: "status: COMPLETED\n", stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).resolves.toMatchObject({
      status: "COMPLETED",
    });
    expect(runner.calls[0]).toEqual(["mm", "--version"]);
  });

  it("returns a typed reviewed-CLI capability snapshot without claiming batch or service-fee support", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n",
        stderr: "",
        exitCode: 0,
      },
      ...controlledExecutionCoreCapabilityResults().slice(1),
      {
        stdout: reviewedQuoteCapabilityHelp(
          "--strategy <strategy> --all-quotes",
          ["--strategy", "--all-quotes"],
        ),
        stderr: "",
        exitCode: 0,
      },
      {
        stdout: reviewedTransferCapabilityHelp(),
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executionCapabilities()).resolves.toEqual({
      cliVersion: "8.0.0",
      cliMajor: 8,
      quoteIdExecute: true,
      pollingIdWatch: true,
      quoteIdStatus: true,
      quoteStrategy: true,
      allQuotes: true,
      transferGasToken: true,
      smarterSwapRouting: false,
      gaslessSwap: false,
      atomicMultiTokenBatch: false,
      integratorServiceFee: false,
      approvalManagedByProvider: true,
      allowanceCleanupSupported: true,
    });
    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "swap", "execute", "--help"],
      ["mm", "wallet", "requests", "watch", "--help"],
      ["mm", "swap", "status", "--help"],
      ["mm", "swap", "quote", "--help"],
      ["mm", "transfer", "--help"],
    ]);
  });

  it("detects gasless and atomic batch quote capabilities from v6 help flags without service-fee support", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n",
        stderr: "",
        exitCode: 0,
      },
      ...controlledExecutionCoreCapabilityResults().slice(1),
      {
        stdout: reviewedQuoteCapabilityHelp(
          "--strategy <strategy> --all-quotes --batch --gasless",
          ["--strategy", "--all-quotes", "--batch", "--gasless"],
        ),
        stderr: "",
        exitCode: 0,
      },
      {
        stdout: reviewedTransferCapabilityHelp(),
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executionCapabilities()).resolves.toMatchObject({
      quoteStrategy: true,
      allQuotes: true,
      transferGasToken: true,
      smarterSwapRouting: false,
      gaslessSwap: true,
      atomicMultiTokenBatch: true,
      integratorServiceFee: false,
    });
  });

  it("detects smarter swap routing quote capability from v6 help flags", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n",
        stderr: "",
        exitCode: 0,
      },
      ...controlledExecutionCoreCapabilityResults().slice(1),
      {
        stdout: reviewedQuoteCapabilityHelp(
          "--strategy <strategy> --all-quotes --smart --smarter",
          ["--strategy", "--all-quotes", "--smart", "--smarter"],
        ),
        stderr: "",
        exitCode: 0,
      },
      {
        stdout: reviewedTransferCapabilityHelp(),
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executionCapabilities()).resolves.toMatchObject({
      quoteStrategy: true,
      allQuotes: true,
      transferGasToken: true,
      smarterSwapRouting: true,
      gaslessSwap: false,
      atomicMultiTokenBatch: false,
      integratorServiceFee: false,
    });
  });

  it("keeps quote requests on sequential all-quotes fallback when experimental quote flags are advertised", async () => {
    const quoteInput = {
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 8453,
      slippagePercent: "0.5",
      quoteStrategy: ["output", "cost"] as const,
    };
    const runner = new FakeCommandRunner([
      {
        stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n",
        stderr: "",
        exitCode: 0,
      },
      ...controlledExecutionCoreCapabilityResults().slice(1),
      {
        stdout: reviewedQuoteCapabilityHelp(
          "--strategy <strategy> --all-quotes --smart --gasless --batch",
          ["--strategy", "--all-quotes", "--smart", "--gasless", "--batch"],
        ),
        stderr: "",
        exitCode: 0,
      },
      {
        stdout: reviewedTransferCapabilityHelp(),
        stderr: "",
        exitCode: 0,
      },
      allQuotesCommandResult(quoteInput, ["output", "cost"], "quote-v6"),
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.quoteSwap({
      ...quoteInput,
      quoteStrategy: [...quoteInput.quoteStrategy],
    })).resolves.toMatchObject({
      quoteId: "quote-v6",
      quoteStrategy: ["output", "cost"],
    });

    expect(runner.calls.at(-1)).toEqual([
      "mm",
      "swap",
      "quote",
      "--from",
      "USDC",
      "--to",
      "ETH",
      "--amount",
      "2.5",
      "--from-chain-id",
      "59144",
      "--to-chain-id",
      "8453",
      "--slippage",
      "0.5",
      "--strategy",
      "output,cost",
      "--all-quotes",
      "--json",
    ]);
    expect(runner.calls.at(-1)).not.toContain("--smart");
    expect(runner.calls.at(-1)).not.toContain("--smarter");
    expect(runner.calls.at(-1)).not.toContain("--gasless");
    expect(runner.calls.at(-1)).not.toContain("--batch");
  });

  it("passes an explicitly reviewed strategy only after the v6 capability probe succeeds", async () => {
    const quoteInput = {
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 8453,
      slippagePercent: "0.5",
      quoteStrategy: ["output", "cost"] as const,
    };
    const runner = new FakeCommandRunner([
      ...v6AllQuotesCapabilityResults(),
      allQuotesCommandResult(quoteInput, ["output", "cost"], "quote-v6"),
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.quoteSwap({
      ...quoteInput,
      quoteStrategy: [...quoteInput.quoteStrategy],
    })).resolves.toMatchObject({
      quoteId: "quote-v6",
      quoteStrategy: ["output", "cost"],
    });

    expect(runner.calls.at(-1)).toEqual([
      "mm",
      "swap",
      "quote",
      "--from",
      "USDC",
      "--to",
      "ETH",
      "--amount",
      "2.5",
      "--from-chain-id",
      "59144",
      "--to-chain-id",
      "8453",
      "--slippage",
      "0.5",
      "--strategy",
      "output,cost",
      "--all-quotes",
      "--json",
    ]);
    expect(runner.calls.at(-1)).not.toContain("--gasless");
    expect(runner.calls.at(-1)).not.toContain("--gas-token");
    expect(runner.calls.at(-1)).not.toContain("--batch");
  });

  it("rejects v4 before requesting a quote", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "@metamask/agent-wallet/4.0.0\n", stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.quoteSwap({
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 8453,
      slippagePercent: "0.5",
      quoteStrategy: ["cost", "speed"],
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { capability: "controlled-execute", expectedVersion: "8.0.0" },
    });
    expect(runner.calls).toEqual([["mm", "--version"]]);
    expect(runner.calls.some((call) => call.includes("quote") && !call.includes("--help"))).toBe(false);
  });

  it.each([
    "@metamask/agent-wallet/7.0.0 win32-x64 node-v24.5.0\n",
    "@metamask/agent-wallet/5.4.0 win32-x64 node-v24.5.0\n",
    "@metamask/agent-wallet/8.0.1 win32-x64 node-v24.5.0\n",
    "@metamask/agent-wallet/8.0.0-beta.1 win32-x64 node-v24.5.0\n",
    "5.1.0\n",
  ])("rejects unreviewed CLI version %s before capability probes", async (versionOutput) => {
    const runner = new FakeCommandRunner([
      { stdout: versionOutput, stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.assertExecutionCapability()).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { capability: "controlled-execute", expectedVersion: "8.0.0" },
    });
    expect(runner.calls).toEqual([["mm", "--version"]]);
  });

  it("fails closed when reviewed v6 quote strategy capability is missing", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "@metamask/agent-wallet/8.0.0\n",
        stderr: "",
        exitCode: 0,
      },
      ...controlledExecutionCoreCapabilityResults().slice(1),
      {
        stdout: reviewedQuoteCapabilityHelp("", []),
        stderr: "",
        exitCode: 0,
      },
      {
        stdout: commandCapabilityHelp("transfer", "mm transfer", []),
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executionCapabilities()).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "quote-strategy" },
    });
    expect(runner.calls.some((call) => call.includes("quote") && !call.includes("--help"))).toBe(false);
  });

  it("fails closed when the reviewed v6 quote chain-id contract drifts", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "@metamask/agent-wallet/8.0.0\n", stderr: "", exitCode: 0 },
      ...controlledExecutionCoreCapabilityResults().slice(1),
      {
        stdout: commandCapabilityHelp(
          "swap quote",
          "mm swap quote --strategy <strategy> --all-quotes",
          ["--strategy", "--all-quotes"],
        ),
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executionCapabilities()).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "quote-chain-ids" },
    });
  });

  it("fails closed when all-quotes capability is missing from reviewed v6 quote help", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "@metamask/agent-wallet/8.0.0\n",
        stderr: "",
        exitCode: 0,
      },
      ...controlledExecutionCoreCapabilityResults().slice(1),
      {
        stdout: reviewedQuoteCapabilityHelp("--strategy <strategy>", ["--strategy"]),
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executionCapabilities()).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "all-quotes" },
    });
    expect(runner.calls.some((call) => call[1] === "transfer")).toBe(false);
  });

  it("fails closed when the reviewed v6 token-transfer capability is missing", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "@metamask/agent-wallet/8.0.0\n",
        stderr: "",
        exitCode: 0,
      },
      ...controlledExecutionCoreCapabilityResults().slice(1),
      {
        stdout: reviewedQuoteCapabilityHelp(
          "--strategy <strategy> --all-quotes",
          ["--strategy", "--all-quotes"],
        ),
        stderr: "",
        exitCode: 0,
      },
      {
        stdout: commandCapabilityHelp("transfer", "mm transfer", []),
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executionCapabilities()).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "transfer-gas-token" },
    });
  });

  it("retries a capability probe after a prior incompatible response instead of caching the failure", async () => {
    const capabilities = controlledExecutionCapabilityResults();
    const runner = new FakeCommandRunner([
      { stdout: "@metamask/agent-wallet/3.9.0\n", stderr: "", exitCode: 0 },
      ...capabilities,
      { stdout: "status: COMPLETED\n", stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.assertExecutionCapability()).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { capability: "controlled-execute" },
    });
    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).resolves.toMatchObject({
      status: "COMPLETED",
    });
    expect(runner.calls).toHaveLength(8);
  });

  it("does not launch swap execute when the lease fence is lost after the capability probe", async () => {
    const runner = new FakeCommandRunner(controlledExecutionCapabilityResults());
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });
    let guardChecks = 0;

    await expect(adapter.executeQuote("quote-1", validExecuteBinding(), {
      assertCanExecute: () => {
        guardChecks += 1;
        throw new Error("execution lease lost");
      },
    })).rejects.toThrow("execution lease lost");

    expect(guardChecks).toBe(1);
    expect(runner.postPreSpawnCalls.some((call) =>
      call[1] === "swap" && call[2] === "execute" && !call.includes("--help")
    ))
      .toBe(false);
  });

  it("does not read the runtime password when the post-dequeue execution guard rejects", async () => {
    let passwordReads = 0;
    const env: NodeJS.ProcessEnv = {};
    Object.defineProperty(env, "MM_PASSWORD", {
      enumerable: true,
      get: () => {
        passwordReads += 1;
        return "must-not-be-read-before-authority";
      },
    });
    const runner = new FakeCommandRunner(controlledExecutionCapabilityResults());
    const adapter = new AgentWalletAdapter(runner, {
      allowControlledExecution: true,
      env,
    });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding(), {
      assertCanExecute: () => {
        throw new Error("reviewed state drifted while queued");
      },
    })).rejects.toMatchObject({
      spawnStarted: false,
      reason: expect.objectContaining({ message: "reviewed state drifted while queued" }),
    });

    expect(passwordReads).toBe(0);
    expect(runner.postPreSpawnCalls.some((call) =>
      call[1] === "swap" && call[2] === "execute" && !call.includes("--help")
    )).toBe(false);
  });

  it.each([
    ["MNEMONIC_LOCKED", "stdout"],
    ["WRONG_PASSWORD", "stderr"],
  ] as const)(
    "maps execute unlock failure %s to a fixed safe blocker without retrying",
    async (failureCode, outputChannel) => {
      const diagnosticSentinel = "local-unlock-secret-sentinel-8a7b6c5d";
      const diagnostic = [
        "ok: false",
        "error:",
        `  code: ${failureCode}`,
        `  message: unlock failed with ${diagnosticSentinel}`,
      ].join("\n");
      const runner = new FakeCommandRunner([
        ...controlledExecutionCapabilityResults(),
        {
          stdout: outputChannel === "stdout" ? diagnostic : "",
          stderr: outputChannel === "stderr" ? diagnostic : "",
          exitCode: 1,
        },
      ]);
      const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

      let caught: unknown;
      try {
        await adapter.executeQuote("quote-1", validExecuteBinding());
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(SweepDustError);
      expect(caught).toMatchObject({
        message: "MetaMask Agent Wallet could not unlock the local BYOK wallet",
        code: "AGENT_WALLET_NOT_READY",
        details: {
          adapter: "cli",
          blocker: "byok_wallet_unlock_failed",
        },
      });
      expect((caught as SweepDustError).details).toEqual({
        adapter: "cli",
        blocker: "byok_wallet_unlock_failed",
      });
      expect(JSON.stringify(caught)).not.toContain(diagnosticSentinel);
      expect(runner.calls.filter((call) =>
        call[1] === "swap" && call[2] === "execute" && !call.includes("--help")
      )).toHaveLength(1);
      expect(runner.calls.some((call) =>
        call[1] === "swap" && call[2] === "status" && !call.includes("--help")
      )).toBe(false);
    },
  );

  it("recovers terminal status after a post-submit execute command failure without resubmitting", async () => {
    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      {
        stdout: "",
        stderr: "post-submit status lookup failed after request was submitted",
        exitCode: 1,
      },
      {
        stdout: "status: COMPLETED\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).resolves.toMatchObject({
      status: "COMPLETED",
    });
    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "swap", "execute", "--help"],
      ["mm", "wallet", "requests", "watch", "--help"],
      ["mm", "swap", "status", "--help"],
      ["mm", "swap", "quote", "--help"],
      ["mm", "transfer", "--help"],
      ["mm", "swap", "execute", "--quote-id", "quote-1", "--wallet-timeout", "600", "--toon"],
      ["mm", "swap", "status", "--quote-id", "quote-1", "--toon"],
    ]);
  });

  it.each(["REJECTED", "FAILED", "EXPIRED"] as const)(
    "recovers terminal failure status %s after a post-submit execute command failure without resubmitting",
    async (status) => {
      const runner = new FakeCommandRunner([
        ...controlledExecutionCapabilityResults(),
        {
          stdout: "",
          stderr: "post-submit status lookup failed after request was submitted",
          exitCode: 1,
        },
        {
          stdout: `status: ${status}\n`,
          stderr: "",
          exitCode: 0,
        },
      ]);
      const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

      await expect(adapter.executeQuote("quote-1", validExecuteBinding())).resolves.toMatchObject({
        status,
      });
      expect(runner.calls).toEqual([
        ["mm", "--version"],
        ["mm", "swap", "execute", "--help"],
        ["mm", "wallet", "requests", "watch", "--help"],
        ["mm", "swap", "status", "--help"],
        ["mm", "swap", "quote", "--help"],
        ["mm", "transfer", "--help"],
        ["mm", "swap", "execute", "--quote-id", "quote-1", "--wallet-timeout", "600", "--toon"],
        ["mm", "swap", "status", "--quote-id", "quote-1", "--toon"],
      ]);
    },
  );

  it.each(["PENDING", "BROADCASTED", "APPROVED"] as const)(
    "does not treat non-terminal swap status %s as post-submit recovery success",
    async (status) => {
      const runner = new FakeCommandRunner([
        ...controlledExecutionCapabilityResults(),
        {
          stdout: "",
          stderr: "post-submit status lookup failed after request was submitted",
          exitCode: 1,
        },
        {
          stdout: `status: ${status}\n`,
          stderr: "",
          exitCode: 0,
        },
      ]);
      const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

      await expect(adapter.executeQuote("quote-1", validExecuteBinding())).rejects.toMatchObject({
        code: "AGENT_WALLET_COMMAND_FAILED",
      });
      expect(runner.calls).toEqual([
        ["mm", "--version"],
        ["mm", "swap", "execute", "--help"],
        ["mm", "wallet", "requests", "watch", "--help"],
        ["mm", "swap", "status", "--help"],
        ["mm", "swap", "quote", "--help"],
        ["mm", "transfer", "--help"],
        ["mm", "swap", "execute", "--quote-id", "quote-1", "--wallet-timeout", "600", "--toon"],
        ["mm", "swap", "status", "--quote-id", "quote-1", "--toon"],
      ]);
    },
  );

  it("recovers terminal swap status when the status output includes nested transaction statuses", async () => {
    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      {
        stdout: "",
        stderr: "post-submit status lookup failed after request was submitted",
        exitCode: 1,
      },
      {
        stdout: `ok: true
status: COMPLETED
data:
  transactions[2]:
    - kind: approval
      status: confirmed
    - kind: trade
      status: confirmed
`,
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).resolves.toMatchObject({
      status: "COMPLETED",
    });
    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "swap", "execute", "--help"],
      ["mm", "wallet", "requests", "watch", "--help"],
      ["mm", "swap", "status", "--help"],
      ["mm", "swap", "quote", "--help"],
      ["mm", "transfer", "--help"],
      ["mm", "swap", "execute", "--quote-id", "quote-1", "--wallet-timeout", "600", "--toon"],
      ["mm", "swap", "status", "--quote-id", "quote-1", "--toon"],
    ]);
  });

  it("handles @metamask/agent-wallet 8.0.0 BYOK status: submitted without pollingId (in-flight and immediate COMPLETE)", async () => {
    const byokSubmittedOutput = `ok: true
data:
  quoteId: quote-byok-1
  status: submitted
  transactions:
    - kind: approval
      txHash: 0x1111111111111111111111111111111111111111111111111111111111111111
      chainId: 43114
    - kind: trade
      txHash: 0x2222222222222222222222222222222222222222222222222222222222222222
      chainId: 43114
  route: sequential
  gasIncluded: false
  gasIncluded7702: false
`;
    const inFlightRunner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      { stdout: byokSubmittedOutput, stderr: "", exitCode: 0 },
      { stdout: "ok: true\ndata:\n  status: SUBMITTED\n", stderr: "", exitCode: 0 },
    ]);
    const inFlightAdapter = new AgentWalletAdapter(inFlightRunner, { allowControlledExecution: true });
    await expect(inFlightAdapter.executeQuote("quote-byok-1", validExecuteBinding())).resolves.toMatchObject({
      status: "BROADCASTED",
    });

    const settledRunner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      {
        stdout: byokSubmittedOutput,
        stderr: "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 94\n",
        exitCode: 3221226505,
      },
      {
        stdout: "ok: true\ndata:\n  status: COMPLETE\n  transactions:\n    - kind: trade\n      status: confirmed\n",
        stderr: "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 94\n",
        exitCode: 3221226505,
      },
    ]);
    const settledAdapter = new AgentWalletAdapter(settledRunner, { allowControlledExecution: true });
    await expect(settledAdapter.executeQuote("quote-byok-1", validExecuteBinding())).resolves.toMatchObject({
      status: "COMPLETED",
    });
  });

  it("fails closed before execute when the CLI command contract drifts", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n", stderr: "", exitCode: 0 },
      { stdout: JSON.stringify({ ok: true, data: { command: { id: "swap execute", usage: "mm swap execute", flags: [] } } }), stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "quote-id-execute" },
    });
    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "swap", "execute", "--help"],
    ]);
  });

  it("fails closed when execute exposes quote-id as a flag but no longer binds it in usage", async () => {
    const capabilities = controlledExecutionCapabilityResults();
    capabilities[1] = {
      stdout: commandCapabilityHelp("swap execute", "mm swap execute", ["--quote-id"]),
      stderr: "",
      exitCode: 0,
    };
    const runner = new FakeCommandRunner(capabilities);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "quote-id-execute" },
    });
    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "swap", "execute", "--help"],
    ]);
  });

  it("fails closed before execute when the request-watch command contract drifts", async () => {
    const capabilities = controlledExecutionCapabilityResults();
    capabilities[2] = {
      stdout: commandCapabilityHelp("wallet requests watch", "mm wallet requests watch", []),
      stderr: "",
      exitCode: 0,
    };
    const runner = new FakeCommandRunner(capabilities);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "polling-id-watch" },
    });
    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "swap", "execute", "--help"],
      ["mm", "wallet", "requests", "watch", "--help"],
    ]);
  });

  it("fails closed when request watch no longer binds the positional polling id in usage", async () => {
    const capabilities = controlledExecutionCapabilityResults();
    capabilities[2] = {
      stdout: commandCapabilityHelp("wallet requests watch", "mm wallet requests watch", ["--wallet-timeout"]),
      stderr: "",
      exitCode: 0,
    };
    const runner = new FakeCommandRunner(capabilities);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "polling-id-watch" },
    });
  });

  it("fails closed before execute when the swap-status command contract drifts", async () => {
    const capabilities = controlledExecutionCapabilityResults();
    capabilities[3] = {
      stdout: commandCapabilityHelp("swap status", "mm swap status", []),
      stderr: "",
      exitCode: 0,
    };
    const runner = new FakeCommandRunner(capabilities);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "quote-id-status" },
    });
    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "swap", "execute", "--help"],
      ["mm", "wallet", "requests", "watch", "--help"],
      ["mm", "swap", "status", "--help"],
    ]);
  });

  it("fails closed when swap status exposes quote-id but no longer binds it in usage", async () => {
    const capabilities = controlledExecutionCapabilityResults();
    capabilities[3] = {
      stdout: commandCapabilityHelp("swap status", "mm swap status", ["--quote-id"]),
      stderr: "",
      exitCode: 0,
    };
    const runner = new FakeCommandRunner(capabilities);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).rejects.toMatchObject({
      code: "AGENT_WALLET_NOT_READY",
      details: { adapter: "cli", capability: "quote-id-status" },
    });
  });

  it("rejects missing or invalid controlled CLI bindings before spawning execute", async () => {
    const runner = new FakeCommandRunner([]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1")).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { adapter: "cli", field: "executeBinding" },
    });
    await expect(adapter.executeQuote("quote-1", {
      ...validExecuteBinding(),
      previewIntentHash: "unsafe",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      message: "CLI Agent Wallet execute binding has an invalid preview intent hash",
    });
    expect(runner.calls).toEqual([]);
  });

  it.each([
    ["execution provider", { executionProvider: "external-router" }],
    ["enabled service fee", { serviceFee: { enabled: true, bps: "25", recipient: null, capUsd: "1" } }],
    ["maximum slippage", { slippagePercent: "1", maxSlippagePercent: "0.5" }],
    ["provider request injection", { providerRequest: { method: "eth_sendTransaction" } }],
  ])("rejects controlled CLI binding %s drift before spawning execute", async (_name, patch) => {
    const runner = new FakeCommandRunner([]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", {
      ...validExecuteBinding(),
      ...patch,
    } as never)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { adapter: "cli", field: "executeBinding" },
    });
    expect(runner.calls).toEqual([]);
  });

  it("accepts per-chain-native execute binding without hidden destination fields", async () => {
    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      {
        stdout: "pollingId: poll-1\nstatus: AWAITING_MFA\nintent: Per-chain native sweep\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });
    const {
      destinationChainId: _destinationChainId,
      destinationAsset: _destinationAsset,
      destinationSymbol: _destinationSymbol,
      ...binding
    } = validExecuteBinding() as Extract<AgentWalletExecuteBinding, { sweepMode: "single-destination" }>;

    await expect(adapter.executeQuote("quote-1", {
      ...binding,
      sweepMode: "per-chain-native",
    })).resolves.toMatchObject({
      pollingId: "poll-1",
      status: "AWAITING_MFA",
    });
  });

  it("rejects per-chain-native execute binding with destination injection before spawning execute", async () => {
    const runner = new FakeCommandRunner([]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", {
      ...validExecuteBinding(),
      sweepMode: "per-chain-native",
    } as never)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
      details: { adapter: "cli", field: "executeBinding" },
    });
    expect(runner.calls).toEqual([]);
  });

  it("watchRequest accepts confirmed and expired Agent Wallet transaction requests", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "pollingId: poll-1\nstatus: CONFIRMED\nintent: Confirmed swap\n",
        stderr: "",
        exitCode: 0,
      },
      {
        stdout: "pollingId: poll-2\nstatus: EXPIRED\nintent: Expired swap\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.watchRequest("poll-1")).resolves.toMatchObject({
      pollingId: "poll-1",
      status: "CONFIRMED",
    });
    await expect(adapter.watchRequest("poll-2")).resolves.toMatchObject({
      pollingId: "poll-2",
      status: "EXPIRED",
    });
  });

  it("quoteSwap rejects duplicate quote ids in changed CLI output", async () => {
    const runner = new FakeCommandRunner([
      ...v6AllQuotesCapabilityResults(),
      {
        stdout: "quoteId: quote-1\nquoteId: quote-2\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.quoteSwap({
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
    });
  });

  it("quoteSwap rejects duplicate economic fields in changed CLI output", async () => {
    const runner = new FakeCommandRunner([
      ...v6AllQuotesCapabilityResults(),
      {
        stdout: "quoteId: quote-1\nestimatedFeesUsd: 0.1\nestimatedFeesUsd: 0.2\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.quoteSwap({
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: "0.5",
    })).rejects.toMatchObject({ code: "AGENT_WALLET_PARSE_FAILED" });
  });

  it("watchRequest builds the v6 positional polling-id command with a bounded wallet timeout", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "pollingId: poll-1\nstatus: APPROVED\nintent: Continue swap\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    const request = await adapter.watchRequest("poll-1");

    expect(runner.calls).toEqual([
      ["mm", "wallet", "requests", "watch", "poll-1", "--wallet-timeout", "600", "--toon"],
    ]);
    expect(runner.options).toEqual([{ timeoutMs: 615_000 }]);
    expect(request).toEqual({
      pollingId: "poll-1",
      status: "APPROVED",
      intent: "Continue swap",
    });
  });

  it("watchRequest uses a generic fallback intent when output omits intent", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "pollingId: poll-1\nstatus: APPROVED\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    const request = await adapter.watchRequest("poll-1");

    expect(request).toEqual({
      pollingId: "poll-1",
      status: "APPROVED",
      intent: "Watch Agent Wallet request",
    });
    expect(request.intent).not.toContain("poll-1");
  });

  it("watchRequest normalizes Agent Wallet status casing and surrounding whitespace", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "pollingId: poll-1\nstatus:  completed  \nintent: Finished swap\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.watchRequest("poll-1")).resolves.toMatchObject({
      pollingId: "poll-1",
      status: "COMPLETED",
      intent: "Finished swap",
    });
  });

  it("watchRequest rejects mismatched returned polling ids", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "pollingId: poll-2\nstatus: APPROVED\nintent: Continue swap\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.watchRequest("poll-1")).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
    });
  });

  it("watchRequest rejects unknown pending request statuses", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "pollingId: poll-1\nstatus: NEW_UNKNOWN_STATUS\nintent: Continue swap\n",
        stderr: "",
        exitCode: 0,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.watchRequest("poll-1")).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
    });
  });

  it("watchRequest rejects duplicate status fields instead of taking the last value", async () => {
    const runner = new FakeCommandRunner([{
      stdout: "pollingId: poll-1\nstatus: FAILED\nstatus: COMPLETED\n",
      stderr: "",
      exitCode: 0,
    }]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.watchRequest("poll-1")).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
    });
  });

  it("classifies unavailable MetaMask Agent Wallet CLI separately from command failures", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "",
        stderr:
          "MetaMask Agent Wallet command is unavailable. Configure MM_CLI_PATH or install mm on PATH.",
        exitCode: 1,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.walletBalance([59144], "usd")).rejects.toMatchObject({
      message: "MetaMask Agent Wallet is unavailable",
      code: "AGENT_WALLET_UNAVAILABLE",
      details: {
        command: "mm",
        args: ["wallet", "balance", "--currency", "usd", "--chain-ids", "59144", "--toon"],
        exitCode: 1,
        stdout: "",
        stderr:
          "MetaMask Agent Wallet command is unavailable. Configure MM_CLI_PATH or install mm on PATH.",
      },
    });
  });

  it("redacts polling id when watchRequest command fails", async () => {
    const runner = new FakeCommandRunner([
      { stdout: "", stderr: "request failed", exitCode: 1 },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter.watchRequest("poll-secret")).rejects.toMatchObject({
      code: "AGENT_WALLET_COMMAND_FAILED",
      details: {
        command: "mm",
        args: ["wallet", "requests", "watch", "[REDACTED]", "--wallet-timeout", "600", "--toon"],
        exitCode: 1,
        stderr: "request failed",
      },
    });
  });

  it("redacts JSON identifiers, credentials, addresses, and calldata from failed command diagnostics", async () => {
    const address = `0x${"a".repeat(40)}`;
    const calldata = `0x${"b".repeat(256)}`;
    const runner = new FakeCommandRunner([{
      stdout: JSON.stringify({
        quoteId: "quote-secret",
        pollingId: "poll-secret",
        address,
        calldata,
      }),
      stderr: JSON.stringify({ authorization: "Bearer credential-secret" }),
      exitCode: 1,
    }]);
    const adapter = new AgentWalletAdapter(runner);

    try {
      await adapter.walletBalance([59144], "usd");
      throw new Error("Expected walletBalance to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(SweepDustError);
      const serialized = JSON.stringify(error);
      expect(serialized).not.toContain("quote-secret");
      expect(serialized).not.toContain("poll-secret");
      expect(serialized).not.toContain("credential-secret");
      expect(serialized).not.toContain(address);
      expect(serialized).not.toContain(calldata);
      expect(serialized).toContain("[REDACTED]");
      expect(serialized).toContain("<address>");
      expect(serialized).toContain("<hex-data>");
    }
  });

  it("redacts the exact scoped BYOK runtime password from failed execute diagnostics", async () => {
    const runtimePassword = "exact-runtime-unlock-value-7e6f5d4c";
    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      {
        stdout: `unlock echo: ${runtimePassword}\n`,
        stderr: `operation failed with value ${runtimePassword}`,
        exitCode: 1,
      },
    ], [runtimePassword]);
    const adapter = createConfiguredAgentWalletAdapter({
      env: { MM_PASSWORD: runtimePassword },
      runner,
      allowControlledCliExecution: true,
    });

    try {
      await adapter.executeQuote("quote-1", validExecuteBinding());
      throw new Error("Expected executeQuote to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(SweepDustError);
      const serialized = JSON.stringify(error);
      expect(serialized).not.toContain(runtimePassword);
      expect(serialized).toContain("[REDACTED]");
    }
  });

  it("redacts the exact scoped BYOK runtime password from thrown execute errors", async () => {
    const runtimePassword = "exact-runtime-unlock-value-c3b2a190";
    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      new Error(`unlock failed with value ${runtimePassword}`),
    ], [runtimePassword]);
    const adapter = createConfiguredAgentWalletAdapter({
      env: { MM_PASSWORD: runtimePassword },
      runner,
      allowControlledCliExecution: true,
    });

    try {
      await adapter.executeQuote("quote-1", validExecuteBinding());
      throw new Error("Expected executeQuote to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(SweepDustError);
      const serialized = JSON.stringify(error);
      expect(serialized).not.toContain(runtimePassword);
      expect(serialized).toContain("[REDACTED]");
    }
  });

  it("redacts the exact scoped BYOK runtime password from successful execute output", async () => {
    const runtimePassword = "exact-runtime-unlock-value-success-1a2b3c4d";
    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      {
        stdout: `pollingId: poll-1\nstatus: AWAITING_MFA\nintent: Approve ${runtimePassword}\n`,
        stderr: "",
        exitCode: 0,
      },
    ], [runtimePassword]);
    const adapter = createConfiguredAgentWalletAdapter({
      env: { MM_PASSWORD: runtimePassword },
      runner,
      allowControlledCliExecution: true,
    });

    const result = await adapter.executeQuote("quote-1", validExecuteBinding());

    expect(result.intent).toContain("[REDACTED]");
    expect(JSON.stringify(result)).not.toContain(runtimePassword);
  });

  it("redacts the exact scoped BYOK runtime password from terminal status output", async () => {
    const runtimePassword = "exact-runtime-unlock-value-terminal-5e6f7a8b";
    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      {
        stdout: "",
        stderr: "post-submit status lookup failed after request was submitted",
        exitCode: 1,
      },
      {
        stdout: `status: COMPLETED\nintent: Completed ${runtimePassword}\n`,
        stderr: "",
        exitCode: 0,
      },
    ], [runtimePassword]);
    const adapter = createConfiguredAgentWalletAdapter({
      env: { MM_PASSWORD: runtimePassword },
      runner,
      allowControlledCliExecution: true,
    });

    const result = await adapter.executeQuote("quote-1", validExecuteBinding());

    expect(result.intent).toContain("[REDACTED]");
    expect(JSON.stringify(result)).not.toContain(runtimePassword);
  });

  it.each([
    ["executeQuote", "   "],
    ["executeQuote", "--help"],
    ["executeQuote", "quote 1"],
    ["executeQuote", "quote;1"],
    ["watchRequest", ""],
    ["watchRequest", "--help"],
    ["watchRequest", "poll\t1"],
    ["watchRequest", "poll/1"],
    ["swapStatus", "\t"],
    ["swapStatus", "--help"],
    ["swapStatus", "quote\n1"],
    ["swapStatus", "quote&1"],
  ] as const)("%s rejects unsafe id %j before running mm", async (method, id) => {
    const runner = new FakeCommandRunner([
      { stdout: "should not run", stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    await expect(adapter[method](id)).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
    });
    expect(runner.calls).toEqual([]);
  });

  it("missing quoteId throws SweepDustError with parse failed code", async () => {
    const runner = new FakeCommandRunner([
      ...v6AllQuotesCapabilityResults(),
      { stdout: "status: OK\n", stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    try {
      await adapter.quoteSwap({
        fromSymbol: "USDC",
        toSymbol: "ETH",
        amount: "2.5",
        fromChainId: 59144,
        toChainId: 59144,
        slippagePercent: "0.5",
      });
      throw new Error("Expected quoteSwap to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(SweepDustError);
      expect(error).toMatchObject({ code: "AGENT_WALLET_PARSE_FAILED" });
    }
  });
});

function v6AllQuotesCapabilityResults(): CommandResult[] {
  return controlledExecutionCapabilityResults();
}

function allQuotesCommandResult(
  input: Omit<QuoteSwapInput, "quoteStrategy"> & { quoteStrategy?: readonly string[] },
  strategy: string[] = ["cost", "speed"],
  quoteId = "quote-1",
): CommandResult {
  const sourceDecimals = input.fromSymbol === "USDC" ? 6 : 18;
  const first = {
    quoteId,
    srcChainId: input.fromChainId,
    destChainId: input.toChainId,
    srcAssetAmount: humanToRaw(input.amount, sourceDecimals),
    destAssetAmount: "1200000000000000",
    minDestAssetAmount: fixtureMinimumOutput("1200000000000000", input.slippagePercent),
    srcAsset: {
      symbol: input.fromSymbol,
      decimals: sourceDecimals,
      ...assetIdentityFields(input.fromAssetId),
    },
    destAsset: {
      symbol: input.toSymbol,
      decimals: 18,
      ...assetIdentityFields(input.toAssetId),
    },
    feeData: { metabridge: { usd: "0.12" } },
    priceData: { totalFromAmountUsd: input.amount },
    gasSponsored: false,
    gasIncluded: false,
    gasIncluded7702: false,
    networkFee: { amount: "0.0001", symbol: "ETH" },
    slippage: Number(input.slippagePercent),
  };
  const second = {
    ...first,
    quoteId: `${quoteId}-alternative`,
    destAssetAmount: "1190000000000000",
    minDestAssetAmount: fixtureMinimumOutput("1190000000000000", input.slippagePercent),
    feeData: { metabridge: { usd: "0.13" } },
  };
  return {
    stdout: JSON.stringify({
      ok: true,
      data: {
        quoteId,
        quote: first,
        allQuotes: [first, second],
        strategy,
        warnings: [],
      },
    }),
    stderr: "",
    exitCode: 0,
  };
}

function fixtureMinimumOutput(expectedRaw: string, slippagePercent: string): string {
  const minimum = minimumRawAmountForSlippage(BigInt(expectedRaw), slippagePercent);
  if (minimum === undefined) {
    throw new Error("Fixture slippage must be valid");
  }
  return minimum.toString();
}

function humanToRaw(amount: string, decimals: number): string {
  const [whole = "0", fraction = ""] = amount.split(".");
  return `${whole}${fraction.padEnd(decimals, "0")}`.replace(/^0+(?=\d)/u, "");
}

function assetIdentityFields(assetId: string | undefined): Record<string, unknown> {
  if (!assetId) {
    return {};
  }
  const erc20 = /^eip155:(\d+)\/erc20:(0x[0-9a-fA-F]{40})$/u.exec(assetId);
  if (erc20) {
    return {
      assetId,
      chainId: Number(erc20[1]),
      address: erc20[2],
    };
  }
  const native = /^eip155:(\d+)\/slip44:\d+$/u.exec(assetId);
  return native
    ? {
      assetId,
      chainId: Number(native[1]),
    }
    : {};
}

function controlledExecutionCapabilityResults(): CommandResult[] {
  return [
    ...controlledExecutionCoreCapabilityResults(),
    {
      stdout: reviewedQuoteCapabilityHelp(
        "--strategy <strategy> --all-quotes",
        ["--strategy", "--all-quotes"],
      ),
      stderr: "",
      exitCode: 0,
    },
    {
      stdout: reviewedTransferCapabilityHelp(),
      stderr: "",
      exitCode: 0,
    },
  ];
}

function controlledExecutionCoreCapabilityResults(): CommandResult[] {
  return [
    {
      stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n",
      stderr: "",
      exitCode: 0,
    },
    {
      stdout: commandCapabilityHelp(
        "swap execute",
        "mm swap execute --quote-id <id> [--wallet-timeout <seconds>]",
        ["--quote-id", "--wallet-timeout"],
      ),
      stderr: "",
      exitCode: 0,
    },
    {
      stdout: commandCapabilityHelp(
        "wallet requests watch",
        "mm wallet requests watch <polling-id> [--wallet-timeout <seconds>]",
        ["--wallet-timeout"],
      ),
      stderr: "",
      exitCode: 0,
    },
    {
      stdout: commandCapabilityHelp("swap status", "mm swap status --quote-id <id>", ["--quote-id"]),
      stderr: "",
      exitCode: 0,
    },
  ];
}

function commandCapabilityHelp(id: string, usage: string, flags: string[]): string {
  return JSON.stringify({
    ok: true,
    data: {
      command: {
        id,
        usage,
        flags: flags.map((long) => ({ long })),
      },
      globalFlags: [{ long: "--toon" }],
    },
  });
}

function reviewedQuoteCapabilityHelp(extraUsage: string, extraFlags: string[]): string {
  const baseUsage = "mm swap quote --from <token> --to <token> --amount <amount> "
    + "--from-chain-id <chain-id> [--to-chain-id <chain-id>] [--slippage <percent>]";
  return commandCapabilityHelp(
    "swap quote",
    `${baseUsage}${extraUsage ? ` ${extraUsage}` : ""}`,
    [
      "--from",
      "--to",
      "--amount",
      "--from-chain-id",
      "--to-chain-id",
      "--slippage",
      ...extraFlags,
    ],
  );
}

function reviewedTransferCapabilityHelp(): string {
  return commandCapabilityHelp(
    "transfer",
    "mm transfer --to <address> --amount <value> --chain-id <id> --token <symbol-or-address> "
      + "[--wallet-timeout <seconds>]",
    ["--to", "--amount", "--chain-id", "--token", "--wallet-timeout"],
  );
}

function validExecuteBinding(): AgentWalletExecuteBinding {
  return {
    previewIntentHash: "a".repeat(64),
    tokenRegistryHash: "b".repeat(64),
    executionProvider: "metamask-agent-wallet",
    serviceFee: { enabled: false, bps: "0", recipient: null, capUsd: "0" },
    userAccount: "0x1111111111111111111111111111111111111111",
    recipient: "0x1111111111111111111111111111111111111111",
    sweepMode: "single-destination",
    policyExpiresAtUnixSeconds: 2_000,
    sourceChainIds: [8453],
    nativeGasFundingChainIds: [8453],
    destinationChainId: 8453,
    destinationAsset: "native",
    destinationSymbol: "ETH",
    tokenPermissions: [{
      chainId: 8453,
      token: "0x2222222222222222222222222222222222222222",
      maxAmountRaw: "1000000",
      maxUsdValue: "1",
    }],
    nativeGasReserveUsd: "0.1",
    maxTotalSweepUsd: "25",
    maxDustUsdPerToken: "1",
    maxGasAndFeesUsd: "0.1",
    allowUneconomicSwaps: false,
    slippagePercent: "0.5",
    maxSlippagePercent: "1",
    quoteStrategy: [],
  };
}

describe("AgentWalletAdapter hardened parsing, redaction, and validation", () => {
  it("rethrows CommandCancelledError directly from executeQuote", async () => {
    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
    ]);
    const originalRun = runner.run.bind(runner);
    runner.run = async (command, args, options) => {
      if (args[0] === "swap" && args[1] === "execute" && args[2] === "--quote-id") {
        throw new CommandCancelledError(true);
      }
      return originalRun(command, args, options);
    };
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.executeQuote("quote-1", validExecuteBinding())).rejects.toBeInstanceOf(
      CommandCancelledError,
    );
  });

  it("normalizes COMPLETE, SUBMITTED, and txHash transfer outputs in parseTransferOutput", () => {
    expect(parseTransferOutput("status: COMPLETE\n")).toEqual({
      status: "COMPLETED",
      intent: "Transfer token",
    });
    expect(parseTransferOutput("status: SUBMITTED\n")).toEqual({
      status: "BROADCASTED",
      intent: "Transfer token",
    });
    expect(
      parseTransferOutput(`txHash: 0x${"a".repeat(64)}\n`),
    ).toEqual({
      status: "CONFIRMED",
      intent: "Transfer token",
    });
    expect(
      parseTransferOutput(`hash: 0x${"b".repeat(64)}\n`),
    ).toEqual({
      status: "CONFIRMED",
      intent: "Transfer token",
    });
  });

  it("rejects spoofed ERC-20 address on slip44 native asset when assetId is omitted in quote response", async () => {
    const quoteInput: QuoteSwapInput = {
      fromSymbol: "USDC",
      toSymbol: "ETH",
      fromAssetId: "eip155:59144/erc20:0x1111111111111111111111111111111111111111",
      toAssetId: "eip155:8453/slip44:60",
      amount: "2.5",
      fromChainId: 59144,
      toChainId: 8453,
      slippagePercent: "0.5",
    };
    const spoofed = JSON.parse(allQuotesCommandResult(quoteInput, [], "quote-spoof").stdout);
    delete spoofed.data.quote.destAsset.assetId;
    delete spoofed.data.allQuotes[0].destAsset.assetId;
    spoofed.data.quote.destAsset.address = "0x9999999999999999999999999999999999999999";
    spoofed.data.allQuotes[0].destAsset.address = "0x9999999999999999999999999999999999999999";

    const runner = new FakeCommandRunner([
      ...controlledExecutionCapabilityResults(),
      { stdout: JSON.stringify(spoofed), stderr: "", exitCode: 0 },
    ]);
    const adapter = new AgentWalletAdapter(runner, { allowControlledExecution: true });

    await expect(adapter.quoteSwap(quoteInput)).rejects.toMatchObject({
      code: "AGENT_WALLET_PARSE_FAILED",
    });
  });

  it("validates currency and positive-integer chainIds in walletBalance", async () => {
    const adapter = new AgentWalletAdapter(new FakeCommandRunner([]));

    await expect(adapter.walletBalance([0], "usd")).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { field: "chainIds" },
    });
    await expect(adapter.walletBalance([8453], "usd;rm")).rejects.toMatchObject({
      code: "INVARIANT_FAILED",
      details: { field: "currency" },
    });
  });

  it("uses token-boundary matching for capability usage flags and text help headers", () => {
    const partialJson = commandCapabilityHelp(
      "swap quote",
      "mm swap quote --from-chain-id <id>",
      ["--from-chain"],
    );
    expect(hasCommandCapability(partialJson, "swap quote", "--from-chain", ["--from-chain"])).toBe(false);

    const textHelp = [
      "Description: inspect usage details for swapping.",
      "Usage: mm swap quote --from-chain-id <id> --all-quotes --toon",
    ].join("\n");
    expect(hasTextCommandCapability(textHelp, "quote", "--from-chain", ["--all-quotes"])).toBe(false);
    expect(hasTextCommandCapability(textHelp, "quote", "--from-chain-id", ["--all-quotes", "--toon"])).toBe(true);
  });

  it("redacts --flag=value, --to, and snake_case quote_id/polling_id diagnostics", async () => {
    const runner = new FakeCommandRunner([
      {
        stdout: "",
        stderr: "quote_id: q_secret_1\npolling_id=p_secret_2\n",
        exitCode: 1,
      },
    ]);
    const adapter = new AgentWalletAdapter(runner);

    let thrown: unknown;
    try {
      await adapter.walletBalance([8453], "usd");
    } catch (error) {
      thrown = error;
    }
    const serialized = JSON.stringify(thrown);
    expect(serialized).not.toContain("q_secret_1");
    expect(serialized).not.toContain("p_secret_2");
  });
});
