import { EventEmitter } from "node:events";

import type { UtilityProcess } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createVoiceHost } from "./host.js";

/** A utility process that swallows what it is sent, and stops when a test says so. */
class SilentWorker extends EventEmitter {
  postMessage(): void {
    // Nothing here answers: the test is about how the worker is started.
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the voice worker's host", () => {
  it("starts every worker with ONNX Runtime's telemetry off, and the rest of the environment inherited", async () => {
    vi.stubEnv("NEXUS_TEST_INHERITED", "kept");
    const workers: SilentWorker[] = [];
    // Two values and never the whole environment: a failing assertion prints what it compares.
    const started: unknown[] = [];
    const host = createVoiceHost("worker.js", (_modulePath, _args, { env }) => {
      const worker = new SilentWorker();
      workers.push(worker);
      started.push([env["ORT_DISABLE_TELEMETRY"], env["NEXUS_TEST_INHERITED"]]);
      return worker as unknown as UtilityProcess;
    });
    const first = host.run({ id: 1, type: "dispose" });
    workers[0]!.emit("exit", 1);
    await expect(first).resolves.toMatchObject({ type: "failed", code: "no-worker" });
    void host.run({ id: 2, type: "dispose" });

    expect(started).toEqual([
      ["1", "kept"],
      ["1", "kept"],
    ]);
  });
});
