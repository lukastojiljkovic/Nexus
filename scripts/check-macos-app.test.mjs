import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/** What the commands of a Mac answer in these tests, by name. */
const commands = vi.hoisted(() => ({ calls: [], answer: () => ({ status: 0 }) }));
vi.mock("node:child_process", () => ({
  spawnSync: (command, args) => {
    commands.calls.push([command, ...args]);
    return { stdout: "", stderr: "", ...commands.answer(command, args) };
  },
}));
// The waits stay in their order and last no time.
vi.mock("node:timers/promises", () => ({ setTimeout: (ms, value) => new Promise((done) => setTimeout(done, Math.min(ms, 20) / 4, value)) }));

import { literal, main, mainProcesses, outcome, PARTS, Program, restarted, theOnlyDmg, unwantedItems } from "./check-macos-app.mjs";

describe("literal", () => {
  it("reads back as the same value and carries nothing that ends a script or a line", () => {
    const value = ["</script>", "a \"quoted\" word", "line\u2028and\u2029page"];
    const source = literal(value);
    expect(source).not.toMatch(/[<>\u2028\u2029]/);
    expect(JSON.parse(source)).toEqual(value);
  });
});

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

describe("the part signature", () => {
  const verify = (status) => {
    commands.calls.length = 0;
    commands.answer = () => ({ status, stderr: status === 0 ? "" : "a sealed resource is missing or invalid" });
    return PARTS.signature({ app: "/tmp/check/Nexus.app" });
  };

  it("asks codesign for the whole app, with everything inside it, by the strict rules", () => {
    expect(verify(0)).toEqual([]);
    expect(commands.calls).toEqual([["codesign", "--verify", "--deep", "--strict", "--verbose=2", "/tmp/check/Nexus.app"]]);
  });

  it("passes on what codesign says about a damaged app, and a codesign that is not there is no pass", () => {
    expect(verify(1)).toEqual(["codesign answers 1: a sealed resource is missing or invalid"]);
    expect(verify(null)).toHaveLength(1);
  });
});

describe("the whole check", () => {
  const work = mkdtempSync(join(tmpdir(), "check-of-the-check-"));
  const platform = process.platform;
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    process.exitCode = undefined;
    rmSync(work, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("goes through every part although the ones before it failed, and ends the step red", async () => {
    const written = vi.spyOn(console, "log").mockImplementation(() => {});
    Object.defineProperty(process, "platform", { value: "darwin" });
    // A Mac on which nothing works but taking the app out of the dmg.
    commands.answer = (command, args) => {
      if (command === "hdiutil" && args[0] === "attach") mkdirSync(join(args.at(-1), "Nexus.app"), { recursive: true });
      return { status: ["hdiutil", "ditto", "sw_vers"].includes(command) ? 0 : 1 };
    };
    const dmg = join(work, "Nexus-3.0.1-arm64.dmg");
    writeFileSync(dmg, "");
    await main(["--dmg", dmg, "--report", join(work, "report")]);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(readFileSync(join(work, "report", "results.json"), "utf8")).map(({ part }) => part)).toEqual(Object.keys(PARTS));
    expect(written.mock.calls.flat().join("\n").match(/^FAILED /gm)).toHaveLength(Object.keys(PARTS).length);
    expect(existsSync(dmg)).toBe(true);
  });
});

describe("what the check asks of the program", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const listed = (text) => text.split(",").filter((part) => part.trim() !== "");

  it("is asked with the arguments that the program's bridge takes", () => {
    const bridge = read("../apps/desktop/src/preload/index.ts");
    const calls = [...read("./check-macos-app.mjs").matchAll(/window\.nexus\.(\w+)\(((?:[^()]|\([^()]*\))*)\)/g)];
    expect(calls.map(([, name]) => name)).toContain("privSetup");
    const wrong = calls.flatMap(([call, name, given]) => {
      const takes = listed(new RegExp(`^ {2}${name}: \\(([^)]*)\\) =>`, "m").exec(bridge)?.[1] ?? "not there, not there");
      const needed = takes.filter((parameter) => !parameter.includes("="));
      const count = listed(given).length;
      return count < needed.length || count > takes.length ? [`${call}: takes ${takes.join(",")}`] : [];
    });
    expect(wrong).toEqual([]);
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
        // The window is open once the page has the bridge. Every question after that one stays without an answer.
        send(text) {
          const { id } = JSON.parse(text);
          if (id === 1) this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result: { result: { value: true } } }) }));
        }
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

describe("the program's window", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A program whose window the port lists under its address from the start. `pageAt` answers the page that is in it at a question, counted from 0. */
  const windowWith = (pageAt) => {
    commands.answer = () => ({ status: 0 });
    vi.stubGlobal("fetch", async () => ({ json: async () => [{ type: "page", url: "file:///app/index.html", webSocketDebuggerUrl: "ws://127.0.0.1" }] }));
    let asked = 0;
    const reloads = [];
    vi.stubGlobal(
      "WebSocket",
      class extends EventTarget {
        constructor() {
          super();
          queueMicrotask(() => this.dispatchEvent(new Event("open")));
        }
        async send(text) {
          const { id, method, params } = JSON.parse(text);
          let result = {};
          if (method === "Page.reload") reloads.push(asked);
          else {
            const { window, href } = pageAt(asked, reloads[0]);
            asked += 1;
            const answer = new Function("window", "location", "document", `return ${params.expression}`);
            result = await answer(window, { href }, { readyState: "complete" }).then(
              (value) => ({ result: { value } }),
              (error) => ({ exceptionDetails: { exception: { description: String(error) } } }),
            );
          }
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result }) }));
        }
      },
    );
    return new Program("/tmp/check/Nexus.app");
  };
  const empty = { href: "about:blank", window: {} };
  const app = () => ({ href: "file:///app/index.html", window: { nexus: { getAuthStatus: async () => ({ state: "locked" }) } } });

  it("is open once its page has the bridge, because the port lists it while the empty first page is still in it", async () => {
    const page = app();
    const program = windowWith((question) => (question < 5 ? empty : page));
    await program.open();
    expect(await program.page("return (await window.nexus.getAuthStatus()).state")).toBe("locked");
  });

  it("is a failure with a name and an end when its page never gets the bridge", async () => {
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
    const program = windowWith(() => empty);
    await expect(program.open()).rejects.toThrow("the program's page has no window.nexus after 30 seconds, it is about:blank");
  });

  it("is loaded again once the new page is in it, not while the old one still answers", async () => {
    const [before, after] = [app(), app()];
    before.window.typed = "in the old page";
    const program = windowWith((question, reloadedAt) => (reloadedAt === undefined || question < reloadedAt + 3 ? before : after));
    await program.open();
    await program.reload();
    expect(await program.page("return window.typed ?? null")).toBeNull();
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
