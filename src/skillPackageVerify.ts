import { formatCliError } from "./cli/errorOutput.js";
import { runSkillPackageVerifyCli } from "./cli/skillPackage.js";

try {
  const output = runSkillPackageVerifyCli();
  process.stdout.write(output);
  if (!(JSON.parse(output) as { ok?: boolean }).ok) {
    process.exitCode = 1;
  }
} catch (error) {
  process.stdout.write(`${JSON.stringify(formatCliError(error), null, 2)}\n`);
  process.exitCode = 1;
}
