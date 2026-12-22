import { bundledThemes } from "shiki";
import { expect, it } from "vitest";
import { COLOR_SCHEMES } from "./schemes";

it.each(COLOR_SCHEMES)("$label has a Shiki theme and all UI colors", (scheme) => {
  expect(bundledThemes).toHaveProperty(scheme.shikiTheme);
  expect(Object.keys(scheme.tokens).sort()).toEqual(
    Object.keys(COLOR_SCHEMES[0].tokens).sort(),
  );
});
