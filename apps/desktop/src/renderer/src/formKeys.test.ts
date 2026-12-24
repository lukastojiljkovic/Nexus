import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * A form that edits a row copies the row into its fields when it is mounted, and
 * reads the row's id when it saves. When the page can point an open form at
 * another row, React keeps the mounted form: its fields still hold the first
 * row's text, and Save writes them over the second. A `key` per row makes it a
 * form of its own, so this reads the source of every view: a component that fills
 * its state from a prop whose `id` it also reads, and is given that prop out of
 * the page's own state, has to have one.
 */
const sources = import.meta.glob(["./**/*.tsx", "../../modules/**/*.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

function walk(node: ts.Node, visit: (each: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/** The names an expression reads, those of the properties left out. */
function namesIn(node: ts.Node): Set<string> {
  const names = new Set<string>();
  walk(node, (each) => {
    if (!ts.isIdentifier(each)) return;
    if (ts.isPropertyAccessExpression(each.parent) && each.parent.name === each) return;
    names.add(each.text);
  });
  return names;
}

const isStateCall = (node: ts.Node | undefined): node is ts.CallExpression =>
  node !== undefined && ts.isCallExpression(node) && node.expression.getText() === "useState";

/** The state a component declares: `x` of every `const [x, setX] = useState(…)`. */
function stateOf(component: ts.Node): Set<string> {
  const state = new Set<string>();
  walk(component, (node) => {
    if (!ts.isVariableDeclaration(node) || !isStateCall(node.initializer) || !ts.isArrayBindingPattern(node.name)) return;
    const [value] = node.name.elements;
    if (value !== undefined && ts.isBindingElement(value)) state.add(value.name.getText());
  });
  return state;
}

/** The rows a component edits: the props it fills its state from when it is mounted, and whose `id` it reads. */
function rowsKeptInState(component: ts.FunctionDeclaration): Set<string> {
  const props = component.parameters[0]?.name;
  if (props === undefined || !ts.isObjectBindingPattern(props)) return new Set();
  const kept = new Set<string>();
  const byId = new Set<string>();
  walk(component, (node) => {
    if (isStateCall(node)) for (const argument of node.arguments) for (const name of namesIn(argument)) kept.add(name);
    if (ts.isPropertyAccessExpression(node) && node.name.text === "id") byId.add(node.expression.getText());
  });
  return new Set(props.elements.map((each) => each.name.getText()).filter((name) => kept.has(name) && byId.has(name)));
}

function unkeyed(name: string, text: string): string[] {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const components = source.statements.filter(ts.isFunctionDeclaration);
  const kept = new Map(components.map((each) => [each.name?.text ?? "", rowsKeptInState(each)]));
  const found: string[] = [];
  for (const component of components) {
    const state = stateOf(component);
    walk(component, (node) => {
      if (!ts.isJsxSelfClosingElement(node) && !ts.isJsxOpeningElement(node)) return;
      const fields = kept.get(node.tagName.getText());
      if (fields === undefined || fields.size === 0) return;
      const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
      if (attributes.some((each) => each.name.getText() === "key")) return;
      for (const each of attributes) {
        if (!fields.has(each.name.getText()) || each.initializer === undefined) continue;
        if (![...namesIn(each.initializer)].some((read) => state.has(read))) continue;
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${name}:${line + 1} ${node.tagName.getText()} ${each.getText()}`);
      }
    });
  }
  return found;
}

const page = (form: string, save = "update(row.id, name)"): string => `
  function Page() {
    const [editing, setEditing] = useState(null);
    return <>${form}<Row row={editing} /></>;
  }
  function Form({ row, onClose }) {
    const [name, setName] = useState(row?.name ?? "");
    return <TextField value={name} onBlur={() => ${save}} />;
  }
  function Row({ row }) {
    return <span>{row.name}</span>;
  }`;

describe("a form that is filled from the row it edits", () => {
  it("is found without a key when the page can give it another row", () => {
    expect(unkeyed("view.tsx", page('<Form row={editing === "new" ? null : editing} />'))).toHaveLength(1);
  });

  it.each([
    ["with a key", "<Form key={editing.id} row={editing} />"],
    ["for a new row alone", "<Form row={null} onClose={() => setEditing(null)} />"],
  ])("is let be %s", (_how, form) => {
    expect(unkeyed("view.tsx", page(form))).toEqual([]);
  });

  it("is let be when it only starts from the value, and saves no row by its id", () => {
    expect(unkeyed("view.tsx", page("<Form row={editing} />", "onName(name)"))).toEqual([]);
  });

  it("has a key in every view", () => {
    expect(Object.entries(sources).flatMap(([path, text]) => unkeyed(path, text))).toEqual([]);
  });
});
