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
  loadRepoContext: vi.fn(),
  switchBranch: vi.fn(),
  loadCommits: vi.fn(),
  loadRefs: vi.fn(),
  loadDiffEntries: vi.fn(),
  loadFileDiff: vi.fn(),
  loadImageDiff: vi.fn(),
  setFilesReviewed: vi.fn(),
  clearComments: vi.fn(),
  runAiExplain: vi.fn(),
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
    loadRepoContext: apiMocks.loadRepoContext,
    switchBranch: apiMocks.switchBranch,
    loadCommits: apiMocks.loadCommits,
    loadRefs: apiMocks.loadRefs,
    loadDiffEntries: apiMocks.loadDiffEntries,
    loadFileDiff: apiMocks.loadFileDiff,
    loadImageDiff: apiMocks.loadImageDiff,
    setFilesReviewed: apiMocks.setFilesReviewed,
    clearComments: apiMocks.clearComments,
    runAiExplain: apiMocks.runAiExplain,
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
  vi.resetAllMocks();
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
  apiMocks.getSettings.mockResolvedValue({ ...DEFAULT_SETTINGS, language: "en" });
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
  apiMocks.loadRepoContext.mockImplementation(async (rootPath: string) =>
    makeRepoContext(rootPath),
  );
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
      language: "en",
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

    expect(ws.settings.value.rightPanelOpen).toBe(true);
    expect(ws.rightPanelTab.value).toBe("ai");
    expect(apiMocks.runAiGrouping).toHaveBeenCalledTimes(1);
    expect(apiMocks.runAiGrouping).toHaveBeenCalledWith(
      "/repo",
      { kind: "uncommitted" },
      [expect.objectContaining({ path: "new.ts" })],
      true,
      "en",
    );

    // Switching to a commit that already has valid cached stages opens panel without calling AI again
    ws.toggleRightPanel();
    expect(ws.settings.value.rightPanelOpen).toBe(false);
    await ws.setCompareSource({ kind: "commit", sha: "cached1" });
    expect(ws.settings.value.rightPanelOpen).toBe(true);
    expect(apiMocks.runAiGrouping).toHaveBeenCalledTimes(1);
    ws.dispose();
  });

  it("excludes reviewed, auto-accepted, and filter-hidden files when splitting into stages", async () => {
    const entries: DiffFileEntry[] = [
      { ...makeEntry("src/reviewed.ts"), reviewStatus: "reviewed" },
      {
        ...makeEntry("src/auto.test.ts"),
        reviewStatus: "reviewed",
        autoAccepted: true,
      },
      { ...makeEntry("src/core.ts"), reviewStatus: "unreviewed" },
      { ...makeEntry("src/updated.ts"), reviewStatus: "updated" },
    ];
    apiMocks.openRepo.mockResolvedValue([makeRepoContext("/repo"), null]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("hash-r", "uncommitted", entries),
    );
    apiMocks.runAiGrouping.mockResolvedValue({
      generatedAt: 100,
      presetName: "Claude",
      scopeKey: "uncommitted:head123",
      stages: [
        {
          id: "stage-1",
          title: "Core",
          description: "",
          order: 1,
          files: [{ path: "src/core.ts", note: null, symbol: null }],
        },
      ],
    });

    const ws = useReviewWorkspace();
    await ws.openRepo("/repo");

    // Default filter ("all"): skips both manually reviewed and auto-accepted files
    await ws.triggerAiGrouping();
    expect(apiMocks.runAiGrouping).toHaveBeenLastCalledWith(
      "/repo",
      { kind: "uncommitted" },
      [
        expect.objectContaining({ path: "src/core.ts" }),
        expect.objectContaining({ path: "src/updated.ts" }),
      ],
      false,
      "en",
    );

    // Sidebar filter ("updated"): keeps only visible updated files
    ws.fileFilter.value = "updated";
    await ws.triggerAiGrouping();
    expect(apiMocks.runAiGrouping).toHaveBeenLastCalledWith(
      "/repo",
      { kind: "uncommitted" },
      [expect.objectContaining({ path: "src/updated.ts" })],
      false,
      "en",
    );

    // Search query hides non-matching files
    ws.fileFilter.value = "all";
    ws.searchQuery.value = "core";
    await ws.triggerAiGrouping();
    expect(apiMocks.runAiGrouping).toHaveBeenLastCalledWith(
      "/repo",
      { kind: "uncommitted" },
      [expect.objectContaining({ path: "src/core.ts" })],
      false,
      "en",
    );

    // When filter hides every unreviewed file, grouping does not invoke AI
    ws.searchQuery.value = "reviewed";
    expect(ws.groupingCandidateEntries.value).toEqual([]);
    const skipped = await ws.triggerAiGrouping();
    expect(skipped).toBeNull();
    expect(apiMocks.runAiGrouping).toHaveBeenCalledTimes(3);
    ws.dispose();
  });

  it("resets stale searchQuery and non-unreviewed filters on source switch before autoRunOnLoad", async () => {
    apiMocks.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      language: "en",
      aiCli: {
        ...DEFAULT_SETTINGS.aiCli,
        autoRunOnLoad: true,
      },
    });
    apiMocks.openRepo.mockResolvedValue([makeRepoContext("/repo"), null]);
    apiMocks.loadDiffEntries.mockImplementation(
      async (_repoPath: string, source: CompareSource) => {
        if (source.kind === "commit") {
          return makeDiffResponse("hash-r", `commit:${source.sha}`, [
            makeEntry("src/next.ts"),
          ]);
        }
        return makeDiffResponse("hash-r", "uncommitted", [
          makeEntry("src/first.ts"),
        ]);
      },
    );
    apiMocks.runAiGrouping.mockResolvedValue({
      generatedAt: 1,
      presetName: "Claude",
      scopeKey: "scope",
      stages: [
        {
          id: "stage-1",
          title: "Stage",
          description: "",
          order: 1,
          files: [{ path: "src/next.ts", note: null, symbol: null }],
        },
      ],
    });

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repo");

    ws.searchQuery.value = "nonexistent";
    ws.fileFilter.value = "updated";

    await ws.setCompareSource({ kind: "commit", sha: "abc1234" });
    expect(ws.searchQuery.value).toBe("");
    expect(ws.fileFilter.value).toBe("all");
    expect(apiMocks.runAiGrouping).toHaveBeenLastCalledWith(
      "/repo",
      { kind: "commit", sha: "abc1234" },
      [expect.objectContaining({ path: "src/next.ts" })],
      false,
      "en",
    );
    ws.dispose();
  });

  it("strips auto-accepted files from cached stages while preserving manually reviewed stages", async () => {
    const cachedGrouping: AiGroupingResult = {
      generatedAt: 10,
      presetName: "Claude",
      scopeKey: "uncommitted:head123",
      stages: [
        {
          id: "stage-auto",
          title: "Auto-accepted only",
          description: "",
          order: 1,
          files: [{ path: "pnpm-lock.yaml", note: null, symbol: null }],
        },
        {
          id: "stage-manual",
          title: "Manually reviewed",
          description: "",
          order: 2,
          files: [{ path: "src/manual.ts", note: null, symbol: null }],
        },
      ],
    };
    apiMocks.openRepo.mockResolvedValue([makeRepoContext("/repo"), null]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse(
        "hash-r",
        "uncommitted",
        [
          {
            ...makeEntry("pnpm-lock.yaml"),
            reviewStatus: "reviewed",
            autoAccepted: true,
          },
          {
            ...makeEntry("src/manual.ts"),
            reviewStatus: "reviewed",
            autoAccepted: false,
          },
        ],
        cachedGrouping,
      ),
    );

    const ws = useReviewWorkspace();
    await ws.openRepo("/repo");
    expect(ws.activeAiGrouping.value?.stages.map((s) => s.id)).toEqual([
      "stage-manual",
    ]);
    ws.dispose();
  });

  it("skips autoRunOnLoad when all files are already reviewed or auto-accepted", async () => {
    apiMocks.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      language: "en",
      aiCli: {
        ...DEFAULT_SETTINGS.aiCli,
        autoRunOnLoad: true,
      },
    });
    apiMocks.openRepo.mockResolvedValue([makeRepoContext("/repo"), null]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("hash-r", "uncommitted", [
        {
          ...makeEntry("pnpm-lock.yaml"),
          reviewStatus: "reviewed",
          autoAccepted: true,
        },
        { ...makeEntry("src/done.ts"), reviewStatus: "reviewed" },
      ]),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repo");

    expect(apiMocks.runAiGrouping).not.toHaveBeenCalled();
    expect(ws.settings.value.rightPanelOpen).toBe(false);
    ws.dispose();
  });

  it("finds the next unreviewed stage skipping completed stages and wrapping around", async () => {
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
          files: [{ path: "a.ts", note: null, symbol: null }],
        },
        {
          id: "stage-2",
          title: "Stage 2",
          description: "",
          order: 2,
          files: [{ path: "b.ts", note: null, symbol: null }],
        },
        {
          id: "stage-3",
          title: "Stage 3",
          description: "",
          order: 3,
          files: [{ path: "c.ts", note: null, symbol: null }],
        },
      ],
    };

    apiMocks.openRepo.mockResolvedValue([makeRepoContext("/repo"), null]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse(
        "hash-r",
        "uncommitted",
        [
          { ...makeEntry("a.ts"), reviewStatus: "unreviewed" },
          { ...makeEntry("b.ts"), reviewStatus: "reviewed" },
          { ...makeEntry("c.ts"), reviewStatus: "unreviewed" },
        ],
        grouping,
      ),
    );

    const ws = useReviewWorkspace();
    await ws.openRepo("/repo");

    // Skips already-reviewed stage 2
    expect(ws.findNextUnreviewedStage("stage-1")?.id).toBe("stage-3");
    // Wraps around from stage 3 to stage 1
    expect(ws.findNextUnreviewedStage("stage-3")?.id).toBe("stage-1");

    // Returns null once all stages are reviewed
    ws.entries.value = ws.entries.value.map((e) => ({
      ...e,
      reviewStatus: "reviewed",
    }));
    expect(ws.findNextUnreviewedStage("stage-1")).toBeNull();
    ws.dispose();
  });
});

describe("useReviewWorkspace repo context and settings", () => {
  beforeEach(() => {
    setupWorkspaceTestEnv();
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("hash-k", "uncommitted", []),
    );
  });

  it("refreshes worktrees, branch and recent repos on window focus and prunes on failed openRepo", async () => {
    const initialRecent = [
      { path: "/repos/keep", name: "keep", lastOpenedAt: 3 },
      { path: "/repos/gone-focus", name: "gone-focus", lastOpenedAt: 2 },
      { path: "/repos/gone-open", name: "gone-open", lastOpenedAt: 1 },
    ];
    const prunedAfterFocus = [
      { path: "/repos/keep", name: "keep", lastOpenedAt: 3 },
      { path: "/repos/gone-open", name: "gone-open", lastOpenedAt: 1 },
    ];
    const addedWorktree = {
      path: "/repos/keep-feature",
      branch: "feat/new",
      headSha: "head456",
      isCurrent: false,
      isBare: false,
    };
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
    apiMocks.loadRepoContext.mockResolvedValueOnce({
      ...makeRepoContext("/repos/keep"),
      currentBranch: "stage",
      worktrees: [
        {
          path: "/repos/keep",
          branch: "stage",
          headSha: "head123",
          isCurrent: true,
          isBare: false,
        },
        addedWorktree,
      ],
      recentRepos: prunedAfterFocus,
    });
    apiMocks.pruneRecentRepos.mockResolvedValueOnce([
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
    expect(apiMocks.loadRepoContext).toHaveBeenCalledWith("/repos/keep");
    expect(ws.repoContext.value?.currentBranch).toBe("stage");
    expect(ws.repoContext.value?.worktrees).toContainEqual(addedWorktree);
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
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    expect(apiMocks.loadRepoContext).toHaveBeenCalledTimes(1);
    expect(apiMocks.pruneRecentRepos).toHaveBeenCalledTimes(1);
    expect(ws.settings.value.recentRepos.map((r) => r.path)).toEqual([
      "/repos/keep",
    ]);
  });

  it("prunes recent repos via pruneRecentRepos on window focus when no repo is open", async () => {
    apiMocks.getSettings.mockResolvedValueOnce({
      ...DEFAULT_SETTINGS,
      recentRepos: [
        { path: "/repos/keep", name: "keep", lastOpenedAt: 2 },
        { path: "/repos/gone", name: "gone", lastOpenedAt: 1 },
      ],
    });
    apiMocks.pruneRecentRepos.mockResolvedValueOnce([
      { path: "/repos/keep", name: "keep", lastOpenedAt: 2 },
    ]);

    const ws = useReviewWorkspace();
    await ws.init();
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    await Promise.resolve();

    expect(apiMocks.loadRepoContext).not.toHaveBeenCalled();
    expect(apiMocks.pruneRecentRepos).toHaveBeenCalledTimes(1);
    expect(ws.settings.value.recentRepos.map((r) => r.path)).toEqual([
      "/repos/keep",
    ]);
    ws.dispose();
  });

  it("refreshes worktrees on gitChanged live event and manual refreshRepo, ignoring stale repo responses", async () => {
    vi.useFakeTimers();
    try {
      let repoChangedHandler!: (payload: {
        repoPath: string;
        gitChanged: boolean;
      }) => void;
      apiMocks.listenRepoChanged.mockImplementationOnce(async (handler) => {
        repoChangedHandler = handler;
        return () => {};
      });
      apiMocks.openRepo.mockImplementation(async (path: string) => [
        makeRepoContext(path),
        null,
      ]);

      const ws = useReviewWorkspace();
      await ws.init();
      await ws.openRepo("/repos/main");

      // Working-tree-only change does not reload repo context
      repoChangedHandler({ repoPath: "/repos/main", gitChanged: false });
      await vi.advanceTimersByTimeAsync(250);
      expect(apiMocks.loadRepoContext).not.toHaveBeenCalled();

      // Git metadata change (e.g., new worktree or branch switch) reloads repo context
      apiMocks.loadRepoContext.mockResolvedValueOnce({
        ...makeRepoContext("/repos/main"),
        currentBranch: "stage",
        worktrees: [
          {
            path: "/repos/main-wt",
            branch: "fix/a",
            headSha: "sha1",
            isCurrent: false,
            isBare: false,
          },
        ],
      });
      repoChangedHandler({ repoPath: "/repos/main", gitChanged: true });
      await vi.advanceTimersByTimeAsync(250);
      expect(apiMocks.loadRepoContext).toHaveBeenCalledTimes(1);
      expect(ws.repoContext.value?.worktrees.map((w) => w.path)).toEqual([
        "/repos/main-wt",
      ]);

      // Manual refreshRepo reloads repo context, commits, refs and entries
      apiMocks.loadRepoContext.mockResolvedValueOnce({
        ...makeRepoContext("/repos/main"),
        worktrees: [
          {
            path: "/repos/main-wt",
            branch: "fix/a",
            headSha: "sha1",
            isCurrent: false,
            isBare: false,
          },
          {
            path: "/repos/main-wt-2",
            branch: "fix/b",
            headSha: "sha2",
            isCurrent: false,
            isBare: false,
          },
        ],
      });
      apiMocks.loadCommits.mockResolvedValueOnce([
        {
          sha: "refreshed1",
          shortSha: "refresh",
          summary: "after refresh",
          author: "Dev",
          relativeDate: "now",
          timestamp: 2,
          parents: [],
        },
      ]);
      apiMocks.loadRefs.mockResolvedValueOnce([
        { name: "main", kind: "branch", sha: "refreshed1" },
        { name: "fix/b", kind: "branch", sha: "sha2" },
      ]);
      apiMocks.loadDiffEntries.mockResolvedValueOnce(
        makeDiffResponse("h", "uncommitted", [makeEntry("refreshed.ts")]),
      );
      await ws.refreshRepo();
      expect(ws.repoContext.value?.worktrees.map((w) => w.path)).toEqual([
        "/repos/main-wt",
        "/repos/main-wt-2",
      ]);
      expect(ws.commits.value.map((c) => c.sha)).toEqual(["refreshed1"]);
      expect(ws.refs.value.map((r) => r.name)).toEqual(["main", "fix/b"]);
      expect(ws.entries.value.map((e) => e.path)).toEqual(["refreshed.ts"]);

      // In-flight focus context refresh for repo A does not overwrite repo B
      let resolveStale!: (ctx: RepoContext) => void;
      apiMocks.loadRepoContext.mockImplementationOnce(
        () =>
          new Promise<RepoContext>((resolve) => {
            resolveStale = resolve;
          }),
      );
      window.dispatchEvent(new Event("focus"));
      await ws.openRepo("/repos/other");
      resolveStale({
        ...makeRepoContext("/repos/main"),
        currentBranch: "stale-branch",
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(ws.repoContext.value?.rootPath).toBe("/repos/other");
      expect(ws.repoContext.value?.currentBranch).toBe("main");

      // Does not replace rootPath if git resolves to a different parent repo
      apiMocks.loadRepoContext.mockResolvedValueOnce({
        ...makeRepoContext("/repos"),
        currentBranch: "parent-branch",
      });
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
      expect(ws.repoContext.value?.rootPath).toBe("/repos/other");
      expect(ws.repoContext.value?.currentBranch).toBe("main");

      ws.dispose();
    } finally {
      vi.useRealTimers();
    }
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

  it("switches branches via IPC, reloads metadata/diff, blocks concurrent switches, and keeps state intact on error", async () => {
    let repoChangedHandler!: (payload: {
      repoPath: string;
      gitChanged: boolean;
    }) => void;
    apiMocks.listenRepoChanged.mockImplementationOnce(async (handler) => {
      repoChangedHandler = handler;
      return () => {};
    });

    const initialCtx = makeRepoContext("/repos/demo");
    const switchedCtx: RepoContext = {
      ...initialCtx,
      currentBranch: "feat/new",
      headSha: "sha-new",
    };
    const trackedCtx: RepoContext = {
      ...initialCtx,
      currentBranch: "remote-only",
      headSha: "sha-remote",
    };

    apiMocks.openRepo.mockResolvedValueOnce([initialCtx, null]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("h", "uncommitted", [makeEntry("a.ts")]),
    );
    apiMocks.loadCommits.mockResolvedValue([
      {
        sha: "c111111",
        shortSha: "c111111",
        summary: "init",
        author: "Dev",
        relativeDate: "1m ago",
        timestamp: 1,
        parents: [],
      },
    ]);
    apiMocks.loadRefs.mockResolvedValue([
      { name: "main", kind: "branch", sha: "head123" },
      { name: "feat/new", kind: "branch", sha: "sha-new" },
      { name: "origin/remote-only", kind: "remote", sha: "sha-remote" },
    ]);

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repos/demo");

    // Selecting current local branch is a no-op
    await ws.switchBranch("main", false);
    expect(apiMocks.switchBranch).not.toHaveBeenCalled();

    // Failed switch keeps repoContext and entries intact and notifies user
    apiMocks.switchBranch.mockRejectedValueOnce(
      "error: Your local changes to the following files would be overwritten",
    );
    await ws.switchBranch("feat/new", false);
    expect(apiMocks.switchBranch).toHaveBeenCalledWith(
      "/repos/demo",
      "feat/new",
      false,
    );
    expect(ws.repoContext.value?.currentBranch).toBe("main");
    expect(ws.entries.value.map((e) => e.path)).toEqual(["a.ts"]);
    expect(ws.statusMessage.value).toContain("Failed to switch branch");
    expect(ws.loadingContextLabel.value).toBeNull();
    expect(ws.isLoadingEntries.value).toBe(false);

    // Switching from a commit compare source resets to uncommitted, reloads entries/commits/refs,
    // ignores concurrent switchBranch calls and watcher events, and ignores stale focus refs
    await ws.setCompareSource({ kind: "commit", sha: "c111111" });
    let resolveSwitch!: (ctx: RepoContext) => void;
    apiMocks.switchBranch.mockImplementationOnce(
      () =>
        new Promise<RepoContext>((resolve) => {
          resolveSwitch = resolve;
        }),
    );
    let resolveStaleFocusRefs!: (
      refs: { name: string; kind: "branch"; sha: string }[],
    ) => void;
    apiMocks.loadRefs
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStaleFocusRefs = resolve;
          }),
      )
      .mockResolvedValueOnce([
        { name: "main", kind: "branch", sha: "head123" },
        { name: "feat/new", kind: "branch", sha: "sha-new" },
      ]);
    apiMocks.loadCommits.mockResolvedValueOnce([
      {
        sha: "c222222",
        shortSha: "c222222",
        summary: "feat commit",
        author: "Dev",
        relativeDate: "now",
        timestamp: 2,
        parents: ["c111111"],
      },
    ]);
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("h", "uncommitted", [makeEntry("feat.ts")]),
    );

    const pendingSwitch = ws.switchBranch("feat/new", false);
    // Concurrent switch and watcher event during active switch are ignored
    await ws.switchBranch("other", false);
    expect(apiMocks.switchBranch).toHaveBeenCalledTimes(2);
    repoChangedHandler({ repoPath: "/repos/demo", gitChanged: true });
    window.dispatchEvent(new Event("focus"));

    resolveSwitch(switchedCtx);
    await pendingSwitch;

    // Stale focus loadRefs resolving late does not overwrite new refs
    resolveStaleFocusRefs([{ name: "stale-only", kind: "branch", sha: "old" }]);
    await Promise.resolve();
    await Promise.resolve();

    expect(ws.repoContext.value?.currentBranch).toBe("feat/new");
    expect(ws.compareSource.value).toEqual({ kind: "uncommitted" });
    expect(ws.entries.value.map((e) => e.path)).toEqual(["feat.ts"]);
    expect(ws.commits.value.map((c) => c.sha)).toEqual(["c222222"]);
    expect(ws.refs.value.map((r) => r.name)).toEqual(["main", "feat/new"]);

    // Switching while in range mode preserves range compare source and supports remote branches
    await ws.setCompareSource({ kind: "range", base: "main", head: "HEAD" });
    apiMocks.switchBranch.mockResolvedValueOnce(trackedCtx);
    apiMocks.loadRefs.mockResolvedValueOnce([
      { name: "main", kind: "branch", sha: "head123" },
      { name: "remote-only", kind: "branch", sha: "sha-remote" },
    ]);
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("h", "range:main..HEAD", [makeEntry("remote.ts")]),
    );
    await ws.switchBranch("origin/remote-only", true);
    expect(apiMocks.switchBranch).toHaveBeenLastCalledWith(
      "/repos/demo",
      "origin/remote-only",
      true,
    );
    expect(ws.repoContext.value?.currentBranch).toBe("remote-only");
    expect(ws.compareSource.value).toEqual({
      kind: "range",
      base: "main",
      head: "HEAD",
    });
    expect(ws.entries.value.map((e) => e.path)).toEqual(["remote.ts"]);
    expect(ws.refs.value.map((r) => r.name)).toEqual(["main", "remote-only"]);

    ws.dispose();
  });

  it("refreshes refs on window focus for the currently open repo", async () => {
    const repoCtx = makeRepoContext("/repos/demo");
    apiMocks.openRepo.mockResolvedValueOnce([repoCtx, null]);
    apiMocks.loadRepoContext.mockResolvedValueOnce(repoCtx);
    apiMocks.loadRefs
      .mockResolvedValueOnce([{ name: "main", kind: "branch", sha: "head123" }])
      .mockResolvedValueOnce([
        { name: "main", kind: "branch", sha: "head123" },
        { name: "created-in-cli", kind: "branch", sha: "sha-cli" },
      ]);

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repos/demo");
    expect(ws.refs.value.map((r) => r.name)).toEqual(["main"]);

    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
    await Promise.resolve();
    expect(ws.refs.value.map((r) => r.name)).toEqual(["main", "created-in-cli"]);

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
    expect(ws.statusMessage.value).toBe("Comments cleared");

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

describe("useReviewWorkspace diff engine setting", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("reloads visible file diffs with the updated diffEngine when saved in settings", async () => {
    const repo = makeRepoContext("/repos/demo");
    const entry = makeEntry("src/main.ts");
    apiMocks.openRepo.mockResolvedValue([repo, null]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("r1", "uncommitted", [entry]),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo(repo.rootPath);
    ws.setPathVisible("src/main.ts", true);
    ws.ensureFileLoaded("src/main.ts", { priority: "high" });
    await vi.waitFor(() => {
      expect(apiMocks.loadFileDiff).toHaveBeenCalledWith(
        expect.objectContaining({ path: "src/main.ts", engine: "structural" }),
      );
    });

    apiMocks.loadFileDiff.mockClear();
    await ws.updateSettings({ ...ws.settings.value, diffEngine: "line" });
    await vi.waitFor(() => {
      expect(apiMocks.loadFileDiff).toHaveBeenCalledWith(
        expect.objectContaining({ path: "src/main.ts", engine: "line" }),
      );
    });

    apiMocks.loadFileDiff.mockClear();
    await ws.updateSettings({ ...ws.settings.value, diffEngine: "structural" });
    await vi.waitFor(() => {
      expect(apiMocks.loadFileDiff).toHaveBeenCalledWith(
        expect.objectContaining({ path: "src/main.ts", engine: "structural" }),
      );
    });
    ws.dispose();
  });
});

describe("useReviewWorkspace batch review", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("skips auto-accepted files on batch mark-reviewed and includes them on unreview", async () => {
    const repo = makeRepoContext("/repos/demo");
    const appEntry = makeEntry("src/App.vue");
    const utilEntry = makeEntry("src/util.ts");
    const autoTest: DiffFileEntry = {
      ...makeEntry("src/App.spec.ts"),
      reviewStatus: "reviewed",
      autoAccepted: true,
      autoAcceptRuleName: "Тесты",
    };
    const response = makeDiffResponse("r1", "uncommitted", [
      appEntry,
      utilEntry,
      autoTest,
    ]);

    apiMocks.openRepo.mockResolvedValue([repo, null]);
    apiMocks.loadDiffEntries.mockResolvedValue(response);
    apiMocks.setFilesReviewed.mockResolvedValueOnce({
      ...response.session,
      reviewedFiles: {
        "src/App.vue": { contentHash: "hash-src/App.vue", reviewedAt: 10, autoAccepted: false },
        "src/util.ts": { contentHash: "hash-src/util.ts", reviewedAt: 10, autoAccepted: false },
      },
    });

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo(repo.rootPath);

    await ws.setPathsReviewed(
      ["src/App.vue", "src/util.ts", "src/App.spec.ts"],
      true,
    );

    expect(apiMocks.setFilesReviewed).toHaveBeenLastCalledWith(
      repo.rootPath,
      { kind: "uncommitted" },
      ["src/App.vue", "src/util.ts"],
      true,
    );

    const updatedApp = ws.entries.value.find((e) => e.path === "src/App.vue");
    const updatedTest = ws.entries.value.find((e) => e.path === "src/App.spec.ts");
    expect(updatedApp?.reviewStatus).toBe("reviewed");
    expect(updatedApp?.autoAccepted).toBe(false);
    expect(updatedApp?.autoAcceptRuleName).toBeNull();
    expect(updatedTest?.reviewStatus).toBe("reviewed");
    expect(updatedTest?.autoAccepted).toBe(true);
    expect(updatedTest?.autoAcceptRuleName).toBe("Тесты");

    apiMocks.setFilesReviewed.mockResolvedValueOnce({
      ...response.session,
      reviewedFiles: {},
    });
    await ws.setPathsReviewed(["src/App.vue", "src/App.spec.ts"], false);

    expect(apiMocks.setFilesReviewed).toHaveBeenLastCalledWith(
      repo.rootPath,
      { kind: "uncommitted" },
      ["src/App.vue", "src/App.spec.ts"],
      false,
    );
    const unreviewedTest = ws.entries.value.find((e) => e.path === "src/App.spec.ts");
    expect(unreviewedTest?.reviewStatus).toBe("unreviewed");
    expect(unreviewedTest?.autoAccepted).toBe(false);
    expect(unreviewedTest?.autoAcceptRuleName).toBeNull();
    ws.dispose();
  });
});

describe("useReviewWorkspace sidebar layout persistence", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("persists sidebar widths and visibility across repo switches and restarts", async () => {
    apiMocks.getSettings.mockResolvedValueOnce({
      ...DEFAULT_SETTINGS,
      rightPanelOpen: true,
    });
    let lastSaved: AppSettings | null = null;
    apiMocks.saveSettings.mockImplementation(async (next: AppSettings) => {
      lastSaved = { ...next };
      return next;
    });
    apiMocks.openRepo.mockImplementation(async (path: string) => [
      makeRepoContext(path),
      null,
    ]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("r1", "uncommitted", [makeEntry("a.ts")]),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repos/project-a");

    ws.setPanelWidth("left", 374.6);
    ws.setPanelWidth("right", 999);
    ws.toggleLeftPanel();
    ws.toggleRightPanel();

    const expectedHidden = {
      leftPanelWidthPx: 375,
      rightPanelWidthPx: 540,
      leftPanelOpen: false,
      rightPanelOpen: false,
    };
    expect(ws.settings.value).toMatchObject(expectedHidden);
    expect(lastSaved).toMatchObject(expectedHidden);

    // Switching to another repository keeps sidebar state intact
    await ws.openRepo("/repos/project-b");
    expect(ws.settings.value).toMatchObject(expectedHidden);

    // Opening right panel persists rightPanelOpen: true; switching tabs when already open does not re-save
    ws.openRightPanel("comments");
    expect(ws.settings.value.rightPanelOpen).toBe(true);
    expect(ws.rightPanelTab.value).toBe("comments");
    expect(apiMocks.saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ rightPanelOpen: true }),
    );
    apiMocks.saveSettings.mockClear();
    ws.openRightPanel("ai");
    expect(ws.rightPanelTab.value).toBe("ai");
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();

    // Setting the same width again is a no-op
    ws.setPanelWidth("left", 375);
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();

    // Fresh workspace instance (app restart / new window) restores the last saved payload
    ws.dispose();
    expect(lastSaved).not.toBeNull();
    apiMocks.getSettings.mockResolvedValueOnce(lastSaved!);

    const ws2 = useReviewWorkspace();
    await ws2.init();
    expect(ws2.settings.value).toMatchObject({
      leftPanelWidthPx: 375,
      rightPanelWidthPx: 540,
      leftPanelOpen: false,
      rightPanelOpen: true,
    });
    ws2.dispose();
  });

  it("does not revert sidebar toggle when an earlier setUiZoom save resolves afterwards", async () => {
    let resolveZoom!: (saved: AppSettings) => void;
    apiMocks.saveSettings.mockImplementationOnce(
      () =>
        new Promise<AppSettings>((resolve) => {
          resolveZoom = resolve;
        }),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    const zoomPromise = ws.setUiZoom(125);
    ws.toggleLeftPanel();
    expect(ws.settings.value.leftPanelOpen).toBe(false);

    resolveZoom({ ...DEFAULT_SETTINGS, uiZoomPercent: 125, leftPanelOpen: true });
    await zoomPromise;

    expect(ws.settings.value.leftPanelOpen).toBe(false);
    ws.dispose();
  });
});

describe("useReviewWorkspace resetSettings", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("resets all settings to defaults while preserving recentRepos", async () => {
    const recentRepos = [
      { path: "/repos/project-a", name: "project-a", lastOpenedAt: 1000 },
      { path: "/repos/project-b", name: "project-b", lastOpenedAt: 900 },
    ];
    const customized: AppSettings = {
      ...DEFAULT_SETTINGS,
      themeMode: "light",
      darkScheme: "nord",
      lightScheme: "github-light",
      uiZoomPercent: 150,
      fontFamily: "Menlo",
      fontSizePx: 18,
      lineHeight: 1.9,
      tabSize: 2,
      diffEngine: "line",
      viewMode: "split",
      ignoreWhitespace: true,
      collapseImports: true,
      wordWrap: false,
      leftPanelOpen: false,
      rightPanelOpen: false,
      leftPanelWidthPx: 420,
      rightPanelWidthPx: 460,
      previewByFileType: { markdown: true, svg: false },
      largeFileLineLimit: 12000,
      largeFileByteLimit: 2000000,
      autoAcceptRules: [],
      aiCli: {
        preset: "antigravity",
        customCommand: "my-cli",
        delivery: "arg",
        language: "ru",
        model: "gemini-helium",
        effort: "high",
        includeFullDiff: true,
        autoRunOnLoad: true,
      },
      editor: {
        preset: "custom",
        customCommand: 'zed "{path}:{line}"',
      },
      recentRepos,
    };

    apiMocks.getSettings.mockResolvedValueOnce(customized);
    apiMocks.openRepo.mockResolvedValueOnce([
      { ...makeRepoContext("/repos/project-a"), recentRepos },
      null,
    ]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("r1", "uncommitted", [makeEntry("README.md")]),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repos/project-a");
    ws.showFileCodeTemporarily("icon.svg");
    expect(ws.isFileInPreview("icon.svg")).toBe(false);
    expect(ws.isFileInPreview("README.md")).toBe(true);

    apiMocks.saveSettings.mockClear();
    apiMocks.loadDiffEntries.mockClear();

    await ws.resetSettings();

    expect(apiMocks.saveSettings).toHaveBeenCalledTimes(1);
    const savedArg = apiMocks.saveSettings.mock.calls[0][0] as AppSettings;
    expect(savedArg).toEqual({
      ...DEFAULT_SETTINGS,
      recentRepos,
    });
    expect(ws.settings.value).toEqual({
      ...DEFAULT_SETTINGS,
      recentRepos,
    });
    expect(ws.isFileInPreview("icon.svg")).toBe(true);
    expect(ws.isFileInPreview("README.md")).toBe(false);
    expect(apiMocks.loadDiffEntries).toHaveBeenCalledTimes(1);
    expect(ws.statusMessage.value).toBe("Settings reset");
    ws.dispose();
  });

  it("keeps current settings and reports error when reset save fails", async () => {
    const customized: AppSettings = {
      ...DEFAULT_SETTINGS,
      language: "en",
      fontSizePx: 18,
      leftPanelOpen: false,
    };
    apiMocks.getSettings.mockResolvedValueOnce(customized);

    const ws = useReviewWorkspace();
    await ws.init();
    ws.showFileCodeTemporarily("icon.svg");
    apiMocks.saveSettings.mockRejectedValueOnce(new Error("disk full"));

    await ws.resetSettings();

    expect(ws.settings.value.fontSizePx).toBe(18);
    expect(ws.settings.value.leftPanelOpen).toBe(false);
    expect(ws.isFileInPreview("icon.svg")).toBe(false);
    expect(ws.statusMessage.value).toBe("Failed to reset settings: disk full");
    ws.dispose();
  });

  it("sends selection question in explainFileChange and separates cache keys by question", async () => {
    apiMocks.openRepo.mockResolvedValueOnce([makeRepoContext("/repos/q"), null]);
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("h1", "uncommitted", [makeEntry("src/app.ts")]),
    );
    apiMocks.runAiExplain
      .mockResolvedValueOnce({ explanation: "Answer 1", presetName: "Mock" })
      .mockResolvedValueOnce({ explanation: "Answer 2", presetName: "Mock" })
      .mockResolvedValueOnce({ explanation: "Answer 3", presetName: "Mock" });

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repos/q");

    await ws.explainFileChange("src/app.ts", {
      startLine: 2,
      endLine: 2,
      snippet: "foo()",
      question: "Why foo?",
    });
    expect(apiMocks.runAiExplain).toHaveBeenCalledTimes(1);
    expect(apiMocks.runAiExplain).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: "src/app.ts",
        startLine: 2,
        endLine: 2,
        snippet: "foo()",
        question: "Why foo?",
      }),
    );
    expect(ws.explanationsByFile.value["src/app.ts"]?.question).toBe("Why foo?");
    expect(ws.explanationsByFile.value["src/app.ts"]?.result?.explanation).toBe("Answer 1");

    // Repeating the same question uses the cached state
    await ws.explainFileChange("src/app.ts", {
      startLine: 2,
      endLine: 2,
      snippet: "foo()",
      question: "Why foo?",
    });
    expect(apiMocks.runAiExplain).toHaveBeenCalledTimes(1);

    // Asking a different question on the same line triggers a new request
    await ws.explainFileChange("src/app.ts", {
      startLine: 2,
      endLine: 2,
      snippet: "foo()",
      question: "Is it safe?",
    });
    expect(apiMocks.runAiExplain).toHaveBeenCalledTimes(2);
    expect(ws.explanationsByFile.value["src/app.ts"]?.question).toBe("Is it safe?");
    expect(ws.explanationsByFile.value["src/app.ts"]?.result?.explanation).toBe("Answer 2");

    // Changing explain model in settings bypasses stale cache for the same question
    apiMocks.saveSettings.mockImplementationOnce(async (next: AppSettings) => next);
    await ws.updateSettings({
      ...ws.settings.value,
      aiCli: {
        ...ws.settings.value.aiCli,
        preset: "antigravity",
        explainModel: "gemini-helium",
        explainEffort: "low",
      },
    });
    await ws.explainFileChange("src/app.ts", {
      startLine: 2,
      endLine: 2,
      snippet: "foo()",
      question: "Is it safe?",
    });
    expect(apiMocks.runAiExplain).toHaveBeenCalledTimes(3);
    expect(ws.explanationsByFile.value["src/app.ts"]?.result?.explanation).toBe("Answer 3");

    ws.dispose();
  });

  it("uses separate AI language for stages and explain, defaulting to app language and invalidating explain cache", async () => {
    apiMocks.openRepo.mockResolvedValueOnce([makeRepoContext("/repos/lang"), null]);
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("h-lang", "uncommitted", [makeEntry("src/app.ts")]),
    );
    apiMocks.runAiGrouping.mockResolvedValue({
      generatedAt: 100,
      presetName: "Claude",
      scopeKey: "uncommitted:head123",
      stages: [
        {
          id: "stage-1",
          title: "Stage",
          description: "",
          order: 1,
          files: [{ path: "src/app.ts", note: null, symbol: null }],
        },
      ],
    });
    apiMocks.runAiExplain
      .mockResolvedValueOnce({ explanation: "EN answer", presetName: "Mock" })
      .mockResolvedValueOnce({ explanation: "RU answer", presetName: "Mock" });

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repos/lang");

    // Default aiCli.language is "app", so both AI calls inherit app locale ("en")
    await ws.triggerAiGrouping();
    expect(apiMocks.runAiGrouping).toHaveBeenLastCalledWith(
      "/repos/lang",
      { kind: "uncommitted" },
      [expect.objectContaining({ path: "src/app.ts" })],
      false,
      "en",
    );

    await ws.explainFileChange("src/app.ts");
    expect(apiMocks.runAiExplain).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: "src/app.ts", locale: "en" }),
    );

    // Override AI language to "ru" while keeping app language "en"
    apiMocks.saveSettings.mockImplementationOnce(async (next: AppSettings) => next);
    await ws.updateSettings({
      ...ws.settings.value,
      language: "en",
      aiCli: {
        ...ws.settings.value.aiCli,
        language: "ru",
      },
    });

    await ws.triggerAiGrouping();
    expect(apiMocks.runAiGrouping).toHaveBeenLastCalledWith(
      "/repos/lang",
      { kind: "uncommitted" },
      [expect.objectContaining({ path: "src/app.ts" })],
      false,
      "ru",
    );

    // Cache key includes AI locale, so same explain request re-runs in "ru"
    await ws.explainFileChange("src/app.ts");
    expect(apiMocks.runAiExplain).toHaveBeenCalledTimes(2);
    expect(apiMocks.runAiExplain).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: "src/app.ts", locale: "ru" }),
    );
    expect(ws.explanationsByFile.value["src/app.ts"]?.result?.explanation).toBe(
      "RU answer",
    );

    ws.dispose();
  });
});
