import { describe, expect, it } from "vitest";

import type { ReviewComment } from "../types/ipc";
import { formatDraftCommentsAsMarkdown } from "./promptExport";

describe("formatDraftCommentsAsMarkdown", () => {
  it("exports only draft comments grouped by file with line ranges and snippets", () => {
    const comments: ReviewComment[] = [
      {
        id: "1",
        filePath: "src/auth.ts",
        startLine: 10,
        endLine: 14,
        side: "after",
        codeSnippet: "const token = getToken();",
        body: "Проверь обработку null",
        status: "draft",
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "2",
        filePath: "src/auth.ts",
        startLine: null,
        endLine: null,
        side: null,
        codeSnippet: null,
        body: "Нужен юнит-тест на этот модуль",
        status: "draft",
        createdAt: 2,
        updatedAt: 2,
      },
      {
        id: "3",
        filePath: "src/other.ts",
        startLine: 5,
        endLine: 5,
        side: "after",
        codeSnippet: "return 1;",
        body: "Уже отправлено",
        status: "sent",
        createdAt: 3,
        updatedAt: 3,
      },
    ];

    const { markdown, draftIds } = formatDraftCommentsAsMarkdown(
      comments,
      "lgtmaybe",
      "Uncommitted",
      "Обрати особое внимание на обработку ошибок.",
      "ru",
    );

    expect(draftIds).toEqual(["1", "2"]);
    expect(markdown).toContain("Обрати особое внимание на обработку ошибок.");
    expect(markdown).toContain("## `src/auth.ts`");
    expect(markdown).toContain("### Весь файл");
    expect(markdown).toContain("### Строки 10–14");
    expect(markdown).toContain("```ts\nconst token = getToken();\n```");
    expect(markdown).not.toContain("src/other.ts");

    const enExport = formatDraftCommentsAsMarkdown(
      comments,
      "lgtmaybe",
      "Uncommitted",
      "Check edge cases.",
      "en",
    );
    expect(enExport.markdown).toContain(
      "# Code review comments (lgtmaybe — Uncommitted)",
    );
    expect(enExport.markdown).toContain(
      "Please address the following review comments:",
    );
    expect(enExport.markdown).toContain("### Whole file");
    expect(enExport.markdown).toContain("### Lines 10–14");
  });
});
