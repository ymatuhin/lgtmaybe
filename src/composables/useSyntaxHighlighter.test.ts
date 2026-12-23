import { describe, expect, it } from "vitest";
import type { ThemedToken } from "shiki";

import {
  getCachedHighlightLines,
  highlightLines,
  isSupportedSyntaxLanguage,
  mergeSyntaxAndDiffSpans,
  resolveLineTokens,
} from "./useSyntaxHighlighter";

describe("mergeSyntaxAndDiffSpans", () => {
  it("splits syntax tokens cleanly across OmniDiff spans without losing characters", () => {
    const line = "function greet(name: string) {";
    const tokens: ThemedToken[] = [
      { content: "function", offset: 0, color: "#c678dd" },
      { content: " greet(", offset: 8, color: "#61afef" },
      { content: "name: string", offset: 15, color: "#e5c07b" },
      { content: ") {", offset: 27, color: "#abb2bf" },
    ];

    const segments = mergeSyntaxAndDiffSpans(line, tokens, [
      {
        operation: "insert",
        startCol: 19,
        endCol: 27,
      },
    ]);

    expect(segments.map((s) => s.text).join("")).toBe(line);
    const inserted = segments.filter((s) => s.operation === "insert");
    expect(inserted).toHaveLength(1);
    expect(inserted[0].text).toBe(": string");
    expect(inserted[0].color).toBe("#e5c07b");
  });

  it("handles Unicode / Cyrillic text with UTF-16 span offsets", () => {
    const line = "const s = 'Привет мир';";
    const start = line.indexOf("мир");
    const end = start + "мир".length;

    const segments = mergeSyntaxAndDiffSpans(line, undefined, [
      {
        operation: "update",
        startCol: start,
        endCol: end,
      },
    ]);

    expect(segments.map((s) => s.text).join("")).toBe(line);
    expect(segments.find((s) => s.operation === "update")?.text).toBe("мир");
  });

  it("handles multiple non-overlapping diff spans in order", () => {
    const line = "const total = alpha + beta;";
    const segments = mergeSyntaxAndDiffSpans(line, undefined, [
      { operation: "delete", startCol: 22, endCol: 26 },
      { operation: "insert", startCol: 14, endCol: 19 },
    ]);

    expect(segments.map((s) => s.text).join("")).toBe(line);
    expect(segments.find((s) => s.operation === "insert")?.text).toBe("alpha");
    expect(segments.find((s) => s.operation === "delete")?.text).toBe("beta");
  });

  it("returns plain fallback tokens for unsupported languages", async () => {
    const tokens = await highlightLines("k1", ["hello", "world"], "text", "one-dark-pro");
    expect(tokens).toHaveLength(2);
    expect(tokens[0][0].content).toBe("hello");
    expect(tokens[1][0].content).toBe("world");
  });

  it("checks supported syntax languages and cache lookups", () => {
    expect(isSupportedSyntaxLanguage("vue")).toBe(true);
    expect(isSupportedSyntaxLanguage("typescript")).toBe(true);
    expect(isSupportedSyntaxLanguage("liquid")).toBe(true);
    expect(isSupportedSyntaxLanguage("text")).toBe(false);
    expect(getCachedHighlightLines("missing-key", "vue", "one-dark-pro")).toBeNull();
  });

  it("resolves line tokens from after/before full-file tables with fallback", () => {
    const beforeTokens: ThemedToken[][] = [
      [{ content: "old-1", offset: 0, color: "#e06c75" }],
      [{ content: "old-2", offset: 0, color: "#e06c75" }],
    ];
    const afterTokens: ThemedToken[][] = [
      [{ content: "new-1", offset: 0, color: "#98c379" }],
      [{ content: "new-2", offset: 0, color: "#98c379" }],
    ];
    const fallback: ThemedToken[] = [{ content: "fallback", offset: 0, color: "#abb2bf" }];

    // Context & added lines resolve from afterTokens by 1-based newLineNumber
    expect(
      resolveLineTokens(
        { oldLineNumber: 1, newLineNumber: 2 },
        beforeTokens,
        afterTokens,
        fallback,
      ),
    ).toEqual(afterTokens[1]);
    expect(
      resolveLineTokens(
        { oldLineNumber: null, newLineNumber: 1 },
        beforeTokens,
        afterTokens,
        fallback,
      ),
    ).toEqual(afterTokens[0]);

    // Deleted lines resolve from beforeTokens by 1-based oldLineNumber
    expect(
      resolveLineTokens(
        { oldLineNumber: 2, newLineNumber: null },
        beforeTokens,
        afterTokens,
        fallback,
      ),
    ).toEqual(beforeTokens[1]);

    // Missing full-file side tokens fall back to slice tokens
    expect(
      resolveLineTokens(
        { oldLineNumber: null, newLineNumber: 1 },
        beforeTokens,
        null,
        fallback,
      ),
    ).toEqual(fallback);
    expect(
      resolveLineTokens(
        { oldLineNumber: 1, newLineNumber: null },
        null,
        afterTokens,
        fallback,
      ),
    ).toEqual(fallback);
  });
});
