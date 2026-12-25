import { COLOR_SCHEMES, type ColorScheme } from "./schemes";

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];

/** Minimum APCA Lc for syntax tokens over dark page and diff line backgrounds. */
export const MIN_DARK_SYNTAX_APCA_LC = 60;

/** Minimum APCA Lc for syntax tokens over light page and diff line backgrounds. */
export const MIN_LIGHT_SYNTAX_APCA_LC = 60;

const DIFF_SPAN_BG_PAIRS = [
  ["--diff-add-bg", "--diff-add-span"],
  ["--diff-del-bg", "--diff-del-span"],
  ["--diff-upd-bg", "--diff-upd-span"],
  ["--diff-move-bg", "--diff-move-span"],
] as const;

// APCA-W3 0.0.98G-4g constants
const SRGB_TRC = 2.4;
const R_CO = 0.2126729;
const G_CO = 0.7151522;
const B_CO = 0.072175;
const NORM_BG = 0.56;
const NORM_TXT = 0.57;
const REV_TXT = 0.62;
const REV_BG = 0.65;
const BLK_THRS = 0.022;
const BLK_CLMP = 1.414;
const SCALE_BOW = 1.14;
const SCALE_WOB = 1.14;
const LO_BOW_OFFSET = 0.027;
const LO_WOB_OFFSET = 0.027;
const DELTA_Y_MIN = 0.0005;
const LO_CLIP = 0.1;

export function parseHexColor(input: string): Rgba | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith("#")) return null;
  let hex = trimmed.slice(1);
  if (hex.length === 3 || hex.length === 4) {
    hex = Array.from(hex, (ch) => ch + ch).join("");
  }
  if (hex.length !== 6 && hex.length !== 8) return null;
  if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return [r, g, b, a];
}

export function compositeOver(fg: Rgba, bg: Rgb): Rgb {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ];
}

function parseSchemeBackground(value: string, canvas: Rgb): Rgb | null {
  const trimmed = value.trim();
  const hex = parseHexColor(trimmed);
  if (hex) {
    return compositeOver(hex, canvas);
  }

  const rgbaMatch = trimmed.match(/^rgba?\(([^)]+)\)$/);
  if (rgbaMatch) {
    const rawParts = rgbaMatch[1].split(",").map((part) => part.trim());
    if (
      (rawParts.length !== 3 && rawParts.length !== 4) ||
      rawParts.some((part) => part === "")
    ) {
      return null;
    }
    const parts = rawParts.map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return null;
    const alpha = parts[3] ?? 1;
    return compositeOver([parts[0], parts[1], parts[2], alpha], canvas);
  }

  const mixMatch = trimmed.match(
    /^color-mix\(in srgb,\s*([^ ]+)\s+(\d+(?:\.\d+)?)%,\s*([^)]+)\)$/,
  );
  if (mixMatch) {
    const fg = parseHexColor(mixMatch[1]);
    const pct = Number(mixMatch[2]) / 100;
    if (!fg || !Number.isFinite(pct)) return null;
    const baseToken = mixMatch[3].trim();
    let base: Rgb;
    if (baseToken === "transparent") {
      base = canvas;
    } else {
      const parsed = parseHexColor(baseToken);
      if (!parsed) return null;
      base = [parsed[0], parsed[1], parsed[2]];
    }
    return compositeOver([fg[0], fg[1], fg[2], pct], base);
  }

  return null;
}

export function resolveSchemeDiffBackgrounds(scheme: ColorScheme): Rgb[] {
  const canvasRgba = parseHexColor(scheme.tokens["--bg-canvas"] ?? "");
  if (!canvasRgba) return [];
  const canvas: Rgb = [canvasRgba[0], canvasRgba[1], canvasRgba[2]];
  const backgrounds: Rgb[] = [canvas];
  for (const [lineToken, spanToken] of DIFF_SPAN_BG_PAIRS) {
    const rawLine = scheme.tokens[lineToken];
    if (!rawLine) continue;
    const lineBg = parseSchemeBackground(rawLine, canvas);
    if (!lineBg) continue;
    backgrounds.push(lineBg);
    const rawSpan = scheme.tokens[spanToken];
    if (!rawSpan) continue;
    const spanBg = parseSchemeBackground(rawSpan, lineBg);
    if (spanBg) backgrounds.push(spanBg);
  }
  return backgrounds;
}

function relativeLuminance([r, g, b]: Rgb): number {
  return (
    R_CO * (r / 255) ** SRGB_TRC +
    G_CO * (g / 255) ** SRGB_TRC +
    B_CO * (b / 255) ** SRGB_TRC
  );
}

/**
 * Signed APCA-W3 Lc contrast: positive for dark text on light background,
 * negative for light text on dark background.
 */
export function apcaContrast(text: Rgb, background: Rgb): number {
  let yTxt = relativeLuminance(text);
  let yBg = relativeLuminance(background);
  if (yTxt < BLK_THRS) yTxt += (BLK_THRS - yTxt) ** BLK_CLMP;
  if (yBg < BLK_THRS) yBg += (BLK_THRS - yBg) ** BLK_CLMP;
  if (Math.abs(yBg - yTxt) < DELTA_Y_MIN) return 0;

  if (yBg > yTxt) {
    const sapc = (yBg ** NORM_BG - yTxt ** NORM_TXT) * SCALE_BOW;
    return sapc < LO_CLIP ? 0 : (sapc - LO_BOW_OFFSET) * 100;
  }
  const sapc = (yBg ** REV_BG - yTxt ** REV_TXT) * SCALE_WOB;
  return sapc > -LO_CLIP ? 0 : (sapc + LO_WOB_OFFSET) * 100;
}

/** Positive Lc when text is lighter than the dark background; <= 0 otherwise. */
export function darkApcaLc(text: Rgb, background: Rgb): number {
  return -apcaContrast(text, background);
}

/** Positive Lc when text is darker than the light background; <= 0 otherwise. */
export function lightApcaLc(text: Rgb, background: Rgb): number {
  return apcaContrast(text, background);
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045
    ? channel / 12.92
    : ((channel + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(channel: number): number {
  return channel <= 0.0031308
    ? 12.92 * channel
    : 1.055 * channel ** (1 / 2.4) - 0.055;
}

export function rgbToOklch([r, g, b]: Rgb): [number, number, number] {
  const lr = srgbToLinear(r / 255);
  const lg = srgbToLinear(g / 255);
  const lb = srgbToLinear(b / 255);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const b2 = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const C = Math.hypot(a, b2);
  const h = C < 1e-7 ? 0 : Math.atan2(b2, a);
  return [L, C, h];
}

function oklchToLinearRgb(L: number, C: number, h: number): Rgb {
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function isInLinearSrgbGamut([r, g, b]: Rgb): boolean {
  return r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1;
}

function oklchToSrgbInGamut(L: number, C: number, h: number): Rgb {
  let linear = oklchToLinearRgb(L, C, h);
  if (!isInLinearSrgbGamut(linear)) {
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (isInLinearSrgbGamut(oklchToLinearRgb(L, mid, h))) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    linear = oklchToLinearRgb(L, lo, h);
  }
  return [
    Math.round(Math.min(1, Math.max(0, linearToSrgb(linear[0]))) * 255),
    Math.round(Math.min(1, Math.max(0, linearToSrgb(linear[1]))) * 255),
    Math.round(Math.min(1, Math.max(0, linearToSrgb(linear[2]))) * 255),
  ];
}

function formatHex([r, g, b]: Rgb, alpha: number): string {
  const byte = (v: number) =>
    Math.round(Math.min(255, Math.max(0, v)))
      .toString(16)
      .padStart(2, "0");
  const base = `#${byte(r)}${byte(g)}${byte(b)}`;
  if (alpha >= 1 - 1 / 510) return base;
  return `${base}${byte(alpha * 255)}`;
}

function minDarkContrast(rgb: Rgb, alpha: number, backgrounds: Rgb[]): number {
  let minLc = Infinity;
  for (const bg of backgrounds) {
    const effective = alpha < 1 ? compositeOver([rgb[0], rgb[1], rgb[2], alpha], bg) : rgb;
    const lc = darkApcaLc(effective, bg);
    if (lc < minLc) minLc = lc;
  }
  return minLc;
}

function minLightContrast(rgb: Rgb, alpha: number, backgrounds: Rgb[]): number {
  let minLc = Infinity;
  for (const bg of backgrounds) {
    const effective = alpha < 1 ? compositeOver([rgb[0], rgb[1], rgb[2], alpha], bg) : rgb;
    const lc = lightApcaLc(effective, bg);
    if (lc < minLc) minLc = lc;
  }
  return minLc;
}

/**
 * Lightens a hex token color in OKLCH (preserving hue and easing chroma only
 * at the sRGB gamut boundary) until it reaches `minLc` on every dark background.
 * For semi-transparent colors, opacity is raised before lightness so hue is kept.
 */
function liftColorForDarkBackgrounds(
  hex: string,
  backgrounds: Rgb[],
  minLc: number = MIN_DARK_SYNTAX_APCA_LC,
): string {
  if (backgrounds.length === 0) return hex;
  const parsed = parseHexColor(hex);
  if (!parsed) return hex;

  const rgb: Rgb = [parsed[0], parsed[1], parsed[2]];
  let alpha = parsed[3];
  if (minDarkContrast(rgb, alpha, backgrounds) >= minLc) {
    return hex;
  }

  if (alpha < 1) {
    if (minDarkContrast(rgb, 1, backgrounds) >= minLc) {
      let aLo = Math.round(alpha * 255);
      let aHi = 255;
      while (aLo < aHi) {
        const mid = (aLo + aHi) >> 1;
        if (minDarkContrast(rgb, mid / 255, backgrounds) >= minLc) {
          aHi = mid;
        } else {
          aLo = mid + 1;
        }
      }
      return formatHex(rgb, aHi / 255);
    }
    alpha = 1;
  }

  const [L0, C0, h0] = rgbToOklch(rgb);
  let lo = L0;
  let hi = 1;
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    const candidate = oklchToSrgbInGamut(mid, C0, h0);
    if (minDarkContrast(candidate, alpha, backgrounds) >= minLc) {
      hi = mid;
    } else {
      lo = mid;
    }
  }

  return formatHex(oklchToSrgbInGamut(hi, C0, h0), alpha);
}

/**
 * Darkens a hex token color in OKLCH (preserving hue and easing chroma only
 * at the sRGB gamut boundary) until it reaches `minLc` on every light background.
 * For semi-transparent colors, opacity is raised before darkness so hue is kept.
 */
function darkenColorForLightBackgrounds(
  hex: string,
  backgrounds: Rgb[],
  minLc: number = MIN_LIGHT_SYNTAX_APCA_LC,
): string {
  if (backgrounds.length === 0) return hex;
  const parsed = parseHexColor(hex);
  if (!parsed) return hex;

  const rgb: Rgb = [parsed[0], parsed[1], parsed[2]];
  let alpha = parsed[3];
  if (minLightContrast(rgb, alpha, backgrounds) >= minLc) {
    return hex;
  }

  if (alpha < 1) {
    if (minLightContrast(rgb, 1, backgrounds) >= minLc) {
      let aLo = Math.round(alpha * 255);
      let aHi = 255;
      while (aLo < aHi) {
        const mid = (aLo + aHi) >> 1;
        if (minLightContrast(rgb, mid / 255, backgrounds) >= minLc) {
          aHi = mid;
        } else {
          aLo = mid + 1;
        }
      }
      return formatHex(rgb, aHi / 255);
    }
    alpha = 1;
  }

  const [L0, C0, h0] = rgbToOklch(rgb);
  let lo = 0;
  let hi = L0;
  for (let i = 0; i < 22; i++) {
    const mid = (lo + hi) / 2;
    const candidate = oklchToSrgbInGamut(mid, C0, h0);
    if (minLightContrast(candidate, alpha, backgrounds) >= minLc) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return formatHex(oklchToSrgbInGamut(lo, C0, h0), alpha);
}

interface ThemeContrastState {
  mode: ColorScheme["mode"];
  backgrounds: Rgb[];
  cache: Map<string, string>;
}

const themeStates = new Map<string, ThemeContrastState>();
for (const scheme of COLOR_SCHEMES) {
  const backgrounds = resolveSchemeDiffBackgrounds(scheme);
  if (backgrounds.length > 0) {
    themeStates.set(scheme.shikiTheme, {
      mode: scheme.mode,
      backgrounds,
      cache: new Map<string, string>(),
    });
  }
}

export function adjustSyntaxTokenColor(
  shikiTheme: string,
  color: string | undefined,
): string | undefined {
  if (!color) return color;
  const state = themeStates.get(shikiTheme);
  if (!state) return color;

  const cached = state.cache.get(color);
  if (cached !== undefined) return cached;

  const adjusted =
    state.mode === "dark"
      ? liftColorForDarkBackgrounds(color, state.backgrounds)
      : darkenColorForLightBackgrounds(color, state.backgrounds);
  state.cache.set(color, adjusted);
  return adjusted;
}
