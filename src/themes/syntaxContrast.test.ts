import { bundledThemes, type BundledTheme } from "shiki";
import { describe, expect, it } from "vitest";

import { COLOR_SCHEMES } from "./schemes";
import {
  MIN_DARK_SYNTAX_APCA_LC,
  MIN_LIGHT_SYNTAX_APCA_LC,
  adjustSyntaxTokenColor,
  apcaContrast,
  compositeOver,
  darkApcaLc,
  lightApcaLc,
  parseHexColor,
  resolveSchemeDiffBackgrounds,
  rgbToOklch,
} from "./syntaxContrast";

const DARK_SCHEMES = COLOR_SCHEMES.filter((scheme) => scheme.mode === "dark");
const LIGHT_SCHEMES = COLOR_SCHEMES.filter((scheme) => scheme.mode === "light");

function circularHueDelta(a: number, b: number): number {
  const diff = a - b;
  return Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff)));
}

describe("syntaxContrast (APCA)", () => {
  it("matches APCA-W3 reference polarity and magnitude", () => {
    expect(apcaContrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(106.04, 1);
    expect(apcaContrast([255, 255, 255], [0, 0, 0])).toBeCloseTo(-107.88, 1);
    expect(darkApcaLc([255, 255, 255], [0, 0, 0])).toBeGreaterThan(107);
    expect(darkApcaLc([0, 0, 0], [255, 255, 255])).toBeLessThan(0);
  });

  it("lifts low-contrast comments and keywords in dark themes while keeping hue", () => {
    const originalKeyword = "#ff7b72";
    const liftedKeyword = adjustSyntaxTokenColor("github-dark-default", originalKeyword);
    expect(liftedKeyword).toBeDefined();
    expect(liftedKeyword).not.toBe(originalKeyword);

    const origRgb = parseHexColor(originalKeyword)!;
    const liftedRgb = parseHexColor(liftedKeyword!)!;
    const [, , origHue] = rgbToOklch([origRgb[0], origRgb[1], origRgb[2]]);
    const [, , liftedHue] = rgbToOklch([liftedRgb[0], liftedRgb[1], liftedRgb[2]]);
    expect(circularHueDelta(origHue, liftedHue)).toBeLessThan(0.05);

    // Already-contrasting tokens keep their exact input string regardless of prior call casing
    expect(adjustSyntaxTokenColor("github-dark-default", "#E6EDF3")).toBe("#E6EDF3");
    expect(adjustSyntaxTokenColor("github-dark-default", "#e6edf3")).toBe("#e6edf3");
  });

  it("preserves hue for semi-transparent dark tokens by raising opacity before lightness", () => {
    const monokaiPurple = "#AE81FFA0";
    const adjustedPurple = adjustSyntaxTokenColor("monokai", monokaiPurple)!;
    const origP = parseHexColor(monokaiPurple)!;
    const adjP = parseHexColor(adjustedPurple)!;
    const [, origC, origH] = rgbToOklch([origP[0], origP[1], origP[2]]);
    const [, adjC, adjH] = rgbToOklch([adjP[0], adjP[1], adjP[2]]);
    expect(origC).toBeGreaterThan(0.1);
    expect(adjC).toBeGreaterThan(0.05);
    expect(circularHueDelta(origH, adjH)).toBeLessThan(0.05);

    const materialCyan = "#EEFFFF90";
    const adjustedCyan = adjustSyntaxTokenColor("material-theme", materialCyan)!;
    expect(adjustedCyan.toLowerCase().startsWith("#eeffff")).toBe(true);
  });

  it("darkens low-contrast tokens in light themes while keeping hue", () => {
    const originalComment = "#a0a1a7";
    const darkenedComment = adjustSyntaxTokenColor("one-light", originalComment);
    expect(darkenedComment).toBeDefined();
    expect(darkenedComment).not.toBe(originalComment);

    const originalString = "#50a14f";
    const darkenedString = adjustSyntaxTokenColor("one-light", originalString);
    expect(darkenedString).toBeDefined();
    expect(darkenedString).not.toBe(originalString);

    const origRgb = parseHexColor(originalString)!;
    const darkenedRgb = parseHexColor(darkenedString!)!;
    const [origL, , origHue] = rgbToOklch([origRgb[0], origRgb[1], origRgb[2]]);
    const [darkenedL, , darkenedHue] = rgbToOklch([darkenedRgb[0], darkenedRgb[1], darkenedRgb[2]]);
    expect(darkenedL).toBeLessThan(origL);
    expect(circularHueDelta(origHue, darkenedHue)).toBeLessThan(0.05);

    // Already-contrasting dark tokens on light themes keep their exact input string
    expect(adjustSyntaxTokenColor("github-light-default", "#1F2328")).toBe("#1F2328");
  });

  it("leaves unknown themes and undefined colors untouched", () => {
    expect(adjustSyntaxTokenColor("unknown-theme", "#5c6370")).toBe("#5c6370");
    expect(adjustSyntaxTokenColor("github-dark-default", undefined)).toBeUndefined();
    expect(adjustSyntaxTokenColor("github-light-default", undefined)).toBeUndefined();
  });

  it.each(DARK_SCHEMES)(
    "$label reaches APCA Lc >= 60 for all Shiki token colors on canvas, diff line, and diff span backgrounds",
    async (scheme) => {
      const backgrounds = resolveSchemeDiffBackgrounds(scheme);
      expect(backgrounds).toHaveLength(9);

      const themeMod = await bundledThemes[scheme.shikiTheme as BundledTheme]();
      const theme = themeMod.default;
      const rawColors = new Set<string>();
      const editorFg = theme.colors?.["editor.foreground"];
      if (typeof editorFg === "string" && editorFg.startsWith("#")) {
        rawColors.add(editorFg);
      }
      for (const rule of theme.tokenColors ?? []) {
        const fg = rule.settings?.foreground;
        if (typeof fg === "string" && fg.startsWith("#")) {
          rawColors.add(fg);
        }
      }
      expect(rawColors.size).toBeGreaterThan(0);

      for (const rawColor of rawColors) {
        const adjusted = adjustSyntaxTokenColor(scheme.shikiTheme, rawColor);
        expect(adjusted).toBeDefined();
        const parsed = parseHexColor(adjusted!);
        expect(parsed).not.toBeNull();
        for (const bg of backgrounds) {
          const effective = compositeOver(parsed!, bg);
          expect(
            darkApcaLc(effective, bg),
            `${scheme.id}: ${rawColor} -> ${adjusted}`,
          ).toBeGreaterThanOrEqual(MIN_DARK_SYNTAX_APCA_LC);
        }
      }
    },
  );

  it.each(LIGHT_SCHEMES)(
    "$label reaches APCA Lc >= 60 for all Shiki token colors on canvas, diff line, and diff span backgrounds",
    async (scheme) => {
      const backgrounds = resolveSchemeDiffBackgrounds(scheme);
      expect(backgrounds).toHaveLength(9);

      const themeMod = await bundledThemes[scheme.shikiTheme as BundledTheme]();
      const theme = themeMod.default;
      const rawColors = new Set<string>();
      const editorFg = theme.colors?.["editor.foreground"];
      if (typeof editorFg === "string" && editorFg.startsWith("#")) {
        rawColors.add(editorFg);
      }
      for (const rule of theme.tokenColors ?? []) {
        const fg = rule.settings?.foreground;
        if (typeof fg === "string" && fg.startsWith("#")) {
          rawColors.add(fg);
        }
      }
      expect(rawColors.size).toBeGreaterThan(0);

      for (const rawColor of rawColors) {
        const adjusted = adjustSyntaxTokenColor(scheme.shikiTheme, rawColor);
        expect(adjusted).toBeDefined();
        const parsed = parseHexColor(adjusted!);
        expect(parsed).not.toBeNull();
        for (const bg of backgrounds) {
          const effective = compositeOver(parsed!, bg);
          expect(
            lightApcaLc(effective, bg),
            `${scheme.id}: ${rawColor} -> ${adjusted}`,
          ).toBeGreaterThanOrEqual(MIN_LIGHT_SYNTAX_APCA_LC);
        }
      }
    },
  );
});
