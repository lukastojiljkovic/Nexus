import { describe, expect, it, vi } from "vitest";
import { deferClose } from "./deferredClose.js";

function window(owes = true) {
  const state = { owes };
  let finish = (): void => {};
  const work = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const close = vi.fn();
  const onClose = deferClose({ owes: () => state.owes, work, close });
  /** A close as the system sends it. Answers whether the window goes. */
  const press = (): boolean => {
    let goes = true;
    onClose({ preventDefault: () => { goes = false; } });
    return goes;
  };
  return { state, press, work, close, finish: () => finish() };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

describe("a window that has work to do before it closes", () => {
  it("stays until the work is done, then closes itself", async () => {
    const w = window();
    expect(w.press()).toBe(false);
    await turn();
    expect(w.close).not.toHaveBeenCalled();
    w.finish();
    await turn();
    expect(w.close).toHaveBeenCalledOnce();
    expect(w.press()).toBe(true);
  });

  it("stays for a second press while the work still runs, and does the work once", async () => {
    const w = window();
    w.press();
    expect(w.press()).toBe(false);
    expect(w.press()).toBe(false);
    w.finish();
    await turn();
    expect(w.work).toHaveBeenCalledOnce();
    expect(w.close).toHaveBeenCalledOnce();
  });

  it("stays while the work runs although nothing is owed any more, as when the account locks in the meantime", async () => {
    const w = window();
    w.press();
    w.state.owes = false;
    expect(w.press()).toBe(false);
    w.finish();
    await turn();
    expect(w.close).toHaveBeenCalledOnce();
  });

  it("closes although the work failed", async () => {
    const close = vi.fn();
    const onClose = deferClose({ owes: () => true, work: () => Promise.reject(new Error("no")), close });
    onClose({ preventDefault: () => {} });
    await turn();
    expect(close).toHaveBeenCalledOnce();
  });

  it("goes at once when it owes nothing", () => {
    const w = window(false);
    expect(w.press()).toBe(true);
    expect(w.work).not.toHaveBeenCalled();
  });
});
