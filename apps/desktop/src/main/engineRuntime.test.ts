import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IpcChannel } from "../shared/ipc.js";
import { ENGINE_RUNTIME_FILES, answerEngineRuntimeMissing, engineRuntimeMissing, fileVersionOf } from "./engineRuntime.js";

const SYSTEM32 = "C:\\Windows\\System32\\";

/** A file version as Windows keeps it: the first two numbers in one. */
const version = (major: number, minor: number) => (major << 16) | minor;

/** A Windows whose System32 holds the runtime of one version, without the files in `absent`. */
function windows(runtime: number, ...absent: string[]) {
  return {
    platform: "win32" as const,
    systemRoot: "C:\\Windows",
    version: (path: string) =>
      path.startsWith(SYSTEM32) && !absent.includes(path.slice(SYSTEM32.length)) ? runtime : null,
  };
}
const windowsWithout = (...absent: string[]) => windows(version(14, 44), ...absent);

describe("engineRuntimeMissing", () => {
  it("says so when a library either engine imports is not in System32", () => {
    expect(engineRuntimeMissing("onnxruntime", windowsWithout("msvcp140.dll"))).toBe(true);
    expect(engineRuntimeMissing("llama", windowsWithout("vcruntime140_1.dll"))).toBe(true);
  });

  it("answers no for a failure with the runtime present, so the usual message stays", () => {
    expect(engineRuntimeMissing("onnxruntime", windowsWithout())).toBe(false);
    expect(engineRuntimeMissing("llama", windowsWithout())).toBe(false);
  });

  it("holds each engine only to the libraries it imports", () => {
    const partial = windowsWithout("msvcp140_atomic_wait.dll");
    expect(engineRuntimeMissing("onnxruntime", partial)).toBe(true);
    expect(engineRuntimeMissing("llama", partial)).toBe(false);
  });

  it("says so for a runtime older than the engines run on, with every file there", () => {
    for (const engine of ["onnxruntime", "llama"] as const) {
      expect(engineRuntimeMissing(engine, windows(version(14, 39)))).toBe(true);
      expect(engineRuntimeMissing(engine, windows(version(14, 40)))).toBe(false);
    }
  });

  it("answers no on Linux and macOS, where no file is looked for", () => {
    for (const platform of ["linux", "darwin"] as const) {
      const looked: string[] = [];
      const version = (path: string) => {
        looked.push(path);
        return null;
      };
      expect(engineRuntimeMissing("onnxruntime", { platform, systemRoot: undefined, version })).toBe(false);
      expect(engineRuntimeMissing("llama", { platform, systemRoot: undefined, version })).toBe(false);
      expect(looked).toEqual([]);
    }
  });

  it("answers no when Windows does not say where it is installed", () => {
    expect(engineRuntimeMissing("llama", { ...windowsWithout("msvcp140.dll"), systemRoot: undefined })).toBe(false);
  });
});

describe("answerEngineRuntimeMissing", () => {
  it("answers for the engine the screen names", () => {
    const partial = windowsWithout("msvcp140_atomic_wait.dll");
    expect(answerEngineRuntimeMissing({ engine: "onnxruntime" }, partial)).toBe(true);
    expect(answerEngineRuntimeMissing({ engine: "llama" }, partial)).toBe(false);
  });

  it("refuses a payload that names no local engine", () => {
    for (const payload of [undefined, "llama", {}, { engine: "constructor" }, { engine: ["llama"] }]) {
      expect(() => answerEngineRuntimeMissing(payload, windowsWithout())).toThrow("Invalid IPC payload");
    }
  });
});

type Handler = (event: unknown, payload: unknown) => unknown;
const OWN_PAGE = "the app's own page";

/**
 * What `main/index.ts` registers for `engine:runtime-missing`. Importing that file starts
 * the app, so only the handler's own lines are compiled and run, with the function that
 * index.ts imports under that name and a sender check that knows one page.
 */
async function registeredHandler(): Promise<Handler> {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "index.ts"), "utf8");
  const [lines] = /ipcMain\.handle\(IpcChannel\.engineRuntimeMissing,.*?\n {2}\}\);/s.exec(source) ?? [];
  const [, from] = /import \{[^}]*\banswerEngineRuntimeMissing\b[^}]*\} from "([^"]+)";/.exec(source) ?? [];
  if (lines === undefined || from === undefined) throw new Error("main/index.ts registers no such handler");
  const { answerEngineRuntimeMissing: answer } = (await import(/* @vite-ignore */ from)) as Record<string, unknown>;

  const handlers = new Map<string, Handler>();
  const ipcMain = { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) };
  const assertTrustedSender = (event: unknown) => {
    if (event !== OWN_PAGE) throw new Error("untrusted sender");
  };
  // The argument is this repository's own file, never input.
  new Function("ipcMain", "IpcChannel", "assertTrustedSender", "answerEngineRuntimeMissing", ts.transpile(lines))(
    ipcMain,
    IpcChannel,
    assertTrustedSender,
    answer,
  );
  const handler = handlers.get("engine:runtime-missing");
  if (handler === undefined) throw new Error("the handler is registered on another channel");
  return handler;
}

describe("the handler of engine:runtime-missing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("looks in this computer's System32 for the libraries of the engine the page names", async () => {
    // A runtime of 14.44 without the one library that only ONNX Runtime imports.
    const library = Buffer.from([0xbd, 0x04, 0xef, 0xfe, 0x00, 0x00, 0x01, 0x00, 44, 0, 14, 0]);
    const systemRoot = mkdtempSync(join(tmpdir(), "nexus-engine-runtime-"));
    try {
      mkdirSync(join(systemRoot, "System32"));
      for (const file of ENGINE_RUNTIME_FILES.onnxruntime) {
        if (file !== "msvcp140_atomic_wait.dll") writeFileSync(join(systemRoot, "System32", file), library);
      }
      vi.stubEnv("SystemRoot", systemRoot);
      const handler = await registeredHandler();
      expect(handler(OWN_PAGE, { engine: "onnxruntime" })).toBe(process.platform === "win32");
      expect(handler(OWN_PAGE, { engine: "llama" })).toBe(false);
    } finally {
      rmSync(systemRoot, { recursive: true, force: true });
    }
  });

  it("answers no page but the app's own, and no payload without a local engine", async () => {
    const handler = await registeredHandler();
    expect(() => handler("another page", { engine: "llama" })).toThrow("untrusted sender");
    expect(() => handler(OWN_PAGE, { engine: "constructor" })).toThrow("Invalid IPC payload");
  });
});

/** The files of one folder that Windows loads as code, by their bytes. */
const binariesIn = (folder: string) =>
  readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.(dll|node)$/i.test(name))
    .map((name) => readFileSync(join(folder, name)).toString("latin1"));

/** The runtime's libraries named in the engine files of one folder, as their import tables spell them. */
function importedRuntimeFiles(folder: string): string[] {
  const names = binariesIn(folder).flatMap((bytes) => bytes.match(/(?:msvcp|vcruntime|vcomp|concrt)140\w*\.dll/gi) ?? []);
  return [...new Set(names.map((name) => name.toLowerCase()))].sort();
}

/**
 * Whether a folder's binaries lock mutexes that they do not set up through the runtime.
 * A runtime of 14.40 or newer takes those; an older one can end the process.
 */
function leavesMutexesToTheRuntime(folder: string): boolean {
  const binaries = binariesIn(folder);
  return binaries.some((bytes) => bytes.includes("_Mtx_lock")) && !binaries.some((bytes) => bytes.includes("_Mtx_init_in_situ"));
}

const packages = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "node_modules");
/** The folder holding a package's own dependencies, the engine's binaries among them. */
const beside = (name: string) => join(realpathSync(join(packages, name)), ...name.split("/").map(() => ".."));
const onnxruntime = join(beside("@huggingface/transformers"), "onnxruntime-node");

describe("ENGINE_RUNTIME_FILES", () => {
  it("lists what the packaged ONNX Runtime imports", () => {
    const folder = join(onnxruntime, "bin", "napi-v6", "win32", "x64");
    expect(importedRuntimeFiles(folder)).toEqual([...ENGINE_RUNTIME_FILES.onnxruntime].sort());
    expect(leavesMutexesToTheRuntime(folder)).toBe(true);
  });

  // The Windows binaries of llama.cpp are an optional package that only a Windows install has.
  const llama = join(beside("node-llama-cpp"), "@node-llama-cpp", "win-x64", "bins");
  it.skipIf(!existsSync(llama))("lists what the packaged llama.cpp imports", () => {
    expect(importedRuntimeFiles(llama)).toEqual([...ENGINE_RUNTIME_FILES.llama].sort());
    expect(leavesMutexesToTheRuntime(llama)).toBe(true);
  });
});

describe("fileVersionOf", () => {
  it("reads the version a Windows library carries", () => {
    const library = join(onnxruntime, "bin", "napi-v6", "win32", "x64", "onnxruntime.dll");
    const { version: released } = JSON.parse(readFileSync(join(onnxruntime, "package.json"), "utf8")) as { version: string };
    const [major = 0, minor = 0] = released.split(".").map(Number);
    expect(fileVersionOf(library)).toBe(version(major, minor));
  });

  it("answers null for a file that is not there and for one without a version", () => {
    expect(fileVersionOf(join(onnxruntime, "no-such.dll"))).toBeNull();
    expect(fileVersionOf(join(onnxruntime, "package.json"))).toBeNull();
  });
});
