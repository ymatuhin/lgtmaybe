// @vitest-environment happy-dom
import { createApp, h } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import type { DiffHunk, FileDiffDetail } from "../types/ipc";
import FileSummaryCard from "./FileSummaryCard.vue";

function makeDetail(overrides: Partial<FileDiffDetail> = {}): FileDiffDetail {
  return {
    path: "src/types/ipc.ts",
    oldPath: null,
    language: "typescript",
    engineUsed: "structural",
    isStructuralAvailable: true,
    isLarge: false,
    isMinified: false,
    isBinary: false,
    isImage: false,
    isForcedFullView: false,
    binaryInfo: null,
    hunks: [],
    trailingGap: null,
    beforeLineCount: 20,
    afterLineCount: 22,
    mechanical: null,
    canShowSinceLastReview: false,
    isShowingSinceLastReview: false,
    beforeHash: "before",
    afterHash: "after",
    ...overrides,
  };
}

function mountCard(
  detail: FileDiffDetail,
  mode: "mechanical" | "large" | "binary" | "pureFileRename",
  onShowFullDiff = vi.fn(),
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp({
    render() {
      return h(FileSummaryCard, {
        detail,
        mode,
        onShowFullDiff,
      });
    },
  });
  app.mount(container);
  return {
    container,
    onShowFullDiff,
    unmount() {
      app.unmount();
      container.remove();
    },
  };
}

describe("FileSummaryCard", () => {
  beforeEach(() => setLanguagePreference("en"));
  afterEach(() => setLanguagePreference("system"));

  it.each([
    {
      oldPath: "src/foo.ts",
      newPath: "src/bar.ts",
      oldChanged: "foo.ts",
      newChanged: "bar.ts",
    },
    {
      oldPath: "src/old/a.ts",
      newPath: "src/new/a.ts",
      oldChanged: "old",
      newChanged: "new",
    },
    {
      oldPath: "a.ts",
      newPath: "dir/a.ts",
      oldChanged: null,
      newChanged: "dir/",
    },
    {
      oldPath: "src/old/a.ts",
      newPath: "src/a.ts",
      oldChanged: "old/",
      newChanged: null,
    },
  ])(
    "highlights changed path segments for pureFileRename ($oldPath -> $newPath)",
    ({ oldPath, newPath, oldChanged, newChanged }) => {
      const { container, unmount } = mountCard(
        makeDetail({
          oldPath,
          path: newPath,
          mechanical: {
            category: "pureFileRename",
            headline: `${oldPath} → ${newPath}`,
            details: null,
            occurrences: null,
            oldSymbol: null,
            newSymbol: null,
            importsAdded: null,
            importsRemoved: null,
          },
        }),
        "pureFileRename",
      );

      try {
        const paths = container.querySelectorAll(".rename-path");
        expect(paths).toHaveLength(2);
        expect(paths[0].textContent).toBe(oldPath);
        expect(paths[1].textContent).toBe(newPath);

        const delToken = container.querySelector(".path-diff-token.is-del");
        const addToken = container.querySelector(".path-diff-token.is-add");
        expect(delToken?.textContent ?? null).toBe(oldChanged);
        expect(addToken?.textContent ?? null).toBe(newChanged);
      } finally {
        unmount();
      }
    },
  );

  it("renders symbolRename as styled chips without backticks and previews inline spans", () => {
    const hunk: DiffHunk = {
      id: "h1",
      header: "@@ -10,2 +10,2 @@",
      oldStart: 10,
      oldCount: 2,
      newStart: 10,
      newCount: 2,
      isImportBlock: false,
      gapBefore: null,
      lines: [
        {
          kind: "context",
          oldLineNumber: 9,
          newLineNumber: 9,
          text: "// context",
          spans: [],
          moveArrow: null,
        },
        {
          kind: "modified",
          oldLineNumber: 10,
          newLineNumber: null,
          text: "export function fetchUser() {}",
          spans: [{ operation: "update", startCol: 16, endCol: 25 }],
          moveArrow: null,
        },
        {
          kind: "modified",
          oldLineNumber: null,
          newLineNumber: 10,
          text: "export function loadUser() {}",
          spans: [{ operation: "update", startCol: 16, endCol: 24 }],
          moveArrow: null,
        },
      ],
    };

    const { container, unmount } = mountCard(
      makeDetail({
        hunks: [hunk],
        mechanical: {
          category: "symbolRename",
          headline: "Renamed function `fetchUser` → `loadUser`, 3 occurrences",
          details: null,
          occurrences: 3,
          oldSymbol: "fetchUser",
          newSymbol: "loadUser",
          symbolKind: "function",
          importsAdded: null,
          importsRemoved: null,
        },
      }),
      "mechanical",
    );

    try {
      expect(container.querySelector(".diff-chip.is-del")?.textContent).toBe(
        "fetchUser",
      );
      expect(container.querySelector(".diff-chip.is-add")?.textContent).toBe(
        "loadUser",
      );
      expect(container.textContent).not.toContain("`");
      expect(container.textContent).toContain("3 occurrences");

      const lines = container.querySelectorAll(".summary-preview-line");
      expect(lines).toHaveLength(2);
      expect(lines[0].classList.contains("is-del")).toBe(true);
      expect(lines[1].classList.contains("is-add")).toBe(true);
      expect(lines[0].querySelector(".preview-span-del")?.textContent).toBe(
        "fetchUser",
      );
      expect(lines[1].querySelector(".preview-span-add")?.textContent).toBe(
        "loadUser",
      );
    } finally {
      unmount();
    }
  });

  it("renders all changed lines for small typesOnly edits without a more-lines button", () => {
    const hunk: DiffHunk = {
      id: "h1",
      header: "@@ -4,0 +5,2 @@",
      oldStart: 4,
      oldCount: 0,
      newStart: 5,
      newCount: 2,
      isImportBlock: false,
      gapBefore: null,
      lines: [
        {
          kind: "added",
          oldLineNumber: null,
          newLineNumber: 5,
          text: "  beforeHash?: string;",
          spans: [{ operation: "insert", startCol: 0, endCol: 22 }],
          moveArrow: null,
        },
        {
          kind: "added",
          oldLineNumber: null,
          newLineNumber: 6,
          text: "  autoAccepted?: boolean;",
          spans: [{ operation: "insert", startCol: 0, endCol: 25 }],
          moveArrow: null,
        },
      ],
    };

    const { container, onShowFullDiff, unmount } = mountCard(
      makeDetail({
        hunks: [hunk],
        mechanical: {
          category: "typesOnly",
          headline: "Types only (2 changes)",
          details: null,
          occurrences: 2,
          oldSymbol: null,
          newSymbol: null,
          importsAdded: null,
          importsRemoved: null,
        },
      }),
      "mechanical",
    );

    try {
      expect(container.querySelectorAll(".summary-preview-line")).toHaveLength(
        2,
      );
      expect(container.querySelector(".summary-preview-more")).toBeNull();
      // Whole-line insert spans on purely added lines are filtered out
      expect(container.querySelector(".preview-span-add")).toBeNull();

      container
        .querySelector<HTMLButtonElement>(".summary-action-btn")
        ?.click();
      expect(onShowFullDiff).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
    }
  });

  it("caps preview at 6 lines for importsOnly and emits showFullDiff from the more-lines button", () => {
    const lines = Array.from({ length: 9 }, (_, i) => ({
      kind: "added" as const,
      oldLineNumber: null,
      newLineNumber: i + 1,
      text: `import { item${i} } from "./mod${i}";`,
      spans: [],
      moveArrow: null,
    }));

    const { container, onShowFullDiff, unmount } = mountCard(
      makeDetail({
        hunks: [
          {
            id: "h1",
            header: "@@ -1,0 +1,9 @@",
            oldStart: 1,
            oldCount: 0,
            newStart: 1,
            newCount: 9,
            isImportBlock: true,
            gapBefore: null,
            lines,
          },
        ],
        mechanical: {
          category: "importsOnly",
          headline: "Imports updated: +9 -0",
          details: null,
          occurrences: 9,
          oldSymbol: null,
          newSymbol: null,
          importsAdded: 9,
          importsRemoved: 0,
        },
      }),
      "mechanical",
    );

    try {
      expect(container.querySelectorAll(".summary-preview-line")).toHaveLength(
        6,
      );
      const moreBtn = container.querySelector<HTMLButtonElement>(
        ".summary-preview-more",
      );
      expect(moreBtn).not.toBeNull();
      expect(moreBtn?.textContent).toContain("+3 more changed lines");

      moreBtn?.click();
      expect(onShowFullDiff).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
    }
  });

  it("renders EOL transition chips for formattingOnly hunk-eol without duplicating preview", () => {
    const { container, unmount } = mountCard(
      makeDetail({
        hunks: [
          {
            id: "hunk-eol",
            header: "@@ line endings @@",
            oldStart: 0,
            oldCount: 0,
            newStart: 0,
            newCount: 0,
            isImportBlock: false,
            gapBefore: null,
            lines: [
              {
                kind: "deleted",
                oldLineNumber: null,
                newLineNumber: null,
                text: "Line endings: LF",
                spans: [],
                moveArrow: null,
              },
              {
                kind: "added",
                oldLineNumber: null,
                newLineNumber: null,
                text: "Line endings: CRLF",
                spans: [],
                moveArrow: null,
              },
            ],
          },
        ],
        mechanical: {
          category: "formattingOnly",
          headline: "Formatting only (0 lines)",
          details: null,
          occurrences: 0,
          oldSymbol: null,
          newSymbol: null,
          importsAdded: null,
          importsRemoved: null,
        },
      }),
      "mechanical",
    );

    try {
      expect(container.querySelector(".diff-chip.is-del")?.textContent).toBe(
        "Line endings: LF",
      );
      expect(container.querySelector(".diff-chip.is-add")?.textContent).toBe(
        "Line endings: CRLF",
      );
      expect(container.querySelector(".summary-preview")).toBeNull();
    } finally {
      unmount();
    }
  });

  it("renders hunk line ranges and preview lines for non-EOL formattingOnly", () => {
    const { container, unmount } = mountCard(
      makeDetail({
        hunks: [
          {
            id: "h1",
            header: "@@ -12,4 +12,4 @@",
            oldStart: 12,
            oldCount: 4,
            newStart: 12,
            newCount: 4,
            isImportBlock: false,
            gapBefore: null,
            lines: [
              {
                kind: "deleted",
                oldLineNumber: 12,
                newLineNumber: null,
                text: "const x=1;",
                spans: [],
                moveArrow: null,
              },
              {
                kind: "added",
                oldLineNumber: null,
                newLineNumber: 12,
                text: "const x = 1;",
                spans: [],
                moveArrow: null,
              },
            ],
          },
        ],
        mechanical: {
          category: "formattingOnly",
          headline: "Formatting only (1 line)",
          details: null,
          occurrences: 1,
          oldSymbol: null,
          newSymbol: null,
          importsAdded: null,
          importsRemoved: null,
        },
      }),
      "mechanical",
    );

    try {
      expect(container.textContent).toContain("L12–15");
      expect(container.querySelectorAll(".summary-preview-line")).toHaveLength(
        2,
      );
    } finally {
      unmount();
    }
  });

  it("renders compact large and binary strips with line counts and byte delta", () => {
    const large = mountCard(
      makeDetail({
        isLarge: true,
        beforeLineCount: 4000,
        afterLineCount: 4500,
      }),
      "large",
    );
    try {
      expect(large.container.textContent).toContain("4000 → 4500");
      large.container
        .querySelector<HTMLButtonElement>(".summary-action-btn")
        ?.click();
      expect(large.onShowFullDiff).toHaveBeenCalledTimes(1);
    } finally {
      large.unmount();
    }

    const binary = mountCard(
      makeDetail({
        isBinary: true,
        binaryInfo: {
          format: "PDF",
          beforeSizeBytes: 1024,
          afterSizeBytes: 2560,
        },
      }),
      "binary",
    );
    try {
      expect(binary.container.textContent).toContain("PDF");
      expect(binary.container.querySelector(".summary-delta")?.textContent).toContain(
        "+1.5 KB",
      );
    } finally {
      binary.unmount();
    }
  });
});
