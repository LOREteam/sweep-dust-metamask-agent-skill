import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  agentWalletRuntimeEnv,
  existingWalletExecutionMode,
} from "../src/agentWallet/byokRuntimeEnv.js";

describe("agentWalletRuntimeEnv", () => {
  it("blocks BYOK overlap against HOME/.metamask and USERPROFILE/.metamask when MM_HOME is unset", () => {
    const homeDir = resolve("C:\\users\\alice");
    const defaultProfile = join(homeDir, ".metamask");

    expect(() => agentWalletRuntimeEnv({
      HOME: homeDir,
      SWEEP_DUST_BYOK_MM_HOME: defaultProfile,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
    }, { platform: "win32", realpath: (value) => value })).toThrow(
      "Dedicated BYOK profile must differ from the existing Agent Wallet profile",
    );

    expect(() => agentWalletRuntimeEnv({
      USERPROFILE: homeDir,
      SWEEP_DUST_BYOK_MM_HOME: join(defaultProfile, "nested"),
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
    }, { platform: "win32", realpath: (value) => value })).toThrow(
      "Dedicated BYOK profile must differ from the existing Agent Wallet profile",
    );
  });

  it("blocks BYOK overlap against os.homedir()/.metamask when MM_HOME is unset", () => {
    const defaultProfile = join(homedir(), ".metamask");

    expect(() => agentWalletRuntimeEnv({
      SWEEP_DUST_BYOK_MM_HOME: defaultProfile,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
    }, { realpath: (value) => value })).toThrow(
      "Dedicated BYOK profile must differ from the existing Agent Wallet profile",
    );
  });

  it("handles EPERM on unconfigured default home after lexical check", () => {
    const homeDir = resolve("C:\\users\\alice");
    const byokHome = resolve("C:\\isolated\\byok-profile");

    const runtimeEnv = agentWalletRuntimeEnv({
      HOME: homeDir,
      SWEEP_DUST_BYOK_MM_HOME: byokHome,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
    }, {
      platform: "win32",
      realpath: (value) => {
        if (value.toLowerCase().includes(".metamask")) {
          throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        }
        return value;
      },
    });

    expect(runtimeEnv.MM_HOME).toBe(byokHome);
  });

  it("returns env directly in skill-bundled mode when SWEEP_DUST_BYOK_MM_HOME is unset and forceByokProfile is false", () => {
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
      MM_HOME: "C:\\active-profile",
    };

    expect(agentWalletRuntimeEnv(env)).toBe(env);
  });

  it("isolates BYOK profile in skill-bundled mode when SWEEP_DUST_BYOK_MM_HOME or forceByokProfile is explicit", () => {
    const explicit = agentWalletRuntimeEnv({
      SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: existingWalletExecutionMode,
      MM_HOME: "C:\\active-profile",
      SWEEP_DUST_BYOK_MM_HOME: "C:\\isolated-byok",
    }, { platform: "win32", realpath: (value) => value });
    expect(explicit.MM_HOME).toBe(resolve("C:\\isolated-byok"));

    const forced = agentWalletRuntimeEnv({
      SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
      MM_HOME: "C:\\active-profile",
    }, { forceByokProfile: true, cwd: "C:\\work", platform: "win32", realpath: (value) => value });
    expect(forced.MM_HOME).toBe(resolve("C:\\work\\.mm-home-byok"));
  });
});
