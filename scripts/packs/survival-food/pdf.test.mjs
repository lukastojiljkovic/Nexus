import { describe, expect, it } from "vitest";

import {
  documentFindings,
  finishLines,
  pageBlocks,
  pageIsAmbiguous,
  tableFindings,
  tableGrid,
  toLines,
} from "./lib/pdf.mjs";

/**
 * The guide reader, on a table and on lines written out here. What it reads on a
 * real page is checked by the build, run by run and cell by cell, before it writes
 * a byte of pack. That check compares a cell with its own runs, so only a table
 * whose right columns are known shows a value that went into the wrong one.
 */
describe("a table on a page", () => {
  const page = {
    number: 1,
    lines: finishLines(
      toLines([
        item("Drying time by cut and tray", 100, 700),
        ...row(680, ["Cut", "Tray", "Below", "From 40", "Above"]),
        ...row(670, [null, null, "40 °C", "to 60 °C", "60 °C"]),
        ...row(650, ["Slices", "Upper", "9 h", "7", "5"]),
        ...row(630, ["Halves", "Lower", "12 h", null, "8"]),
        item("Turn the trays at half time.", 63, 590, 11.5),
      ]),
    ),
  };
  const furniture = { isFurniture: () => false };
  const blocks = pageBlocks(page, furniture, 11.5);
  const [table] = blocks.filter((block) => block.kind === "table");

  it("puts every value under its own column, past a wrapped header and an empty cell", () => {
    expect(blocks.map((block) => block.kind)).toEqual(["paragraph", "table", "paragraph"]);
    expect(tableGrid(table)).toEqual([
      ["Cut", "Tray", "Below 40 °C", "From 40 to 60 °C", "Above 60 °C"],
      ["Slices", "Upper", "9 h", "7", "5"],
      ["Halves", "Lower", "12 h", "", "8"],
    ]);
  });

  it("accounts for every run of the page, and names one that is lost", () => {
    expect(tableFindings(table)).toEqual([]);
    expect(documentFindings([page], furniture, blocks)).toEqual([]);
    const without = { ...table, cells: table.cells.map((cells, index) => (index === 1 ? cells.slice(0, 4) : cells)) };
    expect(tableFindings(without)).toEqual([{ rule: "lost-run", text: "5" }]);
  });
});

describe("the reader's two refusals", () => {
  it("refuses a page where a table line shares the page with prose inside the table's own band", () => {
    // Guide 1's reconstructed pages: the guide's author re-flowed the process
    // tables into the same area as the prose about them. A table header sitting
    // between two lines of a table is the shape; no honest page has it.
    const lines = [
      { y: 400, x: 100, height: 8.7, text: "StyleJar", items: [item("Style", 100, 400), item("Jar", 200, 400)] },
      { y: 380, x: 63, height: 13, text: "Example B: Dial-gauge Pressure Canner", items: [item("Example B", 63, 380, 13)] },
      { y: 370, x: 100, height: 8.7, text: "HotPints", items: [item("Hot", 100, 370), item("Pints", 200, 370)] },
    ];
    expect(pageIsAmbiguous({ lines }, 11.5)).toBe(true);
  });

  it("refuses a page whose text layer holds one table's caption twice", () => {
    // Guide 6's page 6-16 holds each of its tables twice, thirty points apart:
    // the printed page shows one of them. Which copy is the printed one is not
    // recoverable from the text layer, so the page is left unstructured.
    const caption = "Recommended process time for Pickled Beets in a boiling-water canner";
    const lines = [
      { y: 700, x: 107, height: 8.7, text: caption, items: [item(caption, 107, 700)] },
      { y: 520, x: 107, height: 8.7, text: caption, items: [item(caption, 107, 520)] },
    ];
    expect(pageIsAmbiguous({ lines }, 11.5)).toBe(true);
  });

  it("trusts a page whose two tables carry their own captions", () => {
    const lines = [
      {
        y: 700,
        x: 107,
        height: 8.7,
        text: "Recommended process time for Asparagus in a",
        items: [item("Recommended process time for Asparagus in a", 107, 700)],
      },
      { y: 690, x: 107, height: 8.7, text: "dial-gauge pressure canner", items: [item("dial-gauge pressure canner", 107, 690)] },
      {
        y: 500,
        x: 107,
        height: 8.7,
        text: "Recommended process time for Asparagus in a",
        items: [item("Recommended process time for Asparagus in a", 107, 500)],
      },
      { y: 490, x: 107, height: 8.7, text: "weighted-gauge pressure canner", items: [item("weighted-gauge pressure canner", 107, 490)] },
    ];
    expect(pageIsAmbiguous({ lines }, 11.5)).toBe(false);
  });
});

/** The runs of one table line, one per column that has a value. */
function row(y, values) {
  const columns = [100, 180, 250, 320, 400];
  return values.flatMap((value, index) => (value === null ? [] : [item(value, columns[index], y)]));
}

/** A glyph run, with the identity the reader gives it. */
function item(text, x, y, height = 8.7, width = text.length * 4) {
  return { id: `${String(x)}:${String(y)}:${text}`, text, x, y, width, height, eol: false };
}
