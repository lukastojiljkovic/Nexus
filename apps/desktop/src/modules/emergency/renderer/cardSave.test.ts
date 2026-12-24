import { expect, it } from "vitest";

/**
 * What is typed into the card's form is nowhere else until it is stored, so a
 * refused write must leave the form open. A run that goes well does not show the
 * difference, so this reads the source of the form and of the page that draws it.
 */
const { "./CardForm.tsx": form = "", "./Page.tsx": page = "" } = import.meta.glob(
  ["./CardForm.tsx", "./Page.tsx"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

it("the card's form is closed by the write that landed, and by nothing before it", () => {
  expect(form.match(/\bonClose\(\)/g)).toBeNull();
  expect(form.match(/\bsave\(.*;/g)).toEqual(["save(() => onSave(cardFieldsOf(draft)), onClose);"]);
  const drawn = /<CardForm\b[^]*?\/>/.exec(page)?.[0];
  expect(drawn?.match(/\w+=.*setEditing\(.*/g)).toEqual(["onClose={() => setEditing(false)}"]);
});
