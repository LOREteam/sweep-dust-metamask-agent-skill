import { createHash } from "node:crypto";
import { join } from "node:path";
import { readBoundedRegularFile } from "../storage/boundedFile.js";

export const releaseSbomFileName = "sbom.cdx.json";
const maxPackageMetadataBytes = 4 * 1024 * 1024;

export interface ReleaseSbomInput {
  rootDir: string;
  generatedAtUnixSeconds: number;
}

export function buildReleaseSbomText(input: ReleaseSbomInput): string {
  const packageJson = readJson(join(input.rootDir, "package.json"));
  const lockBytes = readBoundedRegularFile(join(input.rootDir, "package-lock.json"), {
    maxBytes: maxPackageMetadataBytes,
    description: "Package lock",
  });
  const packageLock = parseJson(lockBytes);
  const name = requiredString(packageJson, "name", "Package name");
  const version = requiredString(packageJson, "version", "Package version");
  const lockSha256 = createHash("sha256").update(lockBytes).digest("hex");
  const rootRef = componentRef(name, version, "root");
  const packages = productionPackages(packageLock);
  const components = packages.map(({ component }) => component);
  const packageRefs = new Map(packages.map(({ path, component }) => [path, component["bom-ref"]]));
  const lockPackages = recordValue(packageLock, "packages") ?? {};
  const rootEntry = isRecord(lockPackages[""]) ? lockPackages[""] : {};
  const directRefs = resolveRuntimeDependencyRefs("", runtimeDependencyNames(rootEntry), packageRefs);
  const sbom = {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: deterministicSerialNumber(lockSha256),
    version: 1,
    metadata: {
      timestamp: new Date(input.generatedAtUnixSeconds * 1_000).toISOString(),
      component: {
        type: "application",
        name,
        version,
        "bom-ref": rootRef,
        purl: packagePurl(name, version),
      },
      properties: [{ name: "sweep-dust:package-lock-sha256", value: lockSha256 }],
    },
    components,
    dependencies: [
      { ref: rootRef, dependsOn: directRefs },
      ...packages.map(({ path, value, component }) => ({
        ref: component["bom-ref"],
        dependsOn: resolveRuntimeDependencyRefs(path, runtimeDependencyNames(value), packageRefs),
      })),
    ],
  };
  return `${JSON.stringify(sbom, null, 2)}\n`;
}

export function deterministicSerialNumber(lockSha256: string): string {
  if (!/^[a-f0-9]{64}$/u.test(lockSha256)) {
    throw new Error("Package lock SHA-256 is invalid");
  }
  const hex = lockSha256.slice(0, 32).split("");
  hex[12] = "5";
  hex[16] = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  const value = hex.join("");
  return `urn:uuid:${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function productionPackages(packageLock: Record<string, unknown>): Array<{
  path: string;
  value: Record<string, unknown>;
  component: Record<string, unknown> & { name: string; "bom-ref": string };
}> {
  const packages = recordValue(packageLock, "packages") ?? {};
  const output: Array<{
    path: string;
    value: Record<string, unknown>;
    component: Record<string, unknown> & { name: string; "bom-ref": string };
  }> = [];
  for (const [path, value] of Object.entries(packages)) {
    if (!path) {
      continue;
    }
    if (!isRecord(value)) {
      throw new Error(`Production package ${path} is invalid`);
    }
    if (value["dev"] === true) {
      continue;
    }
    const pathName = packageNameFromLockPath(path);
    const declaredName = value["name"];
    const name = declaredName === undefined
      ? pathName
      : typeof declaredName === "string" && declaredName.trim() === declaredName && declaredName.length > 0
        ? declaredName
        : undefined;
    const version = typeof value["version"] === "string" && isExactPackageVersion(value["version"])
      ? value["version"]
      : undefined;
    const integrityHash = exactSha512Hex(value["integrity"]);
    if (!name || !version || !integrityHash) {
      throw new Error(`Production package ${path} is invalid`);
    }
    const component: Record<string, unknown> & { name: string; "bom-ref": string } = {
      type: "library",
      name,
      version,
      "bom-ref": componentRef(name, version, path),
      purl: packagePurl(name, version),
      hashes: [{ alg: "SHA-512", content: integrityHash }],
    };
    if (typeof value["license"] === "string" && value["license"].trim()) {
      component["licenses"] = [{ license: { name: value["license"].trim() } }];
    }
    output.push({ path, value, component });
  }
  return output.sort((left, right) =>
    String(left.component["bom-ref"]).localeCompare(String(right.component["bom-ref"])));
}

function resolveRuntimeDependencyRefs(
  packagePath: string,
  names: Set<string>,
  refsByPath: ReadonlyMap<string, string>,
): string[] {
  const refs = new Set<string>();
  for (const name of names) {
    let searchPath = packagePath;
    let resolved = false;
    while (true) {
      const candidate = searchPath ? `${searchPath}/node_modules/${name}` : `node_modules/${name}`;
      const ref = refsByPath.get(candidate);
      if (ref) {
        refs.add(ref);
        resolved = true;
        break;
      }
      const parentIndex = searchPath.lastIndexOf("/node_modules/");
      if (parentIndex >= 0) {
        searchPath = searchPath.slice(0, parentIndex);
        continue;
      }
      if (searchPath) {
        searchPath = "";
        continue;
      }
      break;
    }
    if (!resolved) {
      const owner = packagePath || "<root>";
      throw new Error(`Production package ${owner} dependency ${name} could not be resolved`);
    }
  }
  return [...refs].sort();
}

function runtimeDependencyNames(value: Record<string, unknown>): Set<string> {
  return new Set([
    ...recordStringKeys(value["dependencies"]),
    ...recordStringKeys(value["optionalDependencies"]),
  ]);
}

function componentRef(name: string, version: string, path: string): string {
  const pathHash = createHash("sha256").update(path, "utf8").digest("hex").slice(0, 12);
  return `npm:${name}@${version}:${pathHash}`;
}

function packagePurl(name: string, version: string): string {
  if (name.startsWith("@")) {
    const separator = name.indexOf("/");
    if (separator > 1 && separator < name.length - 1) {
      return `pkg:npm/${encodeURIComponent(name.slice(0, separator))}/${encodeURIComponent(name.slice(separator + 1))}@${encodeURIComponent(version)}`;
    }
  }
  return `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(version)}`;
}

function packageNameFromLockPath(path: string): string | undefined {
  const marker = "node_modules/";
  const index = path.lastIndexOf(marker);
  return index === -1 ? undefined : path.slice(index + marker.length) || undefined;
}

function isExactPackageVersion(value: string): boolean {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(value);
}

function exactSha512Hex(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const match = /^sha512-([A-Za-z0-9+/]+={0,2})$/u.exec(value);
  if (!match?.[1]) {
    return undefined;
  }
  const digest = Buffer.from(match[1], "base64");
  if (digest.byteLength !== 64 || digest.toString("base64") !== match[1]) {
    return undefined;
  }
  return digest.toString("hex");
}

function readJson(path: string): Record<string, unknown> {
  return parseJson(readBoundedRegularFile(path, {
    maxBytes: maxPackageMetadataBytes,
    description: "Package metadata",
  }));
}

function parseJson(bytes: Buffer): Record<string, unknown> {
  const parsed = JSON.parse(bytes.toString("utf8")) as unknown;
  if (!isRecord(parsed)) {
    throw new Error("Package metadata must be an object");
  }
  return parsed;
}

function requiredString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${label} is missing`);
  }
  return value;
}

function recordValue(record: unknown, key: string): Record<string, unknown> | undefined {
  return isRecord(record) && isRecord(record[key]) ? record[key] : undefined;
}

function recordStringKeys(value: unknown): Set<string> {
  return new Set(isRecord(value) ? Object.keys(value) : []);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
