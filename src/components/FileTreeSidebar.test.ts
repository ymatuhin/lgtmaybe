// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import FileTreeSidebar from "./FileTreeSidebar.vue";
import { buildCompressedFileTree } from "../utils/fileTree";
import type { DiffFileEntry, ReviewStage } from "../types/ipc";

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

  it("renders only narrowing filter segments with all first, keeps the active one and emits updates", async () => {
    const onUpdateFileFilter = vi.fn();
    const fileFilter = ref<"all" | "unreviewed" | "updated">("unreviewed");
    const entries = [
      makeEntry({
        path: "src/auto.ts",
        reviewStatus: "reviewed",
        autoAccepted: true,
      }),
      makeEntry({ path: "src/upd.ts", reviewStatus: "updated" }),
      makeEntry({ path: "src/raw.ts", reviewStatus: "unreviewed" }),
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
        "Все 3",
        "Осталось 2",
        "Обновлено 1",
      ]);

      const buttons = container.querySelectorAll<HTMLButtonElement>(
        ".filter-segments button",
      );
      expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
      buttons[0].click();
      expect(onUpdateFileFilter).toHaveBeenCalledWith("all");
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("shows next-stage button when nextStage is present, highlights when all reviewed, and hides on last stage", async () => {
    const stage1: ReviewStage = {
      id: "stage-1",
      title: "Перенос ADR",
      description: "",
      order: 1,
      files: [{ path: "a.ts", note: null, symbol: null }],
    };
    const stage2: ReviewStage = {
      id: "stage-2",
      title: "Обновление ссылок",
      description: "",
      order: 2,
      files: [{ path: "b.ts", note: null, symbol: null }],
    };

    const entries = ref<DiffFileEntry[]>([
      makeEntry({ path: "a.ts", reviewStatus: "unreviewed" }),
    ]);
    const nextStage = ref<ReviewStage | null>(stage2);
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

  it("renders WAI-ARIA tree attributes and supports full keyboard navigation", async () => {
    const heightSpy = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(400);
    const widthSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(290);
    const entries = [
      makeEntry({ path: "src/a.ts", reviewStatus: "unreviewed" }),
      makeEntry({ path: "src/b.ts", reviewStatus: "unreviewed" }),
      makeEntry({ path: "README.md", reviewStatus: "unreviewed" }),
    ];
    const treeData = buildCompressedFileTree(entries, { query: "" });
    const selectedFilePath = ref<string | null>("src/a.ts");
    const onSelectFile = vi.fn((p: string) => {
      selectedFilePath.value = p;
    });
    const onToggleReviewed = vi.fn();
    const onTogglePathsReviewed = vi.fn();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(FileTreeSidebar, {
          entries,
          treeData,
          selectedFilePath: selectedFilePath.value,
          totalAdditions: 3,
          totalDeletions: 0,
          searchQuery: "",
          fileFilter: "all",
          isSwitching: false,
          iconThemeMode: "dark",
          width: 290,
          onSelectFile,
          onToggleReviewed,
          onTogglePathsReviewed,
        });
      },
    });
    app.mount(container);
    await nextTick();

    const getRow = (id: string) =>
      Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]')).find(
        (el) => el.dataset.rowId === id,
      )!;
    const press = async (el: HTMLElement, key: string) => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      await nextTick();
    };

    try {
      const tree = container.querySelector<HTMLElement>('[role="tree"]');
      expect(tree).not.toBeNull();
      expect(tree!.getAttribute("aria-label")).toBe("Файлы");

      const items = container.querySelectorAll<HTMLElement>('[role="treeitem"]');
      expect(items).toHaveLength(4);

      const dirRow = getRow("dir:src");
      const fileA = getRow("file:src/a.ts");
      const fileB = getRow("file:src/b.ts");
      const readme = getRow("file:README.md");

      // ARIA tree metadata
      expect(dirRow.getAttribute("aria-level")).toBe("1");
      expect(dirRow.getAttribute("aria-setsize")).toBe("2");
      expect(dirRow.getAttribute("aria-posinset")).toBe("1");
      expect(dirRow.getAttribute("aria-expanded")).toBe("true");
      expect(dirRow.getAttribute("aria-selected")).toBe("false");

      expect(fileA.getAttribute("aria-level")).toBe("2");
      expect(fileA.getAttribute("aria-setsize")).toBe("2");
      expect(fileA.getAttribute("aria-posinset")).toBe("1");
      expect(fileA.hasAttribute("aria-expanded")).toBe(false);
      expect(fileA.getAttribute("aria-selected")).toBe("true");

      expect(fileB.getAttribute("aria-level")).toBe("2");
      expect(fileB.getAttribute("aria-setsize")).toBe("2");
      expect(fileB.getAttribute("aria-posinset")).toBe("2");
      expect(fileB.getAttribute("aria-selected")).toBe("false");

      expect(readme.getAttribute("aria-level")).toBe("1");
      expect(readme.getAttribute("aria-setsize")).toBe("2");
      expect(readme.getAttribute("aria-posinset")).toBe("2");

      // Roving tabindex: selected file has tabindex 0, others -1; checkboxes have -1
      expect(fileA.getAttribute("tabindex")).toBe("0");
      expect(dirRow.getAttribute("tabindex")).toBe("-1");
      expect(fileB.getAttribute("tabindex")).toBe("-1");
      expect(readme.getAttribute("tabindex")).toBe("-1");
      for (const cb of container.querySelectorAll<HTMLInputElement>(".review-check")) {
        expect(cb.getAttribute("tabindex")).toBe("-1");
      }

      // ArrowDown from fileA -> fileB
      fileA.focus();
      await press(fileA, "ArrowDown");
      expect(document.activeElement).toBe(fileB);
      expect(fileB.getAttribute("tabindex")).toBe("0");
      expect(fileA.getAttribute("tabindex")).toBe("-1");

      // Space on fileB toggles reviewed
      await press(fileB, " ");
      expect(onToggleReviewed).toHaveBeenCalledWith("src/b.ts");

      // Enter on fileB selects file
      await press(fileB, "Enter");
      expect(onSelectFile).toHaveBeenCalledWith("src/b.ts");

      // ArrowLeft on fileB moves focus to parent dir:src
      await press(fileB, "ArrowLeft");
      expect(document.activeElement).toBe(dirRow);

      // Space on dirRow toggles dir reviewed
      await press(dirRow, " ");
      expect(onTogglePathsReviewed).toHaveBeenCalledWith(["src/a.ts", "src/b.ts"], true);

      // ArrowLeft on expanded dir collapses it
      await press(dirRow, "ArrowLeft");
      expect(dirRow.getAttribute("aria-expanded")).toBe("false");
      expect(container.querySelectorAll('[role="treeitem"]')).toHaveLength(2);

      // ArrowRight on collapsed dir expands it
      await press(dirRow, "ArrowRight");
      expect(dirRow.getAttribute("aria-expanded")).toBe("true");
      expect(container.querySelectorAll('[role="treeitem"]')).toHaveLength(4);

      // ArrowRight on expanded dir moves focus to first child
      await press(dirRow, "ArrowRight");
      expect(document.activeElement).toBe(getRow("file:src/a.ts"));

      // End moves focus to last visible row (README.md)
      await press(getRow("file:src/a.ts"), "End");
      expect(document.activeElement).toBe(getRow("file:README.md"));

      // ArrowUp from README.md moves focus to src/b.ts
      await press(getRow("file:README.md"), "ArrowUp");
      expect(document.activeElement).toBe(getRow("file:src/b.ts"));

      // Home moves focus to first visible row (dir:src)
      await press(getRow("file:src/b.ts"), "Home");
      expect(document.activeElement).toBe(getRow("dir:src"));

      // Enter on dir toggles collapse
      await press(getRow("dir:src"), "Enter");
      expect(getRow("dir:src").getAttribute("aria-expanded")).toBe("false");
    } finally {
      heightSpy.mockRestore();
      widthSpy.mockRestore();
      app.unmount();
      container.remove();
    }
  });

  it("moves focus between collapsed folders with ArrowDown/ArrowUp without bubbling or expanding them", async () => {
    const heightSpy = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(400);
    const widthSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(290);
    const entries = [
      makeEntry({ path: "src/a.ts", reviewStatus: "unreviewed" }),
      makeEntry({ path: "tests/b.ts", reviewStatus: "unreviewed" }),
    ];
    const treeData = buildCompressedFileTree(entries, { query: "" });
    const selectedFilePath = ref<string | null>("src/a.ts");

    const windowKeydown = vi.fn((event: KeyboardEvent) => {
      if (event.key === "ArrowDown") {
        selectedFilePath.value = "tests/b.ts";
      } else if (event.key === "ArrowUp") {
        selectedFilePath.value = "src/a.ts";
      }
    });
    window.addEventListener("keydown", windowKeydown);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(FileTreeSidebar, {
          entries,
          treeData,
          selectedFilePath: selectedFilePath.value,
          totalAdditions: 2,
          totalDeletions: 0,
          searchQuery: "",
          fileFilter: "all",
          isSwitching: false,
          iconThemeMode: "dark",
          width: 290,
        });
      },
    });
    app.mount(container);
    await nextTick();

    const getRow = (id: string) =>
      Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]')).find(
        (el) => el.dataset.rowId === id,
      )!;
    const press = async (el: HTMLElement, key: string) => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      await nextTick();
    };

    try {
      const srcDir = getRow("dir:src");
      const testsDir = getRow("dir:tests");

      srcDir.click();
      await nextTick();
      testsDir.click();
      await nextTick();

      expect(getRow("dir:src").getAttribute("aria-expanded")).toBe("false");
      expect(getRow("dir:tests").getAttribute("aria-expanded")).toBe("false");
      expect(container.querySelectorAll('[role="treeitem"]')).toHaveLength(2);

      getRow("dir:src").focus();
      await press(getRow("dir:src"), "ArrowDown");

      expect(document.activeElement).toBe(getRow("dir:tests"));
      expect(windowKeydown).not.toHaveBeenCalled();
      expect(getRow("dir:src").getAttribute("aria-expanded")).toBe("false");
      expect(getRow("dir:tests").getAttribute("aria-expanded")).toBe("false");
      expect(container.querySelectorAll('[role="treeitem"]')).toHaveLength(2);

      await press(getRow("dir:tests"), "ArrowUp");

      expect(document.activeElement).toBe(getRow("dir:src"));
      expect(windowKeydown).not.toHaveBeenCalled();
      expect(getRow("dir:src").getAttribute("aria-expanded")).toBe("false");
      expect(getRow("dir:tests").getAttribute("aria-expanded")).toBe("false");
      expect(container.querySelectorAll('[role="treeitem"]')).toHaveLength(2);
    } finally {
      window.removeEventListener("keydown", windowKeydown);
      heightSpy.mockRestore();
      widthSpy.mockRestore();
      app.unmount();
      container.remove();
    }
  });

  it("keeps a tabbable treeitem in the virtual window when the selected row is scrolled out of view", async () => {
    const heightSpy = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(120);
    const widthSpy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(290);
    const entries = Array.from({ length: 60 }, (_, i) =>
      makeEntry({ path: `file-${String(i).padStart(2, "0")}.ts`, reviewStatus: "unreviewed" }),
    );
    const treeData = buildCompressedFileTree(entries, { query: "" });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(FileTreeSidebar, {
          entries,
          treeData,
          selectedFilePath: "file-59.ts",
          totalAdditions: 60,
          totalDeletions: 0,
          searchQuery: "",
          fileFilter: "all",
          isSwitching: false,
          iconThemeMode: "dark",
          width: 290,
        });
      },
    });
    app.mount(container);
    await nextTick();

    try {
      const scrollEl = container.querySelector<HTMLElement>(".tree-scroll")!;
      scrollEl.scrollTop = 0;
      scrollEl.dispatchEvent(new Event("scroll"));
      await nextTick();
      const tabbable = container.querySelectorAll('[role="treeitem"][tabindex="0"]');
      expect(tabbable.length).toBe(1);
    } finally {
      heightSpy.mockRestore();
      widthSpy.mockRestore();
      app.unmount();
      container.remove();
    }
  });
});
