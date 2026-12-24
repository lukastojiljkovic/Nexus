import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "../..");

/** Every `<a target="_blank">` in one file that leaves the click to the browser. */
function deadLinks(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === "a") {
      const names = node.attributes.properties.map((attribute) => attribute.name?.getText());
      if (names.includes("target") && !names.includes("onClick")) {
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        found.push(`${relative(SRC, path).replaceAll("\\", "/")}:${String(line)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("links to a new window", () => {
  // The window denies every new window (SEC-EL-03), so such a link does nothing
  // when it is clicked. `ExternalLink` is the control that opens an address.
  it("are never left to the browser", () => {
    const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".tsx"));
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap((name) => deadLinks(join(SRC, name)))).toEqual([]);
  });
});
