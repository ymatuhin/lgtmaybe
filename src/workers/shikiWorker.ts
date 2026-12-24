import { createHighlighter, type Highlighter, type ThemedToken } from "shiki";

import {
  loadPatchedVueGrammars,
  VUE_PRELOADED_EMBEDDED_LANGS,
} from "../utils/shikiVue";

import { COLOR_SCHEMES } from "../themes/schemes";
import { adjustSyntaxTokenColor } from "../themes/syntaxContrast";

const INITIAL_LANGS = [
  "typescript",
  "javascript",
  "rust",
  "python",
  "json",
  "css",
  "html",
  ...VUE_PRELOADED_EMBEDDED_LANGS,
];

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
const loadedLangs = new Set<string>();
const loadingLangPromises = new Map<string, Promise<void>>();

async function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const hl = await createHighlighter({
        themes: COLOR_SCHEMES.map((scheme) => scheme.shikiTheme),
        langs: INITIAL_LANGS,
      });
      const vueGrammars = await loadPatchedVueGrammars();
      await hl.loadLanguage(...vueGrammars);
      for (const lang of INITIAL_LANGS) {
        loadedLangs.add(lang);
      }
      loadedLangs.add("vue");
      return hl;
    })();
  }
  return highlighterPromise;
}

async function ensureLanguage(hl: Highlighter, language: string): Promise<void> {
  if (loadedLangs.has(language)) return;
  let pending = loadingLangPromises.get(language);
  if (!pending) {
    pending = hl
      .loadLanguage(language as never)
      .then(() => {
        loadedLangs.add(language);
      })
      .finally(() => {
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
    await ensureLanguage(hl, language);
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
