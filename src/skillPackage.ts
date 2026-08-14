import { formatCliError } from "./cli/errorOutput.js";
import { runSkillPackageCli } from "./cli/skillPackage.js";

try {
  process.stdout.write(runSkillPackageCli());
} catch (error) {
  process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
  process.exitCode = 1;
}
