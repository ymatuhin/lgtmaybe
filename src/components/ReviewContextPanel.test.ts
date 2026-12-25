// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import ReviewContextPanel from "./ReviewContextPanel.vue";
import type { DiffFileEntry, ReviewContext } from "../types/ipc";

function makeEntry(
  overrides: Partial<DiffFileEntry> & { path: string },
): DiffFileEntry {
  return {
    oldPath: null,
    status: "modified",
    additions: 12,
    deletions: 4,
    isBinary: false,
    isImage: false,
    isLarge: false,
    isMinified: false,
    beforeSizeBytes: 100,
    afterSizeBytes: 120,
    beforeLineCount: 10,
    afterLineCount: 18,
    contentHash: "hash",
    mechanical: null,
    autoAccepted: false,
    autoAcceptRuleName: null,
    reviewStatus: "unreviewed",
    changedDefinitions: [],
    ...overrides,
  };
}

function makeReviewContext(): ReviewContext {
  return {
    generatedAt: 100,
    summary: "Обновили **сборку** и точку входа `src/main.ts`.",
    scopeKey: "uncommitted:abc",
    stages: [
      {
        id: "stage-1",
        title: "Конфигурация",
        description: "Сборка и настройки",
        order: 1,
        files: [
          { path: "package.json", note: "Зависимости", symbol: null },
          { path: "vite.config.ts", note: "Сборка", symbol: "defineConfig" },
        ],
      },
      {
        id: "stage-2",
        title: "Логика",
        description: "Основной код",
        order: 2,
        files: [{ path: "src/main.ts", note: null, symbol: null }],
      },
    ],
  };
}

describe("ReviewContextPanel", () => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  let originalSetHTML: unknown;

  beforeEach(() => {
    setLanguagePreference("ru");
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

  it("renders markdown summary, +/- stats, collapses stages, and toggles stage selection and acceptance", async () => {
    const entries = ref<DiffFileEntry[]>([
      makeEntry({ path: "package.json", additions: 15, deletions: 3, reviewStatus: "reviewed" }),
      makeEntry({ path: "vite.config.ts", additions: 7, deletions: 0, reviewStatus: "unreviewed" }),
      makeEntry({ path: "src/main.ts", additions: 20, deletions: 5, reviewStatus: "reviewed" }),
    ]);
    const selectedStageId = ref<string | null>(null);
    const onToggleStageSelection = vi.fn((stageId: string) => {
      selectedStageId.value = selectedStageId.value === stageId ? null : stageId;
    });
    const onToggleStageReviewed = vi.fn();
    const onSelectFile = vi.fn();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(ReviewContextPanel, {
          entries: entries.value,
          selectedFilePath: "vite.config.ts",
          reviewContext: makeReviewContext(),
          selectedStageId: selectedStageId.value,
          onToggleStageSelection,
          onToggleStageReviewed,
          onSelectFile,
        });
      },
    });
    app.mount(container);
    await vi.waitFor(() => {
      expect(container.querySelector(".summary-markdown strong")?.textContent).toBe("сборку");
    });
    expect(container.querySelector(".summary-markdown code")?.textContent).toBe("src/main.ts");

    // +/- stats shown for files
    const statAdds = Array.from(container.querySelectorAll(".stage-file-stats .stat-add")).map(
      (el) => el.textContent?.trim(),
    );
    const statDels = Array.from(container.querySelectorAll(".stage-file-stats .stat-del")).map(
      (el) => el.textContent?.trim(),
    );
    expect(statAdds).toEqual(["+15", "+7", "+20"]);
    expect(statDels).toEqual(["-3", "-5"]);

    // Stage 1 is partially reviewed (1/2 -> indeterminate), stage 2 is fully reviewed (1/1 -> checked)
    const checkboxes = container.querySelectorAll<HTMLInputElement>("input.review-check");
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[0].indeterminate).toBe(true);
    expect(checkboxes[1].checked).toBe(true);
    expect(checkboxes[1].indeterminate).toBe(false);

    // Accepting stage 1 marks all its files reviewed; unchecking stage 2 unmarks it
    checkboxes[0].dispatchEvent(new Event("change"));
    expect(onToggleStageReviewed).toHaveBeenLastCalledWith(
      ["package.json", "vite.config.ts"],
      true,
      "stage-1",
    );
    checkboxes[1].dispatchEvent(new Event("change"));
    expect(onToggleStageReviewed).toHaveBeenLastCalledWith(
      ["src/main.ts"],
      false,
      "stage-2",
    );

    // Selecting and deselecting a stage
    const selectBtns = container.querySelectorAll<HTMLButtonElement>(".stage-select-btn");
    selectBtns[0].click();
    await nextTick();
    expect(onToggleStageSelection).toHaveBeenLastCalledWith("stage-1");
    expect(selectBtns[0].getAttribute("aria-pressed")).toBe("true");

    selectBtns[0].click();
    await nextTick();
    expect(selectBtns[0].getAttribute("aria-pressed")).toBe("false");

    // Collapsing and expanding stage 1
    const collapseBtns = container.querySelectorAll<HTMLButtonElement>(".stage-collapse-btn");
    expect(collapseBtns[0].getAttribute("aria-expanded")).toBe("true");
    collapseBtns[0].click();
    await nextTick();
    expect(collapseBtns[0].getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll(".stage-card")[0].querySelector(".stage-files")).toBeNull();

    collapseBtns[0].click();
    await nextTick();
    expect(collapseBtns[0].getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelectorAll(".stage-card")[0].querySelector(".stage-files")).not.toBeNull();

    // Clicking a file emits path, stageId, and optional symbol
    container.querySelector<HTMLButtonElement>(".stage-file-btn")?.click();
    expect(onSelectFile).toHaveBeenCalledWith("package.json", "stage-1", null);

    app.unmount();
    container.remove();
  });

  it("renders empty state when no review context is loaded", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(ReviewContextPanel, {
          entries: [],
          selectedFilePath: null,
          reviewContext: null,
          selectedStageId: null,
        });
      },
    });
    app.mount(container);

    try {
      expect(container.querySelector(".review-empty")?.textContent).toContain("--context");
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("renders Outside stages section for unstaged changed files excluding auto-accepted reviewed files", async () => {
    const entries = ref<DiffFileEntry[]>([
      makeEntry({ path: "package.json", reviewStatus: "reviewed" }),
      makeEntry({ path: "vite.config.ts", reviewStatus: "unreviewed" }),
      makeEntry({ path: "src/main.ts", reviewStatus: "reviewed" }),
      makeEntry({ path: "src/extra.ts", additions: 4, deletions: 1, reviewStatus: "unreviewed" }),
      makeEntry({
        path: "pnpm-lock.yaml",
        autoAccepted: true,
        reviewStatus: "reviewed",
      }),
    ]);
    const onToggleStageSelection = vi.fn();
    const onToggleStageReviewed = vi.fn();
    const onSelectFile = vi.fn();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(ReviewContextPanel, {
          entries: entries.value,
          selectedFilePath: null,
          reviewContext: makeReviewContext(),
          selectedStageId: null,
          onToggleStageSelection,
          onToggleStageReviewed,
          onSelectFile,
        });
      },
    });
    app.mount(container);

    try {
      const outsideCard = container.querySelector(".stage-card-outside")!;
      expect(outsideCard).not.toBeNull();
      expect(outsideCard.textContent).toContain("Вне этапов (1)");
      expect(outsideCard.textContent).toContain("src/extra.ts");
      expect(outsideCard.textContent).not.toContain("pnpm-lock.yaml");

      outsideCard.querySelector<HTMLButtonElement>(".stage-select-btn")!.click();
      expect(onToggleStageSelection).toHaveBeenCalledWith("__outside_stages__");

      outsideCard.querySelector<HTMLInputElement>("input.review-check")!.dispatchEvent(
        new Event("change"),
      );
      expect(onToggleStageReviewed).toHaveBeenCalledWith(
        ["src/extra.ts"],
        true,
        "__outside_stages__",
      );

      outsideCard.querySelector<HTMLButtonElement>(".stage-file-btn")!.click();
      expect(onSelectFile).toHaveBeenCalledWith(
        "src/extra.ts",
        "__outside_stages__",
        null,
      );
    } finally {
      app.unmount();
      container.remove();
    }
  });
});
