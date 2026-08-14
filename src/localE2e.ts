import "./loadDotenv.js";

import { runLocalE2eScenarios } from "./cli/localE2e.js";

const report = await runLocalE2eScenarios();
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok ? 0 : 1;
