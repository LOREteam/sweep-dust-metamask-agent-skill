import { describe, expect, it } from "vitest";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  maxActiveAgentWalletCommands,
  resolveCommand,
  resolveCommandEnv,
  resolveCommandInvocation,
  resolveTrustedAgentWalletEntryPoint,
  resolveTerminationEnv,
  resolveTrustedWindowsSystemHelper,
  CommandCancelledError,
  CommandPreSpawnRejectedError,
  CommandQueueDeadlineExceededError,
  SpawnCommandRunner,
} from "../src/agentWallet/commandRunner.js";
import { createInstalledAgentWalletExecutionAuthorityProviderForTesting } from
  "../src/agentWallet/executionAuthority.js";
import {
  agentWalletExecutionBundlePublicKeyFingerprint,
  agentWalletExecutionBundleSignaturePayload,
  canonicalAgentWalletExecutionBundleManifestBytes,
  verifyAgentWalletExecutionBundle,
  type AgentWalletExecutionBundleManifest,
} from "../src/agentWallet/executionBundleVerifier.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("resolveCommand", () => {
  it("uses an explicit path only when it resolves to the reviewed Agent Wallet package", () => {
    const cli = createReviewedAgentWalletCli();

    expect(resolveCommand("mm", cli.env)).toBe(cli.entry);
  });

  it("rejects a symlinked Agent Wallet package root", () => {
    const cli = createReviewedAgentWalletCli();
    const aliasParent = mkdtempSync(join(tmpdir(), "sweep-dust-reviewed-mm-alias-"));
    const aliasPackageRoot = join(aliasParent, "agent-wallet");
    symlinkSync(cli.packageRoot, aliasPackageRoot, process.platform === "win32" ? "junction" : "dir");

    expect(resolveTrustedAgentWalletEntryPoint({
      MM_CLI_PATH: join(aliasPackageRoot, "dist", "index.js"),
    })).toBeUndefined();
  });

  it("rejects a symlinked Agent Wallet entrypoint", () => {
    if (process.platform === "win32") {
      return;
    }
    const cli = createReviewedAgentWalletCli();
    const redirectedEntryPoint = join(
      mkdtempSync(join(tmpdir(), "sweep-dust-reviewed-mm-redirect-")),
      "index.js",
    );
    writeFileSync(redirectedEntryPoint, "console.log('redirected');\n", "utf8");
    rmSync(cli.entry);
    symlinkSync(redirectedEntryPoint, cli.entry, "file");

    expect(resolveTrustedAgentWalletEntryPoint(cli.env)).toBeUndefined();
  });

  it("does not resolve a PATH or workspace-cache command", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-dust-mm-path-priority-"));
    const pathBin = join(root, "path-bin");
    mkdirSync(pathBin, { recursive: true });
    const executableName = process.platform === "win32" ? "mm.cmd" : "mm";
    const pathShim = join(pathBin, executableName);
    writeFileSync(pathShim, "", "utf8");

    expect(resolveCommand("mm", { PATH: pathBin }, root)).toBe("mm");
    expect(resolveCommandInvocation("mm", ["auth", "status"], { PATH: pathBin })).toBeUndefined();
  });

  it("discovers only the standard global Windows package root", () => {
    const appData = mkdtempSync(join(tmpdir(), "sweep-dust-mm-appdata-"));
    const cli = createReviewedAgentWalletCli(join(appData, "npm"));

    expect(resolveTrustedAgentWalletEntryPoint(
      { APPDATA: appData },
      "win32",
      "C:\\Program Files\\nodejs\\node.exe",
    )).toBe(cli.entry);
  });

  it("leaves non-Agent Wallet commands unchanged", () => {
    expect(resolveCommand("node", { MM_CLI_PATH: "C:\\tools\\mm.cmd" })).toBe("node");
  });

  it("maps MM_HOME to HOME and USERPROFILE for MetaMask Agent Wallet commands", () => {
    const env = resolveCommandEnv("mm", { MM_HOME: "C:\\agent-home", PATH: "C:\\Windows" });

    expect(env.HOME).toBe("C:\\agent-home");
    expect(env.USERPROFILE).toBe("C:\\agent-home");
    expect(env.PATH).toBe("C:\\Windows");
    expect(env.MM_TELEMETRY_DISABLED).toBe("1");
  });

  it("disables telemetry for isolated MetaMask Agent Wallet child commands", () => {
    const env = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      MM_TELEMETRY_DISABLED: "0",
    });

    expect(env.MM_TELEMETRY_DISABLED).toBe("1");
  });

  it("does not construct a credential-bearing child environment while swap execution is authenticity-blocked", () => {
    const password = "local-byok-password";
    const executeEnv = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      MM_PASSWORD: password,
      MM_MNEMONIC: "never-forward-this-mnemonic",
      DATABASE_PASSWORD: "never-forward-generic-password",
    }, ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"]);
    const readOnlyEnv = resolveCommandEnv("mm", {
      MM_PASSWORD: password,
      MM_MNEMONIC: "never-forward-this-mnemonic",
    }, ["wallet", "address", "--toon"]);
    const helpEnv = resolveCommandEnv("mm", {
      MM_PASSWORD: password,
    }, ["swap", "execute", "--help"]);
    const malformedExecuteEnv = resolveCommandEnv("mm", {
      MM_PASSWORD: password,
    }, ["swap", "execute", "--quote-id", "safeQuote", "--toon"]);

    expect(executeEnv.MM_PASSWORD).toBeUndefined();
    expect(executeEnv.MM_MNEMONIC).toBeUndefined();
    expect(executeEnv.DATABASE_PASSWORD).toBeUndefined();
    expect(readOnlyEnv.MM_PASSWORD).toBeUndefined();
    expect(readOnlyEnv.MM_MNEMONIC).toBeUndefined();
    expect(helpEnv.MM_PASSWORD).toBeUndefined();
    expect(malformedExecuteEnv.MM_PASSWORD).toBeUndefined();
  });

  it("blocks exact Agent Wallet swap execution before spawn or credential forwarding", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-authenticity-block-"));
    const markerPath = join(directory, "execute-spawned.txt");
    const cli = createReviewedAgentWalletCli(directory);
    const password = "must-not-reach-agent-wallet";
    writeFileSync(
      cli.entry,
      `require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, process.env.MM_PASSWORD ? "credential-present" : "spawned")`,
      "utf8",
    );
    const runner = new SpawnCommandRunner({
      env: { ...cli.env, MM_PASSWORD: password },
    });

    const result = await runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
    );

    expect(result).toEqual({
      stdout: "",
      stderr: "MetaMask Agent Wallet swap execution is disabled until an independently signed full-package manifest is verified.",
      exitCode: 1,
    });
    expect(existsSync(markerPath)).toBe(false);
    expect(JSON.stringify(result)).not.toContain(password);
    expect(JSON.stringify(result)).not.toContain(cli.entry);
    expect(JSON.stringify(result)).not.toContain(markerPath);
  });

  it("forwards only the exact runtime password after fresh signed-bundle verification and redacts child output", async () => {
    const cli = createReviewedAgentWalletCli();
    const password = "synthetic-runtime-password";
    writeFileSync(
      cli.entry,
      [
        "process.stdout.write(`${process.env.MM_PASSWORD}|${process.env.MM_MNEMONIC}`);",
        "process.stderr.write(`${process.env.MM_PASSWORD}|${process.env.DATABASE_PASSWORD}`);",
      ].join("\n"),
      "utf8",
    );
    const proof = createSignedExecutionBundleProof(cli);
    expect(verifyAgentWalletExecutionBundle({ bundleRoot: cli.packageRoot, ...proof }).verified).toBe(true);
    let passwordReads = 0;
    const env = {
      ...cli.env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      MM_MNEMONIC: "never-forward-mnemonic",
      DATABASE_PASSWORD: "never-forward-generic-password",
    };
    Object.defineProperty(env, "MM_PASSWORD", {
      enumerable: true,
      get: () => {
        passwordReads += 1;
        return password;
      },
    });
    const runner = new SpawnCommandRunner({
      env,
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, proof),
    });

    const result = await runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
    );

    expect(result).toEqual({
      stdout: "[REDACTED]|undefined",
      stderr: "[REDACTED]|undefined",
      exitCode: 0,
    });
    expect(passwordReads).toBe(1);
    expect(JSON.stringify(result)).not.toContain(password);
    expect(JSON.stringify(result)).not.toContain("never-forward");
  });

  it("redacts JSON, URL, form, and cross-chunk representations of the runtime password", async () => {
    const cli = createReviewedAgentWalletCli();
    const password = "synthetic password\nwith\\quotes\"?&=✓";
    writeFileSync(
      cli.entry,
      [
        "const secret = process.env.MM_PASSWORD;",
        "const json = JSON.stringify(secret).slice(1, -1);",
        "const url = encodeURIComponent(secret);",
        "const form = url.replace(/%20/g, '+');",
        "process.stdout.write(json.slice(0, 4));",
        "setTimeout(() => { process.stdout.write(json.slice(4) + '|' + url + '|' + form); }, 10);",
        "process.stderr.write(url.toLowerCase());",
      ].join("\n"),
      "utf8",
    );
    const proof = createSignedExecutionBundleProof(cli);
    const runner = new SpawnCommandRunner({
      env: {
        ...cli.env,
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        MM_PASSWORD: password,
      },
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, proof),
    });

    const result = await runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
    );

    expect(result).toEqual({
      stdout: "[REDACTED]|[REDACTED]|[REDACTED]",
      stderr: "[REDACTED]",
      exitCode: 0,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(password);
    expect(serialized).not.toContain(JSON.stringify(password).slice(1, -1));
    expect(serialized).not.toContain(encodeURIComponent(password));
  });

  it("rejects an invalid signed-bundle proof without spawning or reading the runtime password", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-invalid-proof-"));
    const markerPath = join(directory, "execute-spawned.txt");
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(
      cli.entry,
      `if (process.argv[2] === "swap") require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "spawned")`,
      "utf8",
    );
    const proof = createSignedExecutionBundleProof(cli);
    let passwordReads = 0;
    const env = {
      ...cli.env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    };
    Object.defineProperty(env, "MM_PASSWORD", {
      enumerable: true,
      get: () => {
        passwordReads += 1;
        return "must-not-be-read";
      },
    });
    const invalidProof = {
      ...proof,
      signatureBase64: `${proof.signatureBase64.slice(0, -2)}AA`,
    };
    const runner = new SpawnCommandRunner({
      env,
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, invalidProof),
    });

    const result = await runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
    );

    expect(result.stderr).toBe("MetaMask Agent Wallet swap execution is disabled until an independently signed full-package manifest is verified.");
    expect(result.exitCode).toBe(1);
    expect(passwordReads).toBe(0);
    expect(existsSync(markerPath)).toBe(false);
  });

  it("rejects a verified execution without runtime unlock before spawn", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-missing-unlock-"));
    const markerPath = join(directory, "execute-spawned.txt");
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(cli.entry, `require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "spawned")`, "utf8");
    const runner = new SpawnCommandRunner({
      env: {
        ...cli.env,
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      },
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(
        cli,
        createSignedExecutionBundleProof(cli),
      ),
    });

    const result = await runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
    );

    expect(result).toEqual({
      stdout: "",
      stderr: "Encrypted BYOK runtime unlock is required for execution",
      exitCode: 1,
    });
    expect(existsSync(markerPath)).toBe(false);
  });

  it("freshly re-verifies a queued execution and rejects a bundle mutated while waiting", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-queued-proof-"));
    const markerPath = join(directory, "execute-spawned.txt");
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(
      cli.entry,
      "if (process.argv[2] === 'wallet') setTimeout(() => {}, 250);",
      "utf8",
    );
    const proof = createSignedExecutionBundleProof(cli);
    let passwordReads = 0;
    const env = {
      ...cli.env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    };
    Object.defineProperty(env, "MM_PASSWORD", {
      enumerable: true,
      get: () => {
        passwordReads += 1;
        return "must-not-be-read-after-mutation";
      },
    });
    const runner = new SpawnCommandRunner({
      env,
      timeoutMs: 2_000,
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, proof),
    });
    const first = runner.run("mm", ["wallet", "list", "--toon"]);
    const queued = runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    writeFileSync(
      cli.entry,
      `if (process.argv[2] === "swap") require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "spawned")`,
      "utf8",
    );

    await first;
    const result = await queued;

    expect(result.stderr).toBe("MetaMask Agent Wallet swap execution is disabled until an independently signed full-package manifest is verified.");
    expect(result.exitCode).toBe(1);
    expect(passwordReads).toBe(0);
    expect(existsSync(markerPath)).toBe(false);
  });

  it("revalidates a queued execution before password access or child spawn", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-queued-binding-"));
    const markerPath = join(directory, "execute-spawned.txt");
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(
      cli.entry,
      [
        "if (process.argv[2] === 'wallet') setTimeout(() => {}, 250);",
        `if (process.argv[2] === "swap") require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "spawned");`,
      ].join("\n"),
      "utf8",
    );
    const proof = createSignedExecutionBundleProof(cli);
    let passwordReads = 0;
    let bindingIsCurrent = true;
    let beforeSpawnCalls = 0;
    const env = {
      ...cli.env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    };
    Object.defineProperty(env, "MM_PASSWORD", {
      enumerable: true,
      get: () => {
        passwordReads += 1;
        return "must-not-be-read-after-binding-drift";
      },
    });
    const runner = new SpawnCommandRunner({
      env,
      timeoutMs: 2_000,
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, proof),
    });
    const first = runner.run("mm", ["wallet", "list", "--toon"]);
    const queued = runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
      {
        beforeSpawn: () => {
          beforeSpawnCalls += 1;
          if (!bindingIsCurrent) {
            throw new Error("reviewed execution binding expired while queued");
          }
        },
      },
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    bindingIsCurrent = false;

    await first;
    let rejection: unknown;
    try {
      await queued;
    } catch (error) {
      rejection = error;
    }

    expect(rejection).toBeInstanceOf(CommandPreSpawnRejectedError);
    expect(rejection).toMatchObject({
      spawnStarted: false,
      reason: expect.objectContaining({
        message: "reviewed execution binding expired while queued",
      }),
    });
    expect(beforeSpawnCalls).toBe(1);
    expect(passwordReads).toBe(0);
    expect(existsSync(markerPath)).toBe(false);
  });

  it("rejects an absolute queue deadline after dequeue without password access or child spawn", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-queue-deadline-"));
    const markerPath = join(directory, "execute-spawned.txt");
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(
      cli.entry,
      [
        "if (process.argv[2] === 'wallet') setTimeout(() => {}, 250);",
        `if (process.argv[2] === "swap") require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "spawned");`,
      ].join("\n"),
      "utf8",
    );
    const proof = createSignedExecutionBundleProof(cli);
    let nowMilliseconds = 1_000;
    let passwordReads = 0;
    let beforeSpawnCalls = 0;
    const env = {
      ...cli.env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    };
    Object.defineProperty(env, "MM_PASSWORD", {
      enumerable: true,
      get: () => {
        passwordReads += 1;
        return "must-not-be-read-after-queue-deadline";
      },
    });
    const runner = new SpawnCommandRunner({
      env,
      timeoutMs: 2_000,
      nowMilliseconds: () => nowMilliseconds,
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, proof),
    });
    const first = runner.run("mm", ["wallet", "list", "--toon"]);
    const queued = runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
      {
        queueDeadlineUnixMilliseconds: 1_500,
        beforeSpawn: () => {
          beforeSpawnCalls += 1;
        },
      },
    );
    const deadlineRejection = expect(queued).rejects.toMatchObject({
      name: "CommandQueueDeadlineExceededError",
      spawnStarted: false,
      queueDeadlineUnixMilliseconds: 1_500,
    });
    nowMilliseconds = 1_500;

    await first;
    await deadlineRejection;
    await expect(queued).rejects.toBeInstanceOf(CommandQueueDeadlineExceededError);
    expect(beforeSpawnCalls).toBe(0);
    expect(passwordReads).toBe(0);
    expect(existsSync(markerPath)).toBe(false);
  });

  it("performs an account probe inside the dequeued command without allowing execution to spawn", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-queued-account-"));
    const markerPath = join(directory, "execute-spawned.txt");
    const accountPath = join(directory, "active-account.txt");
    const expectedAccount = "0x1111111111111111111111111111111111111111";
    const changedAccount = "0x2222222222222222222222222222222222222222";
    writeFileSync(accountPath, expectedAccount, "utf8");
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(
      cli.entry,
      [
        'const fs = require("node:fs");',
        "if (process.argv[2] === 'wallet' && process.argv[3] === 'list') setTimeout(() => {}, 250);",
        `if (process.argv[2] === "wallet" && process.argv[3] === "address") process.stdout.write("address: " + fs.readFileSync(${JSON.stringify(accountPath)}, "utf8"));`,
        `if (process.argv[2] === "swap") fs.writeFileSync(${JSON.stringify(markerPath)}, "spawned");`,
      ].join("\n"),
      "utf8",
    );
    const proof = createSignedExecutionBundleProof(cli);
    let passwordReads = 0;
    const env = {
      ...cli.env,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    };
    Object.defineProperty(env, "MM_PASSWORD", {
      enumerable: true,
      get: () => {
        passwordReads += 1;
        return "must-not-be-read-after-account-drift";
      },
    });
    const runner = new SpawnCommandRunner({
      env,
      timeoutMs: 2_000,
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, proof),
    });
    const first = runner.run("mm", ["wallet", "list", "--toon"]);
    const queued = runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
      {
        beforeSpawn: async () => {
          const account = await runner.run("mm", ["wallet", "address", "--toon"]);
          if (!account.stdout.includes(expectedAccount)) {
            throw new Error("active account changed while execution was queued");
          }
        },
      },
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    writeFileSync(accountPath, changedAccount, "utf8");

    await first;
    let rejection: unknown;
    try {
      await queued;
    } catch (error) {
      rejection = error;
    }

    expect(rejection).toBeInstanceOf(CommandPreSpawnRejectedError);
    expect(rejection).toMatchObject({ spawnStarted: false });
    expect(passwordReads).toBe(0);
    expect(existsSync(markerPath)).toBe(false);
  });

  it("preserves read-only swap execute capability discovery without forwarding credentials", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-authenticity-help-"));
    const markerPath = join(directory, "help-spawned.txt");
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(
      cli.entry,
      `require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, process.env.MM_PASSWORD ? "credential-present" : "clean")`,
      "utf8",
    );
    const runner = new SpawnCommandRunner({
      env: { ...cli.env, MM_PASSWORD: "must-not-reach-read-only-command" },
    });

    const result = await runner.run("mm", ["swap", "execute", "--help"]);

    expect(result.exitCode).toBe(0);
    expect(readFileSync(markerPath, "utf8")).toBe("clean");
  });

  it.each([
    ["--password", "must-never-be-an-argument"],
    ["--password=must-never-be-an-argument"],
    ["--mnemonic", "must never reach process arguments"],
    ["--mnemonic=must-never-reach-process-arguments"],
  ])("rejects inline Agent Wallet credential arguments before spawn: %j", async (...credentialArgs) => {
    const runner = new SpawnCommandRunner({ env: createReviewedAgentWalletCli().env });

    await expect(
      runner.run("mm", ["swap", "execute", "--quote-id", "safeQuote", ...credentialArgs]),
    ).rejects.toThrow("MetaMask Agent Wallet credentials must be provided only through the reviewed environment boundary");
  });

  it("disables telemetry for default-profile MetaMask Agent Wallet child commands", () => {
    const env = resolveCommandEnv("mm", {
      PATH: "C:\\Windows",
      MM_TELEMETRY_DISABLED: "0",
    });

    expect(env.MM_TELEMETRY_DISABLED).toBe("1");
    expect(env.HOME).toBeUndefined();
  });

  it("does not pass Sweep Dust app secrets to MetaMask Agent Wallet child processes", () => {
    const env = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      PATH: "C:\\Windows",
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "preview-secret",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "local-state-key-secret",
      SWEEP_DUST_TEST_WALLET_PRIVATE_KEY: "hostile-legacy-private-key-sentinel",
      SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH: "C:\\secure\\registry-private.pem",
      RELAY_API_KEY: "relay-secret",
      LIFI_API_KEY: "lifi-secret",
    });

    expect(env.HOME).toBe("C:\\agent-home");
    expect(env.USERPROFILE).toBe("C:\\agent-home");
    expect(env.PATH).toBe("C:\\Windows");
    expect(env.SWEEP_DUST_PREVIEW_INTENT_SECRET).toBeUndefined();
    expect(env.SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY).toBeUndefined();
    expect(env.SWEEP_DUST_TEST_WALLET_PRIVATE_KEY).toBeUndefined();
    expect(env.SWEEP_DUST_TOKEN_REGISTRY_PRIVATE_KEY_PATH).toBeUndefined();
    expect(env.RELAY_API_KEY).toBeUndefined();
    expect(env.LIFI_API_KEY).toBeUndefined();
  });

  it("does not pass Relay or Jumper provider configuration to MetaMask Agent Wallet child processes", () => {
    const env = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      PATH: "C:\\Windows",
      RELAY_API_BASE_URL: "https://relay-secret@relay.example",
      RELAY_API_KEY: "relay-secret",
      LIFI_API_BASE_URL: "https://li.quest/v1?apiKey=lifi-secret",
      LIFI_API_KEY: "lifi-secret",
      LIFI_INTEGRATOR: "dust-prod",
      SOCKET_API_BASE_URL: "https://socket-secret@socket.example",
      SOCKET_API_KEY: "socket-secret",
      SOCKET_AFFILIATE: "dust-prod",
    });

    expect(env.PATH).toBe("C:\\Windows");
    expect(env.RELAY_API_BASE_URL).toBeUndefined();
    expect(env.RELAY_API_KEY).toBeUndefined();
    expect(env.LIFI_API_BASE_URL).toBeUndefined();
    expect(env.LIFI_API_KEY).toBeUndefined();
    expect(env.LIFI_INTEGRATOR).toBeUndefined();
    expect(env.SOCKET_API_BASE_URL).toBeUndefined();
    expect(env.SOCKET_API_KEY).toBeUndefined();
    expect(env.SOCKET_AFFILIATE).toBeUndefined();
  });

  it("does not pass app RPC provider URLs to MetaMask Agent Wallet child processes", () => {
    const env = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      PATH: "C:\\Windows",
      LINEA_RPC_URL: "https://linea.example/provider-key",
      ARBITRUM_RPC_URL: "https://arbitrum.example/provider-key",
    });

    expect(env.PATH).toBe("C:\\Windows");
    expect(env.LINEA_RPC_URL).toBeUndefined();
    expect(env.ARBITRUM_RPC_URL).toBeUndefined();
  });

  it("does not pass generic credential-like app environment variables to MetaMask Agent Wallet child processes", () => {
    const env = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      PATH: "C:\\Windows",
      INFURA_API_KEY: "infura-secret",
      ALCHEMY_TOKEN: "alchemy-secret",
      QUICKNODE_SECRET: "quicknode-secret",
      WALLET_PRIVATE_KEY: "0x" + "1".repeat(64),
    });

    expect(env.PATH).toBe("C:\\Windows");
    expect(env.INFURA_API_KEY).toBeUndefined();
    expect(env.ALCHEMY_TOKEN).toBeUndefined();
    expect(env.QUICKNODE_SECRET).toBeUndefined();
    expect(env.WALLET_PRIVATE_KEY).toBeUndefined();
  });

  it("does not pass compact private key or seed phrase environment variables to MetaMask Agent Wallet child processes", () => {
    const env = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      PATH: "C:\\Windows",
      WALLET_PRIVATEKEY: "0x" + "1".repeat(64),
      METAMASK_PRIVATEKEY: "0x" + "2".repeat(64),
      SEEDPHRASE: "test test test test test test test test test test test junk",
    });

    expect(env.PATH).toBe("C:\\Windows");
    expect(env.WALLET_PRIVATEKEY).toBeUndefined();
    expect(env.METAMASK_PRIVATEKEY).toBeUndefined();
    expect(env.SEEDPHRASE).toBeUndefined();
  });

  it("does not pass generic credentials or Node injection settings to Agent Wallet", () => {
    const env = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      PATH: "C:\\Windows",
      AWS_ACCESS_KEY_ID: "access-key-secret",
      DATABASE_PASSWORD: "database-secret",
      SERVICE_CREDENTIAL: "service-secret",
      NODE_OPTIONS: "--require attacker.js",
      NODE_PATH: "C:\\attacker",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
    });

    expect(env.PATH).toBe("C:\\Windows");
    expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
    expect(env.DATABASE_PASSWORD).toBeUndefined();
    expect(env.SERVICE_CREDENTIAL).toBeUndefined();
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.NODE_PATH).toBeUndefined();
    expect(env.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
  });

  it("uses an OS-and-wallet allowlist instead of forwarding unrelated child environment", () => {
    const env = resolveCommandEnv("mm", {
      PATH: "C:\\Windows",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      MM_HOME: "C:\\agent-home",
      DATABASE_URL: "postgres://user:password@database.invalid/app",
      REDIS_URL: "redis://user:password@redis.invalid/0",
      SMTP_URL: "smtp://user:password@smtp.invalid",
      CONNECTION_STRING: "Server=database.invalid;Password=secret",
      SESSION_COOKIE: "cookie-secret",
      NPM_CONFIG_USERCONFIG: "C:\\secret\\npmrc",
      UNRELATED_APP_SETTING: "must-not-reach-child",
    });

    expect(env).toMatchObject({
      PATH: "C:\\Windows",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      MM_HOME: "C:\\agent-home",
      HOME: "C:\\agent-home",
      USERPROFILE: "C:\\agent-home",
      MM_TELEMETRY_DISABLED: "1",
    });
    for (const key of [
      "DATABASE_URL",
      "REDIS_URL",
      "SMTP_URL",
      "CONNECTION_STRING",
      "SESSION_COOKIE",
      "NPM_CONFIG_USERCONFIG",
      "UNRELATED_APP_SETTING",
    ]) {
      expect(env[key]).toBeUndefined();
    }
  });

  it("keeps taskkill on a minimal OS environment without wallet credentials", () => {
    const env = resolveTerminationEnv({
      PATH: "C:\\Windows",
      SystemRoot: "C:\\Windows",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      TEMP: "C:\\Temp",
      MM_PASSWORD: "runtime-password-must-not-reach-taskkill",
      MM_MNEMONIC: "mnemonic-must-not-reach-taskkill",
      DATABASE_URL: "postgres://user:password@database.invalid/app",
    });

    expect(env).toEqual({
      PATH: "C:\\Windows",
      SystemRoot: "C:\\Windows",
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      TEMP: "C:\\Temp",
    });
  });

  it("resolves taskkill only from a verified absolute System32 path", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-dust-system-root-"));
    const system32 = join(root, "System32");
    mkdirSync(system32);
    const taskkill = join(system32, "taskkill.exe");
    writeFileSync(taskkill, "reviewed helper fixture", "utf8");

    expect(resolveTrustedWindowsSystemHelper("taskkill.exe", {
      SystemRoot: root,
      PATH: join(root, "attacker"),
    })).toBe(taskkill);
    expect(resolveTrustedWindowsSystemHelper("taskkill.exe", {
      PATH: join(root, "attacker"),
    })).toBeUndefined();
  });

  it("does not pass any Sweep Dust app variables to MetaMask Agent Wallet child processes", () => {
    const env = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      PATH: "C:\\Windows",
      SWEEP_DUST_API_TOKEN: "api-token-secret",
      SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
      SWEEP_DUST_STATE_PATH: ".sweep-dust/state.json",
      SWEEP_DUST_TOKEN_SAFETY_FEED_URL: "https://user:password@example.invalid/feed.json",
    });

    expect(env.HOME).toBe("C:\\agent-home");
    expect(env.USERPROFILE).toBe("C:\\agent-home");
    expect(env.PATH).toBe("C:\\Windows");
    expect(Object.keys(env).filter((key) => key.startsWith("SWEEP_DUST_"))).toEqual([]);
  });

  it("filters Agent Wallet child process app secrets case-insensitively", () => {
    const env = resolveCommandEnv("mm", {
      MM_HOME: "C:\\agent-home",
      PATH: "C:\\Windows",
      sweep_dust_api_token: "lowercase-api-token-secret",
      Sweep_Dust_State_Path: ".sweep-dust/state.json",
      relay_api_key: "lowercase-relay-secret",
      Lifi_Api_Key: "mixed-lifi-secret",
    });

    expect(env.PATH).toBe("C:\\Windows");
    expect(Object.keys(env).filter((key) => key.toUpperCase().startsWith("SWEEP_DUST_"))).toEqual([]);
    expect(env.relay_api_key).toBeUndefined();
    expect(env.Lifi_Api_Key).toBeUndefined();
  });

  it("limits non-Agent Wallet child commands to the generic OS environment allowlist", () => {
    const input = {
      PATH: "C:\\Windows",
      HOME: "C:\\Users\\existing",
      MM_HOME: "C:\\agent-home",
      MM_PASSWORD: "never-forward-this-wallet-password",
      SWEEP_DUST_API_TOKEN: "never-forward-this-app-token",
      DATABASE_PASSWORD: "never-forward-this-generic-password",
    };
    const env = resolveCommandEnv("node", input);

    expect(env).toEqual({
      PATH: "C:\\Windows",
      HOME: "C:\\Users\\existing",
    });
    expect(env).not.toBe(input);
  });

  it("expands an MM_CLI_PATH npm cmd shim into a node invocation when the JS entry exists", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep dust mm-"));
    const bin = join(root, "node_modules", ".bin");
    const dist = join(root, "node_modules", "@metamask", "agentic-cli", "dist");
    mkdirSync(bin, { recursive: true });
    mkdirSync(dist, { recursive: true });
    const shim = join(bin, "mm.cmd");
    const entry = join(dist, "index.js");
    writeFileSync(shim, "@ECHO off\n");
    writeFileSync(join(root, "node_modules", "@metamask", "agentic-cli", "package.json"), '{"name":"@metamask/agentic-cli","version":"5.2.0"}', "utf8");
    writeFileSync(entry, "console.log('mm');\n");

    const invocation = resolveCommandInvocation("mm", ["auth", "status"], { MM_CLI_PATH: shim });

    expect(invocation).toBeUndefined();
  });

  it("expands an Agent Wallet package cmd shim into its Node entrypoint", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep dust agent wallet mm-"));
    const bin = join(root, "node_modules", ".bin");
    const dist = join(root, "node_modules", "@metamask", "agent-wallet", "dist");
    mkdirSync(bin, { recursive: true });
    mkdirSync(dist, { recursive: true });
    const shim = join(bin, "mm.cmd");
    const entry = join(dist, "index.js");
    writeFileSync(shim, "@ECHO off\n");
    writeFileSync(join(root, "node_modules", "@metamask", "agent-wallet", "package.json"), '{"name":"@metamask/agent-wallet","version":"8.0.0"}', "utf8");
    writeFileSync(entry, "console.log('mm');\n");

    const invocation = resolveCommandInvocation("mm", ["auth", "status"], { MM_CLI_PATH: shim });

    expect(invocation).toEqual({ command: process.execPath, args: [entry, "auth", "status"] });
  });

  it("expands a global npm cmd shim into a node invocation when the JS entry exists", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep dust global mm-"));
    const npmBin = join(root, "npm");
    const dist = join(npmBin, "node_modules", "@metamask", "agent-wallet", "dist");
    mkdirSync(npmBin, { recursive: true });
    mkdirSync(dist, { recursive: true });
    const shim = join(npmBin, "mm.cmd");
    const entry = join(dist, "index.js");
    writeFileSync(shim, "@ECHO off\n");
    writeFileSync(join(npmBin, "node_modules", "@metamask", "agent-wallet", "package.json"), '{"name":"@metamask/agent-wallet","version":"8.0.0"}', "utf8");
    writeFileSync(entry, "console.log('mm');\n");

    const invocation = resolveCommandInvocation("mm", ["auth", "status"], { MM_CLI_PATH: shim });

    expect(invocation).toEqual({ command: process.execPath, args: [entry, "auth", "status"] });
  });

  it("terminates a spawned command when it exceeds the configured timeout", async () => {
    const runner = new SpawnCommandRunner({ timeoutMs: 50 });
    const startedAt = Date.now();

    const result = await runner.run(process.execPath, ["-e", "setTimeout(() => {}, 1000)"]);

    expect(Date.now() - startedAt).toBeLessThan(750);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Command timed out after 50ms");
  });

  it("uses a shorter per-command timeout without changing the runner default", async () => {
    const runner = new SpawnCommandRunner({ timeoutMs: 2_000 });
    const startedAt = Date.now();

    const result = await runner.run(
      process.execPath,
      ["-e", "setTimeout(() => {}, 1000)"],
      { timeoutMs: 50 },
    );

    expect(Date.now() - startedAt).toBeLessThan(750);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Command timed out after 50ms");
  });

  it("terminates a read-only command after complete structured success becomes idle", async () => {
    const cli = createReviewedAgentWalletCli();
    writeFileSync(
      cli.entry,
      "process.stdout.write('ok: true\\nauthenticated: true\\n'); setInterval(() => {}, 1000);",
      "utf8",
    );
    const runner = new SpawnCommandRunner({
      timeoutMs: 2_000,
      env: cli.env,
    });
    const startedAt = Date.now();

    const result = await runner.run(
      "mm",
      ["auth", "status", "--toon"],
      { completeOnStructuredSuccessIdleMs: 20 },
    );

    expect(Date.now() - startedAt).toBeLessThan(1_500);
    expect(result).toMatchObject({
      stdout: "ok: true\nauthenticated: true\n",
      exitCode: 0,
    });
  });

  it("terminates descendants after structured read-only success becomes idle", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-structured-tree-"));
    const markerPath = join(directory, "descendant-survived.txt");
    const childSource = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "alive"), 500)`;
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(
      cli.entry,
      [
        'const { spawn } = require("node:child_process");',
        `spawn(process.execPath, ["-e", ${JSON.stringify(childSource)}], { stdio: "ignore" });`,
        "process.stdout.write('ok: true\\nauthenticated: true\\n');",
        "setInterval(() => {}, 1000);",
      ].join("\n"),
      "utf8",
    );
    const runner = new SpawnCommandRunner({
      timeoutMs: 2_000,
      env: cli.env,
    });

    const result = await runner.run(
      "mm",
      ["auth", "status", "--toon"],
      { completeOnStructuredSuccessIdleMs: 20 },
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 750));

    expect(result).toMatchObject({
      stdout: "ok: true\nauthenticated: true\n",
      exitCode: 0,
    });
    expect(existsSync(markerPath)).toBe(false);
  });

  it("does not infer success from unstructured output", async () => {
    const cli = createReviewedAgentWalletCli();
    writeFileSync(
      cli.entry,
      "process.stdout.write('authenticated: true\\n'); setInterval(() => {}, 1000);",
      "utf8",
    );
    const runner = new SpawnCommandRunner({
      timeoutMs: 80,
      env: cli.env,
    });

    const result = await runner.run(
      "mm",
      ["auth", "status", "--toon"],
      { completeOnStructuredSuccessIdleMs: 20 },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Command timed out after 80ms");
  });

  it("terminates a spawned command when the caller cancels it", async () => {
    const runner = new SpawnCommandRunner({ timeoutMs: 5_000 });
    const controller = new AbortController();
    const startedAt = Date.now();

    const pending = runner.run(
      process.execPath,
      ["-e", "setTimeout(() => {}, 5000)"],
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 50);

    let cancellation: unknown;
    try {
      await pending;
    } catch (error) {
      cancellation = error;
    }
    expect(cancellation).toBeInstanceOf(CommandCancelledError);
    expect(cancellation).toMatchObject({ spawnStarted: true });
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("does not spawn an Agent Wallet command cancelled while queued", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-cancel-"));
    const markerPath = join(directory, "queued-command-ran.txt");
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(
      cli.entry,
      [
        "if (process.argv[2] === 'wallet' && process.argv[3] === 'list') setTimeout(() => {}, 300);",
        `if (process.argv[2] === 'auth') require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "ran");`,
      ].join("\n"),
      "utf8",
    );
    const options = { timeoutMs: 2_000, env: cli.env };
    const runner = new SpawnCommandRunner(options);
    const first = runner.run("mm", ["wallet", "list", "--toon"]);
    const controller = new AbortController();
    const queued = runner.run(
      "mm",
      ["auth", "status", "--toon"],
      { signal: controller.signal },
    );

    controller.abort();

    let cancellation: unknown;
    try {
      await queued;
    } catch (error) {
      cancellation = error;
    }
    expect(cancellation).toBeInstanceOf(CommandCancelledError);
    expect(cancellation).toMatchObject({ spawnStarted: false });
    await first;
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(existsSync(markerPath)).toBe(false);
  });

  it("terminates descendants when a timed-out command spawned its own process", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-process-tree-"));
    const markerPath = join(directory, "descendant-survived.txt");
    const childSource = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(markerPath)}, "alive"), 500)`;
    const parentSource = [
      'const { spawn } = require("node:child_process")',
      `spawn(process.execPath, ["-e", ${JSON.stringify(childSource)}], { stdio: "ignore" })`,
      "setTimeout(() => {}, 5000)",
    ].join(";");
    const runner = new SpawnCommandRunner({ timeoutMs: 100 });

    const result = await runner.run(process.execPath, ["-e", parentSource]);
    await new Promise<void>((resolve) => setTimeout(resolve, 750));

    expect(result.exitCode).toBe(1);
    expect(existsSync(markerPath)).toBe(false);
  });

  it("serializes concurrent MetaMask CLI commands across runner instances", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sweep-dust-mm-queue-"));
    const lockPath = join(directory, "mm-command.lock");
    const cli = createReviewedAgentWalletCli(directory);
    writeFileSync(
      cli.entry,
      [
        'const fs = require("node:fs");',
        `const lock = ${JSON.stringify(lockPath)};`,
        "if (fs.existsSync(lock)) process.exit(9);",
        'fs.writeFileSync(lock, "locked");',
        "setTimeout(() => fs.rmSync(lock, { force: true }), 100);",
      ].join("\n"),
      "utf8",
    );
    const options = { timeoutMs: 2_000, env: cli.env };
    const first = new SpawnCommandRunner(options);
    const second = new SpawnCommandRunner(options);

    const results = await Promise.all([
      first.run("mm", ["wallet", "list", "--toon"]),
      second.run("mm", ["wallet", "list", "--toon"]),
    ]);

    expect(results.map((result) => result.exitCode)).toEqual([0, 0]);
  });

  it("bounds the global MetaMask CLI queue across runner instances", async () => {
    const cli = createReviewedAgentWalletCli();
    writeFileSync(
      cli.entry,
      "if (process.argv[2] === 'wallet') setTimeout(() => {}, 200);",
      "utf8",
    );
    const options = { timeoutMs: 2_000, env: cli.env };
    const runner = new SpawnCommandRunner(options);
    const accepted = [
      runner.run("mm", ["wallet", "list", "--toon"]),
      ...Array.from({ length: maxActiveAgentWalletCommands - 1 }, () =>
        new SpawnCommandRunner(options).run("mm", ["auth", "status", "--toon"])),
    ];

    const rejected = await new SpawnCommandRunner(options).run("mm", ["auth", "status", "--toon"]);

    expect(rejected).toEqual({
      stdout: "",
      stderr: "MetaMask Agent Wallet command queue is full. Retry after current operations finish.",
      exitCode: 1,
    });
    expect((await Promise.all(accepted)).every((result) => result.exitCode === 0)).toBe(true);
  });

  it("terminates a spawned command when output exceeds the configured cap", async () => {
    const runner = new SpawnCommandRunner({ maxOutputBytes: 128 });

    const result = await runner.run(process.execPath, ["-e", "process.stdout.write('x'.repeat(1024))"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout.length).toBeLessThanOrEqual(128);
    expect(result.stderr).toContain("Command output exceeded 128 bytes");
  });

  it.each([
    { timeoutMs: 0 },
    { timeoutMs: 660_001 },
    { maxOutputBytes: 0 },
    { maxOutputBytes: 16 * 1024 * 1024 + 1 },
    { timeoutMs: 1.5 },
  ])("rejects invalid runner bounds: %o", (options) => {
    expect(() => new SpawnCommandRunner(options)).toThrow(/positive integer/);
  });

  it.each([0, 5_001, 1.5])(
    "rejects invalid structured-success idle bound: %s",
    async (completeOnStructuredSuccessIdleMs) => {
      const runner = new SpawnCommandRunner();
      await expect(
        runner.run(process.execPath, ["-e", ""], { completeOnStructuredSuccessIdleMs }),
      ).rejects.toThrow(/positive integer/);
    },
  );

  it("returns a controlled failure when MM_CLI_PATH is not a reviewed package", async () => {
    const runner = new SpawnCommandRunner({
      env: {
        MM_CLI_PATH: "Z:\\missing\\mm.cmd",
        PATH: "",
      },
    });

    const result = await runner.run("mm", ["wallet", "address", "--toon"]);

    expect(result).toEqual({
      stdout: "",
      stderr: "MetaMask Agent Wallet command is unavailable. Install the reviewed @metamask/agent-wallet package or configure an absolute MM_CLI_PATH to that package.",
      exitCode: 1,
    });
  });

  it("does not read, require, or inject MM_PASSWORD in default or explicit Guard Mode", async () => {
    const cli = createReviewedAgentWalletCli();
    writeFileSync(
      cli.entry,
      'process.stdout.write(String(process.env.MM_PASSWORD ?? "clean"));',
      "utf8",
    );
    const proof = createSignedExecutionBundleProof(cli);
    let passwordReads = 0;
    const omittedEnv = { ...cli.env };
    Object.defineProperty(omittedEnv, "MM_PASSWORD", {
      enumerable: true,
      get: () => {
        passwordReads += 1;
        return "must-not-leak-in-guard-mode";
      },
    });
    const guardRunner = new SpawnCommandRunner({
      env: omittedEnv,
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, proof),
    });

    const omittedResult = await guardRunner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
    );
    expect(omittedResult).toEqual({ stdout: "clean", stderr: "", exitCode: 0 });
    expect(passwordReads).toBe(0);

    const explicitRunner = new SpawnCommandRunner({
      env: {
        ...cli.env,
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "guard-mode",
        MM_PASSWORD: "must-not-leak-in-guard-mode",
      },
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, proof),
    });
    const explicitResult = await explicitRunner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
    );
    expect(explicitResult).toEqual({ stdout: "clean", stderr: "", exitCode: 0 });
  });

  it("preserves CommandCancelledError and spawnStarted in BYOK mode when redacted", async () => {
    const cli = createReviewedAgentWalletCli();
    writeFileSync(cli.entry, "setTimeout(() => {}, 5000);", "utf8");
    const proof = createSignedExecutionBundleProof(cli);
    const controller = new AbortController();
    const runner = new SpawnCommandRunner({
      timeoutMs: 5_000,
      env: {
        ...cli.env,
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
        MM_PASSWORD: "byok-cancel-secret",
      },
      executionAuthorityProviderForTesting: executionAuthorityProviderForProof(cli, proof),
    });

    const pending = runner.run(
      "mm",
      ["swap", "execute", "--quote-id", "safeQuote", "--wallet-timeout", "600", "--toon"],
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 50);

    let caught: unknown;
    try {
      await pending;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CommandCancelledError);
    expect(caught).toMatchObject({ spawnStarted: true });
  });

  it("locks default <HOME>/.metamask when MM_HOME is unset", async () => {
    const cli = createReviewedAgentWalletCli();
    const homeDir = mkdtempSync(join(tmpdir(), "sweep-dust-default-home-"));
    const defaultMetaMask = join(homeDir, ".metamask");
    mkdirSync(defaultMetaMask);
    writeFileSync(join(defaultMetaMask, ".sweep-dust-mm-profile.lock"), `${process.pid}\n`, "utf8");
    const runner = new SpawnCommandRunner({
      env: {
        ...cli.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
      },
    });

    await expect(runner.run("mm", ["auth", "status", "--toon"])).rejects.toBeInstanceOf(
      CommandPreSpawnRejectedError,
    );
  });

  it.each([
    ["leading flag", ["-e", "process.exit(0)"]],
    ["leading global flag before subcommand", ["--toon", "swap", "execute", "--quote-id", "safeQuote"]],
    ["disallowed mutating command", ["wallet", "send-transaction"]],
    ["non-help transfer", ["transfer", "--to", "0x1111111111111111111111111111111111111111"]],
    ["invalid quoteId in swap execute", ["swap", "execute", "--quote-id", "--bad", "--wallet-timeout", "600", "--toon"]],
    ["invalid pollingId in watch", ["wallet", "requests", "watch", "--bad"]],
    ["login with --token", ["login", "--token", "abc:def"]],
  ])("rejects %s at runner boundary and resolveCommandInvocation", async (_label, args) => {
    const cli = createReviewedAgentWalletCli();
    const runner = new SpawnCommandRunner({ env: cli.env });

    await expect(runner.run("mm", args)).rejects.toThrow();
    expect(() => resolveCommandInvocation("mm", args, cli.env)).toThrow();
  });
});

function createReviewedAgentWalletCli(root = mkdtempSync(join(tmpdir(), "sweep-dust-reviewed-mm-"))) {
  const bin = join(root, "node_modules", ".bin");
  const packageRoot = join(root, "node_modules", "@metamask", "agent-wallet");
  const shim = join(bin, process.platform === "win32" ? "mm.cmd" : "mm");
  const entry = join(packageRoot, "dist", "index.js");
  mkdirSync(bin, { recursive: true });
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(shim, "@ECHO off\n", "utf8");
  writeFileSync(
    join(packageRoot, "package.json"),
    '{"name":"@metamask/agent-wallet","version":"8.0.0"}',
    "utf8",
  );
  writeFileSync(entry, "if (process.argv[2] === '-e') eval(process.argv[3]);\n", "utf8");
  return {
    entry,
    packageRoot,
    env: safeTestEnv({ MM_CLI_PATH: shim }),
  };
}

function createSignedExecutionBundleProof(
  cli: ReturnType<typeof createReviewedAgentWalletCli>,
): Omit<Parameters<typeof verifyAgentWalletExecutionBundle>[0], "bundleRoot"> {
  const files = ["dist/index.js", "package.json"].map((path) => {
    const bytes = readFileSync(join(cli.packageRoot, ...path.split("/")));
    return {
      path,
      byteLength: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  });
  const manifest: AgentWalletExecutionBundleManifest = {
    schemaVersion: 2,
    packageName: "@metamask/agent-wallet",
    packageVersion: "8.0.0",
    platform: process.platform,
    architecture: process.arch,
    nodeRuntime: process.version,
    keyId: "reviewer-key-2026-01",
    validFromUnixSeconds: 1_800_000_000,
    validUntilUnixSeconds: 1_831_536_000,
    sequence: 7,
    entryPoint: "dist/index.js",
    files,
  };
  const manifestBytes = canonicalAgentWalletExecutionBundleManifestBytes(manifest);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  return {
    manifestBytes,
    signatureBase64: sign(
      null,
      agentWalletExecutionBundleSignaturePayload(manifestBytes),
      privateKey,
    ).toString("base64"),
    trustPolicy: {
      publicKeyPem,
      publicKeyFingerprintSha256: agentWalletExecutionBundlePublicKeyFingerprint(publicKeyPem),
      expectedPackageName: manifest.packageName,
      expectedPackageVersion: manifest.packageVersion,
      expectedPlatform: manifest.platform,
      expectedArchitecture: manifest.architecture,
      expectedNodeRuntime: manifest.nodeRuntime,
      trustedKeyId: manifest.keyId,
      revokedKeyIds: [],
      nowUnixSeconds: 1_800_000_100,
      minimumSequence: manifest.sequence,
      expectedEntryPoint: manifest.entryPoint,
    },
  };
}

function executionAuthorityProviderForProof(
  cli: ReturnType<typeof createReviewedAgentWalletCli>,
  proof: ReturnType<typeof createSignedExecutionBundleProof>,
) {
  const proofRoot = mkdtempSync(join(tmpdir(), "sweep-dust-mm-authority-proof-"));
  const manifestPath = join(proofRoot, "manifest.json");
  const signaturePath = join(proofRoot, "manifest.sig");
  writeFileSync(manifestPath, proof.manifestBytes);
  writeFileSync(signaturePath, proof.signatureBase64, "utf8");
  return createInstalledAgentWalletExecutionAuthorityProviderForTesting({
    bundleRoot: cli.packageRoot,
    entryPoint: cli.entry,
    manifestPath,
    signaturePath,
    trustPolicy: proof.trustPolicy,
  });
}
