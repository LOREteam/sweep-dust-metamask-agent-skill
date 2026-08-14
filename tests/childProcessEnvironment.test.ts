import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const childProcessFunctions = new Set([
  "execFile",
  "execFileSync",
  "exec",
  "execSync",
  "fork",
  "spawn",
  "spawnSync",
]);

describe("test child-process environment boundary", () => {
  it("requires every direct child-process call to provide an explicit environment", () => {
    const testRoot = join(process.cwd(), "tests");
    const violations: string[] = [];
    for (const path of testFiles(testRoot)) {
      const sourceText = readFileSync(path, "utf8");
      const source = ts.createSourceFile(path, sourceText, ts.ScriptTarget.Latest, true);
      const importedNames = importedChildProcessNames(source);
      visit(source, (call) => {
        if (!ts.isIdentifier(call.expression) || !importedNames.has(call.expression.text)) {
          return;
        }
        const options = call.arguments.at(-1);
        if (!options || !ts.isObjectLiteralExpression(options) || !hasEnvironmentProperty(options)) {
          const location = source.getLineAndCharacterOfPosition(call.getStart(source));
          violations.push(`${relative(process.cwd(), path)}:${location.line + 1}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});

function testFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return testFiles(path);
    }
    return entry.isFile() && entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

function importedChildProcessNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement)
      || statement.moduleSpecifier.getText(source).replaceAll(/["']/gu, "") !== "node:child_process"
      || !statement.importClause?.namedBindings
      || !ts.isNamedImports(statement.importClause.namedBindings)
    ) {
      continue;
    }
    for (const element of statement.importClause.namedBindings.elements) {
      if (childProcessFunctions.has(element.propertyName?.text ?? element.name.text)) {
        names.add(element.name.text);
      }
    }
  }
  return names;
}

function visit(node: ts.Node, inspect: (call: ts.CallExpression) => void): void {
  if (ts.isCallExpression(node)) {
    inspect(node);
  }
  node.forEachChild((child) => visit(child, inspect));
}

function hasEnvironmentProperty(options: ts.ObjectLiteralExpression): boolean {
  return options.properties.some((property) => {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) {
      return false;
    }
    return property.name.getText().replaceAll(/["']/gu, "") === "env";
  });
}
