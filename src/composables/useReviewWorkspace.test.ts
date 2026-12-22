// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AiGroupingResult,
  AppSettings,
  CompareSource,
  DiffEntriesResponse,
  DiffFileEntry,
  RepoContext,
} from "../types/ipc";

const apiMocks = vi.hoisted(() => ({
  getLaunchTarget: vi.fn(),
  getSettings: vi.fn(),
  pruneRecentRepos: vi.fn(),
  saveSettings: vi.fn(),
  openRepo: vi.fn(),
  loadCommits: vi.fn(),
  loadRefs: vi.fn(),
  loadDiffEntries: vi.fn(),
  loadFileDiff: vi.fn(),
  loadImageDiff: vi.fn(),
  clearComments: vi.fn(),
  runAiGrouping: vi.fn(),
  listenRepoChanged: vi.fn(),
  listenDiffSummariesEnriched: vi.fn(),
}));

vi.mock("../api/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/tauri")>();
  return {
    ...actual,
    getLaunchTarget: apiMocks.getLaunchTarget,
    getSettings: apiMocks.getSettings,
    pruneRecentRepos: apiMocks.pruneRecentRepos,
    saveSettings: apiMocks.saveSettings,
    openRepo: apiMocks.openRepo,
    loadCommits: apiMocks.loadCommits,
    loadRefs: apiMocks.loadRefs,
    loadDiffEntries: apiMocks.loadDiffEntries,
    loadFileDiff: apiMocks.loadFileDiff,
    loadImageDiff: apiMocks.loadImageDiff,
    clearComments: apiMocks.clearComments,
    runAiGrouping: apiMocks.runAiGrouping,
    listenRepoChanged: apiMocks.listenRepoChanged,
    listenDiffSummariesEnriched: apiMocks.listenDiffSummariesEnriched,
  };
});

import { DEFAULT_SETTINGS, useReviewWorkspace } from "./useReviewWorkspace";

function makeEntry(path: string, additions = 5, deletions = 2): DiffFileEntry {
  return {
    path,
    oldPath: null,
    status: "modified",
    additions,
    deletions,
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
    reviewStatus: "unreviewed",
    changedDefinitions: [],
  };
}

function makeRepoContext(rootPath: string): RepoContext {
  return {
    rootPath,
    displayName: rootPath.split("/").pop() ?? rootPath,
    currentBranch: "main",
    headSha: "head123",
    worktrees: [],
    recentRepos: [],
  };
}

function makeDiffResponse(
  repoHash: string,
  targetKey: string,
  entries: DiffFileEntry[],
  aiGrouping: AiGroupingResult | null = null,
): DiffEntriesResponse {
  return {
    entries,
    totalAdditions: entries.reduce((sum, e) => sum + e.additions, 0),
    totalDeletions: entries.reduce((sum, e) => sum + e.deletions, 0),
    session: {
      repoHash,
      targetKey,
      reviewedFiles: {},
      manuallyUnreviewedHashes: {},
      comments: [],
      aiGrouping,
    },
  };
}

function setupWorkspaceTestEnv() {
  vi.clearAllMocks();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: true,
      media: "(prefers-color-scheme: dark)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  apiMocks.loadCommits.mockResolvedValue([]);
  apiMocks.loadRefs.mockResolvedValue([]);
  apiMocks.listenRepoChanged.mockResolvedValue(() => {});
  apiMocks.listenDiffSummariesEnriched.mockResolvedValue(() => {});
  apiMocks.getLaunchTarget.mockResolvedValue({ repoPath: null, initialRefArg: null });
  apiMocks.getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS });
  apiMocks.saveSettings.mockImplementation(async (next: AppSettings) => next);
  apiMocks.loadFileDiff.mockImplementation(async ({ path }: { path: string }) => ({
    path,
    oldPath: null,
    language: "text",
    engineUsed: "structural",
    isStructuralAvailable: false,
    isLarge: false,
    isMinified: false,
    isBinary: false,
    isImage: false,
    isForcedFullView: false,
    binaryInfo: null,
    hunks: [],
    trailingGap: null,
    beforeLineCount: 1,
    afterLineCount: 1,
    mechanical: null,
    canShowSinceLastReview: false,
    isShowingSinceLastReview: false,
    beforeHash: `before-${path}`,
    afterHash: `after-${path}`,
  }));
  apiMocks.loadImageDiff.mockImplementation(
    async (_repo: string, _source: CompareSource, path: string) => ({
      path,
      before: null,
      after: null,
      sizeDeltaBytes: 0,
      canShowSinceLastReview: false,
      isShowingSinceLastReview: false,
    }),
  );
  apiMocks.pruneRecentRepos.mockResolvedValue([]);
}

describe("useReviewWorkspace AI grouping", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("does not leak in-flight AI grouping result when switching to another repository", async () => {
    let resolveRepoAAi!: (value: AiGroupingResult) => void;
    apiMocks.runAiGrouping.mockImplementationOnce(
      () =>
        new Promise<AiGroupingResult>((resolve) => {
          resolveRepoAAi = resolve;
        }),
    );

    apiMocks.openRepo.mockImplementation(async (path: string) => [
      makeRepoContext(path),
      null,
    ]);
    apiMocks.loadDiffEntries.mockImplementation(async (repoPath: string) => {
      if (repoPath === "/repo-a") {
        return makeDiffResponse("hash-a", "uncommitted", [makeEntry("a.ts")]);
      }
      return makeDiffResponse("hash-b", "uncommitted", [makeEntry("b.ts")]);
    });

    const ws = useReviewWorkspace();
    await ws.openRepo("/repo-a");
    const aiPromise = ws.triggerAiGrouping();
    expect(ws.isRunningAi.value).toBe(true);

    // Switch to repo B while repo A's AI grouping is still running
    await ws.openRepo("/repo-b");
    expect(ws.isRunningAi.value).toBe(false);
    expect(ws.activeAiGrouping.value).toBeNull();

    // Repo A's AI grouping finishes now — must NOT appear in repo B
    resolveRepoAAi({
      generatedAt: 1,
      presetName: "Antigravity",
      scopeKey: "uncommitted:head-a",
      stages: [
        {
          id: "stage-1",
          title: "Repo A stage",
          description: "",
          order: 1,
          files: [{ path: "a.ts", note: null, symbol: null }],
        },
      ],
    });
    await aiPromise;

    expect(ws.session.value?.aiGrouping).toBeNull();
    expect(ws.activeAiGrouping.value).toBeNull();
  });

  it("filters scopedEntries by selectedStageId and resets selection on source switch", async () => {
    const grouping: AiGroupingResult = {
      generatedAt: 10,
      presetName: "Claude",
      scopeKey: "uncommitted:head123",
      stages: [
        {
          id: "stage-1",
          title: "Stage 1",
          description: "",
          order: 1,
          files: [
            { path: "a.ts", note: null, symbol: null },
            { path: "stale-missing.ts", note: null, symbol: null },
          ],
        },
        {
          id: "stage-2",
          title: "Stage 2",
          description: "",
          order: 2,
          files: [{ path: "b.ts", note: null, symbol: null }],
        },
      ],
    };

    apiMocks.openRepo.mockResolvedValue([makeRepoContext("/repo"), null]);
    apiMocks.loadDiffEntries.mockImplementation(
      async (_repoPath: string, source: CompareSource) => {
        if (source.kind === "commit") {
          return makeDiffResponse("hash-r", `commit:${source.sha}`, [
            makeEntry("c.ts", 1, 1),
          ]);
        }
        return makeDiffResponse(
          "hash-r",
          "uncommitted",
          [makeEntry("a.ts", 10, 2), makeEntry("b.ts", 3, 1)],
          grouping,
        );
      },
    );

    const ws = useReviewWorkspace();
    await ws.openRepo("/repo");

    // Non-existent file from stage 1 is stripped from activeAiGrouping
    expect(ws.activeAiGrouping.value?.stages[0].files.map((f) => f.path)).toEqual([
      "a.ts",
    ]);
    expect(ws.scopedEntries.value.map((e) => e.path)).toEqual(["a.ts", "b.ts"]);

    ws.toggleStageSelection("stage-1");
    expect(ws.selectedStage.value?.id).toBe("stage-1");
    expect(ws.selectedStageNumber.value).toBe(1);
    expect(ws.nextStage.value?.id).toBe("stage-2");
    expect(ws.scopedEntries.value.map((e) => e.path)).toEqual(["a.ts"]);
    expect(ws.scopedAdditions.value).toBe(10);
    expect(ws.scopedDeletions.value).toBe(2);

    ws.selectStage("stage-2");
    expect(ws.selectedStage.value?.id).toBe("stage-2");
    expect(ws.selectedStageNumber.value).toBe(2);
    expect(ws.nextStage.value).toBeNull();

    // Switching compare source clears stage selection
    await ws.setCompareSource({ kind: "commit", sha: "abc1234" });
    expect(ws.selectedStageId.value).toBeNull();
    expect(ws.nextStage.value).toBeNull();
    expect(ws.scopedEntries.value.map((e) => e.path)).toEqual(["c.ts"]);
  });

  it("auto-opens panel and runs AI grouping on load when autoRunOnLoad is enabled, respecting includeFullDiff and cached stages", async () => {
    const customSettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      aiCli: {
        ...DEFAULT_SETTINGS.aiCli,
        includeFullDiff: true,
        autoRunOnLoad: true,
      },
    };
    apiMocks.getSettings.mockResolvedValue(customSettings);
    apiMocks.openRepo.mockResolvedValue([makeRepoContext("/repo"), null]);

    const cachedGrouping: AiGroupingResult = {
      generatedAt: 50,
      presetName: "Claude",
      scopeKey: "commit:cached1",
      stages: [
        {
          id: "stage-1",
          title: "Cached",
          description: "",
          order: 1,
          files: [{ path: "cached.ts", note: null, symbol: null }],
        },
      ],
    };

    apiMocks.loadDiffEntries.mockImplementation(
      async (_repoPath: string, source: CompareSource) => {
        if (source.kind === "commit") {
          return makeDiffResponse(
            "hash-r",
            `commit:${source.sha}`,
            [makeEntry("cached.ts")],
            cachedGrouping,
          );
        }
        return makeDiffResponse("hash-r", "uncommitted", [makeEntry("new.ts")]);
      },
    );
    apiMocks.runAiGrouping.mockResolvedValue({
      generatedAt: 99,
      presetName: "Claude",
      scopeKey: "uncommitted:head123",
      stages: [
        {
          id: "stage-1",
          title: "Fresh",
          description: "",
          order: 1,
          files: [{ path: "new.ts", note: null, symbol: null }],
        },
      ],
    });

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repo");

    expect(ws.isRightPanelOpen.value).toBe(true);
    expect(ws.rightPanelTab.value).toBe("ai");
    expect(apiMocks.runAiGrouping).toHaveBeenCalledTimes(1);
    expect(apiMocks.runAiGrouping).toHaveBeenCalledWith(
      "/repo",
      { kind: "uncommitted" },
      [expect.objectContaining({ path: "new.ts" })],
      true,
    );

    // Switching to a commit that already has valid cached stages opens panel without calling AI again
    ws.isRightPanelOpen.value = false;
    await ws.setCompareSource({ kind: "commit", sha: "cached1" });
    expect(ws.isRightPanelOpen.value).toBe(true);
    expect(apiMocks.runAiGrouping).toHaveBeenCalledTimes(1);
    ws.dispose();
  });
});

describe("useReviewWorkspace recent repos pruning", () => {
  beforeEach(() => {
    setupWorkspaceTestEnv();
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("hash-k", "uncommitted", []),
    );
  });

  it("prunes deleted recent repos in settings and repoContext on window focus and failed openRepo", async () => {
    const initialRecent = [
      { path: "/repos/keep", name: "keep", lastOpenedAt: 3 },
      { path: "/repos/gone-focus", name: "gone-focus", lastOpenedAt: 2 },
      { path: "/repos/gone-open", name: "gone-open", lastOpenedAt: 1 },
    ];
    apiMocks.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      recentRepos: initialRecent,
    });
    apiMocks.openRepo
      .mockResolvedValueOnce([
        { ...makeRepoContext("/repos/keep"), recentRepos: initialRecent },
        null,
      ])
      .mockRejectedValueOnce(new Error("Папка не найдена"));
    apiMocks.pruneRecentRepos
      .mockResolvedValueOnce([
        { path: "/repos/keep", name: "keep", lastOpenedAt: 3 },
        { path: "/repos/gone-open", name: "gone-open", lastOpenedAt: 1 },
      ])
      .mockResolvedValueOnce([
        { path: "/repos/keep", name: "keep", lastOpenedAt: 3 },
      ]);

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repos/keep");
    expect(ws.repoContext.value?.recentRepos.map((r) => r.path)).toEqual([
      "/repos/keep",
      "/repos/gone-focus",
      "/repos/gone-open",
    ]);

    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    await Promise.resolve();
    expect(ws.settings.value.recentRepos.map((r) => r.path)).toEqual([
      "/repos/keep",
      "/repos/gone-open",
    ]);
    expect(ws.repoContext.value?.recentRepos.map((r) => r.path)).toEqual([
      "/repos/keep",
      "/repos/gone-open",
    ]);

    await ws.openRepo("/repos/gone-open");
    await Promise.resolve();
    expect(ws.settings.value.recentRepos.map((r) => r.path)).toEqual([
      "/repos/keep",
    ]);
    expect(ws.repoContext.value?.recentRepos.map((r) => r.path)).toEqual([
      "/repos/keep",
    ]);

    ws.dispose();
    apiMocks.pruneRecentRepos.mockResolvedValueOnce([]);
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    expect(apiMocks.pruneRecentRepos).toHaveBeenCalledTimes(2);
    expect(ws.settings.value.recentRepos.map((r) => r.path)).toEqual([
      "/repos/keep",
    ]);
  });

  it("syncs --ui-zoom CSS property on init and when ui zoom changes", async () => {
    apiMocks.getSettings.mockResolvedValueOnce({
      ...DEFAULT_SETTINGS,
      uiZoomPercent: 125,
    });
    apiMocks.saveSettings.mockImplementation(async (next: AppSettings) => next);

    const ws = useReviewWorkspace();
    await ws.init();
    expect(document.documentElement.style.getPropertyValue("--ui-zoom")).toBe(
      "1.25",
    );

    await ws.setUiZoom(75);
    expect(document.documentElement.style.getPropertyValue("--ui-zoom")).toBe(
      "0.75",
    );

    ws.dispose();
  });
});

describe("useReviewWorkspace comments", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("clears comments via IPC while preserving reviewed files and AI grouping", async () => {
    const repo = makeRepoContext("/repos/demo");
    const grouping: AiGroupingResult = {
      generatedAt: 100,
      presetName: "Claude",
      stages: [
        {
          id: "s1",
          title: "Stage 1",
          description: "",
          order: 1,
          files: [{ path: "src/a.ts", note: null, symbol: null }],
        },
      ],
    };
    const response = makeDiffResponse("r1", "uncommitted", [makeEntry("src/a.ts")], grouping);
    response.session.reviewedFiles = {
      "src/a.ts": { contentHash: "h1", reviewedAt: 10, autoAccepted: false },
    };
    response.session.comments = [
      {
        id: "c1",
        filePath: "src/a.ts",
        startLine: 5,
        endLine: 5,
        side: "after",
        codeSnippet: null,
        body: "Draft comment",
        status: "draft",
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "c2",
        filePath: "src/a.ts",
        startLine: null,
        endLine: null,
        side: null,
        codeSnippet: null,
        body: "Sent comment",
        status: "sent",
        createdAt: 2,
        updatedAt: 2,
      },
    ];

    apiMocks.openRepo.mockResolvedValue([repo, null]);
    apiMocks.loadDiffEntries.mockResolvedValue(response);
    apiMocks.clearComments.mockResolvedValue({
      ...response.session,
      comments: [],
    });

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo(repo.rootPath);
    expect(ws.session.value?.comments).toHaveLength(2);
    expect(ws.draftComments.value).toHaveLength(1);

    await ws.clearComments();

    expect(apiMocks.clearComments).toHaveBeenCalledTimes(1);
    expect(apiMocks.clearComments).toHaveBeenCalledWith(repo.rootPath, {
      kind: "uncommitted",
    });
    expect(ws.session.value?.comments).toEqual([]);
    expect(ws.draftComments.value).toEqual([]);
    expect(ws.session.value?.reviewedFiles).toEqual(response.session.reviewedFiles);
    expect(ws.activeAiGrouping.value).toEqual(grouping);
    expect(ws.statusMessage.value).toBe("Комментарии сброшены");

    // Second call with no comments is a no-op
    await ws.clearComments();
    expect(apiMocks.clearComments).toHaveBeenCalledTimes(1);

    ws.dispose();
  });

  it("ignores stale clearComments response after switching compare source", async () => {
    const repo = makeRepoContext("/repos/demo");
    const uncommitted = makeDiffResponse("r1", "uncommitted", [makeEntry("src/a.ts")]);
    uncommitted.session.comments = [
      {
        id: "c1",
        filePath: "src/a.ts",
        startLine: 1,
        endLine: 1,
        side: "after",
        codeSnippet: null,
        body: "Old target comment",
        status: "draft",
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const commitResponse = makeDiffResponse("r1", "commit:abc", [makeEntry("src/b.ts")]);
    commitResponse.session.comments = [
      {
        id: "c2",
        filePath: "src/b.ts",
        startLine: 2,
        endLine: 2,
        side: "after",
        codeSnippet: null,
        body: "New target comment",
        status: "draft",
        createdAt: 2,
        updatedAt: 2,
      },
    ];

    let resolveClear!: (value: typeof uncommitted.session) => void;
    apiMocks.openRepo.mockResolvedValue([repo, null]);
    apiMocks.loadDiffEntries
      .mockResolvedValueOnce(uncommitted)
      .mockResolvedValueOnce(commitResponse);
    apiMocks.clearComments.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveClear = resolve;
        }),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo(repo.rootPath);

    const clearPromise = ws.clearComments();
    await ws.setCompareSource({ kind: "commit", sha: "abc" });
    resolveClear({ ...uncommitted.session, comments: [] });
    await clearPromise;

    expect(ws.session.value?.targetKey).toBe("commit:abc");
    expect(ws.session.value?.comments.map((c) => c.id)).toEqual(["c2"]);

    ws.dispose();
  });
});

describe("useReviewWorkspace preview preference by file type", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("persists markdown and svg preview choices across source switches and reloads", async () => {
    const repo = makeRepoContext("/repos/docs");
    const svgEntry = { ...makeEntry("assets/logo.svg"), isImage: true };
    const otherSvgEntry = { ...makeEntry("assets/icon.svg"), isImage: true };
    const mdEntry = makeEntry("README.md");
    const otherMdEntry = makeEntry("docs/guide.markdown");

    apiMocks.openRepo.mockResolvedValue([repo, null]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("r1", "uncommitted", [
        mdEntry,
        otherMdEntry,
        svgEntry,
        otherSvgEntry,
      ]),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo(repo.rootPath);

    // Defaults: markdown -> code, svg -> preview
    expect(ws.isFileInPreview("README.md")).toBe(false);
    expect(ws.isFileInPreview("docs/guide.markdown")).toBe(false);
    expect(ws.isFileInPreview("assets/logo.svg")).toBe(true);
    expect(ws.isFileInPreview("assets/icon.svg")).toBe(true);

    // Enabling markdown preview persists preference and applies to other markdown files
    ws.toggleFilePreview("README.md");
    expect(ws.isFileInPreview("README.md")).toBe(true);
    expect(ws.isFileInPreview("docs/guide.markdown")).toBe(true);
    expect(ws.settings.value.previewByFileType).toEqual({ markdown: true });
    expect(apiMocks.saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({
        previewByFileType: { markdown: true },
      }),
    );

    // Switching SVG to code view persists preference and reloads cached/visible SVGs as code diffs
    ws.ensureFileLoaded("assets/icon.svg", { priority: "high" });
    await vi.waitFor(() => {
      expect(ws.imageDiffsByPath.value["assets/icon.svg"]).toBeDefined();
    });
    ws.toggleFilePreview("assets/logo.svg");
    expect(ws.isFileInPreview("assets/logo.svg")).toBe(false);
    expect(ws.isFileInPreview("assets/icon.svg")).toBe(false);
    expect(ws.settings.value.previewByFileType).toEqual({
      markdown: true,
      svg: false,
    });
    await vi.waitFor(() => {
      expect(apiMocks.loadFileDiff).toHaveBeenCalledWith(
        expect.objectContaining({ path: "assets/logo.svg" }),
      );
      expect(apiMocks.loadFileDiff).toHaveBeenCalledWith(
        expect.objectContaining({ path: "assets/icon.svg" }),
      );
    });

    // Saving settings reloads SVG code diff even though imageDiffsByPath still holds an entry
    apiMocks.loadFileDiff.mockClear();
    await ws.updateSettings({ ...ws.settings.value, tabSize: 2 });
    await vi.waitFor(() => {
      expect(apiMocks.loadFileDiff).toHaveBeenCalledWith(
        expect.objectContaining({ path: "assets/icon.svg" }),
      );
    });

    // Temporary code view does not overwrite persisted preference; restoring skips redundant save
    apiMocks.saveSettings.mockClear();
    ws.showFileCodeTemporarily("README.md");
    expect(ws.isFileInPreview("README.md")).toBe(false);
    expect(ws.isFileInPreview("docs/guide.markdown")).toBe(true);
    expect(ws.settings.value.previewByFileType.markdown).toBe(true);
    ws.toggleFilePreview("README.md");
    expect(ws.isFileInPreview("README.md")).toBe(true);
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();

    // Switching compare source clears temporary override while preserving saved preferences
    ws.showFileCodeTemporarily("README.md");
    await ws.setCompareSource({ kind: "commit", sha: "abc1234" });
    expect(ws.isFileInPreview("README.md")).toBe(true);
    expect(ws.isFileInPreview("assets/logo.svg")).toBe(false);

    // Fresh workspace instance loads saved preferences from settings
    const savedSettings = ws.settings.value;
    ws.dispose();
    apiMocks.getSettings.mockResolvedValueOnce(savedSettings);
    const ws2 = useReviewWorkspace();
    await ws2.init();
    expect(ws2.isFileInPreview("CHANGELOG.md")).toBe(true);
    expect(ws2.isFileInPreview("diagram.svg")).toBe(false);
    ws2.dispose();
  });
});
