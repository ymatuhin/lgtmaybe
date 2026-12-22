// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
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
  beforeEach(() => setLanguagePreference("ru"));
  afterEach(() => setLanguagePreference("system"));
  it("hides the filter when no segment would narrow the list", () => {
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
          fileFilter: "all",
          commentedPaths: new Set<string>(),
          isSwitching: false,
          iconThemeMode: "dark",
          width: 290,
        });
      },
    });
    app.mount(container);

    try {
      expect(container.querySelector(".filter-segments")).toBeNull();
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("hides the filter when entries are empty even if unreviewed is active", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(FileTreeSidebar, {
          entries: [],
          treeData: { mainTree: [], visibleMainCount: 0 },
          selectedFilePath: null,
          totalAdditions: 0,
          totalDeletions: 0,
          searchQuery: "",
          fileFilter: "unreviewed",
          commentedPaths: new Set<string>(),
          isSwitching: false,
          iconThemeMode: "dark",
          width: 290,
        });
      },
    });
    app.mount(container);

    try {
      expect(container.querySelector(".filter-segments")).toBeNull();
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("renders only narrowing filter segments with unreviewed first, keeps the active one and emits updates", async () => {
    const onUpdateFileFilter = vi.fn();
    const fileFilter = ref<"all" | "unreviewed" | "updated" | "commented">(
      "unreviewed",
    );
    const entries = [
      makeEntry({
        path: "src/auto.ts",
        reviewStatus: "reviewed",
        autoAccepted: true,
      }),
      makeEntry({ path: "src/upd.ts", reviewStatus: "updated" }),
      makeEntry({ path: "src/cmt.ts", reviewStatus: "unreviewed" }),
    ];

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(FileTreeSidebar, {
          entries,
          treeData: { mainTree: [], visibleMainCount: 3 },
          selectedFilePath: null,
          totalAdditions: 3,
          totalDeletions: 0,
          searchQuery: "",
          fileFilter: fileFilter.value,
          // Every file has a comment, so "С комментариями" would not narrow the list
          commentedPaths: new Set(entries.map((e) => e.path)),
          isSwitching: false,
          iconThemeMode: "dark",
          width: 290,
          "onUpdate:fileFilter": onUpdateFileFilter,
        });
      },
    });
    app.mount(container);

    const segmentTexts = () =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>(".filter-segments button"),
      ).map((el) => el.textContent?.replace(/\s+/g, " ").trim());

    try {
      expect(segmentTexts()).toEqual([
        "Непросмотренные 2",
        "Все 3",
        "Обновлённые 1",
      ]);

      const buttons = container.querySelectorAll<HTMLButtonElement>(
        ".filter-segments button",
      );
      expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
      buttons[1].click();
      expect(onUpdateFileFilter).toHaveBeenCalledWith("all");

      fileFilter.value = "commented";
      await nextTick();
      expect(segmentTexts()).toContain("С комментариями 3");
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
          fileFilter: "all",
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
