import { describe, expect, it } from "vitest";

/**
 * What is typed into a form of this page is nowhere else until it is stored. A
 * form that closes as it sends loses that when the write is refused, for example
 * one whose date was emptied, so each of them closes in `save`, once the write
 * has landed. A run that goes well does not show the difference, so this reads
 * the source.
 */
const [page = ""] = Object.values(
  import.meta.glob("./Page.tsx", { query: "?raw", import: "default", eager: true }),
) as string[];

function sourceOf(component: string): string {
  const source = new RegExp(`^function ${component}\\([^]*?^}\\r?$`, "m").exec(page)?.[0];
  if (source === undefined) throw new Error(`${component} is not in the page`);
  return source;
}

const FORMS = ["VisitForm", "VenueForm", "PlanForm", "EntryForm"];

it("names every form the page has", () => {
  const drawn = [...page.matchAll(/^function (\w+Form)\(/gm)].map((each) => each[1]);
  expect(drawn).toEqual(FORMS);
});

describe.each(FORMS)("%s", (component) => {
  it("is closed by the write that landed, and by nothing before it", () => {
    const source = sourceOf(component);
    expect(source).not.toMatch(/\bonClose\(\)/);
    expect(source.match(/\brun\(/g)).toHaveLength(1);
    expect(source).toMatch(/void save\(\s*\(\) =>\s*run\(/);
  });
});
