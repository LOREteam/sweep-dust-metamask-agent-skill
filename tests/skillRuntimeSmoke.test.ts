import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { safeTestEnv } from "./helpers/safeTestEnv.js";

const repositoryRoot = process.cwd();
const safeSmokeCwd = mkdtempSync(join(tmpdir(), "sweep-skill-runtime-smoke-"));
const smokeScriptPath = resolve(repositoryRoot, "scripts/smoke-skill-runtime.mjs");

describe("standalone Skill runtime smoke", () => {
  it("keeps read-only Preview and consent while execute fails closed before spawn", () => {
    const result = spawnSync(process.execPath, [smokeScriptPath], {
      cwd: safeSmokeCwd,
      encoding: "utf8",
      env: safeTestEnv(),
      timeout: 150_000,
      windowsHide: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      installShape: "skill-directory-only",
      execute: false,
      nodeModulesRequired: false,
      legacyCliIncluded: false,
      externalComparisonProvidersIncluded: false,
      coldStartKeyBootstrapped: true,
      executionAuthorityVerified: true,
      submissionReady: true,
      mockedPreview: true,
      mockedPreviewAssetCount: 2,
      encryptedPreviewSession: true,
      consentProofBound: true,
      nonTtyByokBlocked: true,
      readOnlyCapabilityProbe: true,
      readOnlyCredentialsForwarded: false,
      executeFailClosed: true,
      fakeExecuteCalls: 0,
      boundedExecuteError: true,
      executeSecretsExposed: false,
      tamperedExecuteRejectedBeforeSpawn: true,
      strictCommandArguments: true,
    });
    expect(`${result.stdout}\n${result.stderr}`).not.toMatch(
      /standalone-smoke-placeholder-not-a-secret|MM_PASSWORD|smoke-private-quote-handle|0x833589fcd6edb6e08f4c7c32d4f71b54bda02913|0x[a]{40}|0x[b]{64}|quoteId|pollingId|calldata/iu,
    );
  }, 160_000);
});
