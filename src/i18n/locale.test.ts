import { describe, expect, it } from "vitest";

import { detectSystemLocale, resolveLocale } from "./locale";

describe("system language", () => {
  it.each([
    ["ru-RU", "ru"],
    ["uk-UA", "ru"],
    ["bs-Cyrl-BA", "ru"],
    ["az-Latn-AZ", "ru"],
    ["ro_MD", "ru"],
    ["ro-RO", "en"],
    ["ja-JP", "en"],
    ["", "en"],
  ] as const)("resolves %j to %s", (primary, locale) => {
    expect(detectSystemLocale(primary)).toBe(locale);
  });

  it("uses the first preferred language", () => {
    expect(detectSystemLocale(["en-US", "ru-RU"])).toBe("en");
    expect(detectSystemLocale(["ru-RU", "en-US"])).toBe("ru");
  });

  it("prefers an explicit setting to the system language", () => {
    expect(resolveLocale("ru", "en-US")).toBe("ru");
    expect(resolveLocale("en", "ru-RU")).toBe("en");
    expect(resolveLocale("system", "ru-RU")).toBe("ru");
  });
});
