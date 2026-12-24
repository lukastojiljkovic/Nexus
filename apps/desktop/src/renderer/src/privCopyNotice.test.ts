import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrivStatus } from "../../shared/ipc.js";

vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("./drivenComponent.js")).hooks,
}));

import { drive } from "./drivenComponent.js";
import { PrivPage, PrivSection } from "./PrivPage.js";
import { strings } from "./strings.js";

/** The real page of the open section, a browser's copy event, and what the page then says about the text. */
const nexus = {
  privStatus: vi.fn(),
  privList: vi.fn(),
  privClipboardCopied: vi.fn(),
  privClipboardKeep: vi.fn(),
};
const OPEN = { setUp: true, unlocked: true } as PrivStatus;
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

async function openSection() {
  const page = drive(PrivPage, { profileId: "p", onNewRecoveryCode: () => undefined }, PrivSection);
  page.find("PrivSection");
  await settled();
  expect(page.find("PrivSection")).not.toBeNull();
  return page;
}
async function copy(): Promise<void> {
  document.dispatchEvent(new Event("copy"));
  await settled();
}

beforeEach(() => {
  for (const call of Object.values(nexus)) call.mockReset();
  nexus.privStatus.mockResolvedValue(OPEN);
  nexus.privList.mockResolvedValue([]);
  nexus.privClipboardKeep.mockResolvedValue(undefined);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { nexus, setTimeout, clearTimeout }));
  const selection = { isCollapsed: false, containsNode: (node: unknown) => (node as { className?: string }).className === "priv" };
  vi.stubGlobal("document", Object.assign(new EventTarget(), { getSelection: () => selection }));
});

describe("text copied out of the open private section", () => {
  const { notice, noticeStays, cancel } = strings.priv.clipboard;

  it("is told to main, and the page says that it will be cleared", async () => {
    nexus.privClipboardCopied.mockResolvedValue(true);
    const page = await openSection();
    expect(page.find("Toast")).toBeNull();
    await copy();
    expect(nexus.privClipboardCopied).toHaveBeenCalledOnce();
    const toast = page.find("Toast");
    expect(toast).toMatchObject({ message: notice, undo: { label: cancel } });
    (toast?.undo as { onUndo: () => void }).onUndo();
    await settled();
    expect(nexus.privClipboardKeep).toHaveBeenCalledOnce();
    expect(page.find("Toast")).toBeNull();
  });

  it.each([
    ["main did not recognise it", () => nexus.privClipboardCopied.mockResolvedValue(false)],
    ["main does not answer", () => nexus.privClipboardCopied.mockRejectedValue(new Error("no answer"))],
  ])("is said to stay when %s, with nothing to call off", async (_when, answer) => {
    answer();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = await openSection();
    await copy();
    expect(page.find("Toast")).toMatchObject({ message: noticeStays, undo: undefined });
  });

  // The question before a note is deleted stands elsewhere in the document, and only React brings its events to the section.
  it.each([
    ["copy", "onCopy"],
    ["cut", "onCut"],
  ])("is told to main for a %s in what the section opens elsewhere on the page", async (type, handler) => {
    nexus.privClipboardCopied.mockResolvedValue(true);
    const selection = { isCollapsed: false, containsNode: () => false };
    Object.assign(document, { getSelection: () => selection, isContentEditable: true });
    const page = await openSection();
    const event = new Event(type);
    const section = page.find("div", { className: "priv" });
    (section?.[handler] as ((event: unknown) => void) | undefined)?.({ nativeEvent: event });
    document.dispatchEvent(event);
    await settled();
    expect(nexus.privClipboardCopied).toHaveBeenCalledOnce();
    expect(page.find("Toast")).toMatchObject({ message: notice });
  });

  it("is not watched any more once the section is closed", async () => {
    const page = await openSection();
    nexus.privStatus.mockResolvedValue({ ...OPEN, unlocked: false });
    window.dispatchEvent(new Event("focus"));
    await settled();
    expect(page.find("PrivSection")).toBeNull();
    await copy();
    expect(nexus.privClipboardCopied).not.toHaveBeenCalled();
  });
});
