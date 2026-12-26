// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AppSettings,
  CompareSource,
  DiffEntriesResponse,
  DiffFileEntry,
  OpenRepoResponse,
  RepoContext,
  ReviewContext,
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
  copyTextToClipboard: vi.fn(),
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
    copyTextToClipboard: apiMocks.copyTextToClipboard,
    listenRepoChanged: apiMocks.listenRepoChanged,
    listenDiffSummariesEnriched: apiMocks.listenDiffSummariesEnriched,
  };
});

import {
  DEFAULT_SETTINGS,
  formatFileLocation,
  useReviewWorkspace,
} from "./useReviewWorkspace";

function makeOpenRepoResponse(
  repoContext: RepoContext,
  overrides: Partial<OpenRepoResponse> = {},
): OpenRepoResponse {
  return {
    repoContext,
    compareSource: null,
    contextApplied: false,
    contextError: null,
    ...overrides,
  };
}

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
  reviewContext: ReviewContext | null = null,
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
      reviewContext,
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
  apiMocks.getLaunchTarget.mockResolvedValue({
    repoPath: null,
    initialRefArg: null,
    contextPath: null,
  });
  apiMocks.copyTextToClipboard.mockResolvedValue(undefined);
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

describe("useReviewWorkspace review context and stages", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("opens the right panel on open only when context is applied and has displayable info", async () => {
    const context: ReviewContext = {
      generatedAt: 10,
      summary: "Refactored CLI",
      scopeKey: "uncommitted:head123",
      stages: [],
    };
    apiMocks.openRepo.mockResolvedValue(
      makeOpenRepoResponse(makeRepoContext("/repo"), { contextApplied: true }),
    );
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("hash-r", "uncommitted", [makeEntry("a.ts")], context),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    expect(ws.isRightPanelOpen.value).toBe(false);

    // Opened from AI with displayable context -> opens right panel without persisting to settings
    await ws.openRepo("/repo", null, "/tmp/ctx.json");
    expect(apiMocks.openRepo).toHaveBeenCalledWith("/repo", null, "/tmp/ctx.json");
    expect(ws.activeReviewContext.value?.summary).toBe("Refactored CLI");
    expect(ws.isRightPanelOpen.value).toBe(true);
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();

    // Opened without --context even when cached review context exists -> stays closed
    apiMocks.openRepo.mockResolvedValueOnce(
      makeOpenRepoResponse(makeRepoContext("/repo"), { contextApplied: false }),
    );
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("hash-r", "uncommitted", [makeEntry("a.ts")], context),
    );
    await ws.openRepo("/repo");
    expect(ws.activeReviewContext.value?.summary).toBe("Refactored CLI");
    expect(ws.isRightPanelOpen.value).toBe(false);

    // Opened from AI when context has no displayable info (e.g. only auto-accepted files and no summary) -> stays closed
    apiMocks.openRepo.mockResolvedValueOnce(
      makeOpenRepoResponse(makeRepoContext("/repo"), { contextApplied: true }),
    );
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse(
        "hash-r",
        "uncommitted",
        [{ ...makeEntry("pnpm-lock.yaml"), reviewStatus: "reviewed", autoAccepted: true }],
        {
          generatedAt: 11,
          summary: null,
          scopeKey: "uncommitted:head123",
          stages: [
            {
              id: "stage-1",
              title: "Lockfile",
              description: "",
              order: 1,
              files: [{ path: "pnpm-lock.yaml", note: null, symbol: null }],
            },
          ],
        },
      ),
    );
    await ws.openRepo("/repo", null, "/tmp/auto-only.json");
    expect(ws.activeReviewContext.value).toBeNull();
    expect(ws.isRightPanelOpen.value).toBe(false);

    // Switching to another repo without --context resets the panel open flag
    await ws.openRepo("/repo", null, "/tmp/ctx.json");
    expect(ws.isRightPanelOpen.value).toBe(true);
    apiMocks.openRepo.mockResolvedValueOnce(
      makeOpenRepoResponse(makeRepoContext("/repo-other")),
    );
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("hash-o", "uncommitted", [makeEntry("b.ts")]),
    );
    await ws.openRepo("/repo-other");
    expect(ws.isRightPanelOpen.value).toBe(false);

    // Re-opening with context opens panel again, and resetSettings closes it
    await ws.openRepo("/repo", null, "/tmp/ctx.json");
    expect(ws.isRightPanelOpen.value).toBe(true);
    await ws.resetSettings();
    expect(ws.isRightPanelOpen.value).toBe(false);
    ws.dispose();
  });

  it("initializes from URL query params including context path without falling back to getLaunchTarget", async () => {
    window.history.replaceState(
      null,
      "",
      "/?repo=%2Frepo-q&ref=main..HEAD&context=%2Ftmp%2Fq.json",
    );
    apiMocks.openRepo.mockResolvedValueOnce(
      makeOpenRepoResponse(makeRepoContext("/repo-q"), { contextApplied: true }),
    );
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("hash-q", "uncommitted", [makeEntry("q.ts")], {
        generatedAt: 1,
        summary: "From query",
        stages: [],
      }),
    );

    const ws = useReviewWorkspace();
    try {
      await ws.init();
      expect(apiMocks.getLaunchTarget).not.toHaveBeenCalled();
      expect(apiMocks.openRepo).toHaveBeenCalledWith(
        "/repo-q",
        "main..HEAD",
        "/tmp/q.json",
      );
      expect(ws.isRightPanelOpen.value).toBe(true);
    } finally {
      ws.dispose();
      window.history.replaceState(null, "", "/");
    }
  });

  it("reports context load errors via status toast while still opening the repository", async () => {
    apiMocks.openRepo.mockResolvedValue(
      makeOpenRepoResponse(makeRepoContext("/repo"), {
        contextApplied: false,
        contextError: "Invalid JSON",
      }),
    );
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("hash-r", "uncommitted", [makeEntry("a.ts")]),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repo", null, "/tmp/bad.json");

    expect(ws.repoContext.value?.rootPath).toBe("/repo");
    expect(ws.isRightPanelOpen.value).toBe(false);
    expect(ws.statusMessage.value).toContain("Invalid JSON");
    ws.dispose();
  });

  it("filters scopedEntries by selectedStageId and resets selection on source switch", async () => {
    const context: ReviewContext = {
      generatedAt: 10,
      summary: "Overview",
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

    apiMocks.openRepo.mockResolvedValue(
      makeOpenRepoResponse(makeRepoContext("/repo")),
    );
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
          context,
        );
      },
    );

    const ws = useReviewWorkspace();
    await ws.openRepo("/repo");

    // Non-existent file from stage 1 is stripped from activeReviewContext
    expect(
      ws.activeReviewContext.value?.stages[0].files.map((f) => f.path),
    ).toEqual(["a.ts"]);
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

  it("strips auto-accepted files from cached stages while preserving manually reviewed stages", async () => {
    const cachedContext: ReviewContext = {
      generatedAt: 10,
      summary: null,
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
    apiMocks.openRepo.mockResolvedValue(
      makeOpenRepoResponse(makeRepoContext("/repo")),
    );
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
        cachedContext,
      ),
    );

    const ws = useReviewWorkspace();
    await ws.openRepo("/repo");
    expect(ws.activeReviewContext.value?.stages.map((s) => s.id)).toEqual([
      "stage-manual",
    ]);
    ws.dispose();
  });

  it("finds the next unreviewed stage skipping completed stages and wrapping around", async () => {
    const context: ReviewContext = {
      generatedAt: 10,
      summary: null,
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

    apiMocks.openRepo.mockResolvedValue(
      makeOpenRepoResponse(makeRepoContext("/repo")),
    );
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse(
        "hash-r",
        "uncommitted",
        [
          { ...makeEntry("a.ts"), reviewStatus: "unreviewed" },
          { ...makeEntry("b.ts"), reviewStatus: "reviewed" },
          { ...makeEntry("c.ts"), reviewStatus: "unreviewed" },
        ],
        context,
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

  it("copies file locations and fenced code snippets to clipboard", async () => {
    const ws = useReviewWorkspace();
    await ws.init();

    await ws.copyFileLocation("src/app.ts");
    expect(apiMocks.copyTextToClipboard).toHaveBeenLastCalledWith("src/app.ts");

    await ws.copyFileLocation("src/app.ts", 12, 12);
    expect(apiMocks.copyTextToClipboard).toHaveBeenLastCalledWith("src/app.ts:12");

    await ws.copyFileLocation("src/app.ts", 12, 18);
    expect(apiMocks.copyTextToClipboard).toHaveBeenLastCalledWith(
      "src/app.ts:12-18",
    );

    await ws.copyCodeSnippet("src/app.ts", 12, 14, "const x = 1;\n", "ts");
    expect(apiMocks.copyTextToClipboard).toHaveBeenLastCalledWith(
      "`src/app.ts:12-14`\n```ts\nconst x = 1;\n```",
    );

    await ws.copyCodeSnippet(
      "README.md",
      1,
      3,
      "```bash\nlgtmaybe .\n```",
      "markdown",
    );
    expect(apiMocks.copyTextToClipboard).toHaveBeenLastCalledWith(
      "`README.md:1-3`\n````markdown\n```bash\nlgtmaybe .\n```\n````",
    );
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
      .mockResolvedValueOnce(
        makeOpenRepoResponse({
          ...makeRepoContext("/repos/keep"),
          recentRepos: initialRecent,
        }),
      )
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
      apiMocks.openRepo.mockImplementation(async (path: string) =>
        makeOpenRepoResponse(makeRepoContext(path)),
      );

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

    apiMocks.openRepo.mockResolvedValueOnce(makeOpenRepoResponse(initialCtx));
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
    apiMocks.openRepo.mockResolvedValueOnce(makeOpenRepoResponse(repoCtx));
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

describe("useReviewWorkspace preview preference by file type", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("persists markdown and svg preview choices across source switches and reloads", async () => {
    const repo = makeRepoContext("/repos/docs");
    const svgEntry = { ...makeEntry("assets/logo.svg"), isImage: true };
    const otherSvgEntry = { ...makeEntry("assets/icon.svg"), isImage: true };
    const mdEntry = makeEntry("README.md");
    const otherMdEntry = makeEntry("docs/guide.markdown");

    apiMocks.openRepo.mockResolvedValue(makeOpenRepoResponse(repo));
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

  it("inherits markdown preview mode from viewMode by default and persists explicit choice", async () => {
    const ws = useReviewWorkspace();
    await ws.init();

    // Default (null): follows viewMode
    expect(ws.settings.value.markdownPreviewMode).toBeNull();
    expect(ws.markdownPreviewMode.value).toBe("after");

    await ws.setViewMode("split");
    expect(ws.settings.value.markdownPreviewMode).toBeNull();
    expect(ws.markdownPreviewMode.value).toBe("split");

    await ws.setViewMode("unified");
    expect(ws.settings.value.markdownPreviewMode).toBeNull();
    expect(ws.markdownPreviewMode.value).toBe("after");

    await ws.setViewMode("split");

    // Clicking the already-active inherited mode does not pin or save
    apiMocks.saveSettings.mockClear();
    ws.setMarkdownPreviewMode("split");
    expect(ws.settings.value.markdownPreviewMode).toBeNull();
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();

    // Explicit choice persists and stays independent of subsequent viewMode changes
    ws.setMarkdownPreviewMode("after");
    expect(ws.settings.value.markdownPreviewMode).toBe("after");
    expect(ws.markdownPreviewMode.value).toBe("after");
    expect(apiMocks.saveSettings).toHaveBeenCalledTimes(1);
    expect(apiMocks.saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ markdownPreviewMode: "after" }),
    );

    await ws.setViewMode("unified");
    ws.setMarkdownPreviewMode("split");
    await ws.setViewMode("split");
    await ws.setViewMode("unified");
    expect(ws.settings.value.markdownPreviewMode).toBe("split");
    expect(ws.markdownPreviewMode.value).toBe("split");

    const savedSettings = ws.settings.value;
    ws.dispose();

    apiMocks.getSettings.mockResolvedValueOnce(savedSettings);
    const ws2 = useReviewWorkspace();
    await ws2.init();
    expect(ws2.settings.value.viewMode).toBe("unified");
    expect(ws2.settings.value.markdownPreviewMode).toBe("split");
    expect(ws2.markdownPreviewMode.value).toBe("split");
    ws2.dispose();
  });
});

describe("useReviewWorkspace diff engine setting", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("reloads visible file diffs with the updated diffEngine when saved in settings", async () => {
    const repo = makeRepoContext("/repos/demo");
    const entry = makeEntry("src/main.ts");
    apiMocks.openRepo.mockResolvedValue(makeOpenRepoResponse(repo));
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

    apiMocks.openRepo.mockResolvedValue(makeOpenRepoResponse(repo));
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

  it("persists sidebar widths and left panel visibility without persisting right panel open state", async () => {
    apiMocks.getSettings.mockResolvedValueOnce({
      ...DEFAULT_SETTINGS,
    });
    let lastSaved: AppSettings | null = null;
    apiMocks.saveSettings.mockImplementation(async (next: AppSettings) => {
      lastSaved = { ...next };
      return next;
    });
    apiMocks.openRepo.mockImplementation(async (path: string) =>
      makeOpenRepoResponse(makeRepoContext(path)),
    );
    apiMocks.loadDiffEntries.mockResolvedValue(
      makeDiffResponse("r1", "uncommitted", [makeEntry("a.ts")]),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo("/repos/project-a");

    ws.setPanelWidth("left", 374.6);
    ws.setPanelWidth("right", 999);
    ws.toggleLeftPanel();

    const expectedLayout = {
      leftPanelWidthPx: 375,
      rightPanelWidthPx: 540,
      leftPanelOpen: false,
    };
    expect(ws.settings.value).toMatchObject(expectedLayout);
    expect(lastSaved).toMatchObject(expectedLayout);

    // Manually opening right panel only affects current window and does not write settings
    apiMocks.saveSettings.mockClear();
    ws.toggleRightPanel();
    expect(ws.isRightPanelOpen.value).toBe(true);
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();

    // Switching to another repository keeps persisted sidebar layout and closes right panel
    await ws.openRepo("/repos/project-b");
    expect(ws.settings.value).toMatchObject(expectedLayout);
    expect(ws.isRightPanelOpen.value).toBe(false);

    // Setting the same width again is a no-op
    ws.setPanelWidth("left", 375);
    expect(apiMocks.saveSettings).not.toHaveBeenCalled();

    // Fresh workspace instance (app restart / new window) restores persisted widths & left panel, right panel starts closed
    ws.toggleRightPanel();
    expect(ws.isRightPanelOpen.value).toBe(true);
    ws.dispose();
    expect(lastSaved).not.toBeNull();
    apiMocks.getSettings.mockResolvedValueOnce(lastSaved!);

    const ws2 = useReviewWorkspace();
    await ws2.init();
    expect(ws2.settings.value).toMatchObject({
      leftPanelWidthPx: 375,
      rightPanelWidthPx: 540,
      leftPanelOpen: false,
    });
    expect(ws2.isRightPanelOpen.value).toBe(false);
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
      leftPanelWidthPx: 420,
      rightPanelWidthPx: 460,
      previewByFileType: { markdown: true, svg: false },
      markdownPreviewMode: "split",
      largeFileLineLimit: 12000,
      largeFileByteLimit: 2000000,
      autoAcceptRules: [],
      editor: {
        preset: "custom",
        customCommand: 'zed "{path}:{line}"',
      },
      recentRepos,
    };

    apiMocks.getSettings.mockResolvedValueOnce(customized);
    apiMocks.openRepo.mockResolvedValueOnce(
      makeOpenRepoResponse({ ...makeRepoContext("/repos/project-a"), recentRepos }),
    );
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
    ws.toggleRightPanel();
    ws.showFileCodeTemporarily("icon.svg");
    apiMocks.saveSettings.mockRejectedValueOnce(new Error("disk full"));

    await ws.resetSettings();

    expect(ws.settings.value.fontSizePx).toBe(18);
    expect(ws.settings.value.leftPanelOpen).toBe(false);
    expect(ws.isRightPanelOpen.value).toBe(true);
    expect(ws.isFileInPreview("icon.svg")).toBe(false);
    expect(ws.statusMessage.value).toBe("Failed to reset settings: disk full");
    ws.dispose();
  });
});

describe("formatFileLocation and clipboard helpers", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("formats old-side references distinctly and keeps new-side references clean", async () => {
    expect(formatFileLocation("src/a.ts")).toBe("src/a.ts");
    expect(formatFileLocation("src/a.ts", 10, 10, "after")).toBe("src/a.ts:10");
    expect(formatFileLocation("src/a.ts", 10, 14, "after")).toBe("src/a.ts:10-14");
    expect(formatFileLocation("src/old.ts", 4, 4, "before")).toBe("src/old.ts:4 (old)");
    expect(formatFileLocation("src/old.ts", 4, 9, "before")).toBe("src/old.ts:4-9 (old)");

    const ws = useReviewWorkspace();
    await ws.copyFileLocation("src/old.ts", 4, 4, "before");
    expect(apiMocks.copyTextToClipboard).toHaveBeenLastCalledWith("src/old.ts:4 (old)");

    await ws.copyCodeSnippet("src/old.ts", 4, 5, "const x = ```fence```;", "ts", "before");
    expect(apiMocks.copyTextToClipboard).toHaveBeenLastCalledWith(
      "`src/old.ts:4-5 (old)`\n````ts\nconst x = ```fence```;\n````",
    );
    ws.dispose();
  });
});

describe("useReviewWorkspace live git updates and updated badge acknowledgement", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("preserves gitChanged across debounced events, reloads when beforeHash changes, and refreshes on external focus change", async () => {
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

      const initialCtx = makeRepoContext("/repos/live");
      apiMocks.openRepo.mockResolvedValueOnce(makeOpenRepoResponse(initialCtx));
      apiMocks.loadDiffEntries.mockResolvedValueOnce(
        makeDiffResponse("r1", "uncommitted", [
          { ...makeEntry("src/a.ts"), beforeHash: "before-v1", contentHash: "after-v1" },
        ]),
      );

      const ws = useReviewWorkspace();
      await ws.init();
      await ws.openRepo("/repos/live");
      ws.setPathVisible("src/a.ts", true);
      ws.ensureFileLoaded("src/a.ts", { priority: "high" });
      await vi.waitFor(() => {
        expect(ws.fileDiffsByPath.value["src/a.ts"]).toBeDefined();
      });

      apiMocks.loadFileDiff.mockClear();
      apiMocks.loadRepoContext.mockClear();
      apiMocks.loadCommits.mockClear();
      apiMocks.loadRefs.mockClear();

      // gitChanged=true followed quickly by gitChanged=false must NOT lose gitChanged=true,
      // and a beforeHash-only change (e.g. git reset --soft) must still reload the file diff.
      apiMocks.loadRepoContext.mockResolvedValueOnce({
        ...initialCtx,
        currentBranch: "feat/external",
        headSha: "head-2",
      });
      apiMocks.loadDiffEntries.mockResolvedValueOnce(
        makeDiffResponse("r1", "uncommitted", [
          { ...makeEntry("src/a.ts"), beforeHash: "before-v0", contentHash: "after-v1" },
        ]),
      );

      repoChangedHandler({ repoPath: "/repos/live", gitChanged: true });
      await vi.advanceTimersByTimeAsync(100);
      repoChangedHandler({ repoPath: "/repos/live", gitChanged: false });
      await vi.advanceTimersByTimeAsync(250);

      expect(apiMocks.loadRepoContext).toHaveBeenCalledTimes(1);
      expect(apiMocks.loadCommits).toHaveBeenCalledTimes(1);
      expect(apiMocks.loadRefs).toHaveBeenCalledTimes(1);
      expect(ws.repoContext.value?.currentBranch).toBe("feat/external");
      expect(apiMocks.loadFileDiff).toHaveBeenCalledWith(
        expect.objectContaining({ path: "src/a.ts" }),
      );

      // Window focus with unchanged branch/HEAD does not re-scan entries,
      // whereas a changed HEAD/branch refreshes entries and commits.
      apiMocks.loadDiffEntries.mockClear();
      apiMocks.loadCommits.mockClear();
      apiMocks.loadRepoContext.mockResolvedValueOnce({
        ...initialCtx,
        currentBranch: "feat/external",
        headSha: "head-2",
      });
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
      expect(apiMocks.loadDiffEntries).not.toHaveBeenCalled();

      apiMocks.loadRepoContext.mockResolvedValueOnce({
        ...initialCtx,
        currentBranch: "main",
        headSha: "head-3",
      });
      apiMocks.loadDiffEntries.mockResolvedValueOnce(
        makeDiffResponse("r1", "uncommitted", [makeEntry("src/b.ts")]),
      );
      window.dispatchEvent(new Event("focus"));
      await vi.waitFor(() => {
        expect(ws.entries.value.map((e) => e.path)).toEqual(["src/b.ts"]);
      });
      expect(apiMocks.loadCommits).toHaveBeenCalledTimes(1);

      // Switching repo clears per-file overrides (expanded mechanical, forced full view, sinceLastReview)
      ws.revealMechanicalDiff("src/b.ts");
      expect(ws.expandedMechanicalPaths.value.has("src/b.ts")).toBe(true);
      apiMocks.openRepo.mockResolvedValueOnce(
        makeOpenRepoResponse(makeRepoContext("/repos/other")),
      );
      apiMocks.loadDiffEntries.mockResolvedValueOnce(
        makeDiffResponse("r2", "uncommitted", [makeEntry("src/b.ts")]),
      );
      await ws.openRepo("/repos/other");
      expect(ws.expandedMechanicalPaths.value.has("src/b.ts")).toBe(false);

      ws.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears updated badge on acknowledgement and restores it on any new update or revert", async () => {
    const repo = makeRepoContext("/repos/updates");
    apiMocks.openRepo.mockResolvedValueOnce(makeOpenRepoResponse(repo));
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("r1", "uncommitted", [
        {
          ...makeEntry("src/a.ts"),
          beforeHash: "b1",
          contentHash: "h2",
          reviewStatus: "updated",
        },
      ]),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo(repo.rootPath);
    expect(ws.entries.value[0].reviewStatus).toBe("updated");

    // Acknowledge h2 -> becomes unreviewed and stays unreviewed across refresh with same h2
    expect(ws.acknowledgeUpdatedFile("src/a.ts")).toBe(true);
    expect(ws.entries.value[0].reviewStatus).toBe("unreviewed");

    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("r1", "uncommitted", [
        {
          ...makeEntry("src/a.ts"),
          beforeHash: "b1",
          contentHash: "h2",
          reviewStatus: "updated",
        },
      ]),
    );
    await ws.refreshRepo();
    expect(ws.entries.value[0].reviewStatus).toBe("unreviewed");

    // New update h3 -> badge returns!
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("r1", "uncommitted", [
        {
          ...makeEntry("src/a.ts"),
          beforeHash: "b1",
          contentHash: "h3",
          reviewStatus: "updated",
        },
      ]),
    );
    await ws.refreshRepo();
    expect(ws.entries.value[0].reviewStatus).toBe("updated");

    // Reverting back to h2 after h3 also shows updated badge (not stuck acknowledged)
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse("r1", "uncommitted", [
        {
          ...makeEntry("src/a.ts"),
          beforeHash: "b1",
          contentHash: "h2",
          reviewStatus: "updated",
        },
      ]),
    );
    await ws.refreshRepo();
    expect(ws.entries.value[0].reviewStatus).toBe("updated");

    ws.dispose();
  });
});

describe("useReviewWorkspace HEAD-scoped sessions and background auto-accept enrichment", () => {
  beforeEach(setupWorkspaceTestEnv);

  it("matches uncommitted:<headSha> for reviewContext and diff-summaries-enriched while rejecting another HEAD", async () => {
    let enrichmentHandler!: (
      payload: import("../types/ipc").DiffSummariesEnrichedPayload,
    ) => void;
    apiMocks.listenDiffSummariesEnriched.mockImplementationOnce(async (handler) => {
      enrichmentHandler = handler;
      return () => {};
    });

    const repo = makeRepoContext("/repos/head-scoped");
    const context: ReviewContext = {
      generatedAt: 100,
      summary: "HEAD-scoped review",
      scopeKey: "uncommitted:head123",
      stages: [],
    };
    apiMocks.openRepo.mockResolvedValueOnce(makeOpenRepoResponse(repo));
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse(
        "r1",
        "uncommitted:head123",
        [makeEntry("src/a.ts")],
        context,
      ),
    );

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo(repo.rootPath);

    // Matching HEAD exposes activeReviewContext
    expect(ws.activeReviewContext.value?.summary).toBe("HEAD-scoped review");

    // Different HEAD enrichment payload is ignored
    enrichmentHandler({
      repoPath: repo.rootPath,
      targetKey: "uncommitted:other999",
      updates: [
        {
          path: "src/a.ts",
          contentHash: "hash-src/a.ts",
          changeBadge: "stylesOnly",
          mechanical: null,
          changedDefinitions: [],
        },
      ],
    });
    expect(ws.entries.value[0].changeBadge).toBeUndefined();

    // Matching HEAD enrichment payload is applied
    enrichmentHandler({
      repoPath: repo.rootPath,
      targetKey: "uncommitted:head123",
      updates: [
        {
          path: "src/a.ts",
          contentHash: "hash-src/a.ts",
          changeBadge: "stylesOnly",
          mechanical: null,
          changedDefinitions: [],
        },
      ],
    });
    expect(ws.entries.value[0].changeBadge).toBe("stylesOnly");

    // Session belonging to a different HEAD hides activeReviewContext
    apiMocks.loadDiffEntries.mockResolvedValueOnce(
      makeDiffResponse(
        "r1",
        "uncommitted:other999",
        [makeEntry("src/a.ts")],
        context,
      ),
    );
    await ws.refreshRepo();
    expect(ws.activeReviewContext.value).toBeNull();

    ws.dispose();
  });

  it("applies background auto-accept from diff-summaries-enriched without overwriting manual review states", async () => {
    let enrichmentHandler!: (
      payload: import("../types/ipc").DiffSummariesEnrichedPayload,
    ) => void;
    apiMocks.listenDiffSummariesEnriched.mockImplementationOnce(async (handler) => {
      enrichmentHandler = handler;
      return () => {};
    });

    const repo = makeRepoContext("/repos/auto-accept");
    apiMocks.openRepo.mockResolvedValueOnce(makeOpenRepoResponse(repo));
    const diffResp = makeDiffResponse("r1", "uncommitted:head123", [
      makeEntry("src/auto.ts"),
      { ...makeEntry("src/manual-reviewed.ts"), reviewStatus: "reviewed" },
      makeEntry("src/manual-unreviewed.ts"),
    ]);
    diffResp.session.reviewedFiles = {
      "src/manual-reviewed.ts": {
        contentHash: "hash-src/manual-reviewed.ts",
        reviewedAt: 1,
        autoAccepted: false,
      },
    };
    diffResp.session.manuallyUnreviewedHashes = {
      "src/manual-unreviewed.ts": "hash-src/manual-unreviewed.ts",
    };
    apiMocks.loadDiffEntries.mockResolvedValueOnce(diffResp);

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo(repo.rootPath);

    const mechanical = {
      category: "formattingOnly" as const,
      headline: "Formatting only",
      details: null,
      occurrences: null,
      oldSymbol: null,
      newSymbol: null,
      importsAdded: null,
      importsRemoved: null,
    };

    enrichmentHandler({
      repoPath: repo.rootPath,
      targetKey: "uncommitted:head123",
      updates: [
        {
          path: "src/auto.ts",
          contentHash: "hash-src/auto.ts",
          mechanical,
          changedDefinitions: [],
          autoAccepted: true,
          autoAcceptRuleId: "rule-fmt",
          autoAcceptRuleName: "Formatting only",
        },
        {
          path: "src/manual-reviewed.ts",
          contentHash: "hash-src/manual-reviewed.ts",
          mechanical,
          changedDefinitions: [],
          autoAccepted: true,
          autoAcceptRuleId: "rule-fmt",
          autoAcceptRuleName: "Formatting only",
        },
        {
          path: "src/manual-unreviewed.ts",
          contentHash: "hash-src/manual-unreviewed.ts",
          mechanical,
          changedDefinitions: [],
          autoAccepted: true,
          autoAcceptRuleId: "rule-fmt",
          autoAcceptRuleName: "Formatting only",
        },
      ],
    });

    const byPath = new Map(ws.entries.value.map((e) => [e.path, e]));
    expect(byPath.get("src/auto.ts")).toMatchObject({
      reviewStatus: "reviewed",
      autoAccepted: true,
      autoAcceptRuleId: "rule-fmt",
      autoAcceptRuleName: "Formatting only",
    });
    expect(byPath.get("src/manual-reviewed.ts")).toMatchObject({
      reviewStatus: "reviewed",
      autoAccepted: false,
      autoAcceptRuleName: null,
    });
    expect(byPath.get("src/manual-unreviewed.ts")).toMatchObject({
      reviewStatus: "unreviewed",
      autoAccepted: false,
      autoAcceptRuleName: null,
    });

    ws.dispose();
  });

  it("applies enrichment against session targetKey when repoContext headSha lags, accepts stale unreview hash and legacy autoAccepted, and clears vanished outside stage", async () => {
    let enrichmentHandler!: (
      payload: import("../types/ipc").DiffSummariesEnrichedPayload,
    ) => void;
    apiMocks.listenDiffSummariesEnriched.mockImplementationOnce(async (handler) => {
      enrichmentHandler = handler;
      return () => {};
    });

    const repo = makeRepoContext("/repos/enrich-race");
    repo.headSha = "newhead";
    apiMocks.openRepo.mockResolvedValueOnce(makeOpenRepoResponse(repo));
    const diffResp = makeDiffResponse("r1", "uncommitted:newhead", [
      makeEntry("src/staged.ts"),
      makeEntry("src/stale-unrev.ts"),
      makeEntry("src/legacy-auto.ts"),
    ]);
    diffResp.session.reviewContext = {
      generatedAt: 1,
      summary: "Review",
      scopeKey: "uncommitted:newhead",
      stages: [
        {
          id: "stage-1",
          title: "Stage 1",
          description: "",
          order: 1,
          files: [{ path: "src/staged.ts", symbol: null, note: "Keep me" }],
        },
      ],
    };
    diffResp.session.manuallyUnreviewedHashes = {
      "src/stale-unrev.ts": "older-hash",
    };
    diffResp.session.reviewedFiles = {
      "src/legacy-auto.ts": {
        contentHash: "hash-src/legacy-auto.ts",
        reviewedAt: 1,
        autoAccepted: true,
      },
    };
    apiMocks.loadDiffEntries.mockResolvedValueOnce(diffResp);

    const ws = useReviewWorkspace();
    await ws.init();
    await ws.openRepo(repo.rootPath);

    ws.selectStage("__outside_stages__");
    expect(ws.selectedStage.value?.id).toBe("__outside_stages__");

    // Simulate repoContext.headSha lagging behind the session loaded by loadDiffEntries
    ws.repoContext.value!.headSha = "oldhead";

    enrichmentHandler({
      repoPath: repo.rootPath,
      targetKey: "uncommitted:newhead",
      updates: [
        {
          path: "src/stale-unrev.ts",
          contentHash: "hash-src/stale-unrev.ts",
          mechanical: null,
          changedDefinitions: [],
          autoAccepted: true,
          autoAcceptRuleId: "rule-fmt",
          autoAcceptRuleName: "Formatting only",
        },
        {
          path: "src/legacy-auto.ts",
          contentHash: "hash-src/legacy-auto.ts",
          mechanical: null,
          changedDefinitions: [],
          autoAccepted: true,
          autoAcceptRuleId: "rule-fmt",
          autoAcceptRuleName: "Formatting only",
        },
      ],
    });

    const byPath = new Map(ws.entries.value.map((e) => [e.path, e]));
    expect(byPath.get("src/stale-unrev.ts")?.autoAccepted).toBe(true);
    expect(byPath.get("src/stale-unrev.ts")?.reviewStatus).toBe("reviewed");
    expect(byPath.get("src/legacy-auto.ts")?.autoAccepted).toBe(true);
    expect(byPath.get("src/legacy-auto.ts")?.reviewStatus).toBe("reviewed");

    // Once refreshRepoContext catches up to the new HEAD, review notes remain visible (outside stage cleared)
    ws.repoContext.value!.headSha = "newhead";
    expect(ws.selectedStageId.value).toBeNull();
    expect(ws.reviewNotesByPath.value.get("src/staged.ts")).toEqual(["Keep me"]);

    ws.dispose();
  });

  it("persists rangeMergeBase preference via saveSettings", async () => {
    apiMocks.saveSettings.mockClear();
    const ws = useReviewWorkspace();
    expect(ws.settings.value.rangeMergeBase).toBe(false);

    ws.setRangeMergeBasePreference(true);
    expect(ws.settings.value.rangeMergeBase).toBe(true);
    expect(apiMocks.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ rangeMergeBase: true }),
    );

    ws.dispose();
  });
});
