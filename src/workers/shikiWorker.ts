import { createHighlighter, type Highlighter, type ThemedToken } from "shiki";

import {
  loadPatchedVueGrammars,
  VUE_PRELOADED_EMBEDDED_LANGS,
} from "../utils/shikiVue";

import { adjustSyntaxTokenColor } from "../themes/syntaxContrast";

interface HighlightRequest {
  id: number;
  lines: string[];
  language: string;
  shikiTheme: string;
}

interface HighlightResponse {
  id: number;
  tokens?: ThemedToken[][];
  error?: string;
}

let highlighterPromise: Promise<Highlighter> | null = null;
const loadedThemes = new Set<string>();
const loadingThemePromises = new Map<string, Promise<void>>();
const loadedLangs = new Set<string>();
const loadingLangPromises = new Map<string, Promise<void>>();

async function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: [],
      langs: [],
    });
  }
  return highlighterPromise;
}

async function ensureTheme(hl: Highlighter, shikiTheme: string): Promise<void> {
  if (loadedThemes.has(shikiTheme)) return;
  let pending = loadingThemePromises.get(shikiTheme);
  if (!pending) {
    pending = hl
      .loadTheme(shikiTheme as never)
      .then(() => {
        loadedThemes.add(shikiTheme);
      })
      .finally(() => {
        loadingThemePromises.delete(shikiTheme);
      });
    loadingThemePromises.set(shikiTheme, pending);
  }
  await pending;
}

async function ensureLanguage(hl: Highlighter, language: string): Promise<void> {
  if (loadedLangs.has(language)) return;
  let pending = loadingLangPromises.get(language);
  if (!pending) {
    pending = (async () => {
      if (language === "vue") {
        const missingEmbedded = VUE_PRELOADED_EMBEDDED_LANGS.filter(
          (l) => !loadedLangs.has(l),
        );
        if (missingEmbedded.length > 0) {
          await hl.loadLanguage(...(missingEmbedded as never[]));
          for (const l of missingEmbedded) {
            loadedLangs.add(l);
          }
        }
        const vueGrammars = await loadPatchedVueGrammars();
        await hl.loadLanguage(...vueGrammars);
      } else {
        await hl.loadLanguage(language as never);
      }
      loadedLangs.add(language);
    })().finally(() => {
      loadingLangPromises.delete(language);
    });
    loadingLangPromises.set(language, pending);
  }
  await pending;
}

self.onmessage = async (event: MessageEvent<HighlightRequest>) => {
  const { id, lines, language, shikiTheme } = event.data;
  try {
    const hl = await getHighlighter();
    await Promise.all([
      ensureTheme(hl, shikiTheme),
      ensureLanguage(hl, language),
    ]);
    const result = hl.codeToTokens(lines.join("\n"), {
      lang: language as never,
      theme: shikiTheme as never,
    });
    const tokens: ThemedToken[][] = result.tokens.map((line) =>
      line.map((tok) => ({
        content: tok.content,
        offset: tok.offset,
        color: adjustSyntaxTokenColor(shikiTheme, tok.color),
      })),
    );
    const response: HighlightResponse = { id, tokens };
    self.postMessage(response);
  } catch (err) {
    const response: HighlightResponse = {
      id,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
