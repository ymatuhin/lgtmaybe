// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setLanguagePreference } from "../i18n";
import type { DiffHunk, DiffLine } from "../types/ipc";
import { safeRenderMarkdownDiff } from "./markdownDiff";

function makeHunk(lines: Array<Partial<DiffLine> & Pick<DiffLine, "kind">>): DiffHunk {
  return {
    id: "h1",
    header: "@@ -1,1 +1,1 @@",
    oldStart: 1,
    oldCount: 1,
    newStart: 1,
    newCount: 1,
    isImportBlock: false,
    gapBefore: null,
    lines: lines.map((line) => ({
      oldLineNumber: null,
      newLineNumber: null,
      text: "",
      spans: [],
      moveArrow: null,
      ...line,
    })),
  };
}

describe("safeRenderMarkdownDiff", () => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  let originalSetHTML: unknown;

  beforeEach(() => {
    setLanguagePreference("ru");
    originalSetHTML = proto.setHTML;
    proto.setHTML = function (this: HTMLElement, html: string) {
      this.innerHTML = html
        .replace(/<script[\s\S]*?<\/script>/gi, "")
        .replace(/\son\w+="[^"]*"/gi, "");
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

  it("highlights modified blocks and changed words on both sides while preserving inline markup", async () => {
    const beforeMarkdown = [
      "# Реализация",
      "",
      "Проверяй поведение через старый интерфейс.",
      "",
      "Неизменённый абзац.",
    ].join("\n");

    const afterMarkdown = [
      "# Реализация",
      "",
      "Проверяй изменившееся поведение через `публичный` [интерфейс](https://example.com).",
      "",
      "Неизменённый абзац.",
    ].join("\n");

    const hunks = [
      makeHunk([
        { kind: "context", oldLineNumber: 1, newLineNumber: 1 },
        { kind: "context", oldLineNumber: 2, newLineNumber: 2 },
        { kind: "deleted", oldLineNumber: 3 },
        { kind: "added", newLineNumber: 3 },
        { kind: "context", oldLineNumber: 4, newLineNumber: 4 },
      ]),
    ];

    const beforeEl = document.createElement("div");
    const afterEl = document.createElement("div");

    await safeRenderMarkdownDiff({
      beforeEl,
      afterEl,
      beforeMarkdown,
      afterMarkdown,
      hunks,
    });

    const afterParagraphs = afterEl.querySelectorAll("p");
    expect(afterParagraphs[0].classList.contains("md-diff-added")).toBe(true);
    expect(afterParagraphs[1].classList.contains("md-diff-added")).toBe(false);
    expect(afterEl.querySelector("h1")?.classList.contains("md-diff-added")).toBe(false);

    const addedMarks = Array.from(
      afterParagraphs[0].querySelectorAll("mark.md-diff-span-add"),
    ).map((el) => el.textContent);
    expect(addedMarks).toEqual(["изменившееся", "публичный"]);

    // Inline code and link stay intact
    expect(afterParagraphs[0].querySelector("code mark.md-diff-span-add")?.textContent).toBe(
      "публичный",
    );
    expect(afterParagraphs[0].querySelector("a")?.getAttribute("href")).toBe(
      "https://example.com",
    );

    const beforeParagraphs = beforeEl.querySelectorAll("p");
    expect(beforeParagraphs[0].classList.contains("md-diff-deleted")).toBe(true);
    expect(beforeParagraphs[1].classList.contains("md-diff-deleted")).toBe(false);
    const deletedMarks = Array.from(
      beforeParagraphs[0].querySelectorAll("mark.md-diff-span-del"),
    ).map((el) => el.textContent);
    expect(deletedMarks).toEqual(["старый"]);
  });

  it("highlights purely added blocks without noisy inline word marks", async () => {
    const beforeMarkdown = ["Первый абзац.", "", "Третий абзац."].join("\n");
    const afterMarkdown = [
      "Первый абзац.",
      "",
      "Новый добавленный абзац целиком.",
      "",
      "Третий абзац.",
    ].join("\n");

    const hunks = [
      makeHunk([
        { kind: "context", oldLineNumber: 2, newLineNumber: 2 },
        { kind: "added", newLineNumber: 3 },
        { kind: "added", newLineNumber: 4 },
        { kind: "context", oldLineNumber: 3, newLineNumber: 5 },
      ]),
    ];

    const afterEl = document.createElement("div");
    await safeRenderMarkdownDiff({
      beforeEl: null,
      afterEl,
      beforeMarkdown,
      afterMarkdown,
      hunks,
    });

    const paragraphs = afterEl.querySelectorAll("p");
    expect(paragraphs[0].classList.contains("md-diff-added")).toBe(false);
    expect(paragraphs[1].classList.contains("md-diff-added")).toBe(true);
    expect(paragraphs[2].classList.contains("md-diff-added")).toBe(false);
    expect(afterEl.querySelectorAll("mark.md-diff-span-add")).toHaveLength(0);
  });

  it("falls back to block-level highlight when a block is rewritten completely", async () => {
    const beforeMarkdown = "Установка зависимостей через пакетный менеджер.";
    const afterMarkdown = "Лицензия проекта AGPL и правила распространения кода.";

    const hunks = [
      makeHunk([
        { kind: "deleted", oldLineNumber: 1 },
        { kind: "added", newLineNumber: 1 },
      ]),
    ];

    const afterEl = document.createElement("div");
    await safeRenderMarkdownDiff({
      beforeEl: null,
      afterEl,
      beforeMarkdown,
      afterMarkdown,
      hunks,
    });

    const p = afterEl.querySelector("p");
    expect(p?.classList.contains("md-diff-added")).toBe(true);
    expect(afterEl.querySelectorAll("mark.md-diff-span-add")).toHaveLength(0);
  });

  it("highlights only the changed nested list item or only the parent lead text", async () => {
    const beforeMarkdown = [
      "1. Родительский пункт",
      "   - Первый подпункт",
      "   - Второй подпункт",
    ].join("\n");

    const afterNestedEdit = [
      "1. Родительский пункт",
      "   - Первый подпункт",
      "   - Второй обновлённый подпункт",
    ].join("\n");

    const nestedEl = document.createElement("div");
    await safeRenderMarkdownDiff({
      beforeEl: null,
      afterEl: nestedEl,
      beforeMarkdown,
      afterMarkdown: afterNestedEdit,
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 2, newLineNumber: 2 },
          { kind: "deleted", oldLineNumber: 3 },
          { kind: "added", newLineNumber: 3 },
        ]),
      ],
    });

    expect(nestedEl.querySelector(".md-list-lead")?.classList.contains("md-diff-added")).toBe(
      false,
    );
    const subItems = nestedEl.querySelectorAll("ul > li");
    expect(subItems[0].classList.contains("md-diff-added")).toBe(false);
    expect(subItems[1].classList.contains("md-diff-added")).toBe(true);
    expect(subItems[1].querySelector("mark.md-diff-span-add")?.textContent).toBe(
      "обновлённый",
    );

    const afterParentEdit = [
      "1. Родительский новый пункт",
      "   - Первый подпункт",
      "   - Второй подпункт",
    ].join("\n");

    const parentEl = document.createElement("div");
    await safeRenderMarkdownDiff({
      beforeEl: null,
      afterEl: parentEl,
      beforeMarkdown,
      afterMarkdown: afterParentEdit,
      hunks: [
        makeHunk([
          { kind: "deleted", oldLineNumber: 1 },
          { kind: "added", newLineNumber: 1 },
          { kind: "context", oldLineNumber: 2, newLineNumber: 2 },
        ]),
      ],
    });

    const lead = parentEl.querySelector(".md-list-lead");
    expect(lead?.classList.contains("md-diff-added")).toBe(true);
    expect(lead?.querySelector("mark.md-diff-span-add")?.textContent).toBe("новый");
    expect(parentEl.querySelectorAll("ul > li.md-diff-added")).toHaveLength(0);
  });

  it("highlights only the changed table row and wraps marks inside cells", async () => {
    const beforeMarkdown = [
      "| Команда | Описание |",
      "| --- | --- |",
      "| build | Сборка |",
      "| test | Старые тесты |",
    ].join("\n");

    const afterMarkdown = [
      "| Команда | Описание |",
      "| --- | --- |",
      "| build | Сборка |",
      "| test | Новые быстрые тесты |",
    ].join("\n");

    const afterEl = document.createElement("div");
    await safeRenderMarkdownDiff({
      beforeEl: null,
      afterEl,
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 3, newLineNumber: 3 },
          { kind: "deleted", oldLineNumber: 4 },
          { kind: "added", newLineNumber: 4 },
        ]),
      ],
    });

    const rows = afterEl.querySelectorAll("tbody tr");
    expect(rows[0].classList.contains("md-diff-added")).toBe(false);
    expect(rows[1].classList.contains("md-diff-added")).toBe(true);
    expect(rows[1].querySelector(":scope > mark")).toBeNull();
    expect(
      Array.from(rows[1].querySelectorAll("td mark.md-diff-span-add")).map(
        (el) => el.textContent,
      ),
    ).toEqual(["Новые быстрые"]);
  });

  it("strips spoofed diff classes and unsafe markup from untrusted markdown", async () => {
    const beforeMarkdown = "Обычный текст.";
    const afterMarkdown = [
      "Обычный текст.",
      "",
      '<p class="md-diff-added">Поддельный блок</p>',
      '<script>alert(1)</script>',
    ].join("\n");

    const afterEl = document.createElement("div");
    await safeRenderMarkdownDiff({
      beforeEl: null,
      afterEl,
      beforeMarkdown,
      afterMarkdown,
      hunks: [],
    });

    expect(afterEl.querySelector("script")).toBeNull();
    expect(afterEl.querySelector(".md-diff-added")).toBeNull();
  });

  it("preserves diff highlight on alert title when an alert marker followed by a blank line changes", async () => {
    const beforeMarkdown = ["> [!NOTE]", ">", "> Текст предупреждения."].join(
      "\n",
    );
    const afterMarkdown = ["> [!TIP]", ">", "> Текст предупреждения."].join(
      "\n",
    );

    const beforeEl = document.createElement("div");
    const afterEl = document.createElement("div");

    await safeRenderMarkdownDiff({
      beforeEl,
      afterEl,
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "deleted", oldLineNumber: 1 },
          { kind: "added", newLineNumber: 1 },
          { kind: "context", oldLineNumber: 2, newLineNumber: 2 },
          { kind: "context", oldLineNumber: 3, newLineNumber: 3 },
        ]),
      ],
    });

    expect(
      beforeEl.querySelector(".md-alert-title")?.classList.contains("md-diff-deleted"),
    ).toBe(true);
    expect(
      afterEl.querySelector(".md-alert-title")?.classList.contains("md-diff-added"),
    ).toBe(true);
  });

  it("handles <br> hard line breaks and NFD combining marks without splitting diacritics", async () => {
    const beforeMarkdown = ["первая строка  ", "старыи\u0306 хвост"].join("\n");
    const afterMarkdown = ["первая строка  ", "новыи\u0306 хвост"].join("\n");

    const afterEl = document.createElement("div");
    await safeRenderMarkdownDiff({
      beforeEl: null,
      afterEl,
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 1, newLineNumber: 1 },
          { kind: "deleted", oldLineNumber: 2 },
          { kind: "added", newLineNumber: 2 },
        ]),
      ],
    });

    const marks = Array.from(
      afterEl.querySelectorAll("p.md-diff-added mark.md-diff-span-add"),
    ).map((el) => el.textContent);
    expect(marks).toEqual(["новыи\u0306"]);
  });

  it("does not bridge newlines inside fenced code blocks and ignores punctuation-only similarity", async () => {
    const beforeMarkdown = [
      "```ts",
      "const a = foo(1, 2);",
      "const b = oldVal;",
      "```",
      "",
      "```ts",
      "const alpha = foo(1, 2);",
      "```",
    ].join("\n");

    const afterMarkdown = [
      "```ts",
      "const a = bar(1, 2);",
      "const b = newVal;",
      "```",
      "",
      "```ts",
      "let beta = bar(3, 4);",
      "```",
    ].join("\n");

    const afterEl = document.createElement("div");
    await safeRenderMarkdownDiff({
      beforeEl: null,
      afterEl,
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "deleted", oldLineNumber: 2 },
          { kind: "deleted", oldLineNumber: 3 },
          { kind: "added", newLineNumber: 2 },
          { kind: "added", newLineNumber: 3 },
        ]),
        makeHunk([
          { kind: "deleted", oldLineNumber: 7 },
          { kind: "added", newLineNumber: 7 },
        ]),
      ],
    });

    const blocks = afterEl.querySelectorAll(".md-code-block");
    expect(blocks[0].classList.contains("md-diff-added")).toBe(true);
    expect(
      Array.from(blocks[0].querySelectorAll("mark.md-diff-span-add")).map(
        (el) => el.textContent,
      ),
    ).toEqual(["bar", "newVal"]);

    expect(blocks[1].classList.contains("md-diff-added")).toBe(true);
    expect(blocks[1].querySelectorAll("mark.md-diff-span-add")).toHaveLength(0);
  });
});
