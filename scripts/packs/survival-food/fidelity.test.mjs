import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseHtml, selectMain, textContent, toMarkdown } from "./lib/html.mjs";
import { normalise, stripMarkup } from "./lib/text.mjs";

/**
 * The pack's central promise, on the fixture: what the article says is what the
 * source says. The article's text, with its markup stripped, equals the page's own
 * DOM text.
 *
 * The build checks that over the real sources before it writes a byte of pack, and
 * for the guides two things more, which the text alone cannot show: that every
 * table cell holds the glyph runs printed in it, and that every glyph run of a page
 * is in exactly one block.
 */
const HERE = dirname(fileURLToPath(import.meta.url));

describe("the FSIS power-outage page", () => {
  const root = parseHtml(readFileSync(join(HERE, "fixtures", "fsis-power-outage.html"), "utf8"));
  const main = selectMain(root);
  const markdown = toMarkdown(main, { url: "https://www.fsis.usda.gov/x" });

  it("emits the page's own text, and nothing else", () => {
    expect(normalise(stripMarkup(markdown))).toBe(normalise(textContent(main)));
  });

  it("keeps the quantity in a list item whole", () => {
    // The page wraps this item across two lines of HTML source; the check above
    // is exact, so a missing or doubled space would have failed it already. This
    // one names the sentence, because that is what a reader would miss.
    expect(normalise(stripMarkup(markdown))).toContain(
      "Make sure the refrigerator temperature is at 40 °F or below and the freezer is at 0°F or below.",
    );
  });
});
