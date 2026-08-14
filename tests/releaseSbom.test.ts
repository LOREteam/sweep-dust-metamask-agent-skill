import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { buildReleaseSbomText } from "../src/cli/releaseSbom.js";

const sha512Integrity = (byte: number): string =>
  `sha512-${Buffer.alloc(64, byte).toString("base64")}`;

describe("release SBOM", () => {
  it("is deterministic, lock-bound, and excludes development-only packages", () => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-sbom-"));
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({
      name: "sweep-test",
      version: "1.2.3",
    }), "utf8");
    const viemIntegrity = sha512Integrity(1);
    const runtimeIntegrity = sha512Integrity(2);
    const rootOptionalIntegrity = sha512Integrity(3);
    const nestedOptionalIntegrity = sha512Integrity(4);
    writeFileSync(join(rootDir, "package-lock.json"), JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": {
          dependencies: { viem: "2.0.0" },
          optionalDependencies: { "optional-runtime": "1.0.0" },
          devDependencies: { vitest: "4.0.0" },
        },
        "node_modules/viem": {
          name: "viem",
          version: "2.0.0",
          integrity: viemIntegrity,
          license: "MIT",
          dependencies: { "@scope/runtime": "1.0.0" },
          optionalDependencies: { "optional-runtime": "2.0.0" },
        },
        "node_modules/@scope/runtime": {
          name: "@scope/runtime",
          version: "1.0.0",
          integrity: runtimeIntegrity,
          license: "Apache-2.0",
        },
        "node_modules/optional-runtime": {
          version: "1.0.0",
          integrity: rootOptionalIntegrity,
          optional: true,
        },
        "node_modules/viem/node_modules/optional-runtime": {
          version: "2.0.0",
          integrity: nestedOptionalIntegrity,
          optional: true,
        },
        "node_modules/vitest": {
          name: "vitest",
          version: "4.0.0",
          dev: true,
          license: "MIT",
        },
      },
    }), "utf8");

    const first = buildReleaseSbomText({ rootDir, generatedAtUnixSeconds: 777 });
    const second = buildReleaseSbomText({ rootDir, generatedAtUnixSeconds: 777 });
    const parsed = JSON.parse(first) as Record<string, any>;

    expect(second).toBe(first);
    expect(parsed).toMatchObject({
      bomFormat: "CycloneDX",
      specVersion: "1.5",
      serialNumber: expect.stringMatching(/^urn:uuid:[a-f0-9-]{36}$/),
      metadata: {
        timestamp: "1970-01-01T00:12:57.000Z",
        component: { name: "sweep-test", version: "1.2.3" },
        properties: [
          { name: "sweep-dust:package-lock-sha256", value: expect.stringMatching(/^[a-f0-9]{64}$/) },
        ],
      },
    });
    expect(parsed.components.map((component: { name: string }) => component.name).sort()).toEqual([
      "@scope/runtime",
      "optional-runtime",
      "optional-runtime",
      "viem",
    ]);
    type SbomComponent = {
      name: string;
      version: string;
      "bom-ref": string;
      purl: string;
      hashes: Array<{ alg: string; content: string }>;
    };
    const componentsByName = new Map<string, SbomComponent>(
      (parsed.components as SbomComponent[]).map((component) =>
        [`${component.name}@${component.version}`, component] as const),
    );
    const rootRef = parsed.metadata.component["bom-ref"];
    const viemRef = componentsByName.get("viem@2.0.0")!["bom-ref"];
    const runtimeRef = componentsByName.get("@scope/runtime@1.0.0")!["bom-ref"];
    const rootOptionalRef = componentsByName.get("optional-runtime@1.0.0")!["bom-ref"];
    const nestedOptionalRef = componentsByName.get("optional-runtime@2.0.0")!["bom-ref"];
    expect(parsed.dependencies).toEqual(expect.arrayContaining([
      { ref: rootRef, dependsOn: [rootOptionalRef, viemRef].sort() },
      { ref: viemRef, dependsOn: [runtimeRef, nestedOptionalRef].sort() },
      { ref: runtimeRef, dependsOn: [] },
    ]));
    expect(componentsByName.get("@scope/runtime@1.0.0")!.purl).toBe("pkg:npm/%40scope/runtime@1.0.0");
    expect(componentsByName.get("viem@2.0.0")!.hashes).toEqual([{
      alg: "SHA-512",
      content: Buffer.alloc(64, 1).toString("hex"),
    }]);
    expect(componentsByName.get("optional-runtime@2.0.0")!.hashes).toEqual([{
      alg: "SHA-512",
      content: Buffer.alloc(64, 4).toString("hex"),
    }]);
    expect(first).not.toContain("vitest");
  });

  it.each([
    ["runtime", "dependencies"],
    ["optional", "optionalDependencies"],
  ] as const)("fails closed when a %s dependency edge cannot be resolved", (_label, field) => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-sbom-unresolved-"));
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({
      name: "sweep-test",
      version: "1.2.3",
    }), "utf8");
    writeFileSync(join(rootDir, "package-lock.json"), JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { [field]: { missing: "1.0.0" } },
      },
    }), "utf8");

    expect(() => buildReleaseSbomText({ rootDir, generatedAtUnixSeconds: 777 }))
      .toThrow("could not be resolved");
  });

  it.each([
    ["name", { name: "" }],
    ["version", { version: "^1.0.0" }],
    ["integrity", { integrity: "sha512-AAAA" }],
  ])("fails closed when a production component has no exact %s", (_label, override) => {
    const rootDir = mkdtempSync(join(tmpdir(), "sweep-release-sbom-invalid-component-"));
    writeFileSync(join(rootDir, "package.json"), JSON.stringify({
      name: "sweep-test",
      version: "1.2.3",
    }), "utf8");
    writeFileSync(join(rootDir, "package-lock.json"), JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { dependencies: { runtime: "1.0.0" } },
        "node_modules/runtime": {
          name: "runtime",
          version: "1.0.0",
          integrity: sha512Integrity(7),
          ...override,
        },
      },
    }), "utf8");

    expect(() => buildReleaseSbomText({ rootDir, generatedAtUnixSeconds: 777 }))
      .toThrow(/Production package .* is invalid/u);
  });
});
