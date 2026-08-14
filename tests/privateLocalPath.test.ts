import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { privateLocalPathChildEnv } from "../src/storage/privateLocalPath.js";

describe("private local path Windows ACL launcher", () => {
  it("does not use encoded or hidden PowerShell execution", () => {
    const source = readFileSync(join(process.cwd(), "src", "storage", "privateLocalPath.ts"), "utf8");

    expect(source).not.toContain("-EncodedCommand");
    expect(source).not.toContain("EncodedCommand");
    expect(source).not.toContain("ExecutionPolicy");
    expect(source).not.toContain("windowsHide");
    expect(source).toContain("\"-Command\"");
    expect(source).toContain("windowsAclScript");
    expect(source).toContain("windowsAclInspectionScript");
    expect(source).toContain("SWEEP_DUST_TEST_ALLOW_UNVERIFIED_PRIVATE_ACL");
    expect(source).toContain("process.env.NODE_ENV !== \"test\"");
    expect(source).toContain("sweep-[A-Za-z0-9._-]+");
  });

  it("does not forward wallet or application secrets to ACL PowerShell", () => {
    expect(privateLocalPathChildEnv({
      SystemRoot: "C:\\Windows",
      PATH: "safe-path",
      TEMP: "safe-temp",
      MM_PASSWORD: "wallet-password",
      MM_MNEMONIC: "wallet-mnemonic",
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "state-secret",
      SWEEP_DUST_API_TOKEN: "api-secret",
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "preview-secret",
    }, "C:\\private\\state", "directory")).toEqual({
      SystemRoot: "C:\\Windows",
      PATH: "safe-path",
      TEMP: "safe-temp",
      SWEEP_DUST_PRIVATE_PATH: "C:\\private\\state",
      SWEEP_DUST_PRIVATE_PATH_KIND: "directory",
    });
  });
});
