// @vitest-environment happy-dom
import { createApp, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  DiffEntriesResponse,
  DiffFileEntry,
  FileDiffDetail,
  RepoContext,
  ReviewContext,
  ReviewSession,
  ReviewStatus,
} from "./types/ipc";

const apiMocks = vi.hoisted(() => ({
  getLaunchTarget: vi.fn(),
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  pruneRecentRepos: vi.fn(),
  openRepo: vi.fn(),
  loadRepoContext: vi.fn(),
  switchBranch: vi.fn(),
  loadCommits: vi.fn(),
  loadRefs: vi.fn(),
  loadDiffEntries: vi.fn(),
  loadFileDiff: vi.fn(),
  setFileReviewed: vi.fn(),
  setFilesReviewed: vi.fn(),
  copyTextToClipboard: vi.fn(),
  listenRepoChanged: vi.fn(),
  listenDiffSummariesEnriched: vi.fn(),
  closeCurrentWindow: vi.fn(),
}));

let openSettingsHandler: (() => void) | null = null;
const unlistenOpenSettings = vi.fn();
let openTabHandler: ((payload: import("./types/ipc").OpenTabPayload) => void) | null = null;
const unlistenOpenTab = vi.fn();
let newTabHandler: (() => void) | null = null;
const unlistenNewTab = vi.fn();
let closeTabHandler: (() => void) | null = null;
const unlistenCloseTab = vi.fn();
let macOsTauri = false;
let fullscreenHandler: ((isFullscreen: boolean) => void) | null = null;
const unlistenWindowFullscreen = vi.fn();

vi.mock("./api/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/tauri")>();
  return {
    ...actual,
    getLaunchTarget: apiMocks.getLaunchTarget,
    getSettings: apiMocks.getSettings,
    saveSettings: apiMocks.saveSettings,
    pruneRecentRepos: apiMocks.pruneRecentRepos,
    openRepo: apiMocks.openRepo,
    loadRepoContext: apiMocks.loadRepoContext,
    switchBranch: apiMocks.switchBranch,
    loadCommits: apiMocks.loadCommits,
    loadRefs: apiMocks.loadRefs,
    loadDiffEntries: apiMocks.loadDiffEntries,
    loadFileDiff: apiMocks.loadFileDiff,
    setFileReviewed: apiMocks.setFileReviewed,
    setFilesReviewed: apiMocks.setFilesReviewed,
    copyTextToClipboard: apiMocks.copyTextToClipboard,
    listenRepoChanged: apiMocks.listenRepoChanged,
    listenDiffSummariesEnriched: apiMocks.listenDiffSummariesEnriched,
    isMacOsTauri: vi.fn(() => macOsTauri),
    listenOpenSettings: vi.fn(async (handler: () => void) => {
      openSettingsHandler = handler;
      return unlistenOpenSettings;
    }),
    listenOpenTab: vi.fn(
      async (handler: (payload: import("./types/ipc").OpenTabPayload) => void) => {
        openTabHandler = handler;
        return unlistenOpenTab;
      },
    ),
    listenNewTab: vi.fn(async (handler: () => void) => {
      newTabHandler = handler;
      return unlistenNewTab;
    }),
    listenCloseTab: vi.fn(async (handler: () => void) => {
      closeTabHandler = handler;
      return unlistenCloseTab;
    }),
    closeCurrentWindow: apiMocks.closeCurrentWindow,
    watchWindowFullscreen: vi.fn(
      async (handler: (isFullscreen: boolean) => void) => {
        fullscreenHandler = handler;
        return unlistenWindowFullscreen;
      },
    ),
  };
});

import App from "./App.vue";
import { DEFAULT_SETTINGS } from "./composables/useReviewWorkspace";

function makeEntry(
  path: string,
  reviewStatus: ReviewStatus = "unreviewed",
): DiffFileEntry {
  return {
    path,
    oldPath: null,
    status: "modified",
    additions: 3,
    deletions: 1,
    isBinary: false,
    isImage: false,
    isLarge: false,
    isMinified: false,
    beforeSizeBytes: 10,
    afterSizeBytes: 20,
    beforeLineCount: 5,
    afterLineCount: 8,
    contentHash: `hash-${path}`,
    mechanical: null,
    autoAccepted: false,
    autoAcceptRuleName: null,
    reviewStatus,
    changedDefinitions: [],
  };
}

function makeFileDiff(path: string): FileDiffDetail {
  return {
    path,
    oldPath: null,
    language: "ts",
    engineUsed: "structural",
    isStructuralAvailable: true,
    isLarge: false,
    isMinified: false,
    isBinary: false,
    isImage: false,
    isForcedFullView: false,
    binaryInfo: null,
    hunks: [],
    trailingGap: null,
    beforeLineCount: 5,
    afterLineCount: 8,
    mechanical: null,
    canShowSinceLastReview: false,
    isShowingSinceLastReview: false,
    beforeHash: `before-${path}`,
    afterHash: `after-${path}`,
  };
}

function makeSession(reviewContext: ReviewContext | null = null): ReviewSession {
  return {
    repoHash: "repo-hash",
    targetKey: "uncommitted",
    reviewedFiles: {},
    manuallyUnreviewedHashes: {},
    reviewContext,
  };
}

function makeRepoContext(): RepoContext {
  return {
    rootPath: "/repo",
    displayName: "repo",
    currentBranch: "main",
    headSha: "abc123",
    worktrees: [],
    recentRepos: [],
  };
}

function makeDiffResponse(
  entries: DiffFileEntry[],
  reviewContext: ReviewContext | null = null,
): DiffEntriesResponse {
  return {
    entries,
    totalAdditions: entries.reduce((sum, e) => sum + e.additions, 0),
    totalDeletions: entries.reduce((sum, e) => sum + e.deletions, 0),
    session: makeSession(reviewContext),
  };
}

function setupDefaultApiMocks() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: true,
      media: "(prefers-color-scheme: dark)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  apiMocks.getLaunchTarget.mockResolvedValue({
    repoPath: null,
    initialRefArg: null,
    contextPath: null,
  });
  apiMocks.getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, language: "ru" });
  apiMocks.saveSettings.mockImplementation(async (next) => next);
  apiMocks.pruneRecentRepos.mockResolvedValue([]);
  apiMocks.openRepo.mockResolvedValue({
    repoContext: makeRepoContext(),
    compareSource: null,
    contextApplied: false,
    contextError: null,
  });
  apiMocks.loadRepoContext.mockResolvedValue(makeRepoContext());
  apiMocks.loadCommits.mockResolvedValue([]);
  apiMocks.loadRefs.mockResolvedValue([]);
  apiMocks.loadDiffEntries.mockResolvedValue(makeDiffResponse([]));
  apiMocks.loadFileDiff.mockImplementation(
    async (_repoPath: string, _source: unknown, filePath: string) =>
      makeFileDiff(filePath),
  );
  apiMocks.setFileReviewed.mockImplementation(async () => makeSession());
  apiMocks.copyTextToClipboard.mockResolvedValue(undefined);
  apiMocks.listenRepoChanged.mockResolvedValue(() => {});
  apiMocks.listenDiffSummariesEnriched.mockResolvedValue(() => {});
}

async function mountAppWithFiles(
  entries: DiffFileEntry[],
  reviewContext: ReviewContext | null = null,
) {
  apiMocks.getLaunchTarget.mockResolvedValue({
    repoPath: "/repo",
    initialRefArg: null,
    contextPath: null,
  });
  apiMocks.loadDiffEntries.mockResolvedValue(
    makeDiffResponse(entries, reviewContext),
  );

  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp(App);
  app.mount(container);

  await vi.waitFor(() => {
    expect(container.querySelector(".diff-file-section")).not.toBeNull();
  });

  return {
    container,
    unmount() {
      app.unmount();
      container.remove();
    },
  };
}

function activeFilePath(container: HTMLElement): string | null {
  return (
    container
      .querySelector<HTMLElement>(".diff-file-section.is-active-file")
      ?.getAttribute("data-file-path") ?? null
  );
}

function sectionFor(container: HTMLElement, path: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `.diff-file-section[data-file-path="${path}"]`,
  );
}

function pressKey(key: string) {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      cancelable: true,
    }),
  );
}

async function selectFilterSegment(container: HTMLElement, label: string) {
  const segment = Array.from(
    container.querySelectorAll<HTMLButtonElement>(".filter-segments button"),
  ).find((el) => el.textContent?.includes(label));
  expect(segment).toBeDefined();
  segment!.click();
  await nextTick();
}

describe("App mount", () => {
  beforeEach(() => {
    openSettingsHandler = null;
    unlistenOpenSettings.mockClear();
    macOsTauri = false;
    fullscreenHandler = null;
    unlistenWindowFullscreen.mockClear();
    setupDefaultApiMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("accepts only matching pending replacements and shows change badges", async () => {
    apiMocks.setFilesReviewed.mockResolvedValue(makeSession());
    const replacement = {
      category: "identifierReplace" as const,
      oldSymbol: "useFoo", newSymbol: "useBar", occurrences: 1,
      headline: "", details: null, importsAdded: null, importsRemoved: null,
    };
    const { container, unmount } = await mountAppWithFiles([
      { ...makeEntry("a.ts"), mechanical: replacement },
      { ...makeEntry("b.ts"), mechanical: { ...replacement, category: "symbolRename" } },
      { ...makeEntry("c.ts", "reviewed"), mechanical: replacement },
      { ...makeEntry("d.ts"), mechanical: { ...replacement, newSymbol: "useBaz" } },
      { ...makeEntry("App.vue"), changeBadge: "templateOnly" },
      { ...makeEntry("migrations/1.sql"), additions: 0 },
    ]);
    try {
      const button = sectionFor(container, "a.ts")!.querySelector<HTMLButtonElement>(".accept-replacement")!;
      expect(button.textContent).toContain("useFoo → useBar");
      expect(button.textContent).toContain("Принять в 2 файлах");
      expect(sectionFor(container, "App.vue")!.textContent).toContain("только шаблон");
      expect(sectionFor(container, "migrations/1.sql")!.textContent).toContain("миграция");
      expect(sectionFor(container, "migrations/1.sql")!.textContent).toContain("только удаление");
      button.click();
      await vi.waitFor(() => {
        expect(apiMocks.setFilesReviewed).toHaveBeenCalledWith("/repo", expect.anything(), ["a.ts", "b.ts"], true);
        expect(container.querySelector(".accept-replacement")).toBeNull();
      });
    } finally {
      unmount();
    }
  });

  it("mounts with tab bar on welcome screen and opens settings on menubar event", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp(App);
    app.mount(container);

    try {
      const tabBar = container.querySelector(".tab-bar");
      expect(tabBar).not.toBeNull();
      expect(tabBar?.classList.contains("has-overlay-titlebar")).toBe(false);
      expect(container.querySelectorAll(".tab-item")).toHaveLength(1);
      expect(container.querySelector(".app-header")).toBeNull();
      expect(container.querySelector(".welcome-screen")).not.toBeNull();

      await nextTick();
      expect(openSettingsHandler).not.toBeNull();
      expect(fullscreenHandler).toBeNull();

      const settingsDialog = container.querySelector<HTMLDialogElement>(
        'dialog[aria-labelledby="settings-title"]',
      );
      expect(settingsDialog).not.toBeNull();
      expect(settingsDialog?.open).toBe(false);

      openSettingsHandler?.();
      await nextTick();
      expect(settingsDialog?.open).toBe(true);
    } finally {
      app.unmount();
      container.remove();
    }

    expect(unlistenOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("toggles overlay titlebar class on macOS fullscreen transitions", async () => {
    macOsTauri = true;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp(App);
    app.mount(container);

    try {
      const tabBar = container.querySelector(".tab-bar");
      expect(tabBar?.classList.contains("has-overlay-titlebar")).toBe(true);

      await nextTick();
      expect(fullscreenHandler).not.toBeNull();

      fullscreenHandler?.(true);
      await nextTick();
      expect(tabBar?.classList.contains("has-overlay-titlebar")).toBe(false);

      fullscreenHandler?.(false);
      await nextTick();
      expect(tabBar?.classList.contains("has-overlay-titlebar")).toBe(true);
    } finally {
      app.unmount();
      container.remove();
    }

    expect(unlistenWindowFullscreen).toHaveBeenCalledTimes(1);
  });

  it("saves the selected language and updates the interface", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp(App);
    app.mount(container);

    try {
      const title = container.querySelector("#settings-title");
      await vi.waitFor(() => expect(title?.textContent).toBe("Настройки"));
      openSettingsHandler?.();
      await nextTick();

      const languageField = Array.from(container.querySelectorAll("label")).find(
        (label) => label.querySelector("span")?.textContent === "Язык интерфейса",
      );
      const languageSelect = languageField!.querySelector("select")!;
      expect(Array.from(languageSelect.options, (option) => option.value)).toEqual([
        "system",
        "ru",
        "en",
      ]);
      expect(languageSelect.value).toBe("ru");
      languageSelect.value = "en";
      languageSelect.dispatchEvent(new Event("change"));
      await nextTick();

      const save = Array.from(container.querySelectorAll("dialog button")).find(
        (button) => button.textContent?.trim() === "Сохранить",
      );
      (save as HTMLButtonElement).click();

      await vi.waitFor(() => expect(title?.textContent).toBe("Settings"));
      expect(document.documentElement.lang).toBe("en");
      expect(apiMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ language: "en" }),
      );
    } finally {
      app.unmount();
      container.remove();
    }
  });
});

describe("App keyboard shortcut v", () => {
  beforeEach(() => {
    macOsTauri = false;
    setupDefaultApiMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("marks active file reviewed, collapses it, and advances to the next block on consecutive v presses", async () => {
    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts"),
      makeEntry("b.ts"),
      makeEntry("c.ts"),
    ]);

    try {
      expect(activeFilePath(container)).toBe("a.ts");

      pressKey("v");
      await vi.waitFor(() => {
        expect(activeFilePath(container)).toBe("b.ts");
      });
      expect(
        sectionFor(container, "a.ts")?.classList.contains("is-collapsed-file"),
      ).toBe(true);
      expect(
        sectionFor(container, "b.ts")?.classList.contains("is-collapsed-file"),
      ).toBe(false);
      expect(apiMocks.setFileReviewed).toHaveBeenCalledWith(
        "/repo",
        { kind: "uncommitted" },
        "a.ts",
        true,
      );

      pressKey("v");
      await vi.waitFor(() => {
        expect(activeFilePath(container)).toBe("c.ts");
      });
      expect(
        sectionFor(container, "b.ts")?.classList.contains("is-collapsed-file"),
      ).toBe(true);
      expect(apiMocks.setFileReviewed).toHaveBeenCalledWith(
        "/repo",
        { kind: "uncommitted" },
        "b.ts",
        true,
      );
    } finally {
      unmount();
    }
  });

  it("skips already-reviewed files when advancing after v", async () => {
    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts", "unreviewed"),
      makeEntry("b.ts", "reviewed"),
      makeEntry("c.ts", "unreviewed"),
    ]);

    try {
      expect(activeFilePath(container)).toBe("a.ts");

      pressKey("v");
      await vi.waitFor(() => {
        expect(activeFilePath(container)).toBe("c.ts");
      });
    } finally {
      unmount();
    }
  });

  it("notifies when marking the last remaining unreviewed file via v", async () => {
    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts", "reviewed"),
      makeEntry("b.ts", "unreviewed"),
    ]);

    try {
      pressKey("j");
      await nextTick();
      expect(activeFilePath(container)).toBe("b.ts");

      pressKey("v");
      await vi.waitFor(() => {
        expect(container.querySelector(".toast-region")?.textContent).toContain(
          "Все файлы уже просмотрены",
        );
      });
      expect(
        sectionFor(container, "b.ts")?.classList.contains("is-collapsed-file"),
      ).toBe(true);
    } finally {
      unmount();
    }
  });

  it("stays on the file and expands it when unmarking an already-reviewed file via v", async () => {
    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts", "reviewed"),
      makeEntry("b.ts", "unreviewed"),
    ]);

    try {
      expect(activeFilePath(container)).toBe("a.ts");
      expect(
        sectionFor(container, "a.ts")?.classList.contains("is-collapsed-file"),
      ).toBe(true);

      pressKey("v");
      await vi.waitFor(() => {
        expect(apiMocks.setFileReviewed).toHaveBeenCalledWith(
          "/repo",
          { kind: "uncommitted" },
          "a.ts",
          false,
        );
      });
      await nextTick();
      expect(activeFilePath(container)).toBe("a.ts");
      expect(
        sectionFor(container, "a.ts")?.classList.contains("is-collapsed-file"),
      ).toBe(false);
    } finally {
      unmount();
    }
  });

  it("defaults to All on the left and advances after marking a file in To do", async () => {
    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts", "reviewed"),
      makeEntry("b.ts"),
      makeEntry("c.ts"),
    ]);

    try {
      const segments = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".filter-segments button"),
      );
      expect(segments[0]?.textContent?.replace(/\s+/g, " ").trim()).toBe(
        "Все 3",
      );
      expect(segments[0]?.getAttribute("aria-pressed")).toBe("true");
      expect(segments[1]?.textContent?.replace(/\s+/g, " ").trim()).toBe(
        "Непросмотренные 2",
      );
      expect(sectionFor(container, "a.ts")).not.toBeNull();

      await selectFilterSegment(container, "Непросмотренные");
      expect(sectionFor(container, "a.ts")).toBeNull();
      expect(activeFilePath(container)).toBe("b.ts");

      pressKey("v");
      await vi.waitFor(() => {
        expect(activeFilePath(container)).toBe("c.ts");
      });
      expect(sectionFor(container, "b.ts")).toBeNull();
    } finally {
      unmount();
    }
  });

  it("does not advance selection when toggling reviewed via the file header button", async () => {
    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts"),
      makeEntry("b.ts"),
    ]);

    try {
      expect(activeFilePath(container)).toBe("a.ts");
      const toggle = sectionFor(container, "a.ts")?.querySelector<HTMLButtonElement>(
        ".reviewed-toggle",
      );
      expect(toggle).not.toBeNull();
      toggle!.click();

      await vi.waitFor(() => {
        expect(apiMocks.setFileReviewed).toHaveBeenCalledWith(
          "/repo",
          { kind: "uncommitted" },
          "a.ts",
          true,
        );
      });
      await nextTick();
      expect(activeFilePath(container)).toBe("a.ts");
    } finally {
      unmount();
    }
  });

  it("ignores a second v press while the first review toggle is still pending", async () => {
    let resolveToggle!: (session: ReviewSession) => void;
    apiMocks.setFileReviewed.mockImplementationOnce(
      () =>
        new Promise<ReviewSession>((resolve) => {
          resolveToggle = resolve;
        }),
    );

    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts"),
      makeEntry("b.ts"),
    ]);

    try {
      pressKey("v");
      pressKey("v");
      expect(apiMocks.setFileReviewed).toHaveBeenCalledTimes(1);

      resolveToggle(makeSession());
      await vi.waitFor(() => {
        expect(activeFilePath(container)).toBe("b.ts");
      });
      expect(apiMocks.setFileReviewed).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
    }
  });

  it("advances on Russian KeyV press and toggles diff search bar on Cmd+F", async () => {
    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts"),
      makeEntry("b.ts"),
    ]);

    try {
      expect(activeFilePath(container)).toBe("a.ts");

      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "м",
          code: "KeyV",
          cancelable: true,
        }),
      );
      await vi.waitFor(() => {
        expect(activeFilePath(container)).toBe("b.ts");
      });

      expect(container.querySelector(".diff-search-bar")).toBeNull();
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "а",
          code: "KeyF",
          metaKey: true,
          cancelable: true,
        }),
      );
      await nextTick();
      expect(container.querySelector(".diff-search-bar")).not.toBeNull();
    } finally {
      unmount();
    }
  });
});

describe("App sidebar persistence", () => {
  beforeEach(() => {
    macOsTauri = false;
    setupDefaultApiMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("restores saved sidebar widths and left panel state and persists resize and toggle actions", async () => {
    apiMocks.getSettings.mockResolvedValueOnce({
      ...DEFAULT_SETTINGS,
      language: "ru",
      leftPanelOpen: true,
      leftPanelWidthPx: 360,
      rightPanelWidthPx: 410,
    });

    const { container, unmount } = await mountAppWithFiles([makeEntry("a.ts")]);

    try {
      const leftSidebar = container.querySelector<HTMLElement>(".sidebar");
      expect(leftSidebar?.style.width).toBe("360px");
      expect(container.querySelector(".right-sidebar")).toBeNull();

      // Drag left sidebar sash by +40px -> commits once on pointerup
      const leftSash = container.querySelector<HTMLElement>(
        '.resize-sash[aria-label="Изменить ширину дерева файлов"]',
      );
      expect(leftSash).not.toBeNull();
      leftSash!.dispatchEvent(
        new PointerEvent("pointerdown", { button: 0, clientX: 360, pointerId: 1 }),
      );
      leftSash!.dispatchEvent(
        new PointerEvent("pointermove", { button: 0, clientX: 400, pointerId: 1 }),
      );
      await nextTick();
      expect(leftSidebar?.style.width).toBe("400px");
      expect(apiMocks.saveSettings).not.toHaveBeenCalled();

      leftSash!.dispatchEvent(
        new PointerEvent("pointerup", { button: 0, clientX: 400, pointerId: 1 }),
      );
      await nextTick();
      expect(leftSidebar?.style.width).toBe("400px");
      expect(apiMocks.saveSettings).toHaveBeenCalledTimes(1);
      expect(apiMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ leftPanelWidthPx: 400 }),
      );

      // Show right sidebar -> restores persisted 410px width without persisting open state
      apiMocks.saveSettings.mockClear();
      const rightToggle = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Правая панель"]',
      );
      expect(rightToggle).not.toBeNull();
      rightToggle!.click();
      await nextTick();

      const rightSidebar = container.querySelector<HTMLElement>(".right-sidebar");
      expect(rightSidebar).not.toBeNull();
      expect(rightSidebar?.style.width).toBe("410px");
      expect(apiMocks.saveSettings).not.toHaveBeenCalled();

      // Drag right sidebar sash left by 30px -> widens to 440px and commits on pointerup
      const rightSash = container.querySelector<HTMLElement>(
        '.resize-sash[aria-label="Изменить ширину правой панели"]',
      );
      expect(rightSash).not.toBeNull();
      apiMocks.saveSettings.mockClear();
      rightSash!.dispatchEvent(
        new PointerEvent("pointerdown", { button: 0, clientX: 600, pointerId: 2 }),
      );
      rightSash!.dispatchEvent(
        new PointerEvent("pointermove", { button: 0, clientX: 570, pointerId: 2 }),
      );
      await nextTick();
      expect(rightSidebar?.style.width).toBe("440px");
      expect(apiMocks.saveSettings).not.toHaveBeenCalled();

      rightSash!.dispatchEvent(
        new PointerEvent("pointerup", { button: 0, clientX: 570, pointerId: 2 }),
      );
      await nextTick();
      expect(rightSidebar?.style.width).toBe("440px");
      expect(apiMocks.saveSettings).toHaveBeenCalledTimes(1);
      expect(apiMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ rightPanelWidthPx: 440 }),
      );

      // Cancelled drag via pointercancel restores previous width without saving
      apiMocks.saveSettings.mockClear();
      rightSash!.dispatchEvent(
        new PointerEvent("pointerdown", { button: 0, clientX: 570, pointerId: 3 }),
      );
      rightSash!.dispatchEvent(
        new PointerEvent("pointermove", { button: 0, clientX: 500, pointerId: 3 }),
      );
      await nextTick();
      expect(rightSidebar?.style.width).toBe("510px");
      rightSash!.dispatchEvent(
        new PointerEvent("pointercancel", { button: 0, clientX: 500, pointerId: 3 }),
      );
      await nextTick();
      expect(rightSidebar?.style.width).toBe("440px");
      expect(apiMocks.saveSettings).not.toHaveBeenCalled();

      // Hide left sidebar -> removes it and saves leftPanelOpen: false
      const leftToggle = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Левая панель"]',
      );
      expect(leftToggle).not.toBeNull();
      leftToggle!.click();
      await nextTick();

      expect(container.querySelector(".sidebar")).toBeNull();
      expect(apiMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ leftPanelOpen: false, leftPanelWidthPx: 400 }),
      );
    } finally {
      unmount();
    }
  });
});

describe("App stages switcher and stage advancement", () => {
  beforeEach(() => {
    macOsTauri = false;
    setupDefaultApiMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("automatically opens the right overview panel when launched with review context", async () => {
    const context: ReviewContext = {
      generatedAt: 1,
      summary: "Краткое резюме от агента",
      scopeKey: "uncommitted:abc123",
      stages: [
        {
          id: "stage-1",
          title: "Этап 1",
          description: "",
          order: 1,
          files: [{ path: "a.ts", note: null, symbol: null }],
        },
      ],
    };
    apiMocks.openRepo.mockResolvedValueOnce({
      repoContext: makeRepoContext(),
      compareSource: null,
      contextApplied: true,
      contextError: null,
    });
    apiMocks.getLaunchTarget.mockResolvedValueOnce({
      repoPath: "/repo",
      initialRefArg: null,
      contextPath: "/tmp/review.json",
    });
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse([makeEntry("a.ts")], context),
    );

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp(App);
    app.mount(container);

    try {
      await vi.waitFor(() => {
        expect(container.querySelector(".right-sidebar")).not.toBeNull();
        expect(container.querySelectorAll(".stage-card")).toHaveLength(1);
      });
      expect(apiMocks.openRepo).toHaveBeenCalledWith(
        "/repo",
        null,
        "/tmp/review.json",
      );
      expect(container.querySelector(".summary-card")).not.toBeNull();
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("keeps the right panel closed on normal open even when cached review context exists", async () => {
    const context: ReviewContext = {
      generatedAt: 1,
      summary: "Кэшированное резюме",
      scopeKey: "uncommitted:abc123",
      stages: [
        {
          id: "stage-1",
          title: "Этап 1",
          description: "",
          order: 1,
          files: [{ path: "a.ts", note: null, symbol: null }],
        },
      ],
    };

    const { container, unmount } = await mountAppWithFiles(
      [makeEntry("a.ts")],
      context,
    );

    try {
      expect(container.querySelector(".right-sidebar")).toBeNull();
    } finally {
      unmount();
    }
  });

  it("advances to the next unreviewed stage immediately after accepting the current stage", async () => {
    const context: ReviewContext = {
      generatedAt: 10,
      summary: null,
      scopeKey: "uncommitted:abc123",
      stages: [
        {
          id: "stage-1",
          title: "Первый этап",
          description: "",
          order: 1,
          files: [
            { path: "a.ts", note: null, symbol: null },
            { path: "b.ts", note: null, symbol: null },
          ],
        },
        {
          id: "stage-2",
          title: "Второй этап",
          description: "",
          order: 2,
          files: [{ path: "c.ts", note: null, symbol: null }],
        },
        {
          id: "stage-3",
          title: "Третий этап",
          description: "",
          order: 3,
          files: [{ path: "d.ts", note: null, symbol: null }],
        },
      ],
    };

    apiMocks.setFileReviewed.mockImplementation(async () => makeSession(context));
    apiMocks.setFilesReviewed.mockImplementation(async () => makeSession(context));

    const { container, unmount } = await mountAppWithFiles(
      [
        makeEntry("a.ts", "unreviewed"),
        makeEntry("b.ts", "unreviewed"),
        makeEntry("c.ts", "unreviewed"),
        makeEntry("d.ts", "unreviewed"),
      ],
      context,
    );

    try {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Правая панель"]')!
        .click();
      await nextTick();

      const stageSelectBtns = () =>
        container.querySelectorAll<HTMLButtonElement>(".stage-select-btn");
      const stageCheckboxes = () =>
        container.querySelectorAll<HTMLInputElement>(".stage-card input.review-check");

      // Accepting a stage in the right panel while no stage is selected does not enter stage filter mode
      stageCheckboxes()[2].dispatchEvent(new Event("change"));
      await vi.waitFor(() => {
        expect(stageCheckboxes()[2].checked).toBe(true);
      });
      expect(container.querySelector(".stage-filter-banner")).toBeNull();

      // Uncheck Stage 3 again so all 3 stages are unreviewed for the sequential flow
      stageCheckboxes()[2].dispatchEvent(new Event("change"));
      await vi.waitFor(() => {
        expect(stageCheckboxes()[2].checked).toBe(false);
      });

      // Select Stage 1 from right panel
      stageSelectBtns()[0].click();
      await nextTick();
      expect(container.querySelector(".stage-filter-title")?.textContent?.trim()).toBe(
        "Первый этап",
      );

      // Accepting a different stage (Stage 3) in the right panel keeps Stage 1 selected
      stageCheckboxes()[2].dispatchEvent(new Event("change"));
      await vi.waitFor(() => {
        expect(stageCheckboxes()[2].checked).toBe(true);
      });
      expect(container.querySelector(".stage-filter-title")?.textContent?.trim()).toBe(
        "Первый этап",
      );

      // Uncheck Stage 3 back to unreviewed
      stageCheckboxes()[2].dispatchEvent(new Event("change"));
      await vi.waitFor(() => {
        expect(stageCheckboxes()[2].checked).toBe(false);
      });

      // Accept Stage 1 via sidebar banner button -> immediately advances to Stage 2
      container
        .querySelector<HTMLButtonElement>(".stage-accept-btn")!
        .click();
      await vi.waitFor(() => {
        expect(container.querySelector(".stage-filter-title")?.textContent?.trim()).toBe(
          "Второй этап",
        );
      });
      expect(sectionFor(container, "c.ts")).not.toBeNull();
      expect(sectionFor(container, "a.ts")).toBeNull();

      // Accept Stage 2 via right-panel checkbox -> immediately advances to Stage 3
      stageCheckboxes()[1].dispatchEvent(new Event("change"));
      await vi.waitFor(() => {
        expect(container.querySelector(".stage-filter-title")?.textContent?.trim()).toBe(
          "Третий этап",
        );
      });
      expect(sectionFor(container, "d.ts")).not.toBeNull();

      // Accept Stage 3 (last remaining stage) -> stays on Stage 3 and shows reviewed state
      container
        .querySelector<HTMLButtonElement>(".stage-accept-btn")!
        .click();
      await vi.waitFor(() => {
        expect(
          container.querySelector(".stage-accept-btn")?.classList.contains("is-accepted"),
        ).toBe(true);
      });
      expect(container.querySelector(".stage-filter-title")?.textContent?.trim()).toBe(
        "Третий этап",
      );

      // Unmarking Stage 3 does not jump away
      container
        .querySelector<HTMLButtonElement>(".stage-accept-btn")!
        .click();
      await vi.waitFor(() => {
        expect(
          container.querySelector(".stage-accept-btn")?.classList.contains("is-accepted"),
        ).toBe(false);
      });
      expect(container.querySelector(".stage-filter-title")?.textContent?.trim()).toBe(
        "Третий этап",
      );
    } finally {
      unmount();
    }
  });

  it("uses oldPath and marks old side when copying old line numbers on a renamed file", async () => {
    const renamedEntry: DiffFileEntry = {
      ...makeEntry("src/new.ts"),
      oldPath: "src/old.ts",
      status: "renamed",
    };
    apiMocks.loadFileDiff.mockResolvedValueOnce({
      ...makeFileDiff("src/new.ts"),
      oldPath: "src/old.ts",
      hunks: [
        {
          id: "h1",
          header: "@@ -4,1 +7,1 @@",
          oldStart: 4,
          oldCount: 1,
          newStart: 7,
          newCount: 1,
          isImportBlock: false,
          gapBefore: null,
          lines: [
            {
              kind: "deleted",
              oldLineNumber: 4,
              newLineNumber: null,
              text: "const oldName = 1;",
              spans: [],
              moveArrow: null,
            },
            {
              kind: "added",
              oldLineNumber: null,
              newLineNumber: 7,
              text: "const newName = 2;",
              spans: [],
              moveArrow: null,
            },
          ],
        },
      ],
    });

    const { container, unmount } = await mountAppWithFiles([renamedEntry]);
    try {
      container
        .querySelector<HTMLButtonElement>(".diff-file-placeholder button")
        ?.click();
      await vi.waitFor(() => {
        expect(container.querySelectorAll("button.diff-lineno").length).toBe(2);
      });
      const lineButtons = container.querySelectorAll<HTMLButtonElement>("button.diff-lineno");
      lineButtons[0].click();
      await vi.waitFor(() => {
        expect(apiMocks.copyTextToClipboard).toHaveBeenLastCalledWith(
          "src/old.ts:4 (old)",
        );
      });

      lineButtons[1].click();
      await vi.waitFor(() => {
        expect(apiMocks.copyTextToClipboard).toHaveBeenLastCalledWith(
          "src/new.ts:7",
        );
      });
    } finally {
      unmount();
    }
  });

  it("keeps tab bar and overlay titlebar visible across single and multiple tabs", async () => {
    macOsTauri = true;
    const { container, unmount } = await mountAppWithFiles([makeEntry("src/a.ts")]);
    try {
      const tabBar = container.querySelector(".tab-bar");
      expect(tabBar).not.toBeNull();
      expect(tabBar?.classList.contains("has-overlay-titlebar")).toBe(true);
      expect(container.querySelectorAll(".tab-item")).toHaveLength(1);
      expect(
        container.querySelector(".app-header")?.classList.contains("has-overlay-titlebar"),
      ).toBe(false);

      openTabHandler?.({
        repoPath: "/repo/other",
        displayName: "other",
        currentBranch: "feat/bg",
        compareSource: null,
        initialRefArg: null,
        contextApplied: true,
        contextError: null,
      });
      await nextTick();

      expect(container.querySelector(".tab-bar")).toBe(tabBar);
      expect(tabBar?.classList.contains("has-overlay-titlebar")).toBe(true);

      const tabItems = container.querySelectorAll(".tab-item");
      expect(tabItems.length).toBe(2);
      expect(tabItems[0].classList.contains("is-active")).toBe(true);
      expect(tabItems[1].querySelector(".tab-update-dot")).not.toBeNull();

      // Closing the background tab keeps the tab bar and overlay titlebar visible
      tabItems[1].querySelector<HTMLButtonElement>(".tab-close-btn")?.click();
      await nextTick();
      expect(container.querySelector(".tab-bar")).toBe(tabBar);
      expect(tabBar?.classList.contains("has-overlay-titlebar")).toBe(true);
      expect(container.querySelectorAll(".tab-item")).toHaveLength(1);

      // Menu events for new-tab / close-tab work too
      newTabHandler?.();
      await nextTick();
      expect(container.querySelectorAll(".tab-item")).toHaveLength(2);
      closeTabHandler?.();
      await nextTick();
      expect(container.querySelector(".tab-bar")).toBe(tabBar);
      expect(container.querySelectorAll(".tab-item")).toHaveLength(1);
    } finally {
      macOsTauri = false;
      unmount();
    }
  });

  it("clears the updated badge after viewing a file for 2 seconds, pauses when unfocused, and restores it on a new update", async () => {
    vi.useFakeTimers();
    let repoChangedHandler!: (payload: {
      repoPath: string;
      gitChanged: boolean;
    }) => void;
    apiMocks.listenRepoChanged.mockImplementationOnce(async (handler) => {
      repoChangedHandler = handler;
      return () => {};
    });
    apiMocks.loadFileDiff.mockImplementation(
      async ({ path }: { path: string }) => ({
        ...makeFileDiff(path),
        canShowSinceLastReview: true,
      }),
    );

    const entryV2: DiffFileEntry = {
      ...makeEntry("src/a.ts", "updated"),
      beforeHash: "b1",
      contentHash: "h2",
    };
    const otherEntry = makeEntry("src/b.ts", "unreviewed");

    const { container, unmount } = await mountAppWithFiles([
      entryV2,
      otherEntry,
    ]);
    try {
      // Load the active file diff (happy-dom has no IntersectionObserver)
      sectionFor(container, "src/a.ts")
        ?.querySelector<HTMLButtonElement>(".diff-file-placeholder button")
        ?.click();
      await vi.waitFor(() => {
        expect(
          sectionFor(container, "src/a.ts")?.querySelector(".since-btn"),
        ).not.toBeNull();
      });

      expect(
        sectionFor(container, "src/a.ts")?.querySelector(".badge-updated"),
      ).not.toBeNull();

      // Blurring the window pauses auto-clear even after > 2 seconds
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(3000);
      expect(
        sectionFor(container, "src/a.ts")?.querySelector(".badge-updated"),
      ).not.toBeNull();

      // Focusing starts the 2-second timer: still visible at 1.5s, cleared at 2s
      window.dispatchEvent(new Event("focus"));
      await vi.advanceTimersByTimeAsync(1500);
      expect(
        sectionFor(container, "src/a.ts")?.querySelector(".badge-updated"),
      ).not.toBeNull();

      await vi.advanceTimersByTimeAsync(600);
      expect(
        sectionFor(container, "src/a.ts")?.querySelector(".badge-updated"),
      ).toBeNull();
      // File stays unreviewed and "Only new" stays available
      expect(
        sectionFor(container, "src/a.ts")?.querySelector(".since-btn"),
      ).not.toBeNull();

      // A new file update brings the updated badge back, then clears after 2s again
      const entryV3: DiffFileEntry = {
        ...entryV2,
        contentHash: "h3",
      };
      apiMocks.loadDiffEntries.mockResolvedValueOnce(
        makeDiffResponse([entryV3, otherEntry]),
      );
      repoChangedHandler({ repoPath: "/repo", gitChanged: false });
      await vi.advanceTimersByTimeAsync(250);
      await vi.waitFor(() => {
        expect(
          sectionFor(container, "src/a.ts")?.querySelector(".badge-updated"),
        ).not.toBeNull();
      });

      await vi.advanceTimersByTimeAsync(2100);
      expect(
        sectionFor(container, "src/a.ts")?.querySelector(".badge-updated"),
      ).toBeNull();
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("keeps file visible in the updated filter when its updated badge clears after viewing", async () => {
    vi.useFakeTimers();
    apiMocks.loadFileDiff.mockImplementation(
      async ({ path }: { path: string }) => makeFileDiff(path),
    );

    const updatedA: DiffFileEntry = {
      ...makeEntry("src/a.ts", "updated"),
      beforeHash: "b1",
      contentHash: "h2",
    };
    const otherB = makeEntry("src/b.ts", "unreviewed");

    const { container, unmount } = await mountAppWithFiles([updatedA, otherB]);
    try {
      await selectFilterSegment(container, "Обновлённые");
      expect(sectionFor(container, "src/a.ts")).not.toBeNull();
      expect(sectionFor(container, "src/b.ts")).toBeNull();

      sectionFor(container, "src/a.ts")
        ?.querySelector<HTMLButtonElement>(".diff-file-placeholder button")
        ?.click();
      await vi.waitFor(() => {
        expect(
          sectionFor(container, "src/a.ts")?.querySelector(
            ".diff-file-placeholder",
          ),
        ).toBeNull();
      });

      await vi.advanceTimersByTimeAsync(2100);
      expect(
        sectionFor(container, "src/a.ts")?.querySelector(".badge-updated"),
      ).toBeNull();
      // File must NOT disappear out from under the user while still reading it
      expect(sectionFor(container, "src/a.ts")).not.toBeNull();
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("auto-expands and loads a reviewed file when it becomes updated, and reconciles collapsed state on tab switch", async () => {
    let repoChangedHandler!: (payload: {
      repoPath: string;
      gitChanged: boolean;
    }) => void;
    apiMocks.listenRepoChanged.mockImplementationOnce(async (handler) => {
      repoChangedHandler = handler;
      return () => {};
    });
    apiMocks.loadFileDiff.mockImplementation(
      async ({ path }: { path: string }) => makeFileDiff(path),
    );

    const reviewedEntry: DiffFileEntry = {
      ...makeEntry("src/a.ts", "reviewed"),
      beforeHash: "b1",
      contentHash: "h1",
    };
    const { container, unmount } = await mountAppWithFiles([reviewedEntry]);
    try {
      expect(
        sectionFor(container, "src/a.ts")?.classList.contains(
          "is-collapsed-file",
        ),
      ).toBe(true);
      apiMocks.loadFileDiff.mockClear();

      // Live update turns reviewed -> updated: must expand AND automatically load diff
      const updatedEntry: DiffFileEntry = {
        ...makeEntry("src/a.ts", "updated"),
        beforeHash: "b1",
        contentHash: "h2",
      };
      apiMocks.loadDiffEntries.mockResolvedValueOnce(
        makeDiffResponse([updatedEntry]),
      );
      repoChangedHandler({ repoPath: "/repo", gitChanged: false });
      await vi.waitFor(() => {
        expect(
          sectionFor(container, "src/a.ts")?.classList.contains(
            "is-collapsed-file",
          ),
        ).toBe(false);
        expect(apiMocks.loadFileDiff).toHaveBeenCalledWith(
          expect.objectContaining({ path: "src/a.ts" }),
        );
      });

      // Switch to a second tab, then switch back while a previously collapsed file became updated
      apiMocks.openRepo.mockResolvedValueOnce({
        repoContext: { ...makeRepoContext(), rootPath: "/repo-2", displayName: "repo-2" },
        compareSource: null,
        contextApplied: false,
        contextError: null,
      });
      apiMocks.loadDiffEntries.mockResolvedValueOnce(
        makeDiffResponse([makeEntry("src/other.ts")]),
      );
      openTabHandler?.({
        repoPath: "/repo-2",
        displayName: "repo-2",
        currentBranch: "main",
        compareSource: null,
        initialRefArg: null,
        contextApplied: false,
        contextError: null,
      });
      await nextTick();

      // Collapse src/a.ts manually before leaving tab 1
      sectionFor(container, "src/a.ts")
        ?.querySelector<HTMLButtonElement>(".collapse-btn")
        ?.click();
      await nextTick();
      expect(
        sectionFor(container, "src/a.ts")?.classList.contains("is-collapsed-file"),
      ).toBe(true);

      const tabs = container.querySelectorAll<HTMLElement>(".tab-item");
      tabs[1].click();
      await vi.waitFor(() => {
        expect(sectionFor(container, "src/other.ts")).not.toBeNull();
      });

      // Return to tab 1 where src/a.ts has a new update -> must NOT stay collapsed from snapshot
      apiMocks.openRepo.mockResolvedValueOnce({
        repoContext: makeRepoContext(),
        compareSource: null,
        contextApplied: false,
        contextError: null,
      });
      apiMocks.loadDiffEntries.mockResolvedValueOnce(
        makeDiffResponse([
          {
            ...makeEntry("src/a.ts", "updated"),
            beforeHash: "b1",
            contentHash: "h3",
          },
        ]),
      );
      container.querySelectorAll<HTMLElement>(".tab-item")[0].click();
      await vi.waitFor(() => {
        expect(sectionFor(container, "src/a.ts")).not.toBeNull();
      });
      await nextTick();
      expect(
        sectionFor(container, "src/a.ts")?.classList.contains("is-collapsed-file"),
      ).toBe(false);

      // Switching to a tab whose repo/worktree was deleted clears the workspace instead of showing stale repo
      apiMocks.openRepo.mockRejectedValueOnce(new Error("Repository not found"));
      container.querySelectorAll<HTMLElement>(".tab-item")[1].click();
      await vi.waitFor(() => {
        expect(container.querySelector(".welcome-screen")).not.toBeNull();
      });
    } finally {
      unmount();
    }
  });
});
