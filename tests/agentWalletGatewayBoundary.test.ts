import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const rootDir = process.cwd();

const coreFiles = [
  "src/executor/executor.ts",
  "src/quotes/quoteEngine.ts",
  "src/service/sweepPipeline.ts",
  "src/jobs/sweepJobRunner.ts",
  "src/jobs/sweepJobRecovery.ts",
  "src/cli/preflight.ts",
  "src/cli/liveExecuteMatrix.ts",
  "src/cli/liveReadonlyMatrix.ts",
  "src/scanner/scanner.ts",
];

describe("Agent Wallet gateway boundary", () => {
  it("keeps core execution code typed against gateway interfaces instead of the CLI adapter", () => {
    const directAdapterImports = coreFiles.filter((filePath) => {
      const source = readFileSync(join(rootDir, filePath), "utf8");
      return source.includes("../agentWallet/agentWalletAdapter.js") ||
        source.includes("./agentWallet/agentWalletAdapter.js");
    });

    expect(directAdapterImports).toEqual([]);
  });

  it("keeps HTTP request injection typed to gateway interfaces instead of AgentWalletAdapter", () => {
    const source = readFileSync(join(rootDir, "src/server/httpServer.ts"), "utf8");
    const contextStart = source.indexOf("export interface HttpRequestContext");
    const contextEnd = source.indexOf("export async function handleHttpRequest", contextStart);
    const contextSource = source.slice(contextStart, contextEnd);

    expect(contextSource).not.toContain("AgentWalletAdapter");
    expect(contextSource).toContain("AgentWalletStatusGateway");
  });

  it("does not expose batch execution before a reviewed Agent Wallet host contract exists", () => {
    const checkedFiles = [
      "src/agentWallet/gateway.ts",
      "src/agentWallet/agentWalletAdapter.ts",
      "src/executor/executor.ts",
      "src/jobs/sweepJobRunner.ts",
    ];
    const batchExecutionSurfaces = checkedFiles.filter((filePath) => {
      const source = readFileSync(join(rootDir, filePath), "utf8");
      return /\b(?:executeBatch|batchExecute|executeQuotesBatch)\b/u.test(source);
    });

    expect(batchExecutionSurfaces).toEqual([]);
  });
});
