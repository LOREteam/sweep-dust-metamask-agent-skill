import "./loadDotenv.js";

import { formatCliErrorJson } from "./cli/errorOutput.js";
import { runLifiQuoteCoverageCli } from "./cli/lifiQuoteCoverage.js";

try {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write([
      "Usage: npm.cmd run lifi:quote-coverage -- --allow-external-route-lookup --source-chains <chains> --destination-chain <chain>",
      "",
      "This is an operator-only read-only diagnostic. It sends wallet address, candidate token addresses,",
      "raw amounts, and route chain ids to LI.FI. It never signs, approves, submits, or exposes route calldata.",
      "",
    ].join("\n"));
  } else {
    process.stdout.write(`${JSON.stringify(await runLifiQuoteCoverageCli(), null, 2)}\n`);
  }
} catch (error) {
  process.stdout.write(formatCliErrorJson(error));
  process.exitCode = 1;
}
