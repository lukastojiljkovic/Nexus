import { afterEach, describe, expect, it } from "vitest";
import { exportRefusalText } from "./exportRefusal.js";
import { applyLocale, DEFAULT_LOCALE } from "./strings.js";

describe("what a refused export says", () => {
  afterEach(() => applyLocale(DEFAULT_LOCALE));

  it.each([
    [{ tooLarge: false, module: "finance", recordName: "Pijaca" }, /because of one record.* The record: Finance: Pijaca$/],
    [{ tooLarge: false, module: null, recordName: "Dnevnik" }, /because of one record.* The record: Dnevnik$/],
    [{ tooLarge: false, module: "timers", recordName: null }, /data of one module.* The module: Timers$/],
    [{ tooLarge: false, module: null, recordName: null }, /Copies made earlier are untouched\.$/],
    [{ tooLarge: true, module: "notes", recordName: null }, /Choose fewer modules.* The module that is too large: Notes$/],
    [{ tooLarge: true, module: null, recordName: null }, /Choose fewer modules.* or delete large files \(recordings, .* always go along\), then export again\.$/],
  ])("%o", (refusal, text) => {
    applyLocale("en");
    expect(exportRefusalText(refusal)).toMatch(text);
  });

  it("names the module in the language of the app", () => {
    applyLocale("sr");
    expect(exportRefusalText({ tooLarge: true, module: "notes", recordName: null })).toMatch(/Prevelik je modul: Beleške$/);
  });
});
