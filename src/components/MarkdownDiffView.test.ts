// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import type {
  DiffHunk,
  FileDiffDetail,
  FileStatus,
  MarkdownPreviewMode,
} from "../types/ipc";

const loadFileLinesMock = vi.fn<(hash: string) => Promise<string[]>>();
const highlightLinesMock = vi.fn();

vi.mock("../api/tauri", () => ({
  loadFileLines: (hash: string) => loadFileLinesMock(hash),
  copyTextToClipboard: vi.fn(),
}));

vi.mock("../composables/useSyntaxHighlighter", () => ({
  isSupportedSyntaxLanguage: (lang: string) => lang === "typescript",
  highlightLines: (...args: unknown[]) => highlightLinesMock(...args),
}));

import MarkdownDiffView from "./MarkdownDiffView.vue";

function makeDetail(overrides: Partial<FileDiffDetail> = {}): FileDiffDetail {
  return {
    path: "README.md",
    oldPath: null,
    language: "markdown",
    engineUsed: "line",
    isStructuralAvailable: false,
    isLarge: false,
    isMinified: false,
    isBinary: false,
    isImage: false,
    isForcedFullView: false,
    binaryInfo: null,
    hunks: [],
    trailingGap: null,
    beforeLineCount: 3,
    afterLineCount: 3,
    mechanical: null,
    canShowSinceLastReview: false,
    isShowingSinceLastReview: false,
    beforeHash: "before-hash",
    afterHash: "after-hash",
    ...overrides,
  };
}

function makeReplaceHunk(
  lineNumber: number,
  overrides: Partial<DiffHunk> = {},
): DiffHunk {
  return {
    id: "h1",
    header: `@@ -${lineNumber},1 +${lineNumber},1 @@`,
    oldStart: lineNumber,
    oldCount: 1,
    newStart: lineNumber,
    newCount: 1,
    isImportBlock: false,
    gapBefore: null,
    lines: [
      {
        kind: "deleted",
        oldLineNumber: lineNumber,
        newLineNumber: null,
        text: "",
        spans: [],
        moveArrow: null,
      },
      {
        kind: "added",
        oldLineNumber: null,
        newLineNumber: lineNumber,
        text: "",
        spans: [],
        moveArrow: null,
      },
    ],
    ...overrides,
  };
}

describe("MarkdownDiffView", () => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  let originalSetHTML: unknown;

  beforeEach(() => {
    setLanguagePreference("ru");
    loadFileLinesMock.mockReset();
    highlightLinesMock.mockReset();
    originalSetHTML = proto.setHTML;
    proto.setHTML = function (this: HTMLElement, html: string) {
      this.innerHTML = html;
    };
  });

  afterEach(() => {
    if (originalSetHTML === undefined) {
      delete proto.setHTML;
    } else {
      proto.setHTML = originalSetHTML;
    }
    setLanguagePreference("system");
  });

  it("highlights additions in After mode and both sides in Before / After mode", async () => {
    loadFileLinesMock.mockImplementation(async (hash) => {
      if (hash === "before-hash") {
        return ["# Заголовок", "", "Старый текст пункта."];
      }
      return ["# Заголовок", "", "Новый улучшенный текст пункта."];
    });

    const detail = ref(makeDetail({ hunks: [makeReplaceHunk(3)] }));
    const previewMode = ref<MarkdownPreviewMode>("after");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(MarkdownDiffView, {
          detail: detail.value,
          previewMode: previewMode.value,
          shikiTheme: "one-dark-pro",
        });
      },
    });
    app.mount(container);

    try {
      await vi.waitFor(() => {
        expect(container.querySelector(".md-single p.md-diff-added")).not.toBeNull();
      });
      expect(container.querySelector(".md-preview.is-whole-added")).toBeNull();
      expect(container.querySelector(".md-preview.is-whole-deleted")).toBeNull();
      expect(
        container.querySelector(".md-single mark.md-diff-span-add")?.textContent,
      ).toBe("Новый улучшенный");
      expect(container.querySelector(".md-diff-deleted")).toBeNull();
      // Unchanged heading above line 3 is collapsed into a gap bar
      expect(container.querySelector(".md-diff-gap-row")).not.toBeNull();

      // Switch to Before / After mode
      previewMode.value = "split";
      await nextTick();

      await vi.waitFor(() => {
        expect(
          container.querySelector('[data-side="before"] p.md-diff-deleted'),
        ).not.toBeNull();
        expect(
          container.querySelector('[data-side="after"] p.md-diff-added'),
        ).not.toBeNull();
      });

      expect(
        container.querySelector('[data-side="before"] mark.md-diff-span-del')
          ?.textContent,
      ).toBe("Старый");
      expect(
        container.querySelector('[data-side="after"] mark.md-diff-span-add')
          ?.textContent,
      ).toBe("Новый улучшенный");

      // Clearing hunks (e.g., ignore whitespace hiding all diffs) shows noVisibleDiff with Show document button
      detail.value = makeDetail({ hunks: [] });
      await nextTick();
      await vi.waitFor(() => {
        expect(container.querySelector(".md-no-diff")).not.toBeNull();
        expect(container.querySelector(".md-diff-added")).toBeNull();
        expect(container.querySelector(".md-diff-deleted")).toBeNull();
      });

      // Clicking "Показать документ" reveals the full document without diff highlights
      container
        .querySelector<HTMLButtonElement>(".md-no-diff button")!
        .click();
      await nextTick();
      await vi.waitFor(() => {
        expect(container.querySelectorAll(".md-pane")).toHaveLength(2);
        expect(container.querySelector(".md-diff-added")).toBeNull();
      });

      // Switch back to After mode
      previewMode.value = "after";
      await nextTick();
      await vi.waitFor(() => {
        expect(container.querySelector(".md-single")).not.toBeNull();
        expect(container.querySelectorAll(".md-pane")).toHaveLength(0);
      });
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("collapses unchanged blocks, supports step and full gap expansion, and highlights newly revealed code blocks", async () => {
    const beforeLines = [
      "# Введение",
      "",
      "```ts",
      "const hidden = 1;",
      "```",
      "",
      "Абзац 1",
      "",
      "Абзац 2",
      "",
      "Абзац 3",
      "",
      "Абзац 4",
      "",
      "Абзац 5",
      "",
      "Абзац 6",
      "",
      "## Раздел",
      "",
      "Старый текст.",
      "",
      "Хвостовой абзац.",
    ];
    const afterLines = beforeLines.map((line) =>
      line === "Старый текст." ? "Новый текст." : line,
    );

    loadFileLinesMock.mockImplementation(async (hash) =>
      hash === "before-hash" ? beforeLines : afterLines,
    );

    highlightLinesMock.mockResolvedValue([
      [
        { content: "const ", color: "#c678dd" },
        { content: "hidden = 1;", color: "#abb2bf" },
      ],
      [],
    ]);

    const detail = makeDetail({
      beforeLineCount: beforeLines.length,
      afterLineCount: afterLines.length,
      hunks: [makeReplaceHunk(21, { contextHeader: "## Раздел" })],
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(MarkdownDiffView, {
          detail,
          previewMode: "after",
          shikiTheme: "one-dark-pro",
        });
      },
    });
    app.mount(container);

    try {
      await vi.waitFor(() => {
        expect(container.querySelector("p.md-diff-added")?.textContent).toBe(
          "Новый текст.",
        );
      });

      // Top and bottom gaps are collapsed; hidden code block is not mounted yet
      const gaps = container.querySelectorAll(".md-diff-gap-row");
      expect(gaps).toHaveLength(2);
      expect(gaps[0].querySelector(".hunk-context")?.textContent?.trim()).toBe(
        "## Раздел",
      );
      expect(container.querySelector("pre code")).toBeNull();
      expect(highlightLinesMock).not.toHaveBeenCalled();

      // Step-expand upward from top gap (shows last 5 blocks: Абзац 3..6 and ## Раздел)
      const stepUpBtn = gaps[0].querySelector<HTMLButtonElement>(".gap-step");
      expect(stepUpBtn).not.toBeNull();
      stepUpBtn!.click();
      await nextTick();

      await vi.waitFor(() => {
        expect(container.textContent).toContain("Абзац 6");
        expect(container.textContent).not.toContain("const hidden = 1;");
      });

      // Expand all remaining blocks in top gap -> reveals fenced code block and highlights it with Shiki
      const expandAllBtn = container.querySelector<HTMLButtonElement>(
        ".md-diff-gap-row .gap-controls button",
      );
      expandAllBtn!.click();
      await nextTick();

      await vi.waitFor(() => {
        expect(container.querySelector("pre code span[style]")).not.toBeNull();
        expect(container.textContent).toContain("const hidden = 1;");
      });
      expect(highlightLinesMock).toHaveBeenCalledTimes(1);
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("renders hatched empty placeholder on before side for pure additions in split mode and deleted blocks in after mode", async () => {
    const beforeLines = ["Контекст до.", "", "Контекст после."];
    const afterLines = [
      "Контекст до.",
      "",
      "Добавленный абзац.",
      "",
      "Контекст после.",
    ];

    loadFileLinesMock.mockImplementation(async (hash) =>
      hash === "before-hash" ? beforeLines : afterLines,
    );

    const detail = ref(
      makeDetail({
        beforeLineCount: beforeLines.length,
        afterLineCount: afterLines.length,
        hunks: [
          {
            id: "h1",
            header: "@@ -1,3 +1,5 @@",
            oldStart: 1,
            oldCount: 3,
            newStart: 1,
            newCount: 5,
            isImportBlock: false,
            gapBefore: null,
            lines: [
              { kind: "context", oldLineNumber: 1, newLineNumber: 1, text: "", spans: [], moveArrow: null },
              { kind: "context", oldLineNumber: 2, newLineNumber: 2, text: "", spans: [], moveArrow: null },
              { kind: "added", oldLineNumber: null, newLineNumber: 3, text: "", spans: [], moveArrow: null },
              { kind: "added", oldLineNumber: null, newLineNumber: 4, text: "", spans: [], moveArrow: null },
              { kind: "context", oldLineNumber: 3, newLineNumber: 5, text: "", spans: [], moveArrow: null },
            ],
          },
        ],
      }),
    );

    const previewMode = ref<MarkdownPreviewMode>("split");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(MarkdownDiffView, {
          detail: detail.value,
          previewMode: previewMode.value,
          shikiTheme: "one-dark-pro",
        });
      },
    });
    app.mount(container);

    try {
      await vi.waitFor(() => {
        expect(
          container.querySelector('.md-split-cell.diff-split-empty[data-side="before"]'),
        ).not.toBeNull();
        expect(
          container.querySelector('[data-side="after"] p.md-diff-added')?.textContent,
        ).toBe("Добавленный абзац.");
      });

      // Pure deletion in Preview (after) mode renders the deleted block with md-diff-deleted
      loadFileLinesMock.mockImplementation(async (hash) =>
        hash === "del-before" ? afterLines : beforeLines,
      );
      previewMode.value = "after";
      detail.value = makeDetail({
        beforeHash: "del-before",
        afterHash: "del-after",
        beforeLineCount: afterLines.length,
        afterLineCount: beforeLines.length,
        hunks: [
          {
            id: "h1",
            header: "@@ -1,5 +1,3 @@",
            oldStart: 1,
            oldCount: 5,
            newStart: 1,
            newCount: 3,
            isImportBlock: false,
            gapBefore: null,
            lines: [
              { kind: "context", oldLineNumber: 1, newLineNumber: 1, text: "", spans: [], moveArrow: null },
              { kind: "context", oldLineNumber: 2, newLineNumber: 2, text: "", spans: [], moveArrow: null },
              { kind: "deleted", oldLineNumber: 3, newLineNumber: null, text: "", spans: [], moveArrow: null },
              { kind: "deleted", oldLineNumber: 4, newLineNumber: null, text: "", spans: [], moveArrow: null },
              { kind: "context", oldLineNumber: 5, newLineNumber: 3, text: "", spans: [], moveArrow: null },
            ],
          },
        ],
      });
      await nextTick();

      await vi.waitFor(() => {
        expect(
          container.querySelector(".md-single p.md-diff-deleted")?.textContent,
        ).toBe("Добавленный абзац.");
      });
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("does not highlight newly added markdown files without a before version", async () => {
    loadFileLinesMock.mockResolvedValue(["# Новый файл", "", "Содержимое файла."]);

    const detail = makeDetail({
      beforeHash: "",
      beforeLineCount: 0,
      afterHash: "new-hash",
      afterLineCount: 3,
      hunks: [
        {
          id: "h1",
          header: "@@ -0,0 +1,3 @@",
          oldStart: 0,
          oldCount: 0,
          newStart: 1,
          newCount: 3,
          isImportBlock: false,
          gapBefore: null,
          lines: [
            { kind: "added", oldLineNumber: null, newLineNumber: 1, text: "", spans: [], moveArrow: null },
            { kind: "added", oldLineNumber: null, newLineNumber: 2, text: "", spans: [], moveArrow: null },
            { kind: "added", oldLineNumber: null, newLineNumber: 3, text: "", spans: [], moveArrow: null },
          ],
        },
      ],
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(MarkdownDiffView, {
          detail,
          previewMode: "split",
          shikiTheme: "one-dark-pro",
        });
      },
    });
    app.mount(container);

    try {
      await vi.waitFor(() => {
        expect(container.querySelector(".md-single h1")?.textContent).toBe("Новый файл");
      });
      expect(container.querySelector(".md-preview.is-whole-added")).not.toBeNull();
      expect(container.querySelector(".md-diff-added")).toBeNull();
      expect(container.querySelector(".md-diff-span-add")).toBeNull();
      expect(container.querySelector(".md-diff-gap-row")).toBeNull();
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("renders deleted markdown files in single pane with deleted styling", async () => {
    loadFileLinesMock.mockResolvedValue(["# Удалённый файл", "", "Старое содержимое."]);

    const detail = makeDetail({
      beforeHash: "old-hash",
      beforeLineCount: 3,
      afterHash: "",
      afterLineCount: 0,
      hunks: [],
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(MarkdownDiffView, {
          detail,
          status: "deleted",
          previewMode: "split",
          shikiTheme: "one-dark-pro",
        });
      },
    });
    app.mount(container);

    try {
      await vi.waitFor(() => {
        expect(container.querySelector(".md-single h1")?.textContent).toBe("Удалённый файл");
      });
      expect(container.querySelectorAll(".md-pane")).toHaveLength(0);
      expect(container.querySelector(".md-preview.is-whole-deleted")).not.toBeNull();
      expect(container.querySelector(".md-diff-gap-row")).toBeNull();
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("distinguishes cleared, filled, empty deleted, and sinceLastReview added markdown files", async () => {
    loadFileLinesMock.mockImplementation(async (hash) => {
      if (hash === "before-hash") return ["# Было"];
      if (hash === "after-hash") return ["# Стало"];
      return [];
    });

    const detail = ref(
      makeDetail({
        beforeHash: "before-hash",
        beforeLineCount: 1,
        afterHash: "",
        afterLineCount: 0,
      }),
    );
    const status = ref<FileStatus>("modified");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(MarkdownDiffView, {
          detail: detail.value,
          status: status.value,
          previewMode: "after",
          shikiTheme: "one-dark-pro",
        });
      },
    });
    app.mount(container);

    try {
      // Modified file whose entire content was removed
      await vi.waitFor(() => {
        expect(container.querySelector(".md-preview.is-whole-deleted")).not.toBeNull();
      });

      // Previously empty modified file with new content
      detail.value = makeDetail({
        beforeHash: "",
        beforeLineCount: 0,
        afterHash: "after-hash",
        afterLineCount: 1,
      });
      await nextTick();
      await vi.waitFor(() => {
        expect(container.querySelector(".md-preview.is-whole-added")).not.toBeNull();
      });

      // Empty deleted file
      status.value = "deleted";
      detail.value = makeDetail({
        beforeHash: "",
        beforeLineCount: 0,
        afterHash: "",
        afterLineCount: 0,
      });
      await nextTick();
      await vi.waitFor(() => {
        expect(container.querySelector(".md-preview.is-whole-deleted")).not.toBeNull();
      });

      // Added file reviewed and showing diff since last review (both sides exist)
      status.value = "added";
      detail.value = makeDetail({
        beforeHash: "before-hash",
        beforeLineCount: 1,
        afterHash: "after-hash",
        afterLineCount: 1,
        isShowingSinceLastReview: true,
        hunks: [makeReplaceHunk(1)],
      });
      await nextTick();
      await vi.waitFor(() => {
        expect(container.querySelector(".md-single h1.md-diff-added")).not.toBeNull();
      });
      expect(container.querySelector(".md-preview.is-whole-added")).toBeNull();
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("preserves diff highlights inside fenced code blocks after Shiki syntax highlighting", async () => {
    loadFileLinesMock.mockImplementation(async (hash) => {
      if (hash === "before-hash") {
        return ["```ts", "const count = 1;", "```"];
      }
      return ["```ts", "const count = 42;", "```"];
    });

    highlightLinesMock.mockResolvedValue([
      [
        { content: "const ", color: "#c678dd" },
        { content: "count = ", color: "#abb2bf" },
        { content: "42", color: "#d19a66" },
        { content: ";", color: "#abb2bf" },
      ],
      [],
    ]);

    const shikiTheme = ref("one-dark-pro");
    const detail = makeDetail({ hunks: [makeReplaceHunk(2)] });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(MarkdownDiffView, {
          detail,
          previewMode: "after",
          shikiTheme: shikiTheme.value,
        });
      },
    });
    app.mount(container);

    try {
      await vi.waitFor(() => {
        expect(container.querySelector(".md-code-block.md-diff-added")).not.toBeNull();
        expect(container.querySelector("pre code span[style]")).not.toBeNull();
        expect(
          container.querySelector("pre code mark.md-diff-span-add")?.textContent,
        ).toBe("42");
      });

      // Switching shikiTheme re-runs Shiki and still preserves word-level diff marks
      shikiTheme.value = "github-light";
      await nextTick();
      await vi.waitFor(() => {
        expect(highlightLinesMock).toHaveBeenCalledWith(
          expect.any(String),
          expect.any(Array),
          "typescript",
          "github-light",
        );
        expect(
          container.querySelector("pre code mark.md-diff-span-add")?.textContent,
        ).toBe("42");
      });
    } finally {
      app.unmount();
      container.remove();
    }
  });
});
