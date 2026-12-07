import { describe, expect, it } from "vitest";

import type { CommandRunner } from "../src/agentWallet/commandRunner.js";
import {
  agentWalletExecutionAuthorityBlocker,
  agentWalletExecutionAuthorityReasonCode,
  agentWalletExecutionAuthorityRecoveryAction,
} from "../src/agentWallet/executionAuthority.js";
import { runDoctorReport } from "../src/cli/doctor.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("runDoctorReport Agent Wallet health", () => {
  it("keeps an otherwise healthy help-only CLI blocked by execution authority", async () => {
    const runner = fakeRunner({
      stdout: "authenticated: true\ninitialized: true\ncompatible: true\nprivateDiagnostic: raw-health-secret-731\n",
      stderr: "",
      exitCode: 0,
    });

    const report = await runDoctorReport({ env: cliEnv(), commandRunner: runner });

    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "auth", "status", "--toon"],
      ["mm", "init", "show", "--toon"],
      ["mm", "wallet", "address", "--chain-namespace", "evm", "--toon"],
      ["mm", "--version"],
      ["mm", "swap", "execute", "--help"],
      ["mm", "wallet", "requests", "watch", "--help"],
      ["mm", "swap", "status", "--help"],
      ["mm", "swap", "quote", "--help"],
      ["mm", "transfer", "--help"],
    ]);
    expect(report.checks).toContainEqual({
      id: "agent-wallet-cli-health",
      status: "block",
      message: agentWalletExecutionAuthorityBlocker,
      details: {
        category: "execution_authority_unverified",
        authenticated: true,
        initialized: true,
        activeWallet: true,
        cliVersionCompatible: true,
        helpCapabilityContractCompatible: true,
        executionAuthorized: false,
        reasonCode: agentWalletExecutionAuthorityReasonCode,
        recoveryAction: agentWalletExecutionAuthorityRecoveryAction,
      },
    });
    expect(report.ok).toBe(false);
    expect(report.live).toMatchObject({
      ready: false,
      status: "block",
      nextAction: "install-verified-agent-wallet-bundle",
    });
    expect(JSON.stringify(report)).not.toContain("privateDiagnostic");
    expect(JSON.stringify(report)).not.toContain("raw-health-secret-731");
  });

  it("accepts the reviewed TOON data wrapper without exposing nested diagnostics", async () => {
    const runner = fakeRunner({
      stdout: [
        "ok: true",
        "data:",
        "  authenticated: true",
        "  initialized: true",
        "  compatible: true",
        "  env:",
        "    found: true",
        "    privateDiagnostic: raw-health-secret-legacy",
      ].join("\n"),
      stderr: "",
      exitCode: 0,
    });

    const report = await runDoctorReport({ env: cliEnv(), commandRunner: runner });

    expect(report.checks).toContainEqual({
      id: "agent-wallet-cli-health",
      status: "block",
      message: agentWalletExecutionAuthorityBlocker,
      details: {
        category: "execution_authority_unverified",
        authenticated: true,
        initialized: true,
        activeWallet: true,
        cliVersionCompatible: true,
        helpCapabilityContractCompatible: true,
        executionAuthorized: false,
        reasonCode: agentWalletExecutionAuthorityReasonCode,
        recoveryAction: agentWalletExecutionAuthorityRecoveryAction,
      },
    });
    expect(JSON.stringify(report)).not.toMatch(/privateDiagnostic|raw-health-secret-legacy/u);
  });

  it("accepts reviewed 8.0.0 when the CLI emits an update warning to stderr", async () => {
    const report = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner(
        {
          stdout: "authenticated: true\ninitialized: true\ncompatible: true\n",
          stderr: "",
          exitCode: 0,
        },
        {
          stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n",
          stderr: [
            "Warning: @metamask/agent-wallet update available from 8.0.0 to 8.0.1.",
            "Run npm install -g @metamask/agent-wallet to update.",
          ].join("\n"),
          exitCode: 0,
        },
      ),
    });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "block",
      details: expect.objectContaining({
        cliVersionCompatible: true,
        executionAuthorized: false,
      }),
    }));
    expect(JSON.stringify(report)).not.toContain("8.0.1");
  });

  it("accepts only the known Windows post-success shutdown assertion", async () => {
    const report = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner({
        stdout: "ok: true\nauthenticated: true\ninitialized: true\ncompatible: true\nprivateDiagnostic: raw-health-secret-924\n",
        stderr: "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 94\n",
        exitCode: 3221226505,
      }),
    });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "block",
      details: expect.objectContaining({ executionAuthorized: false }),
    }));
    expect(JSON.stringify(report)).not.toContain("raw-health-secret-924");
  });

  it("does not accept altered or additional Windows assertion diagnostics", async () => {
    const report = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner({
        stdout: "ok: true\nauthenticated: true\ninitialized: true\ncompatible: true\n",
        stderr: "request failed\nAssertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 94\n",
        exitCode: 3221226505,
      }),
    });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "block",
    }));
  });

  it("keeps unauthenticated or uninitialized CLI state out of live readiness", async () => {
    const report = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner({
        stdout: "authenticated: false\ninitialized: false\ncompatible: null\n",
        stderr: "",
        exitCode: 0,
      }),
    });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "warn",
      details: expect.objectContaining({
        authenticated: false,
        initialized: false,
        recoveryAction: "login_agent_wallet",
      }),
    }));
    expect(report.live).toMatchObject({
      ready: false,
      status: "warn",
      nextAction: "refresh-agent-wallet-session",
    });
  });

  it("reports initialization recovery without probing a wallet address", async () => {
    const runner = fakeRunner(
      { stdout: "authenticated: true\n", stderr: "", exitCode: 0 },
      undefined,
      { init: { stdout: "walletMode: unknown\ntradingMode: unknown\n", stderr: "", exitCode: 0 } },
    );

    const report = await runDoctorReport({ env: cliEnv(), commandRunner: runner });

    expect(runner.calls).toEqual([
      ["mm", "--version"],
      ["mm", "auth", "status", "--toon"],
      ["mm", "init", "show", "--toon"],
    ]);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "warn",
      details: expect.objectContaining({
        authenticated: true,
        initialized: false,
        activeWallet: false,
        recoveryAction: "initialize_agent_wallet_guard_mode",
      }),
    }));
  });

  it("reports active-wallet recovery without exposing wallet diagnostics", async () => {
    const report = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner(
        { stdout: "authenticated: true\n", stderr: "", exitCode: 0 },
        undefined,
        { wallet: { stdout: "private-wallet-output", stderr: "WALLET_NOT_FOUND", exitCode: 1 } },
      ),
    });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "warn",
      details: expect.objectContaining({
        authenticated: true,
        initialized: true,
        activeWallet: false,
        recoveryAction: "select_agent_wallet",
      }),
    }));
    expect(JSON.stringify(report)).not.toMatch(/private-wallet-output|WALLET_NOT_FOUND/u);
  });

  it("blocks an unreviewed CLI version before doctor and exposes only bounded recovery", async () => {
    const runner = fakeRunner(
      {
        stdout: "authenticated: true\ninitialized: true\ncompatible: true\n",
        stderr: "",
        exitCode: 0,
      },
      {
        stdout: "@metamask/agent-wallet/7.0.0 win32-x64 node-v24.5.0\n",
        stderr: "private-version-diagnostic",
        exitCode: 0,
      },
    );

    const report = await runDoctorReport({ env: cliEnv(), commandRunner: runner });

    expect(runner.calls).toEqual([["mm", "--version"]]);
    expect(report.checks).toContainEqual({
      id: "agent-wallet-cli-health",
      status: "block",
      message: "MetaMask Agent Wallet CLI version is outside the reviewed execution contract",
      details: {
        category: "cli_version_incompatible",
        cliVersionCompatible: false,
        recoveryAction: "install_reviewed_agent_wallet_cli",
      },
    });
    expect(report.live).toMatchObject({
      ready: false,
      status: "block",
      nextAction: "install-reviewed-agent-wallet-cli",
    });
    expect(JSON.stringify(report)).not.toContain("private-version-diagnostic");
  });

  it("blocks an incompatible v6 execution capability contract before Preview", async () => {
    const runner = fakeRunner(
      { stdout: "authenticated: true\n", stderr: "", exitCode: 0 },
      undefined,
      {
        capability: {
          stdout: JSON.stringify({
            ok: true,
            data: {
              command: { id: "swap execute", usage: "mm swap execute", flags: [] },
              privateDiagnostic: "capability-secret",
            },
          }),
          stderr: "",
          exitCode: 0,
        },
      },
    );

    const report = await runDoctorReport({ env: cliEnv(), commandRunner: runner });

    expect(report.checks).toContainEqual({
      id: "agent-wallet-cli-health",
      status: "block",
      message: "MetaMask Agent Wallet CLI health check failed",
      details: {
        category: "execution_capability_incompatible",
        recoveryAction: "install_reviewed_agent_wallet_cli",
      },
    });
    expect(report.live.nextAction).toBe("install-reviewed-agent-wallet-cli");
    expect(JSON.stringify(report)).not.toContain("capability-secret");
  });

  it("classifies timeout without exposing raw CLI diagnostics", async () => {
    const report = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner({
        stdout: "private wallet diagnostic",
        stderr: "Command timed out after 15000ms with auth token secret-token",
        exitCode: 1,
      }),
    });

    expect(report.checks).toContainEqual({
      id: "agent-wallet-cli-health",
      status: "block",
      message: "MetaMask Agent Wallet CLI health check failed",
      details: {
        category: "timeout",
        recoveryAction: "refresh_agent_wallet_session",
      },
    });
    expect(report.ok).toBe(false);
    expect(report.live.nextAction).toBe("refresh-agent-wallet-session");
    expect(JSON.stringify(report)).not.toMatch(/private wallet diagnostic|secret-token/iu);
  });

  it.each([
    ["AUTH_ERROR: not authenticated token-secret", "authentication_required", "login_agent_wallet"],
    ["AUTH_ERROR: fetch failed token-secret", "backend_unreachable", "refresh_agent_wallet_session"],
  ] as const)("classifies bounded recovery for %s", async (stderr, category, recoveryAction) => {
    const report = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner({ stdout: "wallet-secret", stderr, exitCode: 1 }),
    });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "block",
      details: { category, recoveryAction },
    }));
    expect(JSON.stringify(report)).not.toMatch(/wallet-secret|token-secret/iu);
  });

  it("fails closed on ambiguous structured readiness fields", async () => {
    const report = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner({
        stdout: "authenticated: true\nauthenticated: false\ninitialized: true\n",
        stderr: "",
        exitCode: 0,
      }),
    });

    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "block",
      details: { category: "invalid_output", recoveryAction: "refresh_agent_wallet_session" },
    }));
  });

  it("does not require a destination-chain guard for per-chain-native live execute readiness", async () => {
    const report = await runDoctorReport({
      env: {
        ...cliEnv(),
        SWEEP_DUST_STORAGE_KIND: "sqlite",
        SWEEP_DUST_SWEEP_MODE: "per-chain-native",
        SWEEP_DUST_LIVE_EXECUTE_CONSENT: "EXECUTE_REAL_SWAPS",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0xee6168555e90c11d3db3033cfe31b8ed76b88354",
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_PREVIEW_HASH: "a".repeat(64),
        SWEEP_DUST_LIVE_EXECUTE_EXPECTED_TOKEN_REGISTRY_HASH: "b".repeat(64),
        SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "live-execute-custom-route",
        SWEEP_DUST_LIVE_EXECUTE_SOURCE_CHAINS: "8453,59144",
        SWEEP_DUST_LIVE_EXECUTE_MAX_DUST_USD: "25",
        SWEEP_DUST_LIVE_EXECUTE_MAX_FEE_PER_OPERATION_USD: "1",
      },
      commandRunner: fakeRunner({
        stdout: "authenticated: true\ninitialized: true\ncompatible: true\n",
        stderr: "",
        exitCode: 0,
      }),
    });

    const readiness = report.checks.find((check) => check.id === "live-execute-readiness");
    expect(readiness?.details).toMatchObject({
      requiredGuards: expect.not.arrayContaining(["SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN"]),
    });
    expect(report.live.missing).not.toContain("SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN");
    expect(report.live.invalid).not.toContain("SWEEP_DUST_LIVE_EXECUTE_DESTINATION_CHAIN");
  });

  it("does not invoke the CLI for the typed native adapter", async () => {
    const runner = fakeRunner({ stdout: "", stderr: "", exitCode: 1 });

    const report = await runDoctorReport({
      env: { ...cliEnv(), SWEEP_DUST_AGENT_WALLET_ADAPTER: "native" },
      commandRunner: runner,
    });

    expect(runner.calls).toEqual([]);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "pass",
      details: { mode: "native", required: false },
    }));
  });

  it("blocks server-wallet beast trading mode and mismatched BYOK wallet mode via agentWalletExecutionReadiness", async () => {
    const beastReport = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner(
        { stdout: "authenticated: true\n", stderr: "", exitCode: 0 },
        undefined,
        { init: { stdout: "walletMode: server-wallet\ntradingMode: beast\n", stderr: "", exitCode: 0 } },
      ),
    });
    expect(beastReport.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "block",
      details: expect.objectContaining({
        category: "execution_mode_incompatible",
        compatible: false,
      }),
    }));
    expect(beastReport.ok).toBe(false);

    const byokUnderGuardReport = await runDoctorReport({
      env: cliEnv(),
      commandRunner: fakeRunner(
        { stdout: "authenticated: true\n", stderr: "", exitCode: 0 },
        undefined,
        { init: { stdout: "walletMode: byok\ntradingMode:\nmnemonicEncrypted: true\n", stderr: "", exitCode: 0 } },
      ),
    });
    expect(byokUnderGuardReport.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "block",
      details: expect.objectContaining({
        category: "execution_mode_incompatible",
        compatible: false,
      }),
    }));

    const byokBeastReport = await runDoctorReport({
      env: {
        ...cliEnv(),
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      },
      commandRunner: fakeRunner(
        { stdout: "authenticated: true\n", stderr: "", exitCode: 0 },
        undefined,
        { init: { stdout: "walletMode: byok\ntradingMode: beast\nmnemonicEncrypted: true\n", stderr: "", exitCode: 0 } },
      ),
    });
    expect(byokBeastReport.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "block",
      details: expect.objectContaining({
        category: "execution_mode_incompatible",
        compatible: false,
        executionBoundary: "existing-wallet-local-bounded",
      }),
    }));
  });

  it("blocks runDoctorReport when BYOK profile overlaps MM_HOME before spawning mm", async () => {
    const report = await runDoctorReport({
      env: {
        ...cliEnv(),
        MM_HOME: "C:\\shared-mm-home",
        SWEEP_DUST_BYOK_MM_HOME: "C:\\shared-mm-home",
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      },
    });

    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "agent-wallet-cli-health",
      status: "block",
      message: "Dedicated BYOK Agent Wallet profile is not isolated",
    }));
  });
});

function cliEnv(): NodeJS.ProcessEnv {
  return safeTestEnv({
    SWEEP_DUST_AGENT_WALLET_ADAPTER: "cli",
  });
}

function fakeRunner(
  result: Awaited<ReturnType<CommandRunner["run"]>>,
  versionResult: Awaited<ReturnType<CommandRunner["run"]>> | undefined = {
    stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n",
    stderr: "",
    exitCode: 0,
  },
  commandResults: {
    init?: Awaited<ReturnType<CommandRunner["run"]>>;
    wallet?: Awaited<ReturnType<CommandRunner["run"]>>;
    capability?: Awaited<ReturnType<CommandRunner["run"]>>;
  } = {},
): CommandRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const reviewedVersion = versionResult ?? {
    stdout: "@metamask/agent-wallet/8.0.0 win32-x64 node-v24.5.0\n",
    stderr: "",
    exitCode: 0,
  };
  return {
    calls,
    run: async (command, args) => {
      calls.push([command, ...args]);
      if (args.length === 1 && args[0] === "--version") {
        return reviewedVersion;
      }
      if (args.includes("--help")) {
        return commandResults.capability ?? doctorCapabilityResult(args);
      }
      if (args[0] === "init") {
        return commandResults.init ?? {
          stdout: "walletMode: server-wallet\ntradingMode: guard\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (args[0] === "wallet") {
        return commandResults.wallet ?? {
          stdout: "address: 0x1111111111111111111111111111111111111111\n",
          stderr: "",
          exitCode: 0,
        };
      }
      return result;
    },
  };
}

function doctorCapabilityResult(args: string[]): Awaited<ReturnType<CommandRunner["run"]>> {
  const command = args.filter((arg) => arg !== "--help").join(" ");
  const capabilities: Record<string, { usage: string; flags: string[] }> = {
    "swap execute": {
      usage: "mm swap execute --quote-id <id> [--wallet-timeout <seconds>]",
      flags: ["--quote-id", "--wallet-timeout"],
    },
    "wallet requests watch": {
      usage: "mm wallet requests watch <polling-id> [--wallet-timeout <seconds>]",
      flags: ["--wallet-timeout"],
    },
    "swap status": {
      usage: "mm swap status --quote-id <id>",
      flags: ["--quote-id"],
    },
    "swap quote": {
      usage: "mm swap quote --from <token> --to <token> --amount <amount> --from-chain-id <chain-id> "
        + "[--to-chain-id <chain-id>] [--slippage <percent>] [--strategy <strategy>] [--all-quotes]",
      flags: [
        "--from",
        "--to",
        "--amount",
        "--from-chain-id",
        "--to-chain-id",
        "--slippage",
        "--strategy",
        "--all-quotes",
      ],
    },
    transfer: {
      usage: "mm transfer --to <address> --amount <value> --chain-id <id> --token <asset> "
        + "[--wallet-timeout <seconds>]",
      flags: ["--to", "--amount", "--chain-id", "--token", "--wallet-timeout"],
    },
  };
  const capability = capabilities[command];
  if (!capability) {
    return { stdout: "", stderr: "unexpected capability command", exitCode: 1 };
  }
  return {
    stdout: JSON.stringify({
      ok: true,
      data: {
        command: {
          id: command,
          usage: capability.usage,
          flags: capability.flags.map((long) => ({ long })),
        },
        globalFlags: [{ long: "--toon" }],
      },
    }),
    stderr: "",
    exitCode: 0,
  };
}
