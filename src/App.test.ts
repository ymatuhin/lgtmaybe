// @vitest-environment happy-dom
import { createApp, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  DiffEntriesResponse,
  DiffFileEntry,
  FileDiffDetail,
  RepoContext,
  ReviewSession,
  ReviewStatus,
} from "./types/ipc";

const apiMocks = vi.hoisted(() => ({
  getLaunchTarget: vi.fn(),
  getSettings: vi.fn(),
  pruneRecentRepos: vi.fn(),
  openRepo: vi.fn(),
  loadCommits: vi.fn(),
  loadRefs: vi.fn(),
  loadDiffEntries: vi.fn(),
  loadFileDiff: vi.fn(),
  setFileReviewed: vi.fn(),
  listenRepoChanged: vi.fn(),
  listenDiffSummariesEnriched: vi.fn(),
}));

let openSettingsHandler: (() => void) | null = null;
const unlistenOpenSettings = vi.fn();
let macOsTauri = false;
let fullscreenHandler: ((isFullscreen: boolean) => void) | null = null;
const unlistenWindowFullscreen = vi.fn();

vi.mock("./api/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api/tauri")>();
  return {
    ...actual,
    getLaunchTarget: apiMocks.getLaunchTarget,
    getSettings: apiMocks.getSettings,
    pruneRecentRepos: apiMocks.pruneRecentRepos,
    openRepo: apiMocks.openRepo,
    loadCommits: apiMocks.loadCommits,
    loadRefs: apiMocks.loadRefs,
    loadDiffEntries: apiMocks.loadDiffEntries,
    loadFileDiff: apiMocks.loadFileDiff,
    setFileReviewed: apiMocks.setFileReviewed,
    listenRepoChanged: apiMocks.listenRepoChanged,
    listenDiffSummariesEnriched: apiMocks.listenDiffSummariesEnriched,
    isMacOsTauri: vi.fn(() => macOsTauri),
    listenOpenSettings: vi.fn(async (handler: () => void) => {
      openSettingsHandler = handler;
      return unlistenOpenSettings;
    }),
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

function makeSession(): ReviewSession {
  return {
    repoHash: "repo-hash",
    targetKey: "workingTree",
    reviewedFiles: {},
    manuallyUnreviewedHashes: {},
    comments: [],
    aiGrouping: null,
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

function makeDiffResponse(entries: DiffFileEntry[]): DiffEntriesResponse {
  return {
    entries,
    totalAdditions: entries.reduce((sum, e) => sum + e.additions, 0),
    totalDeletions: entries.reduce((sum, e) => sum + e.deletions, 0),
    session: makeSession(),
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
  });
  apiMocks.getSettings.mockResolvedValue(DEFAULT_SETTINGS);
  apiMocks.pruneRecentRepos.mockResolvedValue([]);
  apiMocks.openRepo.mockResolvedValue([makeRepoContext(), null]);
  apiMocks.loadCommits.mockResolvedValue([]);
  apiMocks.loadRefs.mockResolvedValue([]);
  apiMocks.loadDiffEntries.mockResolvedValue(makeDiffResponse([]));
  apiMocks.loadFileDiff.mockImplementation(
    async (_repoPath: string, _source: unknown, filePath: string) =>
      makeFileDiff(filePath),
  );
  apiMocks.setFileReviewed.mockImplementation(async () => makeSession());
  apiMocks.listenRepoChanged.mockResolvedValue(() => {});
  apiMocks.listenDiffSummariesEnriched.mockResolvedValue(() => {});
}

async function mountAppWithFiles(entries: DiffFileEntry[]) {
  apiMocks.getLaunchTarget.mockResolvedValue({
    repoPath: "/repo",
    initialRefArg: null,
  });
  apiMocks.loadDiffEntries.mockResolvedValue(makeDiffResponse(entries));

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

  it("mounts without settings button in header and opens settings on menubar event", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp(App);
    app.mount(container);

    try {
      const header = container.querySelector(".app-header");
      expect(header).not.toBeNull();
      expect(header?.classList.contains("has-overlay-titlebar")).toBe(false);
      expect(header?.textContent).not.toContain("Настройки");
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
      const header = container.querySelector(".app-header");
      expect(header?.classList.contains("has-overlay-titlebar")).toBe(true);

      await nextTick();
      expect(fullscreenHandler).not.toBeNull();

      fullscreenHandler?.(true);
      await nextTick();
      expect(header?.classList.contains("has-overlay-titlebar")).toBe(false);

      fullscreenHandler?.(false);
      await nextTick();
      expect(header?.classList.contains("has-overlay-titlebar")).toBe(true);
    } finally {
      app.unmount();
      container.remove();
    }

    expect(unlistenWindowFullscreen).toHaveBeenCalledTimes(1);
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

  it("advances to the following file when hideReviewed removes the marked middle file", async () => {
    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts", "reviewed"),
      makeEntry("b.ts"),
      makeEntry("c.ts"),
    ]);

    try {
      const hideReviewedLabel = Array.from(
        container.querySelectorAll("label"),
      ).find((el) => el.textContent?.includes("Скрыть просмотренные"));
      const hideReviewedCheckbox =
        hideReviewedLabel?.querySelector<HTMLInputElement>(
          'input[type="checkbox"]',
        );
      expect(hideReviewedCheckbox).not.toBeNull();
      hideReviewedCheckbox!.checked = true;
      hideReviewedCheckbox!.dispatchEvent(new Event("change"));
      await nextTick();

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

  it("does not advance selection when toggling reviewed via the file header checkbox", async () => {
    const { container, unmount } = await mountAppWithFiles([
      makeEntry("a.ts"),
      makeEntry("b.ts"),
    ]);

    try {
      expect(activeFilePath(container)).toBe("a.ts");
      const checkbox = sectionFor(container, "a.ts")?.querySelector<HTMLInputElement>(
        '.reviewed-check input[type="checkbox"]',
      );
      expect(checkbox).not.toBeNull();
      checkbox!.checked = true;
      checkbox!.dispatchEvent(new Event("change"));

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
