import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildRedactedEnvDiagnostics,
  windowsEnvDiagnosticChildEnv,
} from "../src/config/localEnv.js";

describe("redacted env diagnostics", () => {
  it("does not forward wallet or application secrets to scope-diagnostic PowerShell", () => {
    expect(windowsEnvDiagnosticChildEnv({
      SystemRoot: "C:\\Windows",
      PATH: "safe-path",
      TEMP: "safe-temp",
      MM_PASSWORD: "wallet-password",
      MM_MNEMONIC: "wallet-mnemonic",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "state-secret",
      SWEEP_DUST_API_TOKEN: "api-secret",
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "preview-secret",
    })).toEqual({
      SystemRoot: "C:\\Windows",
      PATH: "safe-path",
      TEMP: "safe-temp",
    });
  });

  it("reports process and dotenv sources without exposing values", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-env-diagnostics-"));
    writeFileSync(join(dir, ".env"), [
      "SWEEP_DUST_LIVE_EXECUTE_CONSENT=EXECUTE_REAL_SWAPS",
      "",
    ].join("\n"), "utf8");

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildRedactedEnvDiagnostics(
        [
          "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID",
          "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
          "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET",
        ],
        {
          SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID: "",
          SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET: "0x" + "1".repeat(40),
        },
      );

      expect(report).toEqual({
        cwd: dir,
        dotenv: {
          present: true,
          parseable: true,
        },
        keys: [
          {
            key: "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID",
            process: {
              present: true,
              empty: true,
              configured: false,
            },
            dotenv: {
              present: true,
              keyPresent: false,
              empty: false,
              configured: false,
            },
            effectiveSource: "none",
          },
          {
            key: "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
            process: {
              present: false,
              empty: false,
              configured: false,
            },
            dotenv: {
              present: true,
              keyPresent: true,
              empty: false,
              configured: true,
              lineNumber: 1,
            },
            effectiveSource: "dotenv",
          },
          {
            key: "SWEEP_DUST_LIVE_EXECUTE_EXPECTED_WALLET",
            process: {
              present: true,
              empty: false,
              configured: true,
            },
            dotenv: {
              present: true,
              keyPresent: false,
              empty: false,
              configured: false,
            },
            effectiveSource: "process",
          },
        ],
      });
      expect(JSON.stringify(report)).not.toContain("EXECUTE_REAL_SWAPS");
      expect(JSON.stringify(report)).not.toContain("0x1111111111111111111111111111111111111111");
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("reports unparseable dotenv files without reading values", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-env-diagnostics-unparseable-"));
    mkdirSync(join(dir, ".env"));

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildRedactedEnvDiagnostics(
        ["SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID"],
        {},
      );

      expect(report).toMatchObject({
        cwd: dir,
        dotenv: {
          present: true,
          parseable: false,
        },
        keys: [
          {
            key: "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID",
            effectiveSource: "none",
          },
        ],
      });
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("reports Windows env scopes without exposing scoped values", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-env-diagnostics-windows-scopes-"));

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildRedactedEnvDiagnostics(
        ["SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID"],
        {},
        {
          includeWindowsScopes: true,
          platform: "win32",
          windowsEnvReader: (_key, scope) => {
            if (scope === "Process") return "";
            if (scope === "User") return "live-execute-custom-route";
            return undefined;
          },
        },
      );

      expect(report.keys[0]).toMatchObject({
        key: "SWEEP_DUST_LIVE_EXECUTE_SCENARIO_ID",
        windowsScopes: {
          Process: {
            present: true,
            empty: true,
            configured: false,
          },
          User: {
            present: true,
            empty: false,
            configured: true,
          },
          Machine: {
            present: false,
            empty: false,
            configured: false,
          },
        },
      });
      expect(JSON.stringify(report)).not.toContain("live-execute-custom-route");
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("reports duplicate dotenv assignments without exposing values", () => {
    const dir = mkdtempSync(join(tmpdir(), "sweep-env-diagnostics-duplicates-"));
    writeFileSync(join(dir, ".env"), [
      "SWEEP_DUST_LIVE_EXECUTE_CONSENT=",
      "OTHER_KEY=visible-but-not-requested",
      "SWEEP_DUST_LIVE_EXECUTE_CONSENT=EXECUTE_REAL_SWAPS",
      "",
    ].join("\n"), "utf8");

    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const report = buildRedactedEnvDiagnostics(
        ["SWEEP_DUST_LIVE_EXECUTE_CONSENT"],
        {},
      );

      expect(report.keys[0]).toMatchObject({
        key: "SWEEP_DUST_LIVE_EXECUTE_CONSENT",
        dotenv: {
          present: true,
          keyPresent: true,
          empty: false,
          configured: true,
          lineNumber: 3,
          assignmentCount: 2,
          emptyLineNumbers: [1],
          configuredLineNumbers: [3],
        },
        effectiveSource: "dotenv",
      });
      expect(JSON.stringify(report)).not.toContain("EXECUTE_REAL_SWAPS");
      expect(JSON.stringify(report)).not.toContain("visible-but-not-requested");
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("includes BYOK existing-wallet boundary guards in the CLI diagnostics key list", () => {
    const source = readFileSync("src/envDiagnostics.ts", "utf8");

    expect(source).toContain("SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE");
    expect(source).toContain("SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT");
    expect(source).not.toContain("SWEEP_DUST_TEST_WALLET_PRIVATE_KEY");
  });

  it("keeps the checked-in operator template on the existing-wallet BYOK boundary", () => {
    const example = readFileSync(".env.example", "utf8");

    expect(example).toContain(
      "SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE=existing-wallet-local-bounded",
    );
    expect(example).not.toContain("SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE=guard-mode");
  });
});
