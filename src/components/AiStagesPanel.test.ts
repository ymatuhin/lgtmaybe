// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import AiStagesPanel from "./AiStagesPanel.vue";
import type { AiGroupingResult, DiffFileEntry } from "../types/ipc";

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

function makeGrouping(): AiGroupingResult {
  return {
    generatedAt: 100,
    presetName: "Antigravity (gemini-helium-low)",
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

describe("AiStagesPanel", () => {
  beforeEach(() => setLanguagePreference("ru"));
  afterEach(() => setLanguagePreference("system"));
  it("renders +/- stats, collapses stages, toggles stage selection and acceptance without full-diff checkbox", async () => {
    const entries = ref<DiffFileEntry[]>([
      makeEntry({ path: "package.json", additions: 15, deletions: 3, reviewStatus: "reviewed" }),
      makeEntry({ path: "vite.config.ts", additions: 7, deletions: 0, reviewStatus: "unreviewed" }),
      makeEntry({ path: "src/main.ts", additions: 20, deletions: 5, reviewStatus: "reviewed" }),
    ]);
    const selectedStageId = ref<string | null>(null);
    const canRunGrouping = ref(true);
    const onToggleStageSelection = vi.fn((stageId: string) => {
      selectedStageId.value = selectedStageId.value === stageId ? null : stageId;
    });
    const onToggleStageReviewed = vi.fn();
    const onSelectFile = vi.fn();
    const onRunGrouping = vi.fn();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(AiStagesPanel, {
          entries: entries.value,
          selectedFilePath: "vite.config.ts",
          aiGrouping: makeGrouping(),
          selectedStageId: selectedStageId.value,
          canRunGrouping: canRunGrouping.value,
          isRunning: false,
          error: null,
          onToggleStageSelection,
          onToggleStageReviewed,
          onSelectFile,
          onRunGrouping,
        });
      },
    });
    app.mount(container);

    // Full-diff checkbox must not be rendered in the panel (moved to Settings)
    expect(container.textContent).not.toContain("Отправить полный дифф");
    expect(container.querySelector(".ai-run-btn")?.textContent).toContain("Разбить на этапы");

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

    // Disables grouping button when canRunGrouping is false (even with unreviewed entries)
    expect(
      container.querySelector<HTMLButtonElement>(".ai-run-btn")?.disabled,
    ).toBe(false);
    canRunGrouping.value = false;
    await nextTick();
    expect(
      container.querySelector<HTMLButtonElement>(".ai-run-btn")?.disabled,
    ).toBe(true);

    app.unmount();
    container.remove();
  });
});
