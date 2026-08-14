import { existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = resolve(repositoryRoot, "dist");

if (dirname(distDir) !== repositoryRoot || distDir === repositoryRoot) {
  throw new Error("Refusing to clean an unexpected build output directory");
}

if (existsSync(distDir)) {
  rmSync(distDir, { recursive: true, force: true });
}
