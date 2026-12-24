import { describe, expect, it, vi } from "vitest";
import { watchPrivateCopies } from "./privClipboard.js";

const SECTION = { name: "the section" } as unknown as Node;
const TEXT = { isContentEditable: false };
const EDITOR = { isContentEditable: true };
const field = (selectionStart: number | null, selectionEnd: number | null, readOnly = false) => ({ selectionStart, selectionEnd, readOnly, isContentEditable: false });

/** What is selected on the page: `touches` the section, or something beside it only. */
const selected = (touches: boolean) => ({ isCollapsed: false, containsNode: (node: Node, partly = false) => touches && node === SECTION && partly });
const NOTHING = { ...selected(false), isCollapsed: true };
const PRIVATE = selected(true);
const BESIDE = selected(false);

interface Press {
  /** Whether React brought the event to the section, as it does for everything the section shows, also for a question it opens elsewhere on the page. */
  readonly through: boolean;
  readonly on: object;
  readonly selection: typeof NOTHING | null;
  /** An editor that fills the clipboard itself calls off the browser's own copying. */
  readonly byEditor?: boolean;
}

/** One copy or cut as the browser sends it, with the page's own listeners. Answers how often main was told. */
function told(type: "copy" | "cut", { through, on, selection, byEditor = false }: Press): number {
  const page = Object.assign(new EventTarget(), { getSelection: () => selection as unknown as Selection | null });
  const report = vi.fn();
  const watch = watchPrivateCopies(page as unknown as Document, SECTION, report);
  const event = Object.defineProperty(new Event(type, { cancelable: true }), "target", { value: on });
  if (byEditor) event.preventDefault();
  if (through) watch.through(event);
  page.dispatchEvent(event);
  return report.mock.calls.length;
}

describe("a copy in the private section", () => {
  it("is told to main once, whether the browser copied the selection or the editor did it itself", () => {
    expect(told("copy", { through: true, on: TEXT, selection: PRIVATE })).toBe(1);
    expect(told("copy", { through: true, on: EDITOR, selection: NOTHING, byEditor: true })).toBe(1);
  });

  it("is told from a question that the section opens elsewhere on the page", () => {
    expect(told("copy", { through: true, on: TEXT, selection: BESIDE })).toBe(1);
  });

  it("is told although the selection starts outside the section, as it does with the whole page selected", () => {
    expect(told("copy", { through: false, on: TEXT, selection: PRIVATE })).toBe(1);
  });

  it("is not told when nothing was selected: the clipboard still holds what the person had there", () => {
    expect(told("copy", { through: true, on: TEXT, selection: NOTHING })).toBe(0);
    expect(told("copy", { through: true, on: TEXT, selection: null })).toBe(0);
  });

  it("goes by a field's own selection", () => {
    expect(told("copy", { through: true, on: field(2, 7), selection: NOTHING })).toBe(1);
    expect(told("copy", { through: true, on: field(2, 2), selection: PRIVATE })).toBe(0);
  });

  it("goes by the page's selection in a field that has none of its own, such as a checkbox", () => {
    expect(told("copy", { through: true, on: field(null, null), selection: PRIVATE })).toBe(1);
    expect(told("copy", { through: true, on: field(null, null), selection: NOTHING })).toBe(0);
  });
});

describe("a cut in the private section", () => {
  it("is told when the text could be taken out", () => {
    expect(told("cut", { through: true, on: EDITOR, selection: PRIVATE })).toBe(1);
    expect(told("cut", { through: true, on: EDITOR, selection: NOTHING, byEditor: true })).toBe(1);
    expect(told("cut", { through: true, on: field(2, 7), selection: NOTHING })).toBe(1);
  });

  it("is not told for text that cannot be edited: the browser takes nothing, and another program's text stays on the clipboard", () => {
    expect(told("cut", { through: true, on: TEXT, selection: PRIVATE })).toBe(0);
    expect(told("cut", { through: true, on: field(2, 7, true), selection: NOTHING })).toBe(0);
    expect(told("cut", { through: false, on: TEXT, selection: PRIVATE })).toBe(0);
  });
});

describe("a copy beside the private section", () => {
  it("is nobody's business: the sidebar, or a field with a selection of its own", () => {
    expect(told("copy", { through: false, on: TEXT, selection: BESIDE })).toBe(0);
    expect(told("copy", { through: false, on: TEXT, selection: null })).toBe(0);
    expect(told("copy", { through: false, on: field(0, 4), selection: PRIVATE })).toBe(0);
  });

  it("is not told once the section is closed", () => {
    const page = Object.assign(new EventTarget(), { getSelection: () => PRIVATE as unknown as Selection });
    const report = vi.fn();
    watchPrivateCopies(page as unknown as Document, SECTION, report).stop();
    for (const type of ["copy", "cut"]) page.dispatchEvent(Object.defineProperty(new Event(type), "target", { value: EDITOR }));
    expect(report).not.toHaveBeenCalled();
  });

  it("is not taken for the section's after one that was", () => {
    const page = Object.assign(new EventTarget(), { getSelection: () => BESIDE as unknown as Selection });
    const report = vi.fn();
    const watch = watchPrivateCopies(page as unknown as Document, SECTION, report);
    const copy = () => Object.defineProperty(new Event("copy"), "target", { value: TEXT });
    const first = copy();
    watch.through(first);
    page.dispatchEvent(first);
    page.dispatchEvent(copy());
    expect(report).toHaveBeenCalledOnce();
  });
});
