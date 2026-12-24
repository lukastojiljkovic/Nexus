/**
 * Why a local engine did not start on Windows: is the Visual C++ runtime missing or too old?
 *
 * ONNX Runtime (voice, translation) and llama.cpp (the assistant) import Microsoft's
 * runtime libraries, which this app does not ship. Without them the engine's process
 * ends before it says anything, or reports that no binary fits, and neither names the
 * library: Windows answers "the specified module could not be found". So after a
 * failure, and only then, the files the engine imports are looked for where the
 * redistributable installs them. A file that is not there, or is too old for the
 * engine, is the reason; otherwise the failure is another one.
 */

import { readFileSync } from "node:fs";
import { win32 } from "node:path";
import { LOCAL_ENGINES, type LocalEngine } from "../shared/ipc.js";
import { asRecord } from "./ipcValidators.js";

/** The runtime libraries each engine's Windows binaries import. The test reads them out of the packages. */
export const ENGINE_RUNTIME_FILES: Record<LocalEngine, readonly string[]> = {
  onnxruntime: [
    "msvcp140.dll",
    "msvcp140_1.dll",
    "msvcp140_atomic_wait.dll",
    "vcruntime140.dll",
    "vcruntime140_1.dll",
  ],
  llama: ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"],
};

/**
 * The oldest runtime that is taken as good, 14.40, as `fileVersionOf` gives it.
 * Microsoft asks for a runtime at least as new as the tools a library was built with.
 * Since 14.40 the constructor of `std::mutex` is `constexpr`, and a library built that
 * way can end the process at its first lock on an older `msvcp140.dll` (Microsoft's STL
 * changelog, Visual Studio 2022 17.10).
 */
const OLDEST_RUNTIME = (14 << 16) | 40;

/** What the check reads from the system, so a test can stand in for a Windows without the runtime. */
export interface EngineRuntimeSystem {
  readonly platform: NodeJS.Platform;
  /** Where Windows is installed (`SystemRoot`). */
  readonly systemRoot: string | undefined;
  /** The version of the library at `path`, or `null` when it is not there. */
  version(path: string): number | null;
}

/** How `VS_FIXEDFILEINFO` begins: its signature and its own version, 1.0. */
const VERSION_BLOCK = Buffer.from([0xbd, 0x04, 0xef, 0xfe, 0x00, 0x00, 0x01, 0x00]);

/** A library's file version, its first two numbers in one (`dwFileVersionMS`); `null` without a file or a version. */
export function fileVersionOf(path: string): number | null {
  try {
    const bytes = readFileSync(path);
    const block = bytes.indexOf(VERSION_BLOCK);
    return block === -1 ? null : bytes.readUInt32LE(block + VERSION_BLOCK.length);
  } catch {
    return null;
  }
}

const thisSystem = (): EngineRuntimeSystem => ({
  platform: process.platform,
  systemRoot: process.env["SystemRoot"],
  version: fileVersionOf,
});

/** Whether a runtime library that `engine` needs is missing or too old. Always `false` off Windows. */
export function engineRuntimeMissing(engine: LocalEngine, system: EngineRuntimeSystem = thisSystem()): boolean {
  const { platform, systemRoot } = system;
  if (platform !== "win32" || systemRoot === undefined) return false;
  return ENGINE_RUNTIME_FILES[engine].some(
    (file) => (system.version(win32.join(systemRoot, "System32", file)) ?? 0) < OLDEST_RUNTIME,
  );
}

/** The answer to `engine:runtime-missing`, whose payload names the engine that failed. */
export function answerEngineRuntimeMissing(payload: unknown, system?: EngineRuntimeSystem): boolean {
  const { engine } = asRecord(payload);
  const known = LOCAL_ENGINES.find((name) => name === engine);
  if (known === undefined) throw new Error('Invalid IPC payload: "engine" is not a local engine.');
  return engineRuntimeMissing(known, system);
}
