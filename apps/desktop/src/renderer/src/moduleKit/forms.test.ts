import { describe, expect, it } from "vitest";
import { createFormSave, type SaveState } from "./forms.js";

/** A write the test answers by hand, recording each call. */
function manualWrite() {
  const answers: ((landed: boolean) => void)[] = [];
  const write = (): Promise<boolean> =>
    new Promise((resolve) => {
      answers.push(resolve);
    });
  return { answers, write };
}

/** A form as the page holds it: what its Save published, and how often it was cleared or closed. */
function form() {
  const published: SaveState[] = [];
  let landed = 0;
  const save = createFormSave((state) => published.push(state));
  return { save, published, landed: () => landed, onLanded: () => (landed += 1) };
}

describe("a form's save", () => {
  it("clears or closes the form only once the write has landed, and sends one write at a time", async () => {
    const { answers, write } = manualWrite();
    const { save, published, landed, onLanded } = form();
    const saving = save.save(write, onLanded);
    expect(published).toEqual([{ busy: true, failed: false }]);
    expect(landed()).toBe(0);
    // A second press while the first write is in flight sends nothing.
    await save.save(write, onLanded);
    expect(answers).toHaveLength(1);
    answers[0]?.(true);
    await saving;
    expect(landed()).toBe(1);
    expect(published.at(-1)).toEqual({ busy: false, failed: false });
  });

  it("keeps what was typed when the write does not land, says so, and may be sent again", async () => {
    const { answers, write } = manualWrite();
    const { save, published, landed, onLanded } = form();
    const saving = save.save(write, onLanded);
    answers[0]?.(false);
    await saving;
    expect(landed()).toBe(0);
    expect(published.at(-1)).toEqual({ busy: false, failed: true });
    const again = save.save(write, onLanded);
    expect(published.at(-1)).toEqual({ busy: true, failed: false });
    answers[1]?.(true);
    await again;
    expect(landed()).toBe(1);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("the bridge went away"))],
    [
      "throws before it answers",
      () => {
        throw new Error("there is no bridge");
      },
    ],
  ])("treats a write that %s as one that did not land, so the form is never held for good", async (_how, write) => {
    const { save, published, landed, onLanded } = form();
    await save.save(write, onLanded);
    expect(landed()).toBe(0);
    expect(published.at(-1)).toEqual({ busy: false, failed: true });
  });

  it("closes at once, and sends nothing, when the form changed nothing", async () => {
    const { save, published, landed, onLanded } = form();
    await save.save(null, onLanded);
    expect(landed()).toBe(1);
    expect(published).toEqual([]);
  });

  it("does nothing with an answer that comes after its form has gone, so it cannot close the next form", async () => {
    const { answers, write } = manualWrite();
    const { save, published, landed, onLanded } = form();
    const saving = save.save(write, onLanded);
    save.detach();
    answers[0]?.(true);
    await saving;
    expect(landed()).toBe(0);
    expect(published).toEqual([{ busy: true, failed: false }]);
  });

  it("works again once attached again, as React's second mount in StrictMode does", async () => {
    const { answers, write } = manualWrite();
    const { save, landed, onLanded } = form();
    save.detach();
    save.attach();
    const saving = save.save(write, onLanded);
    answers[0]?.(true);
    await saving;
    expect(landed()).toBe(1);
  });
});
