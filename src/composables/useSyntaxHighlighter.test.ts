import { describe, expect, it, vi } from "vitest";
import type { ThemedToken } from "shiki";

import {
  filterRedundantWholeLineSpans,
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

  it("splits syntax tokens and diff spans around a search match range", () => {
    const line = "const value = computeValue();";
    const tokens: ThemedToken[] = [
      { content: "const ", offset: 0, color: "#c678dd" },
      { content: "value = ", offset: 6, color: "#e5c07b" },
      { content: "computeValue();", offset: 14, color: "#61afef" },
    ];
    const startCol = line.indexOf("compute");
    const endCol = startCol + "compute".length;

    const segments = mergeSyntaxAndDiffSpans(line, tokens, [], {
      startCol,
      endCol,
    });

    expect(segments.map((s) => s.text).join("")).toBe(line);
    const matched = segments.filter((s) => s.searchMatch);
    expect(matched).toHaveLength(1);
    expect(matched[0].text).toBe("compute");
    expect(matched[0].color).toBe("#61afef");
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

describe("filterRedundantWholeLineSpans", () => {
  it("drops redundant whole-line insert/delete/update spans on added/deleted/modified lines", () => {
    expect(
      filterRedundantWholeLineSpans({
        kind: "added",
        text: "  const x = 1;  ",
        spans: [{ operation: "insert", startCol: 2, endCol: 14 }],
      }),
    ).toEqual([]);

    // Whole-line update spans (e.g. enclosing Vue <script> updates) also collapse to []
    expect(
      filterRedundantWholeLineSpans({
        kind: "added",
        text: "  const x = 1;",
        spans: [{ operation: "update", startCol: 2, endCol: 14 }],
      }),
    ).toEqual([]);

    expect(
      filterRedundantWholeLineSpans({
        kind: "modified",
        text: "  return rows.map(fn);",
        spans: [{ operation: "update", startCol: 2, endCol: 22 }],
      }),
    ).toEqual([]);

    // Multiple spans covering all non-whitespace tokens also collapse to []
    expect(
      filterRedundantWholeLineSpans({
        kind: "deleted",
        text: "  foo   bar",
        spans: [
          { operation: "delete", startCol: 2, endCol: 5 },
          { operation: "delete", startCol: 8, endCol: 11 },
        ],
      }),
    ).toEqual([]);

    // Whitespace-only lines with non-move spans drop them
    expect(
      filterRedundantWholeLineSpans({
        kind: "added",
        text: "   \t  ",
        spans: [{ operation: "insert", startCol: 0, endCol: 6 }],
      }),
    ).toEqual([]);
  });

  it("preserves partial word-diff spans and move spans", () => {
    const partialInsert = [{ operation: "insert" as const, startCol: 8, endCol: 11 }];
    expect(
      filterRedundantWholeLineSpans({
        kind: "added",
        text: "  const foo = 1;",
        spans: partialInsert,
      }),
    ).toBe(partialInsert);

    const partialUpdate = [{ operation: "update" as const, startCol: 12, endCol: 13 }];
    expect(
      filterRedundantWholeLineSpans({
        kind: "modified",
        text: "  const x = 2;",
        spans: partialUpdate,
      }),
    ).toBe(partialUpdate);

    const moveSpans = [{ operation: "move" as const, startCol: 0, endCol: 10 }];
    expect(
      filterRedundantWholeLineSpans({
        kind: "moved",
        text: "const x=1;",
        spans: moveSpans,
      }),
    ).toBe(moveSpans);

    expect(
      filterRedundantWholeLineSpans({
        kind: "modified",
        text: "const x=1;",
        spans: moveSpans,
      }),
    ).toBe(moveSpans);
  });
});

describe("highlightLines worker queue", () => {
  it("skips worker postMessage for aborted queued requests and prioritizes high-priority jobs", async () => {
    const posted: Array<{ id: number; lines: string[] }> = [];
    let workerInstance: {
      onmessage: ((event: MessageEvent) => void) | null;
      onerror: ((err: unknown) => void) | null;
      postMessage: (msg: { id: number; lines: string[] }) => void;
      terminate: () => void;
    } | null = null;

    class MockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((err: unknown) => void) | null = null;
      constructor() {
        workerInstance = this;
      }
      postMessage(msg: { id: number; lines: string[] }) {
        posted.push(msg);
      }
      terminate() {}
    }

    vi.stubGlobal("Worker", MockWorker);
    try {
      vi.resetModules();
      const { highlightLines: isolatedHighlightLines } = await import(
        "./useSyntaxHighlighter"
      );
      // Pre-aborted request resolves immediately with plain fallback without posting
      const preAborted = new AbortController();
      preAborted.abort();
      const preAbortedTokens = await isolatedHighlightLines(
        "q-pre-aborted",
        ["const skipped = 0;"],
        "typescript",
        "one-dark-pro",
        { signal: preAborted.signal },
      );
      expect(preAbortedTokens).toEqual([[{ content: "const skipped = 0;", offset: 0 }]]);
      expect(posted).toHaveLength(0);

      // Fill both concurrent worker slots
      const p1 = isolatedHighlightLines("q-1", ["const a = 1;"], "typescript", "one-dark-pro");
      const p2 = isolatedHighlightLines("q-2", ["const b = 2;"], "typescript", "one-dark-pro");
      expect(posted).toHaveLength(2);

      // Queue a normal request that gets aborted before dispatch
      const queuedAbort = new AbortController();
      const pAborted = isolatedHighlightLines(
        "q-aborted",
        ["const gone = 3;"],
        "typescript",
        "one-dark-pro",
        { signal: queuedAbort.signal },
      );

      // Queue a normal request, then a high-priority request
      const pNormal = isolatedHighlightLines("q-normal", ["const n = 4;"], "typescript", "one-dark-pro");
      const pHigh = isolatedHighlightLines("q-high", ["const h = 5;"], "typescript", "one-dark-pro", {
        priority: "high",
      });

      // Abort the queued request before any worker slot frees up
      queuedAbort.abort();
      const abortedResult = await pAborted;
      expect(abortedResult).toEqual([[{ content: "const gone = 3;", offset: 0 }]]);
      expect(posted).toHaveLength(2);

      // Complete first in-flight job -> high-priority job should dispatch next
      const respond = (idx: number) => {
        const req = posted[idx];
        workerInstance!.onmessage!({
          data: {
            id: req.id,
            tokens: req.lines.map((line) => [{ content: line, offset: 0, color: "#61afef" }]),
          },
        } as MessageEvent);
      };

      respond(0);
      await p1;
      expect(posted).toHaveLength(3);
      expect(posted[2].lines).toEqual(["const h = 5;"]);

      // Complete second in-flight job -> normal-priority job dispatches, aborted job never posts
      respond(1);
      await p2;
      expect(posted).toHaveLength(4);
      expect(posted[3].lines).toEqual(["const n = 4;"]);
      expect(posted.some((req) => req.lines[0] === "const gone = 3;")).toBe(false);

      respond(2);
      respond(3);
      const [highTokens, normalTokens] = await Promise.all([pHigh, pNormal]);
      expect(highTokens[0][0].color).toBe("#61afef");
      expect(normalTokens[0][0].color).toBe("#61afef");
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
