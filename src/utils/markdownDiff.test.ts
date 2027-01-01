// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setLanguagePreference } from "../i18n";
import type { DiffHunk, DiffLine } from "../types/ipc";
import {
  buildMarkdownDiffSections,
  mountMarkdownUnits,
  type MarkdownDiffBlockUnit,
  type MarkdownDiffSection,
} from "./markdownDiff";

function makeHunk(
  lines: Array<Partial<DiffLine> & Pick<DiffLine, "kind">>,
  overrides: Partial<DiffHunk> = {},
): DiffHunk {
  const fullLines: DiffLine[] = lines.map((line) => ({
    oldLineNumber: null,
    newLineNumber: null,
    text: "",
    spans: [],
    moveArrow: null,
    ...line,
  }));
  const oldNums = fullLines
    .map((l) => l.oldLineNumber)
    .filter((n): n is number => n != null);
  const newNums = fullLines
    .map((l) => l.newLineNumber)
    .filter((n): n is number => n != null);

  return {
    id: "h1",
    header: "@@ -1,1 +1,1 @@",
    oldStart: oldNums.length > 0 ? Math.min(...oldNums) : 1,
    oldCount: oldNums.length,
    newStart: newNums.length > 0 ? Math.min(...newNums) : 1,
    newCount: newNums.length,
    isImportBlock: false,
    gapBefore: null,
    lines: fullLines,
    ...overrides,
  };
}

function mountAllUnits(
  sections: MarkdownDiffSection[],
  side: "before" | "after",
  includeGaps = false,
): HTMLDivElement {
  const el = document.createElement("div");
  const units: MarkdownDiffBlockUnit[] = [];
  for (const section of sections) {
    if (section.kind === "gap") {
      if (includeGaps) {
        units.push(...(side === "before" ? section.beforeUnits : section.afterUnits));
      }
      continue;
    }
    for (const row of section.rows) {
      if (side === "before") {
        units.push(...row.beforeUnits);
      } else if (row.afterUnits.length > 0) {
        units.push(...row.afterUnits);
      } else {
        units.push(...row.beforeUnits);
      }
    }
  }
  mountMarkdownUnits(el, units);
  return el;
}

describe("buildMarkdownDiffSections", () => {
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

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks,
      includeBefore: true,
      includeAfter: true,
    });

    // Unchanged trailing paragraph is collapsed into a trailing gap
    expect(result.sections.map((s) => s.kind)).toEqual(["band", "gap"]);

    const beforeEl = mountAllUnits(result.sections, "before", true);
    const afterEl = mountAllUnits(result.sections, "after", true);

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

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks,
      includeBefore: false,
      includeAfter: true,
    });

    const afterEl = mountAllUnits(result.sections, "after", true);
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

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks,
      includeBefore: false,
      includeAfter: true,
    });

    const afterEl = mountAllUnits(result.sections, "after");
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

    const nestedResult = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown: afterNestedEdit,
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 2, newLineNumber: 2 },
          { kind: "deleted", oldLineNumber: 3 },
          { kind: "added", newLineNumber: 3 },
        ]),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    const nestedEl = mountAllUnits(nestedResult.sections, "after");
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

    const parentResult = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown: afterParentEdit,
      hunks: [
        makeHunk([
          { kind: "deleted", oldLineNumber: 1 },
          { kind: "added", newLineNumber: 1 },
          { kind: "context", oldLineNumber: 2, newLineNumber: 2 },
        ]),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    const parentEl = mountAllUnits(parentResult.sections, "after");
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

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 3, newLineNumber: 3 },
          { kind: "deleted", oldLineNumber: 4 },
          { kind: "added", newLineNumber: 4 },
        ]),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    const afterEl = mountAllUnits(result.sections, "after");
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
      "<script>alert(1)</script>",
    ].join("\n");

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks: [],
      includeBefore: false,
      includeAfter: true,
    });

    const afterEl = mountAllUnits(result.sections, "after", true);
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

    const result = await buildMarkdownDiffSections({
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
      includeBefore: true,
      includeAfter: true,
    });

    const beforeEl = mountAllUnits(result.sections, "before");
    const afterEl = mountAllUnits(result.sections, "after");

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

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 1, newLineNumber: 1 },
          { kind: "deleted", oldLineNumber: 2 },
          { kind: "added", newLineNumber: 2 },
        ]),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    const afterEl = mountAllUnits(result.sections, "after");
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

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "deleted", oldLineNumber: 2 },
          { kind: "deleted", oldLineNumber: 3 },
          { kind: "added", newLineNumber: 2 },
          { kind: "added", newLineNumber: 3 },
        ]),
        makeHunk(
          [
            { kind: "deleted", oldLineNumber: 7 },
            { kind: "added", newLineNumber: 7 },
          ],
          { id: "h2", header: "@@ -7,1 +7,1 @@" },
        ),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    const afterEl = mountAllUnits(result.sections, "after");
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

  it("collapses unchanged sections and leading list items into one merged gap and aligns split rows", async () => {
    const beforeMarkdown = [
      "# Документация",
      "",
      "Вводный абзац.",
      "",
      "## Выкладка",
      "",
      "- Первый пункт выкладки",
      "- Второй пункт выкладки",
      "- Третий пункт выкладки",
      "- В конце deploy сбрасывается Varnish.",
      "",
      "## Post-deploy smoke",
      "",
      "После деплоя запускаются проверки.",
      "",
      "Ещё один абзац в конце.",
    ].join("\n");

    const afterMarkdown = [
      "# Документация",
      "",
      "Вводный абзац.",
      "",
      "## Выкладка",
      "",
      "- Первый пункт выкладки",
      "- Второй пункт выкладки",
      "- Третий пункт выкладки",
      "- В конце deploy сбрасывается Varnish.",
      "- В релизном пайплайне доступна ручная job.",
      "",
      "## Post-deploy smoke",
      "",
      "После деплоя запускаются проверки.",
      "",
      "Ещё один абзац в конце.",
    ].join("\n");

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk(
          [
            { kind: "context", oldLineNumber: 10, newLineNumber: 10 },
            { kind: "added", newLineNumber: 11 },
            { kind: "context", oldLineNumber: 11, newLineNumber: 12 },
            { kind: "context", oldLineNumber: 12, newLineNumber: 13 },
          ],
          { contextHeader: "## Выкладка" },
        ),
      ],
      includeBefore: true,
      includeAfter: true,
    });

    expect(result.sections.map((s) => s.kind)).toEqual(["gap", "band", "gap"]);

    const topGap = result.sections[0];
    expect(topGap.kind).toBe("gap");
    if (topGap.kind === "gap") {
      expect(topGap.contextHeader).toBe("## Выкладка");
      expect(topGap.hiddenLineCount).toBe(9);
      expect(topGap.allowDown).toBe(false);
      expect(topGap.allowUp).toBe(true);
      expect(topGap.isHunkAnchor).toBe(true);
      // Includes # Документация, Вводный абзац, ## Выкладка, and first 3 list items
      expect(topGap.afterUnits).toHaveLength(6);
    }

    const band = result.sections[1];
    expect(band.kind).toBe("band");
    if (band.kind === "band") {
      expect(band.rows).toHaveLength(3);
      // Row 0: context bullet
      expect(band.rows[0].kind).toBe("context");
      expect(band.rows[0].beforeUnits).toHaveLength(1);
      expect(band.rows[0].afterUnits).toHaveLength(1);
      // Row 1: pure addition -> beforeUnits empty, afterUnits has added <li>
      expect(band.rows[1].kind).toBe("change");
      expect(band.rows[1].beforeUnits).toHaveLength(0);
      expect(band.rows[1].afterUnits).toHaveLength(1);
      expect(band.rows[1].afterUnits[0].el.classList.contains("md-diff-added")).toBe(
        true,
      );
      // Row 2: context heading aligned on both sides
      expect(band.rows[2].kind).toBe("context");
      expect(band.rows[2].beforeUnits[0].el.tagName).toBe("H2");
      expect(band.rows[2].afterUnits[0].el.tagName).toBe("H2");
    }

    const bottomGap = result.sections[2];
    expect(bottomGap.kind).toBe("gap");
    if (bottomGap.kind === "gap") {
      expect(bottomGap.contextHeader).toBeNull();
      expect(bottomGap.allowDown).toBe(true);
      expect(bottomGap.allowUp).toBe(false);
      expect(bottomGap.isHunkAnchor).toBe(false);
    }
  });

  it("does not repeat contextHeader when the band starts with that same heading and preserves <ol start>", async () => {
    const beforeMarkdown = [
      "# Начало",
      "",
      "1. Первый",
      "2. Второй",
      "3. Третий",
      "4. Четвёртый",
      "",
      "## Секция",
      "",
      "Старый текст.",
    ].join("\n");

    const afterMarkdown = [
      "# Начало",
      "",
      "1. Первый",
      "2. Второй",
      "3. Третий",
      "4. Четвёртый",
      "",
      "## Секция",
      "",
      "Новый текст.",
    ].join("\n");

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk(
          [
            { kind: "context", oldLineNumber: 8, newLineNumber: 8 },
            { kind: "context", oldLineNumber: 9, newLineNumber: 9 },
            { kind: "deleted", oldLineNumber: 10 },
            { kind: "added", newLineNumber: 10 },
          ],
          { contextHeader: "## Секция" },
        ),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    const topGap = result.sections[0];
    expect(topGap.kind).toBe("gap");
    if (topGap.kind === "gap") {
      expect(topGap.contextHeader).toBeNull();
    }

    // Mounting a slice starting at item 3 sets <ol start="3">
    const olResult = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown: beforeMarkdown.replace("4. Четвёртый", "4. Обновлённый"),
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 5, newLineNumber: 5 },
          { kind: "deleted", oldLineNumber: 6 },
          { kind: "added", newLineNumber: 6 },
        ]),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    const bandEl = mountAllUnits(olResult.sections, "after");
    const ol = bandEl.querySelector("ol");
    expect(ol?.getAttribute("start")).toBe("3");
    expect(ol?.querySelectorAll("li")).toHaveLength(2);
  });

  it("renders purely deleted blocks in red in single-column Preview mode", async () => {
    const beforeMarkdown = [
      "Первый абзац.",
      "",
      "Удалённый абзац целиком.",
      "",
      "Последний абзац.",
    ].join("\n");

    const afterMarkdown = ["Первый абзац.", "", "Последний абзац."].join("\n");

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 1, newLineNumber: 1 },
          { kind: "context", oldLineNumber: 2, newLineNumber: 2 },
          { kind: "deleted", oldLineNumber: 3 },
          { kind: "deleted", oldLineNumber: 4 },
          { kind: "context", oldLineNumber: 5, newLineNumber: 3 },
        ]),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    const previewEl = mountAllUnits(result.sections, "after");
    const paragraphs = previewEl.querySelectorAll("p");
    expect(paragraphs).toHaveLength(3);
    expect(paragraphs[0].textContent).toBe("Первый абзац.");
    expect(paragraphs[1].textContent).toBe("Удалённый абзац целиком.");
    expect(paragraphs[1].classList.contains("md-diff-deleted")).toBe(true);
    expect(paragraphs[2].textContent).toBe("Последний абзац.");
  });

  it("collapses unchanged tbody rows in long tables and expands both sides together on click", async () => {
    const makeTable = (row6Value: string) =>
      [
        "| Ключ | Значение |",
        "| --- | --- |",
        "| r1 | v1 |",
        "| r2 | v2 |",
        "| r3 | v3 |",
        "| r4 | v4 |",
        "| r5 | v5 |",
        `| r6 | ${row6Value} |`,
        "| r7 | v7 |",
      ].join("\n");

    const result = await buildMarkdownDiffSections({
      beforeMarkdown: makeTable("old"),
      afterMarkdown: makeTable("new"),
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 7, newLineNumber: 7 },
          { kind: "deleted", oldLineNumber: 8 },
          { kind: "added", newLineNumber: 8 },
          { kind: "context", oldLineNumber: 9, newLineNumber: 9 },
        ]),
      ],
      includeBefore: true,
      includeAfter: true,
    });

    const beforeEl = mountAllUnits(result.sections, "before");
    const afterEl = mountAllUnits(result.sections, "after");

    // thead remains visible; first 4 unchanged rows (r1..r4) are collapsed behind one gap row
    expect(afterEl.querySelector("thead tr")).not.toBeNull();
    expect(afterEl.querySelectorAll("tbody tr.md-collapsed-item")).toHaveLength(4);
    expect(beforeEl.querySelectorAll("tbody tr.md-collapsed-item")).toHaveLength(4);

    const gapBtn = afterEl.querySelector<HTMLButtonElement>(
      "tbody tr.md-inline-gap-row .md-inline-gap-btn",
    );
    expect(gapBtn).not.toBeNull();

    // Clicking gap button on after side expands both after and before tables
    gapBtn!.click();
    expect(afterEl.querySelectorAll("tbody tr.md-collapsed-item")).toHaveLength(0);
    expect(beforeEl.querySelectorAll("tbody tr.md-collapsed-item")).toHaveLength(0);
    expect(afterEl.querySelector("tbody tr.md-inline-gap-row")).toBeNull();
    expect(beforeEl.querySelector("tbody tr.md-inline-gap-row")).toBeNull();
  });

  it("collapses unchanged nested list items while preserving <ol> numbering and expands on click", async () => {
    const beforeMarkdown = [
      "- Родитель",
      "  1. Пункт 1",
      "  2. Пункт 2",
      "  3. Пункт 3",
      "  4. Пункт 4",
      "  5. Старый пункт 5",
    ].join("\n");

    const afterMarkdown = [
      "- Родитель",
      "  1. Пункт 1",
      "  2. Пункт 2",
      "  3. Пункт 3",
      "  4. Пункт 4",
      "  5. Новый пункт 5",
    ].join("\n");

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "context", oldLineNumber: 5, newLineNumber: 5 },
          { kind: "deleted", oldLineNumber: 6 },
          { kind: "added", newLineNumber: 6 },
        ]),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    const afterEl = mountAllUnits(result.sections, "after");
    const nestedOl = afterEl.querySelector("li > ol");
    expect(nestedOl).not.toBeNull();
    expect(nestedOl?.querySelectorAll("li.md-collapsed-item")).toHaveLength(3);

    const visibleItems = Array.from(nestedOl!.children).filter(
      (node): node is HTMLLIElement =>
        node.tagName === "LI" &&
        !node.classList.contains("md-collapsed-item") &&
        !node.classList.contains("md-inline-gap-item"),
    );
    expect(visibleItems.map((li) => li.value)).toEqual([4, 5]);

    const expandBtn = nestedOl!.querySelector<HTMLButtonElement>(
      "li.md-inline-gap-item .md-inline-gap-btn",
    );
    expect(expandBtn).not.toBeNull();
    expandBtn!.click();

    expect(nestedOl!.querySelectorAll("li.md-collapsed-item")).toHaveLength(0);
    expect(nestedOl!.querySelector("li.md-inline-gap-item")).toBeNull();
  });

  it("namespaces codeBlockId by side and skips blank-line-only hunks without emitting duplicate gaps", async () => {
    const beforeMarkdown = [
      "```ts",
      "const deletedBlock = 1;",
      "```",
      "",
      "Абзац 1.",
      "",
      "Абзац 2.",
      "",
      "```ts",
      "const keptBlock = 2;",
      "```",
    ].join("\n");

    const afterMarkdown = [
      "Абзац 1.",
      "",
      "",
      "Абзац 2.",
      "",
      "```ts",
      "const keptBlock = 2;",
      "```",
    ].join("\n");

    const result = await buildMarkdownDiffSections({
      beforeMarkdown,
      afterMarkdown,
      hunks: [
        makeHunk([
          { kind: "deleted", oldLineNumber: 1 },
          { kind: "deleted", oldLineNumber: 2 },
          { kind: "deleted", oldLineNumber: 3 },
          { kind: "deleted", oldLineNumber: 4 },
          { kind: "context", oldLineNumber: 5, newLineNumber: 1 },
        ]),
        // Blank-line-only hunk between Абзац 1 and Абзац 2
        makeHunk(
          [{ kind: "added", newLineNumber: 3 }],
          { id: "h2", oldStart: 6, oldCount: 0, newStart: 3, newCount: 1 },
        ),
      ],
      includeBefore: false,
      includeAfter: true,
    });

    // No two gap sections should appear consecutively
    for (let i = 1; i < result.sections.length; i++) {
      expect(
        result.sections[i - 1].kind === "gap" && result.sections[i].kind === "gap",
      ).toBe(false);
    }

    const previewEl = mountAllUnits(result.sections, "after", true);
    const codeIds = Array.from(
      previewEl.querySelectorAll<HTMLElement>("pre > code[data-code-block-id]"),
    ).map((el) => el.dataset.codeBlockId);
    expect(codeIds).toEqual(["before:0", "after:0"]);
  });
});
