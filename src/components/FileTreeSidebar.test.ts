// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { describe, expect, it, vi } from "vitest";

import FileTreeSidebar from "./FileTreeSidebar.vue";
import type { AiStage, DiffFileEntry } from "../types/ipc";

function makeEntry(
  overrides: Partial<DiffFileEntry> & { path: string },
): DiffFileEntry {
  return {
    oldPath: null,
    status: "modified",
    additions: 1,
    deletions: 0,
    isBinary: false,
    isImage: false,
    isLarge: false,
    isMinified: false,
    beforeSizeBytes: 10,
    afterSizeBytes: 20,
    beforeLineCount: 1,
    afterLineCount: 2,
    contentHash: "hash",
    mechanical: null,
    autoAccepted: false,
    autoAcceptRuleName: null,
    reviewStatus: "unreviewed",
    changedDefinitions: [],
    ...overrides,
  };
}

describe("FileTreeSidebar", () => {
  it("hides filter checkboxes when no matching files exist", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(FileTreeSidebar, {
          entries: [makeEntry({ path: "src/a.ts", reviewStatus: "unreviewed" })],
          treeData: { mainTree: [], visibleMainCount: 0 },
          selectedFilePath: null,
          totalAdditions: 1,
          totalDeletions: 0,
          searchQuery: "",
          hideReviewed: false,
          hideAutoAccepted: false,
          onlyUpdated: false,
          onlyWithComments: false,
          commentedPaths: new Set<string>(),
          isSwitching: false,
          iconThemeMode: "dark",
          width: 290,
        });
      },
    });
    app.mount(container);

    try {
      expect(container.querySelector(".sidebar-filter-checks")).toBeNull();
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("renders only applicable filter checkboxes and emits updates", () => {
    const onUpdateHideReviewed = vi.fn();
    const onUpdateHideAutoAccepted = vi.fn();
    const onUpdateOnlyUpdated = vi.fn();
    const onUpdateOnlyWithComments = vi.fn();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(FileTreeSidebar, {
          entries: [
            makeEntry({
              path: "src/auto.ts",
              reviewStatus: "reviewed",
              autoAccepted: true,
            }),
            makeEntry({ path: "src/upd.ts", reviewStatus: "updated" }),
            makeEntry({ path: "src/cmt.ts", reviewStatus: "unreviewed" }),
          ],
          treeData: { mainTree: [], visibleMainCount: 3 },
          selectedFilePath: null,
          totalAdditions: 3,
          totalDeletions: 0,
          searchQuery: "",
          hideReviewed: false,
          hideAutoAccepted: true,
          onlyUpdated: false,
          onlyWithComments: false,
          commentedPaths: new Set(["src/cmt.ts"]),
          isSwitching: false,
          iconThemeMode: "dark",
          width: 290,
          "onUpdate:hideReviewed": onUpdateHideReviewed,
          "onUpdate:hideAutoAccepted": onUpdateHideAutoAccepted,
          "onUpdate:onlyUpdated": onUpdateOnlyUpdated,
          "onUpdate:onlyWithComments": onUpdateOnlyWithComments,
        });
      },
    });
    app.mount(container);

    try {
      const labels = Array.from(
        container.querySelectorAll<HTMLLabelElement>("label"),
      );
      expect(labels.map((el) => el.textContent?.trim())).toEqual([
        "Скрыть просмотренные",
        "Скрыть автопринятые",
        "Только обновлённые (1)",
        "Только с комментариями (1)",
      ]);

      const [reviewedInput, autoAcceptedInput, updatedInput, commentedInput] =
        labels.map((label) =>
          label.querySelector<HTMLInputElement>('input[type="checkbox"]'),
        );
      expect(reviewedInput?.checked).toBe(false);
      expect(autoAcceptedInput?.checked).toBe(true);

      reviewedInput!.checked = true;
      reviewedInput!.dispatchEvent(new Event("change"));
      expect(onUpdateHideReviewed).toHaveBeenCalledWith(true);

      autoAcceptedInput!.checked = false;
      autoAcceptedInput!.dispatchEvent(new Event("change"));
      expect(onUpdateHideAutoAccepted).toHaveBeenCalledWith(false);

      updatedInput!.checked = true;
      updatedInput!.dispatchEvent(new Event("change"));
      expect(onUpdateOnlyUpdated).toHaveBeenCalledWith(true);

      commentedInput!.checked = true;
      commentedInput!.dispatchEvent(new Event("change"));
      expect(onUpdateOnlyWithComments).toHaveBeenCalledWith(true);
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("shows next-stage button when nextStage is present, highlights when all reviewed, and hides on last stage", async () => {
    const stage1: AiStage = {
      id: "stage-1",
      title: "Перенос ADR",
      description: "",
      order: 1,
      files: [{ path: "a.ts", note: null, symbol: null }],
    };
    const stage2: AiStage = {
      id: "stage-2",
      title: "Обновление ссылок",
      description: "",
      order: 2,
      files: [{ path: "b.ts", note: null, symbol: null }],
    };

    const entries = ref<DiffFileEntry[]>([
      makeEntry({ path: "a.ts", reviewStatus: "unreviewed" }),
    ]);
    const nextStage = ref<AiStage | null>(stage2);
    const onSelectNextStage = vi.fn();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(FileTreeSidebar, {
          entries: entries.value,
          treeData: { mainTree: [], visibleMainCount: 0 },
          selectedFilePath: null,
          selectedStage: stage1,
          selectedStageNumber: 1,
          nextStage: nextStage.value,
          totalAdditions: 1,
          totalDeletions: 0,
          searchQuery: "",
          hideReviewed: false,
          hideAutoAccepted: false,
          onlyUpdated: false,
          onlyWithComments: false,
          commentedPaths: new Set<string>(),
          isSwitching: false,
          iconThemeMode: "dark",
          width: 290,
          onSelectNextStage,
        });
      },
    });
    app.mount(container);

    try {
      const nextBtn =
        container.querySelector<HTMLButtonElement>(".stage-next-btn");
      expect(nextBtn).not.toBeNull();
      expect(nextBtn!.textContent).toContain("Следующий этап");
      expect(nextBtn!.getAttribute("title")).toBe("Этап 2: Обновление ссылок");
      expect(nextBtn!.classList.contains("is-ready")).toBe(false);

      nextBtn!.click();
      expect(onSelectNextStage).toHaveBeenCalledTimes(1);

      entries.value = [makeEntry({ path: "a.ts", reviewStatus: "reviewed" })];
      await nextTick();
      expect(
        container
          .querySelector<HTMLButtonElement>(".stage-next-btn")
          ?.classList.contains("is-ready"),
      ).toBe(true);

      nextStage.value = null;
      await nextTick();
      expect(container.querySelector(".stage-next-btn")).toBeNull();
    } finally {
      app.unmount();
      container.remove();
    }
  });
});
