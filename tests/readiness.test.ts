import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  agentWalletExecutionBoundary,
  agentWalletExecutionReadiness,
  existingWalletLocalRiskAcknowledgment,
  isByokMnemonicEncryptedOnDisk,
  sweepDustByokExecutionReadiness,
} from "../src/agentWallet/readiness.js";

describe("agentWallet readiness and BYOK disk check", () => {
  it("treats auto and omitted modes as guard-mode boundary", () => {
    expect(agentWalletExecutionBoundary({})).toBe("guard-mode");
    expect(agentWalletExecutionBoundary({ SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "auto" })).toBe("guard-mode");
    expect(agentWalletExecutionBoundary({ SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded" }))
      .toBe("existing-wallet-local-bounded");
  });

  it("requires strict boolean true on data.encrypted in mnemonic.json", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-readiness-disk-"));
    const byokHome = join(root, "byok");
    const serverHome = join(root, "server");
    mkdirSync(join(byokHome, ".metamask"), { recursive: true });
    mkdirSync(join(serverHome, ".metamask"), { recursive: true });
    writeFileSync(join(serverHome, ".metamask", "mnemonic.json"), JSON.stringify({ data: { encrypted: false } }), "utf8");
    writeFileSync(join(byokHome, ".metamask", "mnemonic.json"), JSON.stringify({ data: { encrypted: true } }), "utf8");

    expect(isByokMnemonicEncryptedOnDisk({
      MM_HOME: serverHome,
      SWEEP_DUST_BYOK_MM_HOME: byokHome,
    })).toBe(true);

    writeFileSync(join(byokHome, ".metamask", "mnemonic.json"), JSON.stringify({ data: { encrypted: "false" } }), "utf8");
    expect(isByokMnemonicEncryptedOnDisk({
      MM_HOME: serverHome,
      SWEEP_DUST_BYOK_MM_HOME: byokHome,
    })).toBe(false);

    writeFileSync(join(byokHome, ".metamask", "mnemonic.json"), JSON.stringify({ data: { encrypted: "true" } }), "utf8");
    expect(isByokMnemonicEncryptedOnDisk({
      MM_HOME: serverHome,
      SWEEP_DUST_BYOK_MM_HOME: byokHome,
    })).toBe(false);
  });

  it("uses the active profile in skill-bundled mode without SWEEP_DUST_BYOK_MM_HOME or when useActiveProfile is true", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-readiness-active-"));
    const activeHome = join(root, "active");
    mkdirSync(join(activeHome, ".metamask"), { recursive: true });
    writeFileSync(join(activeHome, ".metamask", "mnemonic.json"), JSON.stringify({ data: { encrypted: true } }), "utf8");

    expect(isByokMnemonicEncryptedOnDisk({
      SWEEP_DUST_RUNTIME_KIND: "skill-bundled",
      MM_HOME: activeHome,
    })).toBe(true);

    expect(isByokMnemonicEncryptedOnDisk({
      HOME: activeHome,
    }, { useActiveProfile: true })).toBe(true);
  });

  it("preserves undefined mnemonicEncrypted through sweepDustByokExecutionReadiness for disk fallback", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-readiness-fallback-"));
    const byokHome = join(root, "byok");
    mkdirSync(join(byokHome, ".metamask"), { recursive: true });
    writeFileSync(join(byokHome, ".metamask", "mnemonic.json"), JSON.stringify({ data: { encrypted: true } }), "utf8");

    const env = {
      SWEEP_DUST_BYOK_MM_HOME: byokHome,
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: existingWalletLocalRiskAcknowledgment,
      MM_PASSWORD: "local-byok-password",
    };

    const withFallback = sweepDustByokExecutionReadiness({
      authenticated: true,
      walletMode: "byok",
      tradingMode: "",
      mnemonicEncrypted: undefined,
      activeAddress: "0x1111111111111111111111111111111111111111",
      env,
    });
    expect(withFallback.executionReady).toBe(true);

    const explicitFalse = agentWalletExecutionReadiness(true, "byok", "", env, "false");
    expect(explicitFalse.executionReady).toBe(false);
    expect(explicitFalse.blockers).toContain("Sweep Dust execution requires an encrypted BYOK mnemonic");
  });

  it("blocks beast trading mode under explicit existing-wallet-local-bounded boundary while allowing empty/guard/unknown", () => {
    const env = {
      SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: existingWalletLocalRiskAcknowledgment,
      MM_PASSWORD: "local-byok-password",
    };

    const beast = agentWalletExecutionReadiness(true, "byok", "beast", env, "true");
    expect(beast.executionReady).toBe(false);
    expect(beast.blockers).toContain("Trading mode beast is not allowed");

    expect(agentWalletExecutionReadiness(true, "byok", "", env, "true").executionReady).toBe(true);
    expect(agentWalletExecutionReadiness(true, "byok", "guard", env, "true").executionReady).toBe(true);
    expect(agentWalletExecutionReadiness(true, "byok", "unknown", env, "true").executionReady).toBe(true);
  });

  it("supports @metamask/agent-wallet 8.0.0 serialized encrypted vault in mnemonic.json and rejects plaintext/incomplete payloads", () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-readiness-v8-"));
    const byokHome = join(root, "byok");
    mkdirSync(join(byokHome, ".metamask"), { recursive: true });
    const mnemonicPath = join(byokHome, ".metamask", "mnemonic.json");
    const validVault = JSON.stringify({
      data: "ciphertext",
      iv: "iv-base64",
      salt: "salt-base64",
      keyMetadata: { algorithm: "PBKDF2", params: { iterations: 600000 } },
    });

    writeFileSync(mnemonicPath, JSON.stringify({ schemaVersion: 1, data: { encrypted: validVault } }), "utf8");
    expect(isByokMnemonicEncryptedOnDisk({ MM_HOME: byokHome }, { useActiveProfile: true })).toBe(true);

    writeFileSync(mnemonicPath, JSON.stringify({ schemaVersion: 1, data: { plaintext: "word1 word2" } }), "utf8");
    expect(isByokMnemonicEncryptedOnDisk({ MM_HOME: byokHome }, { useActiveProfile: true })).toBe(false);

    writeFileSync(mnemonicPath, JSON.stringify({ data: { mnemonic: "word1 word2" } }), "utf8");
    expect(isByokMnemonicEncryptedOnDisk({ MM_HOME: byokHome }, { useActiveProfile: true })).toBe(false);

    writeFileSync(mnemonicPath, JSON.stringify({ data: { encrypted: validVault, plaintext: "word1 word2" } }), "utf8");
    expect(isByokMnemonicEncryptedOnDisk({ MM_HOME: byokHome }, { useActiveProfile: true })).toBe(false);

    writeFileSync(mnemonicPath, JSON.stringify({ data: { encrypted: validVault, mnemonic: "word1 word2" } }), "utf8");
    expect(isByokMnemonicEncryptedOnDisk({ MM_HOME: byokHome }, { useActiveProfile: true })).toBe(false);

    for (const incomplete of [
      { data: "ciphertext", iv: "iv-base64" },
      { data: "ciphertext", salt: "salt-base64" },
      { iv: "iv-base64", salt: "salt-base64" },
    ]) {
      writeFileSync(
        mnemonicPath,
        JSON.stringify({ schemaVersion: 1, data: { encrypted: JSON.stringify(incomplete) } }),
        "utf8",
      );
      expect(isByokMnemonicEncryptedOnDisk({ MM_HOME: byokHome }, { useActiveProfile: true })).toBe(false);
    }
  });
});
