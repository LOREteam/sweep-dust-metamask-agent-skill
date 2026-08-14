import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { agentWalletInitGuardInvocation } from "../src/agentWalletInitGuard.js";
import { agentWalletInitByokLocalInvocation } from "../src/agentWalletInitByokLocal.js";
import { agentWalletLoginByokLocalInvocation } from "../src/agentWalletLoginByokLocal.js";
import { agentWalletLoginInvocation } from "../src/agentWalletLogin.js";
import { agentWalletRuntimeEnv } from "../src/agentWallet/byokRuntimeEnv.js";
import {
  agentWalletInteractiveProcess,
  needsWindowsCommandShell,
} from "../src/agentWalletInteractive.js";

vi.mock("../src/loadDotenv.js", () => ({}));

describe("Agent Wallet login launcher", () => {
  it("uses a shell only for a Windows command shim", () => {
    expect(needsWindowsCommandShell("C:\\tools\\mm.cmd", "win32")).toBe(true);
    expect(needsWindowsCommandShell("C:\\tools\\mm.exe", "win32")).toBe(false);
    expect(needsWindowsCommandShell("/usr/local/bin/mm", "linux")).toBe(false);
  });

  it("ignores ComSpec and launches a Windows command shim only through trusted System32 cmd.exe", () => {
    const systemRoot = mkdtempSync(join(tmpdir(), "sweep-trusted-cmd-"));
    const system32 = join(systemRoot, "System32");
    const trustedCmd = join(system32, "cmd.exe");
    mkdirSync(system32);
    writeFileSync(trustedCmd, "reviewed helper", "utf8");

    expect(agentWalletInteractiveProcess(
      { command: "C:\\tools\\mm.cmd", args: ["init", "--mode", "guard"] },
      { SystemRoot: systemRoot, ComSpec: "C:\\attacker\\cmd.exe" },
      "win32",
    )).toEqual({
      command: trustedCmd,
      args: ["/d", "/s", "/c", "\"\"C:\\tools\\mm.cmd\" \"init\" \"--mode\" \"guard\"\""],
    });
  });

  it("fails closed when the trusted Windows command processor is unavailable", () => {
    expect(() => agentWalletInteractiveProcess(
      { command: "C:\\tools\\mm.cmd", args: ["login"] },
      { ComSpec: "C:\\attacker\\cmd.exe" },
      "win32",
    )).toThrow("Trusted Windows command processor is unavailable");
  });

  it("uses the runtime Agent Wallet profile without passing Sweep Dust values to the CLI", () => {
    const cli = createReviewedAgentWalletCli();
    const result = agentWalletLoginInvocation({
      MM_CLI_PATH: cli.shim,
      MM_HOME: "C:\\runtime-profile",
      SWEEP_DUST_LIVE_EXECUTE_CONSENT: "must-not-reach-cli",
      SWEEP_DUST_TEST_WALLET_PRIVATE_KEY: "must-not-reach-cli",
    });

    expect(result.invocation).toEqual({
      command: process.execPath,
      args: [cli.entry, "login"],
    });
    expect(result.env).toMatchObject({
      MM_HOME: "C:\\runtime-profile",
      HOME: "C:\\runtime-profile",
      USERPROFILE: "C:\\runtime-profile",
    });
    expect(result.env).not.toHaveProperty("SWEEP_DUST_LIVE_EXECUTE_CONSENT");
    expect(result.env).not.toHaveProperty("SWEEP_DUST_TEST_WALLET_PRIVATE_KEY");
  });

  it("uses the same runtime profile for explicit Guard Mode setup", () => {
    const cli = createReviewedAgentWalletCli();
    const result = agentWalletInitGuardInvocation({
      MM_CLI_PATH: cli.shim,
      MM_HOME: "C:\\runtime-profile",
      SWEEP_DUST_LIVE_EXECUTE_CONSENT: "must-not-reach-cli",
    });

    expect(result.invocation).toEqual({
      command: process.execPath,
      args: [cli.entry, "init", "--wallet", "server-wallet", "--mode", "guard"],
    });
    expect(result.env).toMatchObject({
      HOME: "C:\\runtime-profile",
      USERPROFILE: "C:\\runtime-profile",
    });
    expect(result.env).not.toHaveProperty("SWEEP_DUST_LIVE_EXECUTE_CONSENT");
  });

  it("uses an isolated BYOK profile and never forwards mnemonic or password to initialization", () => {
    const cli = createReviewedAgentWalletCli();
    const result = agentWalletInitByokLocalInvocation({
      MM_CLI_PATH: cli.shim,
      SWEEP_DUST_BYOK_MM_HOME: "C:\\isolated-byok-profile",
      MM_MNEMONIC: "must-not-reach-cli",
      MM_PASSWORD: "must-not-reach-cli",
    });

    expect(result.invocation).toEqual({
      command: process.execPath,
      args: [cli.entry, "init", "--wallet", "byok"],
    });
    expect(result.env.HOME).toBe("C:\\isolated-byok-profile");
    expect(result.env.USERPROFILE).toBe("C:\\isolated-byok-profile");
    expect(result.env.MM_MNEMONIC).toBeUndefined();
    expect(result.env.MM_PASSWORD).toBeUndefined();
  });

  it("authenticates the isolated BYOK profile without mutating or exposing the existing profile", () => {
    const cli = createReviewedAgentWalletCli();
    const env = {
      MM_CLI_PATH: cli.shim,
      MM_HOME: "C:\\server-wallet-profile",
      SWEEP_DUST_BYOK_MM_HOME: "C:\\isolated-byok-profile",
      MM_MNEMONIC: "must-not-reach-cli",
      MM_PASSWORD: "must-not-reach-cli",
    };

    const result = agentWalletLoginByokLocalInvocation(env);

    expect(result.invocation).toEqual({
      command: process.execPath,
      args: [cli.entry, "login"],
    });
    expect(result.env).toMatchObject({
      MM_HOME: "C:\\isolated-byok-profile",
      HOME: "C:\\isolated-byok-profile",
      USERPROFILE: "C:\\isolated-byok-profile",
    });
    expect(result.env.MM_MNEMONIC).toBeUndefined();
    expect(result.env.MM_PASSWORD).toBeUndefined();
    expect(env.MM_HOME).toBe("C:\\server-wallet-profile");
  });

  it("selects the isolated BYOK home without mutating the supplied environment", () => {
    const env = {
      MM_HOME: "C:\\server-wallet-profile",
      SWEEP_DUST_BYOK_MM_HOME: "C:\\isolated-byok-profile",
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    };

    const runtimeEnv = agentWalletRuntimeEnv(env);

    expect(runtimeEnv.MM_HOME).toBe("C:\\isolated-byok-profile");
    expect(env.MM_HOME).toBe("C:\\server-wallet-profile");
  });

  it("blocks BYOK initialization when it would reuse the existing Agent Wallet profile", () => {
    const cli = createReviewedAgentWalletCli();

    expect(() => agentWalletInitByokLocalInvocation({
      MM_CLI_PATH: cli.shim,
      MM_HOME: "C:\\Agent-Profile",
      SWEEP_DUST_BYOK_MM_HOME: "c:\\agent-profile",
    })).toThrow("Dedicated BYOK profile must differ from the existing Agent Wallet profile");
  });

  it.each([
    ["BYOK nested inside the existing profile", "C:\\agent-profile", "C:\\agent-profile\\byok"],
    ["existing profile nested inside BYOK", "C:\\agent-profile\\server", "C:\\agent-profile"],
  ])("blocks %s", (_case, existingHome, byokHome) => {
    expect(() => agentWalletRuntimeEnv({
      MM_HOME: existingHome,
      SWEEP_DUST_BYOK_MM_HOME: byokHome,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    }, { platform: "win32" })).toThrow(
      "Dedicated BYOK profile must differ from the existing Agent Wallet profile",
    );
  });

  it("blocks existing symlink-equivalent profile paths without inspecting wallet contents", () => {
    const existingHome = "C:\\profiles\\server-alias";
    const byokHome = "C:\\profiles\\byok-alias";

    expect(() => agentWalletRuntimeEnv({
      MM_HOME: existingHome,
      SWEEP_DUST_BYOK_MM_HOME: byokHome,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    }, {
      platform: "win32",
      realpath: (path) => path.toLowerCase() === existingHome.toLowerCase()
        ? "C:\\profiles\\canonical"
        : "C:\\profiles\\canonical\\byok",
    })).toThrow("Dedicated BYOK profile must differ from the existing Agent Wallet profile");
  });

  it("blocks a missing BYOK path whose existing alias ancestor resolves inside the existing profile", () => {
    const existingHome = "C:\\profiles\\server";
    const aliasAncestor = "C:\\profiles\\byok-alias";
    const byokHome = `${aliasAncestor}\\new-profile`;

    expect(() => agentWalletRuntimeEnv({
      MM_HOME: existingHome,
      SWEEP_DUST_BYOK_MM_HOME: byokHome,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    }, {
      platform: "win32",
      realpath: (path) => {
        if (path.toLowerCase() === byokHome.toLowerCase()) {
          throw missingPathError();
        }
        return path.toLowerCase() === aliasAncestor.toLowerCase() ? existingHome : path;
      },
    })).toThrow("Dedicated BYOK profile must differ from the existing Agent Wallet profile");
  });

  it("pins a missing BYOK path to its separate canonical ancestor", () => {
    const aliasAncestor = "C:\\profiles\\byok-alias";
    const canonicalAncestor = "C:\\profiles\\isolated";
    const byokHome = `${aliasAncestor}\\new-profile`;

    const runtimeEnv = agentWalletRuntimeEnv({
      MM_HOME: "C:\\profiles\\server",
      SWEEP_DUST_BYOK_MM_HOME: byokHome,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    }, {
      platform: "win32",
      realpath: (path) => {
        if (path.toLowerCase() === byokHome.toLowerCase()) {
          throw missingPathError();
        }
        return path.toLowerCase() === aliasAncestor.toLowerCase() ? canonicalAncestor : path;
      },
    });

    expect(runtimeEnv.MM_HOME).toBe(`${canonicalAncestor}\\new-profile`);
  });

  it("fails closed when BYOK profile isolation cannot be canonicalized", () => {
    const accessDenied = Object.assign(new Error("access denied"), { code: "EACCES" });

    expect(() => agentWalletRuntimeEnv({
      MM_HOME: "C:\\profiles\\server",
      SWEEP_DUST_BYOK_MM_HOME: "C:\\profiles\\isolated",
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
    }, {
      platform: "win32",
      realpath: () => {
        throw accessDenied;
      },
    })).toThrow("Dedicated BYOK profile isolation could not be verified");
  });
});

function missingPathError(): NodeJS.ErrnoException {
  return Object.assign(new Error("missing"), { code: "ENOENT" });
}

function createReviewedAgentWalletCli() {
  const root = mkdtempSync(join(tmpdir(), "sweep-dust-login-mm-"));
  const bin = join(root, "node_modules", ".bin");
  const packageRoot = join(root, "node_modules", "@metamask", "agent-wallet");
  const shim = join(bin, process.platform === "win32" ? "mm.cmd" : "mm");
  const entry = join(packageRoot, "dist", "index.js");
  mkdirSync(bin, { recursive: true });
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(shim, "@ECHO off\n", "utf8");
  writeFileSync(
    join(packageRoot, "package.json"),
    '{"name":"@metamask/agent-wallet","version":"5.2.0"}',
    "utf8",
  );
  writeFileSync(entry, "module.exports = {};\n", "utf8");
  return { shim, entry };
}
