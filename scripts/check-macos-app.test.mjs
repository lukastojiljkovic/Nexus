import { afterEach, describe, expect, it, vi } from "vitest";

import { mainProcesses, outcome, Program, restarted, theOnlyDmg, unwantedItems } from "./check-macos-app.mjs";

describe("outcome", () => {
  it("passes only when every part ran and every part passed", () => {
    expect(outcome([{ part: "signature", problems: [] }, { part: "start", problems: [] }], ["signature", "start"])).toEqual({
      code: 0,
      lines: ["ok      signature", "ok      start"],
    });
  });

  it("fails on one problem and still names the parts after it", () => {
    const result = outcome(
      [{ part: "signature", problems: ["code 1: a sealed resource is missing"] }, { part: "start", problems: [] }],
      ["signature", "start"],
    );
    expect(result.code).toBe(1);
    expect(result.lines).toEqual(["FAILED  signature: code 1: a sealed resource is missing", "ok      start"]);
  });

  it("fails when a part that belongs to the check never answered", () => {
    expect(outcome([{ part: "signature", problems: [] }], ["signature", "start"])).toEqual({
      code: 1,
      lines: ["ok      signature", "FAILED  start: did not run"],
    });
  });

  it("fails when nothing was asked for", () => {
    expect(outcome([], []).code).toBe(1);
  });
});

describe("theOnlyDmg", () => {
  it("answers the one dmg of a folder", () => {
    expect(theOnlyDmg(["latest-mac.yml", "Nexus-3.0.1-arm64.dmg", "Nexus-3.0.1-arm64.dmg.blockmap"])).toBe("Nexus-3.0.1-arm64.dmg");
  });

  it("refuses none and refuses several, because the others would leave unchecked", () => {
    expect(() => theOnlyDmg(["latest-mac.yml"])).toThrow(/found 0/);
    expect(() => theOnlyDmg(["a.dmg", "b.dmg"])).toThrow(/found 2/);
  });
});

describe("restarted", () => {
  it("wants one copy, and a new one", () => {
    expect(restarted([501], [612])).toBe(true);
    expect(restarted([501], [501])).toBe(false);
    expect(restarted([501], [501, 612])).toBe(false);
    expect(restarted([501], [])).toBe(false);
  });
});

describe("unwantedItems", () => {
  it("finds the reloads and the developer tools of a default menu, and nothing in a plain one", () => {
    expect(unwantedItems(["Reload", "Force Reload", "Toggle Developer Tools", "Actual Size"])).toHaveLength(3);
    expect(unwantedItems(["About Nexus", "Quit Nexus", "Copy", "Zoom In", "Toggle Full Screen", "Minimize"])).toEqual([]);
  });
});

describe("a question to the program's page", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is answered at once when the program goes away, before it or in the middle of it", async () => {
    const sockets = [];
    vi.stubGlobal("fetch", async () => ({ json: async () => [{ type: "page", url: "file:///app/index.html", webSocketDebuggerUrl: "ws://127.0.0.1" }] }));
    vi.stubGlobal(
      "WebSocket",
      class extends EventTarget {
        constructor() {
          super();
          sockets.push(this);
          queueMicrotask(() => this.dispatchEvent(new Event("open")));
        }
        send() {}
      },
    );
    const program = new Program("/tmp/check/Nexus.app");
    await program.attach();
    const asked = program.page("return 1");
    sockets[0].dispatchEvent(new Event("close"));
    await expect(asked).rejects.toThrow("the program is gone");
    await expect(program.page("return 1")).rejects.toThrow("the program is gone");
  });
});

describe("mainProcesses", () => {
  const list = [
    "  501 /tmp/check/Nexus.app/Contents/MacOS/Nexus --remote-debugging-port=9333",
    "  502 /tmp/check/Nexus.app/Contents/Frameworks/Nexus Helper.app/Contents/MacOS/Nexus Helper --type=gpu-process",
    "  503 /tmp/check/Nexus.app/Contents/Frameworks/Nexus Helper (Renderer).app/Contents/MacOS/Nexus Helper (Renderer) --type=renderer",
    "  504 /Applications/Other.app/Contents/MacOS/Nexus",
    "  505 grep /tmp/check/Nexus.app/Contents/MacOS/Nexus",
  ].join("\n");

  it("finds the program itself, not its helpers and not another copy", () => {
    expect(mainProcesses(list, "/tmp/check/Nexus.app")).toEqual([501]);
  });

  it("answers an empty list once the program has ended", () => {
    expect(mainProcesses("  504 /Applications/Other.app/Contents/MacOS/Nexus", "/tmp/check/Nexus.app")).toEqual([]);
  });
});
