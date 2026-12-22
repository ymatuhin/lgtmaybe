import { bundledLanguages, type LanguageRegistration } from "shiki";

export const VUE_PRELOADED_EMBEDDED_LANGS = [
  "scss",
  "less",
  "tsx",
  "jsx",
] as const;

/**
 * Patches Shiki's bundled Vue grammar registrations:
 * 1. Deduplicates repeated embedded grammars.
 * 2. Adds "text.html.vue" to injectTo for Vue injection grammars (directives,
 *    interpolations, style v-bind) that only target "source.vue".
 * 3. Clears embeddedLangsLazy on "vue" so later language loads (markdown, yaml,
 *    toml, etc.) do not trigger Shiki's reload path that strips Vue injections.
 */
export function patchVueGrammars(
  grammars: LanguageRegistration[],
): LanguageRegistration[] {
  const seen = new Set<string>();
  const result: LanguageRegistration[] = [];

  for (const grammar of grammars) {
    if (seen.has(grammar.name)) continue;
    seen.add(grammar.name);

    let next = grammar;
    if (
      next.injectTo?.includes("source.vue") &&
      !next.injectTo.includes("text.html.vue")
    ) {
      next = {
        ...next,
        injectTo: [...next.injectTo, "text.html.vue"],
      };
    }
    if (next.name === "vue") {
      next = {
        ...next,
        embeddedLangsLazy: [],
      };
    }
    result.push(next);
  }

  return result;
}

export async function loadPatchedVueGrammars(): Promise<LanguageRegistration[]> {
  const mod = await bundledLanguages.vue();
  return patchVueGrammars(mod.default);
}
