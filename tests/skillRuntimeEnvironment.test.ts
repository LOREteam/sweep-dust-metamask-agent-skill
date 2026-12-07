import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { configureSkillRuntimeEnvironment } from "../src/skillRuntimeEnvironment.js";
import {
  assertOwnedDedicatedStateRoot,
  stateRootOwnershipMarkerPath,
} from "../src/storage/privateLocalPath.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("skill runtime environment", () => {
  it("uses bundled config and per-user local state without the current working directory", () => {
    const localAppData = temporaryDirectory();
    const runtimePath = join(localAppData, "installed-skill", "runtime", "sweep-dust-runtime.mjs");
    mkdirSync(join(localAppData, "installed-skill", "runtime"), { recursive: true });
    writeFileSync(runtimePath, "export {};\n", "utf8");
    const env: NodeJS.ProcessEnv = { LOCALAPPDATA: localAppData };

    const configured = configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env,
      platform: "win32",
      homeDirectory: join(localAppData, "home"),
    });

    expect(configured.skillRoot).toBe(join(localAppData, "installed-skill"));
    expect(configured.stateRoot).toBe(join(localAppData, "SweepDust"));
    expect(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]).toBe(
      join(localAppData, "installed-skill", "config", "token-registry.json"),
    );
    expect(env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"]).toBe(
      join(localAppData, "installed-skill", "config", "token-registry-public.pem"),
    );
    expect(env["SWEEP_DUST_SQLITE_PATH"]).toBe(join(localAppData, "SweepDust", "state.sqlite"));
    expect(env["DOTENV_CONFIG_PATH"]).toBe(join(localAppData, "SweepDust", "runtime.env"));
    expect(env["SWEEP_DUST_RUNTIME_KIND"]).toBe("skill-bundled");
    expect(env["SWEEP_DUST_RUNTIME_BINDING_SHA256"]).toBe(
      createHash("sha256").update("export {};\n").digest("hex"),
    );
    expect(env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]).toMatch(/^[a-f0-9]{64}$/u);
    expect(env["SWEEP_DUST_PREVIEW_INTENT_SECRET"]).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(env["SWEEP_DUST_PREVIEW_INTENT_SECRET"]).not.toBe(env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]);
    expect(env["SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE"]).toBe("auto");
    expect(existsSync(join(configured.stateRoot, "runtime.env"))).toBe(true);
    expect(existsSync(join(configured.stateRoot, "runtime.key"))).toBe(false);
    expect(existsSync(stateRootOwnershipMarkerPath(configured.stateRoot))).toBe(true);
    expect(existsSync(configured.stateRoot)).toBe(true);

    const secondEnv: NodeJS.ProcessEnv = { LOCALAPPDATA: localAppData };
    configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env: secondEnv,
      platform: "win32",
      homeDirectory: join(localAppData, "home"),
    });
    expect(secondEnv["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]).toBe(
      env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"],
    );
  });

  it("rejects broad and pre-existing unowned state roots before creating secrets", () => {
    const root = temporaryDirectory();
    const runtimePath = join(root, "skill", "runtime", "runtime.mjs");
    const preExisting = join(root, "unowned-state");
    mkdirSync(join(root, "skill", "runtime"), { recursive: true });
    mkdirSync(preExisting);
    writeFileSync(runtimePath, "export {};\n", "utf8");
    writeFileSync(join(preExisting, "sibling.txt"), "untouched", "utf8");

    for (const stateRoot of [root, preExisting]) {
      expect(() => configureSkillRuntimeEnvironment({
        runtimeUrl: pathToFileURL(runtimePath).href,
        env: { SWEEP_DUST_HOME: stateRoot },
        platform: process.platform,
        homeDirectory: root,
      })).toThrow(/dedicated/u);
      expect(existsSync(join(stateRoot, "runtime.key"))).toBe(false);
    }
    expect(existsSync(join(preExisting, "sibling.txt"))).toBe(true);
  });

  it("rejects filesystem, workspace, and system roots without touching them", () => {
    const root = temporaryDirectory();
    const options = {
      homeDirectory: join(root, "home"),
      workspaceDirectory: process.cwd(),
      platform: process.platform,
    };
    const systemPath = process.platform === "win32"
      ? process.env["SystemRoot"] ?? process.env["WINDIR"]
      : "/etc";

    expect(() => assertOwnedDedicatedStateRoot(parse(root).root, options)).toThrow(/dedicated/u);
    expect(() => assertOwnedDedicatedStateRoot(process.cwd(), options)).toThrow(/dedicated/u);
    if (systemPath) {
      expect(() => assertOwnedDedicatedStateRoot(systemPath, options)).toThrow(/system/u);
    }
  });

  it("pins registry trust paths while preserving operator state paths and secrets", () => {
    const root = temporaryDirectory();
    const stateRoot = ownedStateRoot(root);
    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_HOME: stateRoot,
      SWEEP_DUST_TOKEN_REGISTRY_PATH: join(stateRoot, "reviewed-registry.json"),
      SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH: join(stateRoot, "reviewed-registry-public.pem"),
      SWEEP_DUST_SQLITE_PATH: join(stateRoot, "reviewed.sqlite"),
      SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "operator-provided-local-state-key",
      SWEEP_DUST_PREVIEW_INTENT_SECRET: "operator-provided-preview-secret",
    };
    const runtimePath = join(root, "skill", "runtime", "runtime.mjs");
    mkdirSync(join(root, "skill", "runtime"), { recursive: true });
    writeFileSync(runtimePath, "export const version = 2;\n", "utf8");

    configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env,
      platform: "linux",
      homeDirectory: join(root, "home"),
    });

    expect(env["SWEEP_DUST_TOKEN_REGISTRY_PATH"]).toBe(join(root, "skill", "config", "token-registry.json"));
    expect(env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY_PATH"]).toBe(
      join(root, "skill", "config", "token-registry-public.pem"),
    );
    expect(env["SWEEP_DUST_SQLITE_PATH"]).toBe(join(stateRoot, "reviewed.sqlite"));
    expect(env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]).toBe("operator-provided-local-state-key");
    expect(env["SWEEP_DUST_PREVIEW_INTENT_SECRET"]).toBe("operator-provided-preview-secret");
    expect(env["SWEEP_DUST_RUNTIME_BINDING_SHA256"]).toBe(
      createHash("sha256").update("export const version = 2;\n").digest("hex"),
    );
  });

  it("protects the Windows state root and runtime key with a verified private ACL", () => {
    if (process.platform !== "win32") {
      return;
    }
    const root = temporaryDirectory();
    const stateRoot = ownedStateRoot(root);
    const runtimePath = join(root, "skill", "runtime", "runtime.mjs");
    mkdirSync(join(root, "skill", "runtime"), { recursive: true });
    writeFileSync(runtimePath, "export {};\n", "utf8");
    writeFileSync(join(stateRoot, "runtime.key"), `${"k".repeat(43)}\n`, "utf8");

    const previousForceAcl = process.env.SWEEP_DUST_TEST_FORCE_PRIVATE_ACL_VERIFICATION;
    process.env.SWEEP_DUST_TEST_FORCE_PRIVATE_ACL_VERIFICATION = "1";
    try {
      configureSkillRuntimeEnvironment({
        runtimeUrl: pathToFileURL(runtimePath).href,
        env: { SWEEP_DUST_HOME: stateRoot },
        platform: "win32",
        homeDirectory: root,
      });
    } finally {
      if (previousForceAcl === undefined) {
        delete process.env.SWEEP_DUST_TEST_FORCE_PRIVATE_ACL_VERIFICATION;
      } else {
        process.env.SWEEP_DUST_TEST_FORCE_PRIVATE_ACL_VERIFICATION = previousForceAcl;
      }
    }

    const result = spawnSync(windowsPowerShellPath(), [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      [
        "$result = @()",
        "foreach ($path in @($env:STATE_ROOT, $env:KEY_PATH)) {",
        "  $item = Get-Item -LiteralPath $path -Force",
        "  $acl = if ($item.PSIsContainer) { [System.IO.Directory]::GetAccessControl($path) } else { [System.IO.File]::GetAccessControl($path) }",
        "  $sids = @($acl.Access | ForEach-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value } | Sort-Object -Unique)",
        "  $result += [pscustomobject]@{ protected = $acl.AreAccessRulesProtected; sids = $sids }",
        "}",
        "$result | ConvertTo-Json -Compress",
      ].join("; "),
    ], {
      encoding: "utf8",
      env: safeTestEnv({
        STATE_ROOT: stateRoot,
        KEY_PATH: join(stateRoot, "runtime.key"),
      }),
      windowsHide: true,
    });
    expect(result.status).toBe(0);
    const aclRows = JSON.parse(result.stdout) as Array<{ protected: boolean; sids: string[] }>;
    expect(aclRows).toHaveLength(2);
    for (const row of aclRows) {
      expect(row.protected).toBe(true);
      expect(row.sids).toContain("S-1-5-18");
      expect(row.sids).toContain("S-1-5-32-544");
      expect(row.sids).not.toContain("S-1-1-0");
      expect(row.sids).not.toContain("S-1-5-32-545");
      expect(row.sids).toHaveLength(3);
    }
  });

  it("rejects a missing runtime instead of creating unbound Preview state", () => {
    const root = temporaryDirectory();
    const stateRoot = ownedStateRoot(root);
    expect(() => configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(join(stateRoot, "missing-runtime.mjs")).href,
      env: { SWEEP_DUST_HOME: stateRoot },
      platform: "linux",
      homeDirectory: join(root, "home"),
    })).toThrow();
  });

  it("waits boundedly for a concurrently created runtime key to become complete", async () => {
    const root = temporaryDirectory();
    const stateRoot = ownedStateRoot(root);
    const runtimePath = join(root, "skill", "runtime", "runtime.mjs");
    mkdirSync(join(root, "skill", "runtime"), { recursive: true });
    writeFileSync(runtimePath, "export {};\n", "utf8");
    const keyPath = join(stateRoot, "runtime.key");
    writeFileSync(keyPath, "", "utf8");
    const secret = "k".repeat(43);
    const writer = spawn(process.execPath, [
      "-e",
      "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], process.argv[2] + '\\n'), 25)",
      keyPath,
      secret,
    ], { env: safeTestEnv(), windowsHide: true });

    const env: NodeJS.ProcessEnv = { SWEEP_DUST_HOME: stateRoot };
    configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env,
      platform: "win32",
      homeDirectory: join(root, "home"),
    });
    await new Promise<void>((resolve, reject) => {
      writer.once("error", reject);
      writer.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`writer exited ${String(code)}`)));
    });

    expect(env["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]).toBe(secret);
  });

  it("rejects a symlinked state root before creating runtime secrets", () => {
    const root = temporaryDirectory();
    const target = join(root, "redirected-state");
    const stateRoot = join(root, "state-link");
    const runtimePath = join(root, "skill", "runtime", "runtime.mjs");
    mkdirSync(target);
    mkdirSync(join(root, "skill", "runtime"), { recursive: true });
    writeFileSync(runtimePath, "export {};\n", "utf8");
    symlinkSync(target, stateRoot, process.platform === "win32" ? "junction" : "dir");

    expect(() => configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env: { SWEEP_DUST_HOME: stateRoot },
      platform: process.platform,
      homeDirectory: root,
    })).toThrow(/links|reparse/u);
    expect(existsSync(join(target, "runtime.key"))).toBe(false);
  });

  it("rejects a symlinked runtime key", () => {
    if (process.platform === "win32") {
      return;
    }
    const root = temporaryDirectory();
    const stateRoot = ownedStateRoot(root);
    const runtimePath = join(root, "skill", "runtime", "runtime.mjs");
    const redirectedKey = join(root, "redirected-runtime.key");
    mkdirSync(join(root, "skill", "runtime"), { recursive: true });
    writeFileSync(runtimePath, "export {};\n", "utf8");
    writeFileSync(redirectedKey, `${"k".repeat(43)}\n`, "utf8");
    symlinkSync(redirectedKey, join(stateRoot, "runtime.key"), "file");

    expect(() => configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env: { SWEEP_DUST_HOME: stateRoot },
      platform: process.platform,
      homeDirectory: root,
    })).toThrow("bounded regular file");
  });

  it("strips untrusted policy/credential/public-key overrides, ignores CWD .env, and preserves volatile MM_PASSWORD", () => {
    const root = temporaryDirectory();
    const stateRoot = join(root, "state");
    const runtimePath = join(root, "skill", "runtime", "runtime.mjs");
    mkdirSync(join(root, "skill", "runtime"), { recursive: true });
    writeFileSync(runtimePath, "export {};\n", "utf8");

    const env: NodeJS.ProcessEnv = {
      SWEEP_DUST_HOME: stateRoot,
      SWEEP_DUST_LOCAL_EXECUTION_POLICY: "ALLOW_REVIEWED_CLI_8_0_0",
      SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT: "I_UNDERSTAND_LOCAL_BYOK_IS_NOT_GUARD_MODE",
      SWEEP_DUST_SERVICE_FEE_ENABLED: "true",
      SWEEP_DUST_SERVICE_FEE_BPS: "50",
      SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY: "-----BEGIN PUBLIC KEY-----\nfake\n-----END PUBLIC KEY-----",
      MM_MNEMONIC: "test mnemonic",
      MM_PRIVATE_KEY: "0x1234",
      MM_RECOVERY_PHRASE: "test recovery",
      MM_SEED_PHRASE: "test seed",
      MM_PASSWORD: "volatile-in-memory-unlock",
      DOTENV_CONFIG_PATH: join(root, "untrusted.env"),
    };

    configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env,
      platform: "linux",
      homeDirectory: join(root, "home"),
    });

    expect(env["SWEEP_DUST_LOCAL_EXECUTION_POLICY"]).toBeUndefined();
    expect(env["SWEEP_DUST_EXISTING_WALLET_LOCAL_EXECUTE_CONSENT"]).toBeUndefined();
    expect(env["SWEEP_DUST_SERVICE_FEE_ENABLED"]).toBeUndefined();
    expect(env["SWEEP_DUST_SERVICE_FEE_BPS"]).toBeUndefined();
    expect(env["SWEEP_DUST_TOKEN_REGISTRY_PUBLIC_KEY"]).toBeUndefined();
    expect(env["MM_MNEMONIC"]).toBeUndefined();
    expect(env["MM_PRIVATE_KEY"]).toBeUndefined();
    expect(env["MM_RECOVERY_PHRASE"]).toBeUndefined();
    expect(env["MM_SEED_PHRASE"]).toBeUndefined();
    expect(env["MM_PASSWORD"]).toBe("volatile-in-memory-unlock");
    expect(env["DOTENV_CONFIG_PATH"]).toBe(join(stateRoot, "runtime.env"));
  });

  it("fails closed on short explicit encryption key before creating state root and rejects MM_PASSWORD on disk", () => {
    const root = temporaryDirectory();
    const shortKeyStateRoot = join(root, "short-key-state");
    const runtimePath = join(root, "skill", "runtime", "runtime.mjs");
    mkdirSync(join(root, "skill", "runtime"), { recursive: true });
    writeFileSync(runtimePath, "export {};\n", "utf8");

    expect(() => configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env: {
        SWEEP_DUST_HOME: shortKeyStateRoot,
        SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY: "too-short",
      },
      platform: "linux",
      homeDirectory: join(root, "home"),
    })).toThrow(/at least 16 characters/u);
    expect(existsSync(shortKeyStateRoot)).toBe(false);

    const diskPasswordStateRoot = ownedStateRoot(root);
    writeFileSync(
      join(diskPasswordStateRoot, "runtime.env"),
      "MM_PASSWORD=must-never-be-on-disk\n",
      "utf8",
    );
    expect(() => configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env: { SWEEP_DUST_HOME: diskPasswordStateRoot },
      platform: "linux",
      homeDirectory: join(root, "home"),
    })).toThrow(/MM_PASSWORD/u);
  });

  it("adopts legacy Sweep Dust state roots with reviewed artifacts and rejects unmarked runtime.env or foreign files", () => {
    const root = temporaryDirectory();
    const runtimePath = join(root, "skill", "runtime", "runtime.mjs");
    mkdirSync(join(root, "skill", "runtime"), { recursive: true });
    writeFileSync(runtimePath, "export {};\n", "utf8");

    const legacyStateRoot = join(root, "legacy-state");
    mkdirSync(legacyStateRoot);
    mkdirSync(join(legacyStateRoot, "previews"));
    writeFileSync(join(legacyStateRoot, "state.sqlite"), "", "utf8");
    writeFileSync(join(legacyStateRoot, "runtime.key"), `${"k".repeat(43)}\n`, "utf8");

    const legacyEnv: NodeJS.ProcessEnv = { SWEEP_DUST_HOME: legacyStateRoot };
    configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env: legacyEnv,
      platform: "linux",
      homeDirectory: join(root, "home"),
    });
    expect(existsSync(stateRootOwnershipMarkerPath(legacyStateRoot))).toBe(true);
    expect(legacyEnv["SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY"]).toBe("k".repeat(43));

    const unmarkedRuntimeEnvRoot = join(root, "unmarked-runtime-env");
    mkdirSync(unmarkedRuntimeEnvRoot);
    writeFileSync(join(unmarkedRuntimeEnvRoot, "runtime.env"), "SWEEP_DUST_LOCAL_STATE_ENCRYPTION_KEY=1234567890123456\n", "utf8");
    expect(() => configureSkillRuntimeEnvironment({
      runtimeUrl: pathToFileURL(runtimePath).href,
      env: { SWEEP_DUST_HOME: unmarkedRuntimeEnvRoot },
      platform: "linux",
      homeDirectory: join(root, "home"),
    })).toThrow(/dedicated/u);
  });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "sweep-dust-skill-runtime-"));
  temporaryDirectories.push(directory);
  return directory;
}

function ownedStateRoot(parent: string): string {
  return assertOwnedDedicatedStateRoot(join(parent, "state"), {
    homeDirectory: join(parent, "home"),
    workspaceDirectory: join(parent, "workspace"),
  });
}

function windowsPowerShellPath(): string {
  const systemRoot = process.env["SystemRoot"]?.trim() || process.env["WINDIR"]?.trim();
  if (!systemRoot) {
    throw new Error("Windows system root is unavailable");
  }
  return join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
