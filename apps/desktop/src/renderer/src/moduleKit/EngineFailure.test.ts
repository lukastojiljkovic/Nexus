import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { strings } from "../strings.js";
import { EngineFailureText, VISUAL_CPP_PAGE, askEngineRuntimeMissing } from "./EngineFailure.js";

const USUAL = "The usual message.";

function drawn(missing: boolean | null): string {
  return renderToStaticMarkup(createElement(EngineFailureText, { missing, message: USUAL }));
}

describe("EngineFailureText", () => {
  it("names the missing package and offers Microsoft's page when the runtime is missing", () => {
    const html = drawn(true);
    expect(html).toContain(strings.engines.runtimeMissing);
    const button = /<button[^>]*>[^<]*<\/button>/.exec(html)?.[0] ?? "";
    expect(button).toContain(`title="${VISUAL_CPP_PAGE}"`);
    expect(button).toContain(`>${strings.engines.runtimePage}</button>`);
    expect(html).not.toContain(USUAL);
  });

  it("keeps the usual message, and no button, for every other failure", () => {
    expect(drawn(false)).toBe(`<span>${USUAL}</span>`);
  });

  it("draws nothing until the answer is known, so one failure is not announced twice", () => {
    expect(drawn(null)).toBe("");
  });

  it("links to Microsoft over https", () => {
    const page = new URL(VISUAL_CPP_PAGE);
    expect(page.protocol).toBe("https:");
    expect(page.hostname).toBe("learn.microsoft.com");
  });
});

describe("askEngineRuntimeMissing", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks main about the engine that failed", async () => {
    const engineRuntimeMissing = vi.fn(async (engine: string) => engine === "llama");
    vi.stubGlobal("window", { nexus: { engineRuntimeMissing } });
    expect(await askEngineRuntimeMissing("llama")).toBe(true);
    expect(await askEngineRuntimeMissing("onnxruntime")).toBe(false);
  });

  it("falls back to the usual message when main does not answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("window", { nexus: { engineRuntimeMissing: () => Promise.reject(new Error("no handler")) } });
    expect(await askEngineRuntimeMissing("llama")).toBe(false);
  });
});

/**
 * Read as source, because nothing here can mount a component (`vitest.config.ts`): without
 * the question a failure would show no text at all, and with the wrong engine the wrong answer.
 */
describe("the places where an engine's failure is shown", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("ask main as soon as the failure is on the page, and draw the answer", () => {
    const component = read("./EngineFailure.tsx");
    expect(component).toMatch(/useEffect\([^]*?askEngineRuntimeMissing\(engine\)\.then\([^]*?setMissing\(answer\)[^]*?\}, \[engine\]\);/);
    expect(component).toContain("return <EngineFailureText missing={missing} message={message} />;");
  });

  it("name llama.cpp in the assistant: the hardware card, and an error the engine can be behind", () => {
    expect(read("../../../modules/assistant/renderer/ModelPanel.tsx")).toMatch(
      /probe\.status === "failed" \? \(\s*<EngineFailure engine="llama" message=\{copy\.setup\.probeFailed\} \/>/,
    );
    expect(read("../../../modules/assistant/renderer/Page.tsx")).toMatch(
      /engineMayBeBehind\(error\) \? \(\s*<EngineFailure engine="llama" message=\{error\} \/>/,
    );
  });

  it("name ONNX Runtime in the translator: a failed translation, and a model that does not load", () => {
    const tab = read("../../../modules/translator/renderer/translate/TranslateTab.tsx");
    expect(tab).toMatch(
      /view\.kind === "failed" \? \(\s*<p className="translator__error" role="alert">\s*<EngineFailure engine="onnxruntime" message=\{message\} \/>/,
    );
    expect(tab).toMatch(
      /runtime\.state === "error" && view\.kind !== "failed" \? \(\s*<EngineFailure engine="onnxruntime" message=\{copy\.translate\.memoryError\} \/>/,
    );
  });
});
