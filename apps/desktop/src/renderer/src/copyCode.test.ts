import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyCodeButton } from "./CopyCode.js";
import { copyText, type CopyState } from "./copyText.js";
import { strings } from "./strings.js";

const drawn = (state: CopyState): string => renderToStaticMarkup(createElement(CopyCodeButton, { state, onPress: () => {} }));

describe("the button that copies a recovery code", () => {
  it("says beside itself that the code was not copied, and stops saying that it was", () => {
    const html = drawn("failed");
    expect(html).toContain(`role="alert"`);
    expect(html).toContain(strings.auth.recoveryKit.copyFailed);
    expect(html).toContain(`>${strings.auth.recoveryKit.copy}`);
    expect(html).not.toContain(strings.auth.recoveryKit.copied);
  });

  it("claims a copy only after one, and is quiet before", () => {
    expect(drawn("copied")).toContain(strings.auth.recoveryKit.copied);
    expect(drawn("copied")).not.toContain(`role="alert"`);
    expect(drawn("idle")).not.toContain(strings.auth.recoveryKit.copied);
    expect(drawn("idle")).not.toContain(`role="alert"`);
  });
});

describe("copying a text", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("answers whether the text reached the clipboard", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await copyText("NEXUS-1234")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("NEXUS-1234");
  });

  it("answers no, without the text in the log, when the clipboard refuses", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")) } });
    expect(await copyText("NEXUS-1234")).toBe(false);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain("NEXUS-1234");
    log.mockRestore();
  });
});
