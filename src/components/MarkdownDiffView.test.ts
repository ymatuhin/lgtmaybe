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

function makeReplaceHunk(lineNumber: number): DiffHunk {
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

      // Switch to Before / After mode
      previewMode.value = "split";
      await nextTick();

      await vi.waitFor(() => {
        expect(container.querySelectorAll(".md-pane")).toHaveLength(2);
        expect(container.querySelector(".md-pane p.md-diff-deleted")).not.toBeNull();
        expect(container.querySelector(".md-pane p.md-diff-added")).not.toBeNull();
      });

      const panes = container.querySelectorAll(".md-pane");
      expect(panes[0].querySelector("mark.md-diff-span-del")?.textContent).toBe("Старый");
      expect(panes[1].querySelector("mark.md-diff-span-add")?.textContent).toBe(
        "Новый улучшенный",
      );

      // Clearing hunks (e.g., ignore whitespace hiding all diffs) clears highlights
      detail.value = makeDetail({ hunks: [] });
      await nextTick();
      await vi.waitFor(() => {
        expect(container.querySelector(".md-diff-added")).toBeNull();
        expect(container.querySelector(".md-diff-deleted")).toBeNull();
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
