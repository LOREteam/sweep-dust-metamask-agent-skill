# Sweep Dust Agent Wallet MVP Implementation Plan

> Historical implementation plan. Its unchecked task boxes preserve the original build sequence and are not the current readiness tracker. Use `docs/goal-skill-first-completion-audit.md`, `docs/goal-v3-agent-wallet-v6.md`, `docs/project-status.md`, and `docs/api-contract.md` for the current v3 contract, evidence, remaining canaries, and external blockers.

> Current v3 override: ordinary users do not configure or approve a separate aggregate total cap. The UI reports selected Preview value as informational evidence.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a TypeScript backend prototype that scans dust candidates, risk-filters them, quotes and executes approved swaps through MetaMask Agent Wallet, and tracks async request status safely.

**Strategic product goal:** Shape the MVP as a reference implementation for a MetaMask-native Dust Sweep Intent. The local backend and local UI are demo scaffolding; the durable product surface is a MetaMask Extension `Sweep dust` flow with one bounded approval and execution inside the MetaMask Agent Wallet boundary.

**Architecture:** The app is Agent Wallet-first: all wallet operations go through a typed `AgentWalletAdapter` that wraps `mm` commands. Scanner, policy, risk, planning, execution, status, and audit are independent modules so a native MetaMask Agent Wallet SDK/API, ERC-4337/session-key adapter, or Advanced Permissions adapter can replace the CLI boundary without rewriting the product logic.

**Tech Stack:** Node.js, TypeScript, viem v2, Vitest, zod, dotenv, MetaMask Agent Wallet CLI (`mm`).

---

## Scope And Constraints

- The workspace is currently not a git repository. Commit steps are included for a normal repo, but should be skipped until `git init` or an upstream repo is available.
- The MVP must not submit real swaps in tests. Unit tests use fake Agent Wallet runners.
- Real execution is allowed only through an explicit CLI command with `--execute`.
- Real execution remains MetaMask Agent Wallet quote-id-only. External provider adapters are removed from this MVP unless a future reviewed MetaMask-native calldata/policy validation design is approved.
- User approval must be modeled as one bounded policy approval: TTL, selected Preview value for review, max fees per operation, slippage, native reserve, recipient allowlist, allowed source networks, allowed destination, curated tokens, and executable provider constraints.
- If route/provider/recipient/token registry/settings drift beyond the reviewed tolerance, execution must require a fresh preview and approval.
- Source-chain native gas gaps should be handled by bounded native top-up planning before dust execution, never by asking the user to manually debug a generic `insufficient_native_gas` failure.
- The current local UI should expose the same knobs expected in MetaMask Extension: source networks, minimum dust threshold, destination chain/token, max fees per operation, max slippage, and full action preview. Native reserve is deterministic reviewed state, and aggregate total cap is not an ordinary user setting.
- Audit output must explain decisions without leaking quote IDs, polling IDs, raw calldata, provider request IDs, secrets, or wallet diagnostics.
- The prototype supports common symbol-based Agent Wallet swaps first because current `mm swap` command documentation accepts token symbols for `--from` and `--to`.
- Arbitrary ERC-20 contract-address dust sweeping is modeled in types and scanner output, but execution is limited to tokens that can be mapped to Agent Wallet-supported symbols.

## MetaMask-Native Reference Backlog

- [x] Replace remaining product language that implies an external sweeping bot with MetaMask-native intent language.
- [x] Keep the UI control set aligned with the target Extension flow: source networks, minimum dust, destination chain/token, fee/slippage caps, selected Preview value, and preview. Do not expose aggregate total cap as an ordinary setting.
- [x] Keep Agent Wallet as the only provider and remove external quote/execution adapters from the MVP.
- [x] Preserve the typed execution gateway boundary so `mm` CLI can be replaced by a native MetaMask execution API.
- [x] Treat Guard Mode policy fields as first-class product state: 24h outflow limit, recipient allowlist, TTL, and route constraints.
- [x] Add or maintain tests that fail closed when executable route provider, recipient, token registry hash, source/destination chain, amount, fee cap, or slippage differs from the reviewed preview.
- [x] Maintain native gas top-up logic as part of planning, including bounded bridge amount calculation and reserve preservation.
- [x] Keep audit and diagnostics useful for Consensys review while redacting internal wallet execution handles and provider identifiers.

## File Structure

- Create: `package.json` - project scripts and dependencies.
- Create: `tsconfig.json` - strict TypeScript config.
- Create: `.env.example` - documented environment variables.
- Create: `src/domain/types.ts` - shared domain interfaces and value types.
- Create: `src/domain/errors.ts` - typed application errors.
- Create: `src/config/chains.ts` - supported chain definitions.
- Create: `src/agentWallet/commandRunner.ts` - shell runner abstraction for `mm`.
- Create: `src/agentWallet/agentWalletAdapter.ts` - typed wrapper around `mm auth`, `mm init`, `mm swap`, and request polling.
- Create: `src/policy/policyBuilder.ts` - builds sweep policy from user request and balances.
- Create: `src/policy/policyValidator.ts` - validates policy before quote/execution.
- Create: `src/scanner/scanner.ts` - balance scanner interface and viem-backed scanner skeleton.
- Create: `src/risk/riskEngine.ts` - conservative token risk classifier.
- Create: `src/quotes/quoteEngine.ts` - Agent Wallet quote normalization and policy checks.
- Create: `src/planner/profitability.ts` - net profitability calculations.
- Create: `src/planner/planner.ts` - produces sweep plans and skip reasons.
- Create: `src/executor/executor.ts` - executes approved plan through Agent Wallet.
- Create: `src/status/statusStore.ts` - in-memory status and audit store for MVP.
- Create: `src/index.ts` - CLI entrypoint for dry-run and explicit execution.
- Create: `tests/agentWalletAdapter.test.ts`
- Create: `tests/policyValidator.test.ts`
- Create: `tests/riskEngine.test.ts`
- Create: `tests/planner.test.ts`
- Create: `tests/executor.test.ts`

## Task 1: Bootstrap TypeScript Project

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.env.example`

- [ ] **Step 1: Create project manifest**

Create `package.json`:

```json
{
  "name": "sweep-dust-agent-wallet-mvp",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "test": "vitest run",
    "test:watch": "vitest",
    "dev": "tsx src/index.ts",
    "dry-run": "tsx src/index.ts --dry-run"
  },
  "dependencies": {
    "dotenv": "^16.4.5",
    "viem": "^2.21.0",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/node": "^22.9.0",
    "tsx": "^4.19.2",
    "typescript": "^5.6.3",
    "vitest": "^2.1.4"
  }
}
```

- [ ] **Step 2: Create TypeScript config**

Create `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": ".",
    "types": ["node", "vitest/globals"]
  },
  "include": ["src/**/*.ts", "tests/**/*.ts"]
}
```

- [ ] **Step 3: Create environment template**

Create `.env.example`:

```text
LINEA_RPC_URL=https://linea.example
ARBITRUM_RPC_URL=https://arbitrum.example
SWEEP_DUST_DEFAULT_RECIPIENT=0x0000000000000000000000000000000000000000
SWEEP_DUST_DRY_RUN=true
```

- [ ] **Step 4: Install dependencies**

Run: `npm install`

Expected: `node_modules` is created and `package-lock.json` is generated.

- [ ] **Step 5: Verify empty project builds after later source files exist**

Skip until Task 2 creates source files.

## Task 2: Define Domain Types And Errors

**Files:**
- Create: `src/domain/types.ts`
- Create: `src/domain/errors.ts`

- [ ] **Step 1: Create domain types**

Create `src/domain/types.ts` with the interfaces from the approved spec, plus Agent Wallet request types:

```ts
export type HexAddress = `0x${string}`;
export type HexData = `0x${string}`;

export interface ChainConfig {
  chainId: number;
  name: string;
  rpcUrlEnv: string;
  nativeTokenSymbol: string;
}

export interface UserSweepRequest {
  userAccount: HexAddress;
  sourceChainIds: number[];
  destinationChainId: number;
  destinationAsset: HexAddress | "native";
  destinationSymbol: string;
  maxDustUsdPerToken: number;
  minNetProfitUsd: number;
  selectedPreviewValueUsd: number;
  maxGasAndFeesUsd: number;
  expiryUnixSeconds: number;
  bridgingAllowed: boolean;
  riskMode: "safe-only" | "include-unknown";
}

export interface TokenPermission {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  maxAmountRaw: bigint;
  maxUsdValue: number;
}

export interface RouterPermission {
  chainId: number;
  router: HexAddress;
  allowedSelectors: HexData[];
}

export interface BridgePermission {
  sourceChainId: number;
  destinationChainId: number;
  bridge: HexAddress;
  allowedSelectors: HexData[];
}

export interface ExpiryConfig {
  validAfterUnixSeconds: number;
  validUntilUnixSeconds: number;
  maxExecutions: number;
}

export interface SweepPolicy {
  userAccount: HexAddress;
  recipient: HexAddress;
  sourceChainIds: number[];
  destinationChainId: number;
  destinationAsset: HexAddress | "native";
  destinationSymbol: string;
  tokenPermissions: TokenPermission[];
  routerPermissions: RouterPermission[];
  bridgePermissions: BridgePermission[];
  selectedPreviewValueUsd: number;
  maxGasAndFeesUsd: number;
  minNetProfitUsd: number;
  expiry: ExpiryConfig;
}

export interface SignedSweepPermission {
  policy: SweepPolicy;
  permissionContext: unknown;
  delegationManager?: HexAddress;
  signatureOrProof?: HexData;
  status: "active" | "revoked" | "expired" | "consumed";
}

export interface DustBalance {
  chainId: number;
  token: HexAddress;
  symbol: string;
  decimals: number;
  balanceRaw: bigint;
  humanAmount: number;
  usdValue: number;
  isDust: boolean;
}

export type RiskLevel = "safe" | "unknown" | "suspicious" | "spam" | "unsellable";

export interface TokenRiskAssessment {
  chainId: number;
  token: HexAddress;
  level: RiskLevel;
  reasons: string[];
  executableByDefault: boolean;
}

export interface AgentWalletQuote {
  quoteId: string;
  fromSymbol: string;
  toSymbol: string;
  fromChainId: number;
  toChainId: number;
  amount: number;
  expectedOutputAmount?: number;
  estimatedFeesUsd?: number;
  raw: string;
}

export interface AgentWalletPendingRequest {
  pollingId: string;
  status: "PENDING" | "AWAITING_MFA" | "APPROVED" | "REJECTED" | "FAILED" | "COMPLETED";
  intent: string;
}

export interface NormalizedQuote {
  provider: "metamask-agent-wallet";
  chainId: number;
  sellToken: HexAddress;
  sellSymbol: string;
  buyToken: HexAddress | "native";
  buySymbol: string;
  sellAmountRaw: bigint;
  sellAmountHuman: number;
  minBuyAmountRaw: bigint;
  estimatedFeesUsd: number;
  expiresAtUnixSeconds: number;
  agentWalletQuoteId: string;
  raw: string;
}

export interface SweepStep {
  type: "swap" | "bridge";
  chainId: number;
  destinationChainId: number;
  balance: DustBalance;
  quote: NormalizedQuote;
}

export interface SkipReason {
  chainId: number;
  token: HexAddress;
  symbol: string;
  reason: string;
}

export interface SweepPlan {
  policy: SweepPolicy;
  steps: SweepStep[];
  skipped: SkipReason[];
  expectedDestinationAmountRaw: bigint;
  expectedNetProfitUsd: number;
}

export interface SweepExecutionResult {
  status: "completed" | "partially_completed" | "failed" | "expired" | "cancelled";
  transactionHashes: HexData[];
  userOperationHashes: HexData[];
  agentWalletQuoteIds: string[];
  pollingIds: string[];
  finalDestinationAmountRaw?: bigint;
  skipped: SkipReason[];
  errors: string[];
}

export interface AuditEvent {
  id: string;
  timestampUnixSeconds: number;
  sweepId: string;
  type: string;
  userVisibleMessage: string;
  metadata: Record<string, unknown>;
}
```

- [ ] **Step 2: Create typed errors**

Create `src/domain/errors.ts`:

```ts
export class SweepDustError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "SweepDustError";
  }
}

export function invariant(condition: unknown, message: string, code = "INVARIANT_FAILED"): asserts condition {
  if (!condition) {
    throw new SweepDustError(message, code);
  }
}
```

- [ ] **Step 3: Run build**

Run: `npm run build`

Expected: PASS.

## Task 3: Add Agent Wallet Adapter

**Files:**
- Create: `src/agentWallet/commandRunner.ts`
- Create: `src/agentWallet/agentWalletAdapter.ts`
- Test: `tests/agentWalletAdapter.test.ts`

- [ ] **Step 1: Write adapter tests**

Create `tests/agentWalletAdapter.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { AgentWalletAdapter } from "../src/agentWallet/agentWalletAdapter.js";
import type { CommandRunner } from "../src/agentWallet/commandRunner.js";

function fakeRunner(outputs: string[]): CommandRunner {
  const calls: string[][] = [];
  return {
    calls,
    async run(command, args) {
      calls.push([command, ...args]);
      const output = outputs.shift();
      if (output === undefined) throw new Error("No fake output configured");
      return { stdout: output, stderr: "", exitCode: 0 };
    },
  };
}

describe("AgentWalletAdapter", () => {
  it("uses mm auth status with toon output", async () => {
    const runner = fakeRunner(["status: AUTHENTICATED"]);
    const adapter = new AgentWalletAdapter(runner);
    await expect(adapter.authStatus()).resolves.toContain("AUTHENTICATED");
    expect(runner.calls[0]).toEqual(["mm", "auth", "status", "--toon"]);
  });

  it("requests swap quotes through mm swap quote", async () => {
    const runner = fakeRunner(["quoteId: quote-1\nreceive: 0.01 ETH"]);
    const adapter = new AgentWalletAdapter(runner);
    const quote = await adapter.quoteSwap({
      fromSymbol: "USDC",
      toSymbol: "ETH",
      amount: 2.5,
      fromChainId: 59144,
      toChainId: 59144,
      slippagePercent: 0.5,
    });
    expect(quote.quoteId).toBe("quote-1");
    expect(runner.calls[0]).toEqual([
      "mm",
      "swap",
      "quote",
      "--from",
      "USDC",
      "--to",
      "ETH",
      "--amount",
      "2.5",
      "--from-chain",
      "59144",
      "--to-chain",
      "59144",
      "--slippage",
      "0.5",
      "--toon",
    ]);
  });

  it("executes quotes by quote id", async () => {
    const runner = fakeRunner(["pollingId: poll-1\nstatus: AWAITING_MFA\nintent: Approve USDC for swap"]);
    const adapter = new AgentWalletAdapter(runner);
    const result = await adapter.executeQuote("quote-1");
    expect(result.pollingId).toBe("poll-1");
    expect(result.status).toBe("AWAITING_MFA");
    expect(result.intent).toBe("Approve USDC for swap");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/agentWalletAdapter.test.ts`

Expected: FAIL because `AgentWalletAdapter` is not defined.

- [ ] **Step 3: Implement command runner**

Create `src/agentWallet/commandRunner.ts`:

```ts
import { spawn } from "node:child_process";

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface CommandRunner {
  calls?: string[][];
  run(command: string, args: string[]): Promise<CommandResult>;
}

export class SpawnCommandRunner implements CommandRunner {
  async run(command: string, args: string[]): Promise<CommandResult> {
    return new Promise((resolve) => {
      const child = spawn(command, args, { shell: false, windowsHide: true });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("close", (exitCode) => {
        resolve({ stdout, stderr, exitCode: exitCode ?? 1 });
      });
    });
  }
}
```

- [ ] **Step 4: Implement Agent Wallet adapter**

Create `src/agentWallet/agentWalletAdapter.ts`:

```ts
import { SweepDustError } from "../domain/errors.js";
import type { AgentWalletPendingRequest, AgentWalletQuote } from "../domain/types.js";
import type { CommandRunner } from "./commandRunner.js";

export interface QuoteSwapInput {
  fromSymbol: string;
  toSymbol: string;
  amount: number;
  fromChainId: number;
  toChainId: number;
  slippagePercent: number;
}

export class AgentWalletAdapter {
  constructor(private readonly runner: CommandRunner) {}

  async authStatus(): Promise<string> {
    return this.runMm(["auth", "status", "--toon"]);
  }

  async initShow(): Promise<string> {
    return this.runMm(["init", "show", "--toon"]);
  }

  async quoteSwap(input: QuoteSwapInput): Promise<AgentWalletQuote> {
    const stdout = await this.runMm([
      "swap",
      "quote",
      "--from",
      input.fromSymbol,
      "--to",
      input.toSymbol,
      "--amount",
      String(input.amount),
      "--from-chain",
      String(input.fromChainId),
      "--to-chain",
      String(input.toChainId),
      "--slippage",
      String(input.slippagePercent),
      "--toon",
    ]);
    return {
      quoteId: parseRequiredField(stdout, "quoteId"),
      fromSymbol: input.fromSymbol,
      toSymbol: input.toSymbol,
      fromChainId: input.fromChainId,
      toChainId: input.toChainId,
      amount: input.amount,
      raw: stdout,
    };
  }

  async executeQuote(quoteId: string): Promise<AgentWalletPendingRequest> {
    const stdout = await this.runMm(["swap", "execute", "--quote-id", quoteId, "--toon"]);
    return {
      pollingId: parseOptionalField(stdout, "pollingId") ?? "",
      status: (parseOptionalField(stdout, "status") ?? "COMPLETED") as AgentWalletPendingRequest["status"],
      intent: parseOptionalField(stdout, "intent") ?? `Execute swap quote ${quoteId}`,
    };
  }

  async watchRequest(pollingId: string): Promise<string> {
    return this.runMm(["wallet", "requests", "watch", pollingId, "--toon"]);
  }

  async swapStatus(quoteId: string): Promise<string> {
    return this.runMm(["swap", "status", "--quote-id", quoteId, "--toon"]);
  }

  private async runMm(args: string[]): Promise<string> {
    const result = await this.runner.run("mm", args);
    if (result.exitCode !== 0) {
      throw new SweepDustError("MetaMask Agent Wallet command failed", "AGENT_WALLET_COMMAND_FAILED", {
        args: redactArgs(args),
        stderr: result.stderr,
      });
    }
    return result.stdout.trim();
  }
}

function parseRequiredField(output: string, field: string): string {
  const value = parseOptionalField(output, field);
  if (!value) {
    throw new SweepDustError(`Missing ${field} in Agent Wallet output`, "AGENT_WALLET_PARSE_FAILED", { output });
  }
  return value;
}

function parseOptionalField(output: string, field: string): string | undefined {
  const line = output.split(/\r?\n/).find((entry) => entry.trim().startsWith(`${field}:`));
  return line?.slice(line.indexOf(":") + 1).trim();
}

function redactArgs(args: string[]): string[] {
  return args.map((arg, index) => {
    const previous = args[index - 1];
    return previous === "--password" || previous === "--mnemonic" ? "<redacted>" : arg;
  });
}
```

- [ ] **Step 5: Run adapter tests**

Run: `npm test -- tests/agentWalletAdapter.test.ts`

Expected: PASS.

## Task 4: Build Policy Builder And Validator

**Files:**
- Create: `src/policy/policyBuilder.ts`
- Create: `src/policy/policyValidator.ts`
- Test: `tests/policyValidator.test.ts`

- [ ] **Step 1: Write validator tests**

Create `tests/policyValidator.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { buildPolicy } from "../src/policy/policyBuilder.js";
import { assertPolicyAllowsBalance, assertPolicyActive } from "../src/policy/policyValidator.js";

const user = "0x0000000000000000000000000000000000000001";
const token = "0x0000000000000000000000000000000000000002";

describe("policy validation", () => {
  it("allows a token within policy", () => {
    const now = 1_800_000_000;
    const policy = buildPolicy(
      {
        userAccount: user,
        sourceChainIds: [59144],
        destinationChainId: 1,
        destinationAsset: "native",
        destinationSymbol: "ETH",
        maxDustUsdPerToken: 5,
        minNetProfitUsd: 1,
        selectedPreviewValueUsd: 20,
        maxGasAndFeesUsd: 3,
        expiryUnixSeconds: now + 7200,
        bridgingAllowed: false,
        riskMode: "safe-only",
      },
      [{ chainId: 59144, token, symbol: "USDC", decimals: 6, balanceRaw: 2_000_000n, humanAmount: 2, usdValue: 2, isDust: true }],
      now,
    );
    expect(() => assertPolicyActive(policy, now)).not.toThrow();
    expect(() => assertPolicyAllowsBalance(policy, policy.tokenPermissions[0]!)).not.toThrow();
  });

  it("rejects expired policies", () => {
    const policy = buildPolicy(
      {
        userAccount: user,
        sourceChainIds: [59144],
        destinationChainId: 1,
        destinationAsset: "native",
        destinationSymbol: "ETH",
        maxDustUsdPerToken: 5,
        minNetProfitUsd: 1,
        selectedPreviewValueUsd: 20,
        maxGasAndFeesUsd: 3,
        expiryUnixSeconds: 10,
        bridgingAllowed: false,
        riskMode: "safe-only",
      },
      [],
      1,
    );
    expect(() => assertPolicyActive(policy, 11)).toThrow(/expired/i);
  });
});
```

- [ ] **Step 2: Implement builder**

Create `src/policy/policyBuilder.ts`:

```ts
import type { DustBalance, SweepPolicy, UserSweepRequest } from "../domain/types.js";

export function buildPolicy(request: UserSweepRequest, balances: DustBalance[], nowUnixSeconds: number): SweepPolicy {
  return {
    userAccount: request.userAccount,
    recipient: request.userAccount,
    sourceChainIds: request.sourceChainIds,
    destinationChainId: request.destinationChainId,
    destinationAsset: request.destinationAsset,
    destinationSymbol: request.destinationSymbol,
    tokenPermissions: balances
      .filter((balance) => balance.isDust && balance.usdValue <= request.maxDustUsdPerToken)
      .map((balance) => ({
        chainId: balance.chainId,
        token: balance.token,
        symbol: balance.symbol,
        decimals: balance.decimals,
        maxAmountRaw: balance.balanceRaw,
        maxUsdValue: balance.usdValue,
      })),
    routerPermissions: [],
    bridgePermissions: request.bridgingAllowed ? [] : [],
    selectedPreviewValueUsd: request.selectedPreviewValueUsd,
    maxGasAndFeesUsd: request.maxGasAndFeesUsd,
    minNetProfitUsd: request.minNetProfitUsd,
    expiry: {
      validAfterUnixSeconds: nowUnixSeconds,
      validUntilUnixSeconds: request.expiryUnixSeconds,
      maxExecutions: 1,
    },
  };
}
```

- [ ] **Step 3: Implement validator**

Create `src/policy/policyValidator.ts`:

```ts
import { SweepDustError } from "../domain/errors.js";
import type { SweepPolicy, TokenPermission } from "../domain/types.js";

export function assertPolicyActive(policy: SweepPolicy, nowUnixSeconds: number): void {
  if (nowUnixSeconds < policy.expiry.validAfterUnixSeconds) {
    throw new SweepDustError("Sweep policy is not active yet", "POLICY_NOT_ACTIVE");
  }
  if (nowUnixSeconds > policy.expiry.validUntilUnixSeconds) {
    throw new SweepDustError("Sweep policy expired", "POLICY_EXPIRED");
  }
}

export function assertPolicyAllowsBalance(policy: SweepPolicy, token: TokenPermission): void {
  const allowed = policy.tokenPermissions.some(
    (permission) =>
      permission.chainId === token.chainId &&
      permission.token.toLowerCase() === token.token.toLowerCase() &&
      token.maxAmountRaw <= permission.maxAmountRaw,
  );
  if (!allowed) {
    throw new SweepDustError("Token is not allowed by sweep policy", "TOKEN_NOT_ALLOWED", { token });
  }
}
```

- [ ] **Step 4: Run policy tests**

Run: `npm test -- tests/policyValidator.test.ts`

Expected: PASS.

## Task 5: Add Risk Engine

**Files:**
- Create: `src/risk/riskEngine.ts`
- Test: `tests/riskEngine.test.ts`

- [ ] **Step 1: Write risk tests**

Create `tests/riskEngine.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { ConservativeRiskEngine } from "../src/risk/riskEngine.js";

const safeToken = "0x0000000000000000000000000000000000000002";
const blockedToken = "0x0000000000000000000000000000000000000003";

describe("ConservativeRiskEngine", () => {
  it("marks allowlisted tokens safe", async () => {
    const engine = new ConservativeRiskEngine({ allowlist: [safeToken], blocklist: [] });
    const result = await engine.assess({ chainId: 59144, token: safeToken, symbol: "USDC", decimals: 6, balanceRaw: 1n, humanAmount: 1, usdValue: 1, isDust: true });
    expect(result.level).toBe("safe");
    expect(result.executableByDefault).toBe(true);
  });

  it("marks blocklisted tokens spam", async () => {
    const engine = new ConservativeRiskEngine({ allowlist: [], blocklist: [blockedToken] });
    const result = await engine.assess({ chainId: 59144, token: blockedToken, symbol: "FAKE", decimals: 18, balanceRaw: 1n, humanAmount: 1, usdValue: 1, isDust: true });
    expect(result.level).toBe("spam");
    expect(result.executableByDefault).toBe(false);
  });

  it("marks unlisted tokens unknown and not executable in safe-only mode", async () => {
    const engine = new ConservativeRiskEngine({ allowlist: [], blocklist: [] });
    const result = await engine.assess({ chainId: 59144, token: safeToken, symbol: "NEW", decimals: 18, balanceRaw: 1n, humanAmount: 1, usdValue: 1, isDust: true });
    expect(result.level).toBe("unknown");
    expect(result.executableByDefault).toBe(false);
  });
});
```

- [ ] **Step 2: Implement risk engine**

Create `src/risk/riskEngine.ts`:

```ts
import type { DustBalance, TokenRiskAssessment } from "../domain/types.js";

export interface RiskEngineConfig {
  allowlist: string[];
  blocklist: string[];
}

export class ConservativeRiskEngine {
  private readonly allowlist: Set<string>;
  private readonly blocklist: Set<string>;

  constructor(config: RiskEngineConfig) {
    this.allowlist = new Set(config.allowlist.map((address) => address.toLowerCase()));
    this.blocklist = new Set(config.blocklist.map((address) => address.toLowerCase()));
  }

  async assess(balance: DustBalance): Promise<TokenRiskAssessment> {
    const token = balance.token.toLowerCase();
    if (this.blocklist.has(token)) {
      return { chainId: balance.chainId, token: balance.token, level: "spam", reasons: ["Token is blocklisted"], executableByDefault: false };
    }
    if (this.allowlist.has(token)) {
      return { chainId: balance.chainId, token: balance.token, level: "safe", reasons: ["Token is allowlisted"], executableByDefault: true };
    }
    return { chainId: balance.chainId, token: balance.token, level: "unknown", reasons: ["Token is not allowlisted"], executableByDefault: false };
  }
}
```

- [ ] **Step 3: Run risk tests**

Run: `npm test -- tests/riskEngine.test.ts`

Expected: PASS.

## Task 6: Add Planner And Profitability

**Files:**
- Create: `src/planner/profitability.ts`
- Create: `src/planner/planner.ts`
- Test: `tests/planner.test.ts`

- [ ] **Step 1: Write planner tests**

Create `tests/planner.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createSweepPlan } from "../src/planner/planner.js";
import type { DustBalance, NormalizedQuote, SweepPolicy, TokenRiskAssessment } from "../src/domain/types.js";

const token = "0x0000000000000000000000000000000000000002";
const user = "0x0000000000000000000000000000000000000001";

function policy(): SweepPolicy {
  return {
    userAccount: user,
    recipient: user,
    sourceChainIds: [59144],
    destinationChainId: 1,
    destinationAsset: "native",
    destinationSymbol: "ETH",
    tokenPermissions: [{ chainId: 59144, token, symbol: "USDC", decimals: 6, maxAmountRaw: 2_000_000n, maxUsdValue: 2 }],
    routerPermissions: [],
    bridgePermissions: [],
    selectedPreviewValueUsd: 20,
    maxGasAndFeesUsd: 3,
    minNetProfitUsd: 1,
    expiry: { validAfterUnixSeconds: 1, validUntilUnixSeconds: 2_000_000_000, maxExecutions: 1 },
  };
}

const balance: DustBalance = { chainId: 59144, token, symbol: "USDC", decimals: 6, balanceRaw: 2_000_000n, humanAmount: 2, usdValue: 2, isDust: true };
const risk: TokenRiskAssessment = { chainId: 59144, token, level: "safe", reasons: [], executableByDefault: true };

describe("createSweepPlan", () => {
  it("includes profitable safe quotes", () => {
    const quote: NormalizedQuote = {
      provider: "metamask-agent-wallet",
      chainId: 59144,
      sellToken: token,
      sellSymbol: "USDC",
      buyToken: "native",
      buySymbol: "ETH",
      sellAmountRaw: 2_000_000n,
      sellAmountHuman: 2,
      minBuyAmountRaw: 1n,
      estimatedFeesUsd: 0.5,
      expiresAtUnixSeconds: 2_000_000_000,
      agentWalletQuoteId: "quote-1",
      raw: "",
    };
    const plan = createSweepPlan(policy(), [{ balance, risk, quote }]);
    expect(plan.steps).toHaveLength(1);
    expect(plan.skipped).toHaveLength(0);
  });

  it("skips unsafe tokens", () => {
    const unsafeRisk = { ...risk, level: "unknown" as const, executableByDefault: false };
    const plan = createSweepPlan(policy(), [{ balance, risk: unsafeRisk, quote: undefined }]);
    expect(plan.steps).toHaveLength(0);
    expect(plan.skipped[0]?.reason).toContain("risk");
  });
});
```

- [ ] **Step 2: Implement profitability**

Create `src/planner/profitability.ts`:

```ts
export function expectedNetUsd(input: { grossUsd: number; estimatedFeesUsd: number }): number {
  return input.grossUsd - input.estimatedFeesUsd;
}
```

- [ ] **Step 3: Implement planner**

Create `src/planner/planner.ts`:

```ts
import type { DustBalance, NormalizedQuote, SweepPlan, SweepPolicy, TokenRiskAssessment } from "../domain/types.js";
import { expectedNetUsd } from "./profitability.js";

export interface PlanningCandidate {
  balance: DustBalance;
  risk: TokenRiskAssessment;
  quote?: NormalizedQuote;
}

export function createSweepPlan(policy: SweepPolicy, candidates: PlanningCandidate[]): SweepPlan {
  const steps = [];
  const skipped = [];
  let netUsd = 0;

  for (const candidate of candidates) {
    if (!candidate.risk.executableByDefault) {
      skipped.push({ chainId: candidate.balance.chainId, token: candidate.balance.token, symbol: candidate.balance.symbol, reason: `Skipped by risk engine: ${candidate.risk.level}` });
      continue;
    }
    if (!candidate.quote) {
      skipped.push({ chainId: candidate.balance.chainId, token: candidate.balance.token, symbol: candidate.balance.symbol, reason: "No executable quote" });
      continue;
    }
    const candidateNet = expectedNetUsd({ grossUsd: candidate.balance.usdValue, estimatedFeesUsd: candidate.quote.estimatedFeesUsd });
    if (candidateNet < policy.minNetProfitUsd) {
      skipped.push({ chainId: candidate.balance.chainId, token: candidate.balance.token, symbol: candidate.balance.symbol, reason: "Net profitability below threshold" });
      continue;
    }
    netUsd += candidateNet;
    steps.push({
      type: candidate.balance.chainId === policy.destinationChainId ? "swap" as const : "bridge" as const,
      chainId: candidate.balance.chainId,
      destinationChainId: policy.destinationChainId,
      balance: candidate.balance,
      quote: candidate.quote,
    });
  }

  return {
    policy,
    steps,
    skipped,
    expectedDestinationAmountRaw: 0n,
    expectedNetProfitUsd: netUsd,
  };
}
```

- [ ] **Step 4: Run planner tests**

Run: `npm test -- tests/planner.test.ts`

Expected: PASS.

## Task 7: Add Executor

**Files:**
- Create: `src/executor/executor.ts`
- Create: `src/status/statusStore.ts`
- Test: `tests/executor.test.ts`

- [ ] **Step 1: Write executor tests**

Create `tests/executor.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { SweepExecutor } from "../src/executor/executor.js";
import { InMemoryStatusStore } from "../src/status/statusStore.js";
import type { AgentWalletAdapter } from "../src/agentWallet/agentWalletAdapter.js";
import type { SweepPlan } from "../src/domain/types.js";

const user = "0x0000000000000000000000000000000000000001";
const token = "0x0000000000000000000000000000000000000002";

function plan(): SweepPlan {
  return {
    policy: {
      userAccount: user,
      recipient: user,
      sourceChainIds: [59144],
      destinationChainId: 1,
      destinationAsset: "native",
      destinationSymbol: "ETH",
      tokenPermissions: [{ chainId: 59144, token, symbol: "USDC", decimals: 6, maxAmountRaw: 2_000_000n, maxUsdValue: 2 }],
      routerPermissions: [],
      bridgePermissions: [],
      selectedPreviewValueUsd: 20,
      maxGasAndFeesUsd: 3,
      minNetProfitUsd: 1,
      expiry: { validAfterUnixSeconds: 1, validUntilUnixSeconds: 2_000_000_000, maxExecutions: 1 },
    },
    steps: [{
      type: "swap",
      chainId: 59144,
      destinationChainId: 1,
      balance: { chainId: 59144, token, symbol: "USDC", decimals: 6, balanceRaw: 2_000_000n, humanAmount: 2, usdValue: 2, isDust: true },
      quote: { provider: "metamask-agent-wallet", chainId: 59144, sellToken: token, sellSymbol: "USDC", buyToken: "native", buySymbol: "ETH", sellAmountRaw: 2_000_000n, sellAmountHuman: 2, minBuyAmountRaw: 1n, estimatedFeesUsd: 0.5, expiresAtUnixSeconds: 2_000_000_000, agentWalletQuoteId: "quote-1", raw: "" },
    }],
    skipped: [],
    expectedDestinationAmountRaw: 0n,
    expectedNetProfitUsd: 1.5,
  };
}

describe("SweepExecutor", () => {
  it("executes plan through Agent Wallet and records polling id", async () => {
    const adapter = {
      executeQuote: async () => ({ pollingId: "poll-1", status: "AWAITING_MFA", intent: "Approve USDC for swap" }),
      watchRequest: async () => "status: COMPLETED",
      swapStatus: async () => "status: COMPLETED",
    } as unknown as AgentWalletAdapter;
    const store = new InMemoryStatusStore();
    const executor = new SweepExecutor(adapter, store);
    const result = await executor.execute("sweep-1", plan(), 1_900_000_000, false);
    expect(result.status).toBe("partially_completed");
    expect(result.pollingIds).toEqual(["poll-1"]);
    expect(store.events("sweep-1").some((event) => event.userVisibleMessage.includes("MFA"))).toBe(true);
  });
});
```

- [ ] **Step 2: Implement status store**

Create `src/status/statusStore.ts`:

```ts
import type { AuditEvent } from "../domain/types.js";

export class InMemoryStatusStore {
  private readonly auditEvents = new Map<string, AuditEvent[]>();

  addEvent(sweepId: string, type: string, userVisibleMessage: string, metadata: Record<string, unknown> = {}): void {
    const events = this.auditEvents.get(sweepId) ?? [];
    events.push({
      id: `${sweepId}-${events.length + 1}`,
      timestampUnixSeconds: Math.floor(Date.now() / 1000),
      sweepId,
      type,
      userVisibleMessage,
      metadata,
    });
    this.auditEvents.set(sweepId, events);
  }

  events(sweepId: string): AuditEvent[] {
    return this.auditEvents.get(sweepId) ?? [];
  }
}
```

- [ ] **Step 3: Implement executor**

Create `src/executor/executor.ts`:

```ts
import type { AgentWalletAdapter } from "../agentWallet/agentWalletAdapter.js";
import type { SweepExecutionResult, SweepPlan } from "../domain/types.js";
import { assertPolicyActive } from "../policy/policyValidator.js";
import type { InMemoryStatusStore } from "../status/statusStore.js";

export class SweepExecutor {
  constructor(
    private readonly agentWallet: AgentWalletAdapter,
    private readonly statusStore: InMemoryStatusStore,
  ) {}

  async execute(sweepId: string, plan: SweepPlan, nowUnixSeconds: number, waitForMfa: boolean): Promise<SweepExecutionResult> {
    assertPolicyActive(plan.policy, nowUnixSeconds);

    const pollingIds: string[] = [];
    const quoteIds: string[] = [];
    const errors: string[] = [];

    for (const step of plan.steps) {
      quoteIds.push(step.quote.agentWalletQuoteId);
      this.statusStore.addEvent(sweepId, "executing", `Executing ${step.balance.symbol} through MetaMask Agent Wallet`, {
        quoteId: step.quote.agentWalletQuoteId,
      });

      const pending = await this.agentWallet.executeQuote(step.quote.agentWalletQuoteId);
      if (pending.pollingId) {
        pollingIds.push(pending.pollingId);
      }
      if (pending.status === "AWAITING_MFA") {
        this.statusStore.addEvent(sweepId, "awaiting_mfa", `MetaMask Agent Wallet is awaiting MFA: ${pending.intent}`, {
          pollingId: pending.pollingId,
        });
        if (!waitForMfa) {
          return {
            status: "partially_completed",
            transactionHashes: [],
            userOperationHashes: [],
            agentWalletQuoteIds: quoteIds,
            pollingIds,
            skipped: plan.skipped,
            errors,
          };
        }
        await this.agentWallet.watchRequest(pending.pollingId);
      }

      await this.agentWallet.swapStatus(step.quote.agentWalletQuoteId);
    }

    return {
      status: errors.length === 0 ? "completed" : "partially_completed",
      transactionHashes: [],
      userOperationHashes: [],
      agentWalletQuoteIds: quoteIds,
      pollingIds,
      skipped: plan.skipped,
      errors,
    };
  }
}
```

- [ ] **Step 4: Run executor tests**

Run: `npm test -- tests/executor.test.ts`

Expected: PASS.

## Task 8: Add Scanner Skeleton And Demo Entrypoint

**Files:**
- Create: `src/config/chains.ts`
- Create: `src/scanner/scanner.ts`
- Create: `src/index.ts`

- [ ] **Step 1: Add chain config**

Create `src/config/chains.ts`:

```ts
import type { ChainConfig } from "../domain/types.js";

export const SUPPORTED_CHAINS: ChainConfig[] = [
  { chainId: 59144, name: "Linea", rpcUrlEnv: "LINEA_RPC_URL", nativeTokenSymbol: "ETH" },
  { chainId: 42161, name: "Arbitrum", rpcUrlEnv: "ARBITRUM_RPC_URL", nativeTokenSymbol: "ETH" },
];
```

- [ ] **Step 2: Add scanner skeleton**

Create `src/scanner/scanner.ts`:

```ts
import type { DustBalance, HexAddress } from "../domain/types.js";

export interface BalanceScanner {
  scan(account: HexAddress, chainIds: number[], maxDustUsdPerToken: number): Promise<DustBalance[]>;
}

export class StaticDemoScanner implements BalanceScanner {
  async scan(): Promise<DustBalance[]> {
    return [
      {
        chainId: 59144,
        token: "0x0000000000000000000000000000000000000002",
        symbol: "USDC",
        decimals: 6,
        balanceRaw: 2_000_000n,
        humanAmount: 2,
        usdValue: 2,
        isDust: true,
      },
      {
        chainId: 42161,
        token: "0x0000000000000000000000000000000000000003",
        symbol: "ARB",
        decimals: 18,
        balanceRaw: 4_000_000_000_000_000_000n,
        humanAmount: 4,
        usdValue: 4,
        isDust: true,
      },
    ];
  }
}
```

- [ ] **Step 3: Add CLI entrypoint**

Create `src/index.ts`:

```ts
import "dotenv/config";
import { AgentWalletAdapter } from "./agentWallet/agentWalletAdapter.js";
import { SpawnCommandRunner } from "./agentWallet/commandRunner.js";
import { buildPolicy } from "./policy/policyBuilder.js";
import { ConservativeRiskEngine } from "./risk/riskEngine.js";
import { StaticDemoScanner } from "./scanner/scanner.js";

const execute = process.argv.includes("--execute");
const userAccount = process.env.SWEEP_DUST_DEFAULT_RECIPIENT;

if (!userAccount?.startsWith("0x")) {
  throw new Error("Set SWEEP_DUST_DEFAULT_RECIPIENT in .env before running the demo");
}

const now = Math.floor(Date.now() / 1000);
const request = {
  userAccount: userAccount as `0x${string}`,
  sourceChainIds: [59144, 42161],
  destinationChainId: 1,
  destinationAsset: "native" as const,
  destinationSymbol: "ETH",
  maxDustUsdPerToken: 5,
  minNetProfitUsd: 1,
  selectedPreviewValueUsd: 20,
  maxGasAndFeesUsd: 3,
  expiryUnixSeconds: now + 7200,
  bridgingAllowed: true,
  riskMode: "safe-only" as const,
};

const agentWallet = new AgentWalletAdapter(new SpawnCommandRunner());
const scanner = new StaticDemoScanner();
const balances = await scanner.scan(request.userAccount, request.sourceChainIds, request.maxDustUsdPerToken);
const policy = buildPolicy(request, balances, now);
const risk = new ConservativeRiskEngine({ allowlist: balances.map((balance) => balance.token), blocklist: [] });
const assessments = await Promise.all(balances.map((balance) => risk.assess(balance)));

console.log(JSON.stringify({ execute, policy, balances, assessments }, null, 2));

if (execute) {
  console.log("Task 8 execution is intentionally disabled. Use the Task 10 entrypoint before submitting Agent Wallet swaps.");
  console.log(await agentWallet.authStatus());
}
```

- [ ] **Step 4: Run build**

Run: `npm run build`

Expected: PASS.

- [ ] **Step 5: Run dry-run**

Run: `npm run dry-run`

Expected: JSON output with policy, balances, and risk assessments.

## Task 9: Add Real Quote Wiring

**Files:**
- Create: `src/quotes/quoteEngine.ts`
- Modify: `src/index.ts`

- [ ] **Step 1: Add quote engine**

Create `src/quotes/quoteEngine.ts`:

```ts
import type { AgentWalletAdapter } from "../agentWallet/agentWalletAdapter.js";
import type { DustBalance, NormalizedQuote, SweepPolicy } from "../domain/types.js";

export class QuoteEngine {
  constructor(private readonly agentWallet: AgentWalletAdapter) {}

  async quote(balance: DustBalance, policy: SweepPolicy): Promise<NormalizedQuote> {
    const quote = await this.agentWallet.quoteSwap({
      fromSymbol: balance.symbol,
      toSymbol: policy.destinationSymbol,
      amount: balance.humanAmount,
      fromChainId: balance.chainId,
      toChainId: policy.destinationChainId,
      slippagePercent: 0.5,
    });

    return {
      provider: "metamask-agent-wallet",
      chainId: balance.chainId,
      sellToken: balance.token,
      sellSymbol: balance.symbol,
      buyToken: policy.destinationAsset,
      buySymbol: policy.destinationSymbol,
      sellAmountRaw: balance.balanceRaw,
      sellAmountHuman: balance.humanAmount,
      minBuyAmountRaw: 0n,
      estimatedFeesUsd: quote.estimatedFeesUsd ?? 0,
      expiresAtUnixSeconds: Math.floor(Date.now() / 1000) + 60,
      agentWalletQuoteId: quote.quoteId,
      raw: quote.raw,
    };
  }
}
```

- [ ] **Step 2: Modify entrypoint to quote in execute mode**

In `src/index.ts`, after risk assessments, add quote engine only when `--execute` is passed:

```ts
if (execute) {
  console.log(await agentWallet.authStatus());
  console.log(await agentWallet.initShow());
}
```

Then wire `QuoteEngine` in the next task with planner/executor.

- [ ] **Step 3: Run build**

Run: `npm run build`

Expected: PASS.

## Task 10: Wire End-To-End Dry Run And Execution Flag

**Files:**
- Modify: `src/index.ts`

- [ ] **Step 1: Replace `src/index.ts` with integrated flow**

Use this complete `src/index.ts`:

```ts
import "dotenv/config";
import { AgentWalletAdapter } from "./agentWallet/agentWalletAdapter.js";
import { SpawnCommandRunner } from "./agentWallet/commandRunner.js";
import { SweepExecutor } from "./executor/executor.js";
import { buildPolicy } from "./policy/policyBuilder.js";
import { createSweepPlan } from "./planner/planner.js";
import { QuoteEngine } from "./quotes/quoteEngine.js";
import { ConservativeRiskEngine } from "./risk/riskEngine.js";
import { StaticDemoScanner } from "./scanner/scanner.js";
import { InMemoryStatusStore } from "./status/statusStore.js";

const execute = process.argv.includes("--execute");
const waitForMfa = process.argv.includes("--wait-for-mfa");
const userAccount = process.env.SWEEP_DUST_DEFAULT_RECIPIENT;

if (!userAccount?.startsWith("0x")) {
  throw new Error("Set SWEEP_DUST_DEFAULT_RECIPIENT in .env before running the demo");
}

const now = Math.floor(Date.now() / 1000);
const request = {
  userAccount: userAccount as `0x${string}`,
  sourceChainIds: [59144, 42161],
  destinationChainId: 1,
  destinationAsset: "native" as const,
  destinationSymbol: "ETH",
  maxDustUsdPerToken: 5,
  minNetProfitUsd: 1,
  selectedPreviewValueUsd: 20,
  maxGasAndFeesUsd: 3,
  expiryUnixSeconds: now + 7200,
  bridgingAllowed: true,
  riskMode: "safe-only" as const,
};

const agentWallet = new AgentWalletAdapter(new SpawnCommandRunner());
const scanner = new StaticDemoScanner();
const balances = await scanner.scan(request.userAccount, request.sourceChainIds, request.maxDustUsdPerToken);
const policy = buildPolicy(request, balances, now);
const riskEngine = new ConservativeRiskEngine({ allowlist: balances.map((balance) => balance.token), blocklist: [] });
const quoteEngine = new QuoteEngine(agentWallet);

const candidates = [];
for (const balance of balances) {
  const risk = await riskEngine.assess(balance);
  const quote = execute && risk.executableByDefault ? await quoteEngine.quote(balance, policy) : undefined;
  candidates.push({ balance, risk, quote });
}

const plan = createSweepPlan(policy, candidates);
console.log(JSON.stringify({ execute, policy, balances, plan }, null, 2));

if (execute) {
  const statusStore = new InMemoryStatusStore();
  const executor = new SweepExecutor(agentWallet, statusStore);
  const result = await executor.execute("demo-sweep", plan, now, waitForMfa);
  console.log(JSON.stringify({ result, audit: statusStore.events("demo-sweep") }, null, 2));
}
```

- [ ] **Step 2: Run dry-run**

Run: `npm run dry-run`

Expected: JSON plan with no Agent Wallet quote execution.

- [ ] **Step 3: Run tests**

Run: `npm test`

Expected: PASS.

- [ ] **Step 4: Run build**

Run: `npm run build`

Expected: PASS.

## Task 11: Manual Agent Wallet Smoke Test

**Files:**
- No file changes.

- [ ] **Step 1: Check Agent Wallet auth**

Run: `mm auth status --toon`

Expected: authenticated output. If unauthenticated, run the approved login flow outside this plan.

- [ ] **Step 2: Check init mode**

Run: `mm init show --toon`

Expected: wallet mode and trading mode are visible.

- [ ] **Step 3: Request a tiny quote manually**

Run a harmless quote command with a real supported token/chain/amount:

```powershell
mm swap quote --from LINEA --to ETH --amount 1 --from-chain 59144 --to-chain 59144 --toon
```

Expected: quote output includes a quote id or clear rejection.

- [ ] **Step 4: Do not execute unless user explicitly approves**

Execution command shape:

```powershell
mm swap execute --quote-id <quote-id> --toon
```

Expected if executed in Guard Mode: possible `pollingId` and `AWAITING_MFA`.

## Self-Review Checklist

- Spec coverage: Agent Wallet adapter, scanner, risk, policy, planning, execution, status, and audit are covered.
- Safety coverage: no private keys, no inline passwords, no test real swaps, explicit `--execute`, MFA polling handling.
- Known MVP limitation: scanner uses static demo data in this plan. A viem multicall scanner is excluded from this MVP plan and should get a separate plan after Agent Wallet execution is validated.
- Type consistency: shared names match `src/domain/types.ts`.
- Placeholder scan: no `TBD` or `TODO` entries are used in required steps.
