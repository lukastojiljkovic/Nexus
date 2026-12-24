import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RgbaImage } from "./imageOps.js";
import { createScanSession } from "./ocrSession.js";

/**
 * The session with the engine replaced by a double: the real worker needs a
 * DOM, and none exists in this test environment. Two things are pinned: an
 * abort ends the wait, stops the engine, and never starts a recognition that
 * nobody is waiting for; and a scan asks the engine for the lines it reads,
 * against the answer the real engine gave.
 */

const engine = vi.hoisted(() => ({
  recognize: vi.fn(),
  terminate: vi.fn(async () => undefined),
  create: vi.fn(),
}));

vi.mock("tesseract.js", () => ({
  OEM: { LSTM_ONLY: 1 },
  createWorker: engine.create,
}));
vi.mock("./canvasImage.js", () => ({ canvasFromPixels: () => null }));
vi.mock("./ocrAssets.js", () => ({
  OCR_ASSETS: { worker: "file:///app/ocr/worker.js", core: "file:///app/ocr/core/" },
}));

const image = { width: 1, height: 1, data: new Uint8ClampedArray(4) } as RgbaImage;

/**
 * What tesseract.js 7.0.0 answered for a picture with two lines of print, recorded from a run
 * of the real engine with the "eng" model of the downloadable pack. Left out: the boxes, the
 * words and the fields that came back as null. The engine fills `blocks` only for a caller who
 * asks for it in the THIRD argument, and answers `blocks: null` to everybody else.
 */
const RECORDED = {
  text: "Text read on a Mac\nSecond line 2026\n",
  confidence: 95,
  blocks: [
    {
      text: "Text read on a Mac\nSecond line 2026\n",
      confidence: 96,
      paragraphs: [
        {
          text: "Text read on a Mac\nSecond line 2026\n",
          confidence: 96,
          is_ltr: 1,
          lines: [
            { text: "Text read on a Mac\n", confidence: 95 },
            { text: "Second line 2026\n", confidence: 96 },
          ],
        },
      ],
    },
  ],
};

describe("createScanSession", () => {
  beforeEach(() => {
    engine.recognize.mockReset();
    engine.terminate.mockClear();
    engine.create.mockReset();
    engine.create.mockImplementation(async () => ({
      recognize: engine.recognize,
      terminate: engine.terminate,
    }));
  });

  it("ends a scan that is aborted while the engine recognises, and stops the engine", async () => {
    engine.recognize.mockReturnValue(new Promise(() => undefined));
    const session = createScanSession();
    const controller = new AbortController();

    const scan = session.recognize(image, ["eng"], () => undefined, controller.signal);
    await vi.waitFor(() => expect(engine.recognize).toHaveBeenCalledTimes(1));
    controller.abort();

    await expect(scan).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.terminate).toHaveBeenCalledTimes(1);
  });

  it("gives the lines the engine read, each with its confidence", async () => {
    engine.recognize.mockImplementation(
      async (_image: unknown, _options?: object, output: { blocks?: boolean } = {}) => ({
        data: output.blocks === true ? RECORDED : { ...RECORDED, blocks: null },
      }),
    );

    const outcome = await createScanSession().recognize(
      image,
      ["eng"],
      () => undefined,
      new AbortController().signal,
    );

    expect(outcome).toEqual({
      text: "Text read on a Mac\nSecond line 2026",
      // (95 + 96) / 2 = 95.5 -> 96
      confidence: 96,
      lines: [
        { text: "Text read on a Mac", confidence: 95, low: false },
        { text: "Second line 2026", confidence: 96, low: false },
      ],
      lowCount: 0,
    });
  });

  it("does not create an engine or recognise anything for a scan that is already cancelled", async () => {
    const session = createScanSession();
    const controller = new AbortController();
    controller.abort();

    await expect(
      session.recognize(image, ["eng"], () => undefined, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(engine.create).not.toHaveBeenCalled();
    expect(engine.recognize).not.toHaveBeenCalled();
  });
});
