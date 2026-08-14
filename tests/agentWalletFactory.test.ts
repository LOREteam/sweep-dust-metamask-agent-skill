import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import { createConfiguredAgentWalletAdapter } from "../src/agentWallet/agentWalletFactory.js";
import { safeTestEnv } from "./helpers/safeTestEnv.js";

describe("Agent Wallet factory environment", () => {
  it("runs the CLI with the supplied isolated BYOK profile instead of process.env", async () => {
    const cli = createReviewedAgentWalletCli();
    const byokHome = join(cli.root, "isolated-byok-home");
    mkdirSync(byokHome, { recursive: true });
    const adapter = createConfiguredAgentWalletAdapter({
      env: safeTestEnv({
        MM_CLI_PATH: cli.shim,
        MM_HOME: join(cli.root, "server-wallet-home"),
        SWEEP_DUST_BYOK_MM_HOME: byokHome,
        SWEEP_DUST_SOURCE_WALLET_EXECUTION_MODE: "existing-wallet-local-bounded",
      }),
    });

    const status = await adapter.authStatus();

    expect(status).toContain(`profile: ${byokHome}`);
    expect(status).not.toContain("server-wallet-home");
  });
});

function createReviewedAgentWalletCli() {
  const root = mkdtempSync(join(tmpdir(), "sweep-dust-factory-mm-"));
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
  writeFileSync(
    entry,
    'process.stdout.write(`ok: true\\nauthenticated: true\\nprofile: ${process.env.HOME}\\n`);\n',
    "utf8",
  );
  return { root, shim };
}
