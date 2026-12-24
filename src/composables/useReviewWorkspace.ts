import defaultRules from "../defaultAutoAcceptRules.json";
import { computed, markRaw, ref, shallowRef } from "vue";
import type { UnlistenFn } from "@tauri-apps/api/event";

import {
  clearComments as invokeClearComments,
  copyTextToClipboard,
  deleteComment,
  formatError,
  getLaunchTarget,
  getSettings,
  listenDiffSummariesEnriched,
  listenRepoChanged,
  loadCommits,
  loadDiffEntries,
  loadFileDiff,
  loadImageDiff,
  loadRefs,
  loadRepoContext,
  openInEditor as invokeOpenInEditor,
  openRepo as invokeOpenRepo,
  pickRepoDirectory,
  pruneRecentRepos,
  resetReviewSession,
  runAiExplain,
  runAiGrouping,
  saveSettings,
  setFileReviewed,
  setFilesReviewed,
  switchBranch as invokeSwitchBranch,
  syncAppLocale,
  updateCommentsStatus as invokeUpdateCommentsStatus,
  upsertComment,
} from "../api/tauri";
import {
  getLocale,
  getMessages,
  messages,
  refreshSystemLocale,
  resolveAiLocale,
  setLanguagePreference,
} from "../i18n";
import { resolveScheme } from "../themes/schemes";
import {
  matchesFileFilter,
  matchesFileSearch,
  type FileFilter,
} from "../utils/fileTree";
import type {
  AiExplainResult,
  AiGroupingResult,
  AiStage,
  AppSettings,
  AutoAcceptRule,
  CommentStatus,
  CommitEntry,
  CompareSource,
  DiffFileEntry,
  EntryAstSummaryUpdate,
  FileDiffDetail,
  GitRefEntry,
  ImageDiffDetail,
  RecentRepo,
  RepoContext,
  ReviewComment,
  ReviewSession,
  UiLocale,
  ViewMode,
} from "../types/ipc";

export type RightPanelTab = "ai" | "comments";
export type PreviewFileType = "markdown" | "svg";

export function getPreviewFileType(path: string): PreviewFileType | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".svg")) return "svg";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  return null;
}

function defaultPreviewForFileType(fileType: PreviewFileType): boolean {
  return fileType === "svg";
}

export interface FileExplanationState {
  key: string;
  requestId: number;
  startLine: number | null;
  endLine: number | null;
  snippet: string | null;
  question: string | null;
  loading: boolean;
  result: AiExplainResult | null;
  error: string | null;
  collapsed: boolean;
}

export const DEFAULT_UI_ZOOM_PERCENT = 100;
export const UI_ZOOM_STEPS = [
  80, 90, 100, 110, 120, 125, 135, 150, 175, 200,
] as const;

export type SidebarSide = "left" | "right";

export const PANEL_WIDTH_BOUNDS = {
  left: { default: 290, min: 200, max: 540 },
  right: { default: 310, min: 240, max: 540 },
} as const;

export function createDefaultAutoAcceptRules(
  locale: UiLocale = "en",
): AutoAcceptRule[] {
  const names = getMessages(locale).defaultRules;
  return defaultRules.map((rule) => ({
    ...rule,
    name: names[rule.id] ?? rule.name,
    mechanicalCategories: [...rule.mechanicalCategories] as AutoAcceptRule["mechanicalCategories"],
    maxChangedLines: null,
  }));
}

export const DEFAULT_SETTINGS: AppSettings = {
  language: "system",
  themeMode: "system",
  iconPack: "catppuccin",
  darkScheme: "zed-one-dark",
  lightScheme: "zed-one-light",
  uiZoomPercent: DEFAULT_UI_ZOOM_PERCENT,
  fontFamily: "\"JetBrains Mono\", \"SF Mono\", \"Fira Code\", ui-monospace, Menlo, monospace",
  fontSizePx: 13,
  lineHeight: 1.55,
  tabSize: 4,
  diffEngine: "structural",
  viewMode: "unified",
  ignoreWhitespace: false,
  collapseImports: false,
  wordWrap: true,
  leftPanelOpen: true,
  rightPanelOpen: false,
  leftPanelWidthPx: PANEL_WIDTH_BOUNDS.left.default,
  rightPanelWidthPx: PANEL_WIDTH_BOUNDS.right.default,
  previewByFileType: {},
  largeFileLineLimit: 5000,
  largeFileByteLimit: 1048576,
  autoAcceptRules: createDefaultAutoAcceptRules(),
  aiCli: {
    preset: "claude",
    customCommand: "claude -p",
    delivery: "stdin",
    language: "app",
    model: null,
    effort: null,
    codexModel: null,
    codexEffort: null,
    explainModel: null,
    explainEffort: null,
    codexExplainModel: null,
    codexExplainEffort: null,
    includeFullDiff: false,
    autoRunOnLoad: false,
  },
  editor: {
    preset: "cursor",
    customCommand: 'code -g "{path}:{line}"',
  },
  recentRepos: [],
};

function createDefaultSettings(recentRepos: RecentRepo[] = []): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    previewByFileType: {},
    autoAcceptRules: createDefaultAutoAcceptRules(),
    aiCli: { ...DEFAULT_SETTINGS.aiCli },
    editor: { ...DEFAULT_SETTINGS.editor },
    recentRepos: recentRepos.map((repo) => ({ ...repo })),
  };
}

const MAX_CONCURRENT_FILE_LOADS = 4;

type LoadPriority = "high" | "normal";

function compareSourceTargetKey(source: CompareSource): string {
  if (source.kind === "uncommitted") return "uncommitted";
  if (source.kind === "commit") return `commit:${source.sha}`;
  return `range:${source.base}..${source.head}`;
}

function workspaceTargetKey(
  ctx: Pick<RepoContext, "rootPath" | "currentBranch" | "headSha">,
  source: CompareSource,
): string {
  return `${ctx.rootPath}\0${ctx.currentBranch}\0${ctx.headSha ?? ""}\0${compareSourceTargetKey(source)}`;
}

function clampPanelWidthPx(
  side: SidebarSide,
  value: number | undefined,
): number {
  const bounds = PANEL_WIDTH_BOUNDS[side];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return bounds.default;
  }
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(value)));
}

function normalizeSettings(raw: AppSettings): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    language: raw.language ?? DEFAULT_SETTINGS.language,
    wordWrap: raw.wordWrap ?? DEFAULT_SETTINGS.wordWrap,
    leftPanelWidthPx: clampPanelWidthPx("left", raw.leftPanelWidthPx),
    rightPanelWidthPx: clampPanelWidthPx("right", raw.rightPanelWidthPx),
    previewByFileType: { ...(raw.previewByFileType ?? {}) },
    aiCli: {
      ...DEFAULT_SETTINGS.aiCli,
      ...(raw.aiCli ?? {}),
      language: raw.aiCli?.language ?? DEFAULT_SETTINGS.aiCli.language,
    },
    editor: {
      ...DEFAULT_SETTINGS.editor,
      ...(raw.editor ?? {}),
    },
  };
}

function sameRecentRepoPaths(a: RecentRepo[], b: RecentRepo[]): boolean {
  return a.length === b.length && a.every((item, idx) => item.path === b[idx]?.path);
}

export function useReviewWorkspace() {
  const settings = ref<AppSettings>(createDefaultSettings());
  const prefersDark = ref(
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : true,
  );

  const repoContext = ref<RepoContext | null>(null);
  const compareSource = ref<CompareSource>({ kind: "uncommitted" });
  const commits = ref<CommitEntry[]>([]);
  const refs = ref<GitRefEntry[]>([]);

  const entries = shallowRef<DiffFileEntry[]>([]);
  const totalAdditions = ref(0);
  const totalDeletions = ref(0);
  const session = ref<ReviewSession | null>(null);

  const selectedFilePath = ref<string | null>(null);
  const feedResetVersion = ref(0);
  const fileDiffsByPath = shallowRef<Record<string, FileDiffDetail>>({});
  const imageDiffsByPath = shallowRef<Record<string, ImageDiffDetail>>({});
  const loadingPaths = shallowRef(new Set<string>());
  const fileErrorsByPath = shallowRef<Record<string, string>>({});
  const visiblePaths = new Set<string>();

  // Per-file UI overrides
  const expandedMechanicalPaths = ref(new Set<string>());
  const forcedFullViewPaths = ref(new Set<string>());
  const sinceLastReviewPaths = ref(new Set<string>());
  const temporaryCodeViewPaths = ref(new Set<string>());
  const explanationsByFile = shallowRef<Record<string, FileExplanationState>>({});

  // Sidebar filter toggles & right panel UI state
  const fileFilter = ref<FileFilter>("all");
  const searchQuery = ref("");
  const rightPanelTab = ref<RightPanelTab>("ai");
  const selectedStageId = ref<string | null>(null);

  // Loading & error states
  const isLoadingEntries = ref(false);
  const loadingContextLabel = ref<string | null>(null);
  const inFlightAiTargets = ref(new Set<string>());
  const aiErrorsByTarget = ref<Record<string, string>>({});
  const sessionResetEpochs = new Map<string, number>();
  const statusMessage = ref("");

  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  let unlistenWatcher: UnlistenFn | null = null;
  let unlistenEnrichment: UnlistenFn | null = null;
  let refreshDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let mediaQueryList: MediaQueryList | null = null;
  let mediaChangeHandler: ((ev: MediaQueryListEvent) => void) | null = null;
  let entriesRequestSeq = 0;
  let repoSwitchSeq = 0;
  let repoContextSeq = 0;
  let refsRequestSeq = 0;
  let contextLoadingSeq = 0;
  let isSwitchingBranch = false;
  let feedGeneration = 0;
  const pathRequestSeq = new Map<string, number>();
  let settingsSaveSeq = 0;
  let explainRequestSeq = 0;
  let lastSyncedLocale: UiLocale | null = null;

  // Bounded concurrency queue for lazy file diff loading (path -> forceReload)
  let activeFileLoads = 0;
  const highPriorityQueue = new Map<string, boolean>();
  const normalPriorityQueue = new Map<string, boolean>();
  const inFlightPaths = new Set<string>();

  const entriesByPath = computed(() => {
    const map = new Map<string, DiffFileEntry>();
    for (const entry of entries.value) {
      map.set(entry.path, entry);
    }
    return map;
  });

  const currentWorkspaceTarget = computed(() =>
    repoContext.value
      ? workspaceTargetKey(repoContext.value, compareSource.value)
      : null,
  );

  const isRunningAi = computed(() =>
    currentWorkspaceTarget.value
      ? inFlightAiTargets.value.has(currentWorkspaceTarget.value)
      : false,
  );

  const aiError = computed(() =>
    currentWorkspaceTarget.value
      ? (aiErrorsByTarget.value[currentWorkspaceTarget.value] ?? null)
      : null,
  );

  const activeAiGrouping = computed<AiGroupingResult | null>(() => {
    const grouping = session.value?.aiGrouping;
    if (!repoContext.value || !grouping || entries.value.length === 0) {
      return null;
    }
    if (session.value?.targetKey !== compareSourceTargetKey(compareSource.value)) {
      return null;
    }
    const existing = entriesByPath.value;
    const stages: AiStage[] = [];
    for (const stage of grouping.stages) {
      const seenPaths = new Set<string>();
      const validFiles = stage.files.filter((file) => {
        const entry = existing.get(file.path);
        if (
          !entry ||
          (entry.autoAccepted && entry.reviewStatus === "reviewed") ||
          seenPaths.has(file.path)
        ) {
          return false;
        }
        seenPaths.add(file.path);
        return true;
      });
      if (validFiles.length > 0) {
        stages.push({ ...stage, files: validFiles });
      }
    }
    if (stages.length === 0) {
      return null;
    }
    return { ...grouping, stages };
  });

  const commentedPaths = computed(() => {
    const set = new Set<string>();
    for (const comment of session.value?.comments ?? []) {
      set.add(comment.filePath);
    }
    return set;
  });

  const groupingCandidateEntries = computed<DiffFileEntry[]>(() =>
    entries.value.filter(
      (entry) =>
        entry.reviewStatus !== "reviewed" &&
        matchesFileSearch(entry, searchQuery.value) &&
        matchesFileFilter(entry, fileFilter.value, commentedPaths.value),
    ),
  );

  const selectedStageIndex = computed<number>(() => {
    if (!selectedStageId.value || !activeAiGrouping.value) return -1;
    return activeAiGrouping.value.stages.findIndex(
      (s) => s.id === selectedStageId.value,
    );
  });

  const selectedStage = computed<AiStage | null>(() =>
    selectedStageIndex.value >= 0
      ? (activeAiGrouping.value?.stages[selectedStageIndex.value] ?? null)
      : null,
  );

  const selectedStageNumber = computed<number | null>(() =>
    selectedStageIndex.value >= 0 ? selectedStageIndex.value + 1 : null,
  );

  const nextStage = computed<AiStage | null>(() => {
    if (selectedStageIndex.value < 0 || !activeAiGrouping.value) return null;
    return activeAiGrouping.value.stages[selectedStageIndex.value + 1] ?? null;
  });

  function isStageFullyReviewed(stage: AiStage): boolean {
    let hasAny = false;
    for (const file of stage.files) {
      const entry = entriesByPath.value.get(file.path);
      if (!entry) continue;
      hasAny = true;
      if (entry.reviewStatus !== "reviewed") {
        return false;
      }
    }
    return hasAny;
  }

  function findNextUnreviewedStage(fromStageId: string): AiStage | null {
    const stages = activeAiGrouping.value?.stages;
    if (!stages || stages.length <= 1) return null;
    const startIdx = stages.findIndex((s) => s.id === fromStageId);
    if (startIdx < 0) return null;
    for (let step = 1; step < stages.length; step++) {
      const candidate = stages[(startIdx + step) % stages.length];
      if (!isStageFullyReviewed(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  const scopedEntries = computed<DiffFileEntry[]>(() => {
    if (!selectedStage.value) return entries.value;
    const stagePaths = new Set(selectedStage.value.files.map((f) => f.path));
    return entries.value.filter((e) => stagePaths.has(e.path));
  });

  const scopedAdditions = computed(() => {
    if (!selectedStage.value) return totalAdditions.value;
    return scopedEntries.value.reduce((sum, e) => sum + e.additions, 0);
  });

  const scopedDeletions = computed(() => {
    if (!selectedStage.value) return totalDeletions.value;
    return scopedEntries.value.reduce((sum, e) => sum + e.deletions, 0);
  });

  function openRightPanel(tab: RightPanelTab) {
    rightPanelTab.value = tab;
    if (!settings.value.rightPanelOpen) {
      patchSettings({ rightPanelOpen: true });
    }
  }

  function toggleRightPanel() {
    patchSettings({ rightPanelOpen: !settings.value.rightPanelOpen });
  }

  function toggleLeftPanel() {
    patchSettings({ leftPanelOpen: !settings.value.leftPanelOpen });
  }

  function setPanelWidth(side: SidebarSide, widthPx: number) {
    const clamped = clampPanelWidthPx(side, widthPx);
    const key = side === "left" ? "leftPanelWidthPx" : "rightPanelWidthPx";
    if (settings.value[key] === clamped) return;
    patchSettings({ [key]: clamped });
  }

  function selectStage(stageId: string | null) {
    selectedStageId.value = stageId;
  }

  function toggleStageSelection(stageId: string) {
    selectedStageId.value = selectedStageId.value === stageId ? null : stageId;
  }

  const activeScheme = computed(() =>
    resolveScheme(
      settings.value.themeMode,
      settings.value.darkScheme,
      settings.value.lightScheme,
      prefersDark.value,
    ),
  );

  const reviewedCount = computed(
    () => entries.value.filter((e) => e.reviewStatus === "reviewed").length,
  );

  const draftComments = computed(() =>
    (session.value?.comments ?? []).filter((c) => c.status === "draft"),
  );

  const sourceLabel = computed(() => {
    const src = compareSource.value;
    const msg = messages.value.workspace;
    if (src.kind === "uncommitted") return msg.uncommittedSource;
    if (src.kind === "commit") return msg.commitSource(src.sha.slice(0, 7));
    return `${src.base}..${src.head}`;
  });

  function notify(message: string) {
    statusMessage.value = message;
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      statusMessage.value = "";
    }, 3500);
  }

  function syncResolvedLocale(resolved: UiLocale) {
    if (lastSyncedLocale === resolved) return;
    lastSyncedLocale = resolved;
    void syncAppLocale(resolved).catch(() => {
      // Non-Tauri preview
    });
  }

  function applyThemeAndTypography() {
    syncResolvedLocale(setLanguagePreference(settings.value.language));
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const scheme = activeScheme.value;
    root.style.colorScheme =
      settings.value.themeMode === "system" ? "light dark" : scheme.mode;
    for (const [key, val] of Object.entries(scheme.tokens)) {
      root.style.setProperty(key, val);
    }
    root.style.setProperty("--font-code", settings.value.fontFamily);
    root.style.setProperty("--font-code-size", `${settings.value.fontSizePx}px`);
    root.style.setProperty("--font-code-line-height", String(settings.value.lineHeight));
    root.style.setProperty("--code-tab-size", String(settings.value.tabSize));
    root.style.setProperty("--ui-zoom", String(settings.value.uiZoomPercent / 100));
  }

  async function refreshRecentRepos() {
    const seq = ++repoContextSeq;
    try {
      const valid = await pruneRecentRepos();
      if (seq !== repoContextSeq) return;
      if (!sameRecentRepoPaths(settings.value.recentRepos, valid)) {
        settings.value = { ...settings.value, recentRepos: valid };
      }
      if (
        repoContext.value &&
        !sameRecentRepoPaths(repoContext.value.recentRepos, valid)
      ) {
        repoContext.value = { ...repoContext.value, recentRepos: valid };
      }
    } catch {
      // Non-Tauri preview
    }
  }

  async function refreshRepoContext() {
    const current = repoContext.value;
    if (!current) return;
    const switchId = repoSwitchSeq;
    const seq = ++repoContextSeq;
    try {
      const next = await loadRepoContext(current.rootPath);
      if (switchId !== repoSwitchSeq || seq !== repoContextSeq) return;
      if (!sameRecentRepoPaths(settings.value.recentRepos, next.recentRepos)) {
        settings.value = { ...settings.value, recentRepos: next.recentRepos };
      }
      if (next.rootPath !== current.rootPath) return;
      repoContext.value = next;
    } catch {
      if (switchId === repoSwitchSeq && seq === repoContextSeq) {
        void refreshRecentRepos();
      }
    }
  }

  function handleWindowFocus() {
    const current = repoContext.value;
    if (current) {
      const switchId = repoSwitchSeq;
      const refsSeq = ++refsRequestSeq;
      void refreshRepoContext();
      void loadRefs(current.rootPath)
        .then((refList) => {
          if (switchId !== repoSwitchSeq || refsSeq !== refsRequestSeq) {
            return;
          }
          refs.value = refList;
        })
        .catch(() => {
          // Non-Tauri preview or unavailable repo
        });
    } else {
      void refreshRecentRepos();
    }
  }

  function handleLanguageChange() {
    syncResolvedLocale(refreshSystemLocale());
  }

  async function init() {
    if (typeof window !== "undefined") {
      mediaQueryList = window.matchMedia("(prefers-color-scheme: dark)");
      mediaChangeHandler = (ev: MediaQueryListEvent) => {
        prefersDark.value = ev.matches;
        applyThemeAndTypography();
      };
      mediaQueryList.addEventListener("change", mediaChangeHandler);
      window.addEventListener("focus", handleWindowFocus);
      window.addEventListener("languagechange", handleLanguageChange);
    }

    try {
      repoContextSeq += 1;
      settings.value = normalizeSettings(await getSettings());
    } catch {
      // Fallback to defaults if running outside Tauri
    }
    applyThemeAndTypography();

    try {
      unlistenWatcher = await listenRepoChanged(({ repoPath, gitChanged }) => {
        if (
          isSwitchingBranch ||
          !repoContext.value ||
          repoContext.value.rootPath !== repoPath
        ) {
          return;
        }
        if (compareSource.value.kind !== "uncommitted" && !gitChanged) {
          return;
        }
        if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
        refreshDebounceTimer = setTimeout(() => {
          void handleLiveRepoChange(gitChanged);
        }, 250);
      });
    } catch {
      // Non-Tauri preview
    }

    try {
      unlistenEnrichment = await listenDiffSummariesEnriched((payload) => {
        if (
          !repoContext.value ||
          repoContext.value.rootPath !== payload.repoPath ||
          compareSourceTargetKey(compareSource.value) !== payload.targetKey ||
          payload.updates.length === 0
        ) {
          return;
        }
        const byPath = new Map<string, EntryAstSummaryUpdate>();
        for (const upd of payload.updates) {
          byPath.set(upd.path, upd);
        }
        let anyChanged = false;
        const nextEntries = entries.value.map((entry) => {
          const upd = byPath.get(entry.path);
          if (!upd || upd.contentHash !== entry.contentHash) {
            return entry;
          }
          anyChanged = true;
          return {
            ...entry,
            changeBadge: upd.changeBadge,
            mechanical: upd.mechanical,
            changedDefinitions: upd.changedDefinitions,
          };
        });
        if (anyChanged) {
          entries.value = nextEntries;
        }
      });
    } catch {
      // Non-Tauri preview
    }

    // Check URL query params first (multi-window CLI launch), then backend launch target
    const params = new URLSearchParams(window.location.search);
    const queryRepo = params.get("repo");
    const queryRef = params.get("ref");
    if (queryRepo) {
      await openRepo(queryRepo, queryRef);
      return;
    }

    try {
      const target = await getLaunchTarget();
      if (target.repoPath) {
        await openRepo(target.repoPath, target.initialRefArg);
      }
    } catch {
      // Ready on welcome screen
    }
  }

  function dispose() {
    if (unlistenWatcher) {
      unlistenWatcher();
      unlistenWatcher = null;
    }
    if (unlistenEnrichment) {
      unlistenEnrichment();
      unlistenEnrichment = null;
    }
    if (mediaQueryList && mediaChangeHandler) {
      mediaQueryList.removeEventListener("change", mediaChangeHandler);
      mediaQueryList = null;
      mediaChangeHandler = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("languagechange", handleLanguageChange);
    }
    if (statusTimer) clearTimeout(statusTimer);
    if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
  }

  async function handleLiveRepoChange(gitChanged: boolean) {
    if (!repoContext.value) return;
    const switchId = repoSwitchSeq;
    const rootPath = repoContext.value.rootPath;
    const tasks: Promise<unknown>[] = [refreshEntries(true)];
    if (gitChanged) {
      const refsSeq = ++refsRequestSeq;
      tasks.push(
        refreshRepoContext(),
        Promise.all([
          loadCommits(rootPath).catch(() => commits.value),
          loadRefs(rootPath).catch(() => refs.value),
        ]).then(([commitList, refList]) => {
          if (switchId !== repoSwitchSeq) return;
          commits.value = commitList;
          if (refsSeq === refsRequestSeq) {
            refs.value = refList;
          }
        }),
      );
    }
    await Promise.all(tasks);
  }

  async function refreshRepo() {
    await handleLiveRepoChange(true);
  }

  function clearLoadedDiffs(onlyCode = false) {
    feedGeneration += 1;
    pathRequestSeq.clear();
    highPriorityQueue.clear();
    normalPriorityQueue.clear();
    inFlightPaths.clear();
    fileDiffsByPath.value = {};
    if (!onlyCode) {
      imageDiffsByPath.value = {};
      visiblePaths.clear();
    }
    loadingPaths.value = new Set();
    fileErrorsByPath.value = {};
  }

  function setPathVisible(path: string, visible: boolean) {
    if (visible) {
      visiblePaths.add(path);
    } else {
      visiblePaths.delete(path);
    }
  }

  function resetDiffState() {
    entries.value = [];
    feedResetVersion.value += 1;
    session.value = null;
    totalAdditions.value = 0;
    totalDeletions.value = 0;
    selectedFilePath.value = null;
    selectedStageId.value = null;
    searchQuery.value = "";
    if (fileFilter.value !== "unreviewed") {
      fileFilter.value = "all";
    }
    temporaryCodeViewPaths.value = new Set();
    explanationsByFile.value = {};
    clearLoadedDiffs();
  }

  async function runRepoTransition(options: {
    initialLabel: string;
    execute: () => Promise<{
      ctx: RepoContext;
      nextSource: CompareSource;
      scanLabel: string;
    }>;
    errorPrefix: string;
    onError?: () => void;
    blockWatcher?: boolean;
  }) {
    if (refreshDebounceTimer) {
      clearTimeout(refreshDebounceTimer);
      refreshDebounceTimer = null;
    }
    const switchId = ++repoSwitchSeq;
    const loadToken = ++contextLoadingSeq;
    if (options.blockWatcher) {
      isSwitchingBranch = true;
    }
    loadingContextLabel.value = options.initialLabel;
    isLoadingEntries.value = true;
    try {
      const { ctx, nextSource, scanLabel } = await options.execute();
      if (switchId !== repoSwitchSeq) return;
      if (refreshDebounceTimer) {
        clearTimeout(refreshDebounceTimer);
        refreshDebounceTimer = null;
      }

      repoContextSeq += 1;
      const refsSeq = ++refsRequestSeq;
      repoContext.value = ctx;
      if (!sameRecentRepoPaths(settings.value.recentRepos, ctx.recentRepos)) {
        settings.value = { ...settings.value, recentRepos: ctx.recentRepos };
      }
      compareSource.value = nextSource;
      commits.value = [];
      refs.value = [];
      resetDiffState();
      loadingContextLabel.value = scanLabel;

      // Load commits and refs in parallel with diff entries so git log doesn't block diff display
      const metaPromise = Promise.all([
        loadCommits(ctx.rootPath).catch(() => []),
        loadRefs(ctx.rootPath).catch(() => []),
      ]).then(([commitList, refList]) => {
        if (switchId !== repoSwitchSeq) return;
        commits.value = commitList;
        if (refsSeq === refsRequestSeq) {
          refs.value = refList;
        }
      });

      await refreshEntries(false);
      if (loadToken === contextLoadingSeq) {
        loadingContextLabel.value = null;
      }
      if (switchId === repoSwitchSeq && loadToken === contextLoadingSeq) {
        maybeAutoRunAiGrouping();
      }
      await metaPromise;
    } catch (err) {
      if (switchId === repoSwitchSeq) {
        options.onError?.();
        notify(`${options.errorPrefix}: ${formatError(err)}`);
      }
    } finally {
      if (options.blockWatcher) {
        isSwitchingBranch = false;
        if (refreshDebounceTimer) {
          clearTimeout(refreshDebounceTimer);
          refreshDebounceTimer = null;
        }
      }
      if (switchId === repoSwitchSeq) {
        if (loadToken === contextLoadingSeq) {
          loadingContextLabel.value = null;
        }
        isLoadingEntries.value = false;
      }
    }
  }

  async function openRepo(path: string, refArg?: string | null) {
    const repoName = path.replace(/\/+$/, "").split("/").pop() || path;
    const msg = getMessages().workspace;
    await runRepoTransition({
      initialLabel: msg.openingRepo(repoName),
      execute: async () => {
        const [ctx, parsedSource] = await invokeOpenRepo(path, refArg);
        return {
          ctx,
          nextSource: parsedSource ?? { kind: "uncommitted" },
          scanLabel: getMessages().workspace.scanningChanges(ctx.displayName),
        };
      },
      errorPrefix: msg.openRepoError,
      onError: () => {
        void refreshRecentRepos();
      },
    });
  }

  async function switchBranch(branch: string, isRemote = false) {
    const current = repoContext.value;
    if (!current || isSwitchingBranch) return;
    if (!isRemote && branch === current.currentBranch) return;
    const rootPath = current.rootPath;
    const msg = getMessages().workspace;
    await runRepoTransition({
      initialLabel: msg.switchingBranch(branch),
      execute: async () => {
        const ctx = await invokeSwitchBranch(rootPath, branch, isRemote);
        const nextSource: CompareSource =
          compareSource.value.kind === "commit"
            ? { kind: "uncommitted" }
            : compareSource.value;
        return {
          ctx,
          nextSource,
          scanLabel: getMessages().workspace.scanningChanges(ctx.currentBranch),
        };
      },
      errorPrefix: msg.switchBranchError,
      blockWatcher: true,
    });
  }

  async function browseAndOpenRepo() {
    const dir = await pickRepoDirectory();
    if (dir) {
      await openRepo(dir);
    }
  }

  async function setCompareSource(source: CompareSource) {
    const loadToken = ++contextLoadingSeq;
    const msg = getMessages().workspace;
    const label =
      source.kind === "uncommitted"
        ? msg.loadingUncommitted
        : source.kind === "commit"
          ? msg.loadingCommit(source.sha.slice(0, 7))
          : msg.loadingRange(source.base, source.head);
    compareSource.value = source;
    resetDiffState();
    loadingContextLabel.value = label;
    try {
      await refreshEntries(false);
      if (loadToken === contextLoadingSeq) {
        maybeAutoRunAiGrouping();
      }
    } finally {
      if (loadToken === contextLoadingSeq) {
        loadingContextLabel.value = null;
      }
    }
  }

  async function refreshEntries(preserveSelection: boolean) {
    if (!repoContext.value) return;
    const reqId = ++entriesRequestSeq;
    const prevEntriesByPath = new Map(entries.value.map((e) => [e.path, e]));
    isLoadingEntries.value = true;
    try {
      const res = await loadDiffEntries(repoContext.value.rootPath, compareSource.value);
      if (reqId !== entriesRequestSeq) return;
      entries.value = res.entries;
      session.value = res.session;
      totalAdditions.value = res.totalAdditions;
      totalDeletions.value = res.totalDeletions;
      if (selectedStageId.value && !selectedStage.value) {
        selectedStageId.value = null;
      }

      const nextPaths = new Set(res.entries.map((e) => e.path));

      if (!preserveSelection) {
        clearLoadedDiffs();
        selectedFilePath.value = null;
        return;
      }

      // Prune removed files from per-file caches
      const prunedFileDiffs: Record<string, FileDiffDetail> = {};
      for (const [p, detail] of Object.entries(fileDiffsByPath.value)) {
        if (nextPaths.has(p)) prunedFileDiffs[p] = detail;
      }
      fileDiffsByPath.value = prunedFileDiffs;

      const prunedImageDiffs: Record<string, ImageDiffDetail> = {};
      for (const [p, img] of Object.entries(imageDiffsByPath.value)) {
        if (nextPaths.has(p)) prunedImageDiffs[p] = img;
      }
      imageDiffsByPath.value = prunedImageDiffs;

      if (selectedFilePath.value && !nextPaths.has(selectedFilePath.value)) {
        selectedFilePath.value = res.entries[0]?.path ?? null;
      } else if (!selectedFilePath.value && res.entries.length > 0) {
        const firstUnreviewed = res.entries.find((e) => e.reviewStatus !== "reviewed");
        selectedFilePath.value = (firstUnreviewed ?? res.entries[0]).path;
      }

      // Incrementally reload only cached or visible files whose content or status changed
      const pathsToCheck = new Set<string>([
        ...Object.keys(prunedFileDiffs),
        ...Object.keys(prunedImageDiffs),
        ...visiblePaths,
      ]);
      if (selectedFilePath.value) {
        pathsToCheck.add(selectedFilePath.value);
      }

      let fileDiffsPruned = false;
      let imageDiffsPruned = false;
      for (const path of pathsToCheck) {
        const nextEntry = entriesByPath.value.get(path);
        if (!nextEntry) continue;
        const prevEntry = prevEntriesByPath.get(path);
        const loadAsImage = shouldLoadAsImage(nextEntry);
        const alreadyLoaded = loadAsImage
          ? path in prunedImageDiffs
          : path in prunedFileDiffs;
        const changed =
          !prevEntry ||
          prevEntry.contentHash !== nextEntry.contentHash ||
          prevEntry.reviewStatus !== nextEntry.reviewStatus ||
          prevEntry.isLarge !== nextEntry.isLarge;
        if (changed) {
          if (loadAsImage && path in prunedFileDiffs) {
            delete prunedFileDiffs[path];
            fileDiffsPruned = true;
          } else if (!loadAsImage && path in prunedImageDiffs) {
            delete prunedImageDiffs[path];
            imageDiffsPruned = true;
          }
        }
        if (!alreadyLoaded || changed) {
          ensureFileLoaded(path, { forceReload: true });
        }
      }
      if (fileDiffsPruned) fileDiffsByPath.value = { ...prunedFileDiffs };
      if (imageDiffsPruned) imageDiffsByPath.value = { ...prunedImageDiffs };
    } catch (err) {
      if (reqId === entriesRequestSeq) {
        notify(getMessages().workspace.diffLoadError(formatError(err)));
      }
    } finally {
      if (reqId === entriesRequestSeq) {
        isLoadingEntries.value = false;
      }
    }
  }

  async function executeFileLoad(path: string): Promise<void> {
    if (!repoContext.value) return;
    const entry = entriesByPath.value.get(path);
    if (!entry) return;

    const gen = feedGeneration;
    const seq = (pathRequestSeq.get(path) ?? 0) + 1;
    pathRequestSeq.set(path, seq);

    inFlightPaths.add(path);
    const nextLoading = new Set(loadingPaths.value);
    nextLoading.add(path);
    loadingPaths.value = nextLoading;

    if (path in fileErrorsByPath.value) {
      const copy = { ...fileErrorsByPath.value };
      delete copy[path];
      fileErrorsByPath.value = copy;
    }

    try {
      if (shouldLoadAsImage(entry)) {
        const img = await loadImageDiff(
          repoContext.value.rootPath,
          compareSource.value,
          entry.path,
          sinceLastReviewPaths.value.has(entry.path),
        );
        if (gen !== feedGeneration || pathRequestSeq.get(path) !== seq) return;
        imageDiffsByPath.value = {
          ...imageDiffsByPath.value,
          [path]: markRaw(img),
        };
      } else {
        const detail = await loadFileDiff({
          repoPath: repoContext.value.rootPath,
          source: compareSource.value,
          path: entry.path,
          engine: settings.value.diffEngine,
          ignoreWhitespace: settings.value.ignoreWhitespace,
          forceFullView: forcedFullViewPaths.value.has(entry.path),
          sinceLastReview: sinceLastReviewPaths.value.has(entry.path),
        });
        if (gen !== feedGeneration || pathRequestSeq.get(path) !== seq) return;
        fileDiffsByPath.value = {
          ...fileDiffsByPath.value,
          [path]: markRaw(detail),
        };
      }
    } catch (err) {
      if (gen === feedGeneration && pathRequestSeq.get(path) === seq) {
        fileErrorsByPath.value = {
          ...fileErrorsByPath.value,
          [path]: formatError(err),
        };
      }
    } finally {
      if (gen === feedGeneration && pathRequestSeq.get(path) === seq) {
        inFlightPaths.delete(path);
        const updated = new Set(loadingPaths.value);
        updated.delete(path);
        loadingPaths.value = updated;
      }
    }
  }

  function dequeueNextFileLoad(): {
    path: string;
    forceReload: boolean;
    priority: LoadPriority;
  } | null {
    const highEntry = highPriorityQueue.entries().next();
    if (!highEntry.done) {
      const [path, forceReload] = highEntry.value;
      highPriorityQueue.delete(path);
      return { path, forceReload, priority: "high" };
    }
    const normalEntry = normalPriorityQueue.entries().next();
    if (!normalEntry.done) {
      const [path, forceReload] = normalEntry.value;
      normalPriorityQueue.delete(path);
      return { path, forceReload, priority: "normal" };
    }
    return null;
  }

  function drainFileLoadQueue() {
    while (activeFileLoads < MAX_CONCURRENT_FILE_LOADS) {
      const item = dequeueNextFileLoad();
      if (!item) break;

      if (
        !item.forceReload &&
        item.priority === "normal" &&
        !visiblePaths.has(item.path) &&
        selectedFilePath.value !== item.path
      ) {
        continue;
      }

      activeFileLoads += 1;
      void executeFileLoad(item.path).finally(() => {
        activeFileLoads = Math.max(0, activeFileLoads - 1);
        drainFileLoadQueue();
      });
    }
  }

  function ensureFileLoaded(
    path: string,
    options?: {
      forceReload?: boolean;
      priority?: LoadPriority;
    },
  ): void {
    if (!repoContext.value) return;
    const entry = entriesByPath.value.get(path);
    if (!entry) return;

    const forceReload = Boolean(options?.forceReload);
    const priority: LoadPriority = options?.priority ?? "normal";

    const alreadyLoaded = shouldLoadAsImage(entry)
      ? path in imageDiffsByPath.value
      : path in fileDiffsByPath.value;
    if (!forceReload && (alreadyLoaded || inFlightPaths.has(path))) {
      return;
    }

    if (priority === "high") {
      const prevNormal = normalPriorityQueue.get(path) ?? false;
      normalPriorityQueue.delete(path);
      const prevHigh = highPriorityQueue.get(path) ?? false;
      highPriorityQueue.set(path, forceReload || prevHigh || prevNormal);
    } else if (highPriorityQueue.has(path)) {
      if (forceReload) {
        highPriorityQueue.set(path, true);
      }
    } else {
      const prevNormal = normalPriorityQueue.get(path) ?? false;
      normalPriorityQueue.set(path, forceReload || prevNormal);
    }
    drainFileLoadQueue();
  }

  function syncCachedDiffsAfterReviewChange(paths: string[]) {
    let nextFileDiffs: Record<string, FileDiffDetail> | null = null;
    let nextImageDiffs: Record<string, ImageDiffDetail> | null = null;

    for (const p of paths) {
      const detail = fileDiffsByPath.value[p];
      if (detail && (detail.isShowingSinceLastReview || detail.canShowSinceLastReview)) {
        if (!nextFileDiffs) nextFileDiffs = { ...fileDiffsByPath.value };
        if (detail.isShowingSinceLastReview) {
          delete nextFileDiffs[p];
        } else {
          nextFileDiffs[p] = markRaw({
            ...detail,
            canShowSinceLastReview: false,
            isShowingSinceLastReview: false,
          });
        }
      }
      const img = imageDiffsByPath.value[p];
      if (img && (img.isShowingSinceLastReview || img.canShowSinceLastReview)) {
        if (!nextImageDiffs) nextImageDiffs = { ...imageDiffsByPath.value };
        if (img.isShowingSinceLastReview) {
          delete nextImageDiffs[p];
        } else {
          nextImageDiffs[p] = markRaw({
            ...img,
            canShowSinceLastReview: false,
            isShowingSinceLastReview: false,
          });
        }
      }
    }

    if (nextFileDiffs) fileDiffsByPath.value = nextFileDiffs;
    if (nextImageDiffs) imageDiffsByPath.value = nextImageDiffs;
  }

  async function toggleFileReviewed(path: string): Promise<boolean | null> {
    const entry = entriesByPath.value.get(path);
    if (!entry) return null;
    const nextReviewed = entry.reviewStatus !== "reviewed";
    const ok = await setPathsReviewed([path], nextReviewed);
    return ok ? nextReviewed : null;
  }

  async function setPathsReviewed(
    paths: string[],
    reviewed: boolean,
  ): Promise<boolean> {
    if (!repoContext.value) return false;
    const reqRepoPath = repoContext.value.rootPath;
    const reqSource = compareSource.value;
    const reqTargetKey = workspaceTargetKey(repoContext.value, reqSource);
    const targetPaths = Array.from(new Set(paths)).filter((p) => {
      const entry = entriesByPath.value.get(p);
      if (!entry) return false;
      return !(reviewed && entry.autoAccepted && entry.reviewStatus === "reviewed");
    });
    if (targetPaths.length === 0) return false;

    try {
      const updatedSession =
        targetPaths.length === 1
          ? await setFileReviewed(
              reqRepoPath,
              reqSource,
              targetPaths[0],
              reviewed,
            )
          : await setFilesReviewed(
              reqRepoPath,
              reqSource,
              targetPaths,
              reviewed,
            );
      if (currentWorkspaceTarget.value !== reqTargetKey) return false;
      session.value = updatedSession;
      const targetSet = new Set(targetPaths);
      entries.value = entries.value.map((item) =>
        targetSet.has(item.path)
          ? {
              ...item,
              reviewStatus: reviewed ? "reviewed" : "unreviewed",
              autoAccepted: false,
              autoAcceptRuleName: null,
              autoAcceptRuleId: null,
            }
          : item,
      );
      if (reviewed) {
        for (const p of targetPaths) {
          sinceLastReviewPaths.value.delete(p);
        }
      }
      syncCachedDiffsAfterReviewChange(targetPaths);
      if (targetPaths.length > 1) {
        const msg = getMessages().workspace;
        notify(
          reviewed
            ? msg.markedReviewedCount(targetPaths.length)
            : msg.unmarkedReviewedCount(targetPaths.length),
        );
      }
      return true;
    } catch (err) {
      notify(getMessages().workspace.updateFileStatusError(formatError(err)));
      return false;
    }
  }

  async function saveAndApplySettings(
    next: AppSettings,
    options: {
      getSavedLabel: () => string;
      getErrorPrefix: () => string;
      clearTemporaryCodeViews?: boolean;
    },
  ) {
    const prevAutoRun = settings.value.aiCli.autoRunOnLoad;
    settingsSaveSeq += 1;
    try {
      settings.value = normalizeSettings(await saveSettings(next));
      if (
        options.clearTemporaryCodeViews &&
        temporaryCodeViewPaths.value.size > 0
      ) {
        temporaryCodeViewPaths.value = new Set();
      }
      applyThemeAndTypography();
      if (repoContext.value) {
        clearLoadedDiffs(true);
        await refreshEntries(true);
        if (!prevAutoRun && settings.value.aiCli.autoRunOnLoad) {
          maybeAutoRunAiGrouping();
        }
      }
      const autoCount = entries.value.filter(
        (e) => e.autoAccepted && e.reviewStatus === "reviewed",
      ).length;
      const savedLabel = options.getSavedLabel();
      notify(
        autoCount > 0
          ? getMessages().workspace.settingsSavedWithAuto(savedLabel, autoCount)
          : savedLabel,
      );
    } catch (err) {
      notify(`${options.getErrorPrefix()}: ${formatError(err)}`);
    }
  }

  async function updateSettings(next: AppSettings) {
    await saveAndApplySettings(next, {
      getSavedLabel: () => getMessages().workspace.settingsSaved,
      getErrorPrefix: () => getMessages().workspace.saveSettingsError,
    });
  }

  async function resetSettings() {
    await saveAndApplySettings(
      createDefaultSettings(settings.value.recentRepos),
      {
        getSavedLabel: () => getMessages().workspace.settingsReset,
        getErrorPrefix: () => getMessages().workspace.resetSettingsError,
        clearTemporaryCodeViews: true,
      },
    );
  }

  function patchSettings(patch: Partial<AppSettings>) {
    settingsSaveSeq += 1;
    settings.value = { ...settings.value, ...patch };
    void saveSettings(settings.value).catch(() => {});
  }

  async function setViewMode(mode: ViewMode) {
    if (settings.value.viewMode === mode) return;
    patchSettings({ viewMode: mode });
  }

  async function setUiZoom(nextPercent: number) {
    const clamped = Math.min(200, Math.max(75, Math.round(nextPercent)));
    if (settings.value.uiZoomPercent === clamped) return;
    const reqId = ++settingsSaveSeq;
    const next: AppSettings = { ...settings.value, uiZoomPercent: clamped };
    settings.value = next;
    applyThemeAndTypography();
    try {
      const saved = await saveSettings(next);
      if (reqId === settingsSaveSeq) {
        settings.value = normalizeSettings(saved);
        applyThemeAndTypography();
      }
    } catch {
      // Non-Tauri preview
    }
    notify(getMessages().workspace.uiZoomToast(clamped));
  }

  async function stepUiZoom(direction: 1 | -1) {
    const current = settings.value.uiZoomPercent;
    const target =
      direction === 1
        ? UI_ZOOM_STEPS.find((step) => step > current)
        : [...UI_ZOOM_STEPS].reverse().find((step) => step < current);
    if (target === undefined) return;
    await setUiZoom(target);
  }

  function toggleIgnoreWhitespace() {
    patchSettings({ ignoreWhitespace: !settings.value.ignoreWhitespace });
    clearLoadedDiffs(true);
    const targets = new Set<string>(visiblePaths);
    if (selectedFilePath.value) {
      targets.add(selectedFilePath.value);
    }
    for (const path of targets) {
      const entry = entriesByPath.value.get(path);
      if (!entry || shouldLoadAsImage(entry)) continue;
      ensureFileLoaded(path, { forceReload: true, priority: "normal" });
    }
  }

  function toggleCollapseImports() {
    patchSettings({ collapseImports: !settings.value.collapseImports });
  }

  function toggleWordWrap() {
    patchSettings({ wordWrap: !settings.value.wordWrap });
  }

  function isFileInPreview(path: string): boolean {
    const fileType = getPreviewFileType(path);
    if (!fileType || temporaryCodeViewPaths.value.has(path)) return false;
    return (
      settings.value.previewByFileType[fileType] ??
      defaultPreviewForFileType(fileType)
    );
  }

  function shouldLoadAsImage(entry: DiffFileEntry): boolean {
    if (!entry.isImage) return false;
    return getPreviewFileType(entry.path) !== "svg" || isFileInPreview(entry.path);
  }

  function toggleFilePreview(path: string) {
    const fileType = getPreviewFileType(path);
    if (!fileType) return;
    const nextEnabled = !isFileInPreview(path);

    if (temporaryCodeViewPaths.value.size > 0) {
      const nextTemp = new Set(temporaryCodeViewPaths.value);
      let changed = false;
      for (const tempPath of nextTemp) {
        if (getPreviewFileType(tempPath) === fileType) {
          nextTemp.delete(tempPath);
          changed = true;
        }
      }
      if (changed) {
        temporaryCodeViewPaths.value = nextTemp;
      }
    }

    if (settings.value.previewByFileType[fileType] !== nextEnabled) {
      patchSettings({
        previewByFileType: {
          ...settings.value.previewByFileType,
          [fileType]: nextEnabled,
        },
      });
    }

    if (fileType === "svg") {
      ensureFileLoaded(path, { forceReload: true, priority: "high" });
      const otherSvgPaths = new Set<string>([
        ...visiblePaths,
        ...Object.keys(nextEnabled ? fileDiffsByPath.value : imageDiffsByPath.value),
      ]);
      if (selectedFilePath.value) {
        otherSvgPaths.add(selectedFilePath.value);
      }
      otherSvgPaths.delete(path);
      for (const svgPath of otherSvgPaths) {
        if (getPreviewFileType(svgPath) === "svg") {
          ensureFileLoaded(svgPath, { forceReload: true, priority: "normal" });
        }
      }
    } else if (nextEnabled) {
      ensureFileLoaded(path, { priority: "high" });
    }
  }

  function showFileCodeTemporarily(path: string) {
    const fileType = getPreviewFileType(path);
    if (!fileType || !isFileInPreview(path)) return;
    const next = new Set(temporaryCodeViewPaths.value);
    next.add(path);
    temporaryCodeViewPaths.value = next;
    ensureFileLoaded(path, {
      forceReload: fileType === "svg",
      priority: "high",
    });
  }

  async function explainFileChange(
    path: string,
    options?: {
      startLine?: number | null;
      endLine?: number | null;
      snippet?: string | null;
      question?: string | null;
      forceRefresh?: boolean;
    },
  ) {
    if (!repoContext.value) return;
    const entry = entriesByPath.value.get(path);
    if (!entry) return;

    const startLine = options?.startLine ?? null;
    const endLine = options?.endLine ?? null;
    const snippet = options?.snippet ?? null;
    const question = options?.question ?? null;
    const ai = settings.value.aiCli;
    const aiLocale = resolveAiLocale(ai.language, getLocale());
    const explainModel =
      ai.preset === "codex"
        ? (ai.codexExplainModel || ai.codexModel || null)
        : (ai.explainModel || ai.model || null);
    const explainEffort =
      ai.preset === "codex"
        ? (ai.codexExplainEffort || ai.codexEffort || null)
        : (ai.explainEffort || ai.effort || null);
    const key = JSON.stringify([
      path,
      entry.contentHash,
      startLine,
      endLine,
      snippet,
      question,
      ai.preset,
      explainModel,
      explainEffort,
      aiLocale,
    ]);

    const existing = explanationsByFile.value[path];
    if (
      !options?.forceRefresh &&
      existing &&
      existing.key === key &&
      (existing.loading || existing.result)
    ) {
      if (existing.result && existing.collapsed) {
        explanationsByFile.value = {
          ...explanationsByFile.value,
          [path]: { ...existing, collapsed: false },
        };
      }
      return;
    }

    const reqRepoPath = repoContext.value.rootPath;
    const reqSource = compareSource.value;
    const reqTargetKey = workspaceTargetKey(repoContext.value, reqSource);
    const requestId = ++explainRequestSeq;

    const setState = (
      patch: Pick<FileExplanationState, "loading" | "result" | "error">,
    ) => {
      explanationsByFile.value = {
        ...explanationsByFile.value,
        [path]: {
          key,
          requestId,
          startLine,
          endLine,
          snippet,
          question,
          collapsed: false,
          ...patch,
        },
      };
    };

    setState({
      loading: true,
      result: existing?.key === key ? existing.result : null,
      error: null,
    });

    try {
      const result = await runAiExplain({
        repoPath: reqRepoPath,
        source: reqSource,
        path,
        startLine,
        endLine,
        snippet,
        question,
        locale: aiLocale,
      });
      if (
        currentWorkspaceTarget.value !== reqTargetKey ||
        explanationsByFile.value[path]?.requestId !== requestId
      ) {
        return;
      }
      setState({ loading: false, result, error: null });
    } catch (err) {
      if (
        currentWorkspaceTarget.value !== reqTargetKey ||
        explanationsByFile.value[path]?.requestId !== requestId
      ) {
        return;
      }
      setState({ loading: false, result: null, error: formatError(err) });
    }
  }

  function toggleExplanationCollapsed(path: string) {
    const existing = explanationsByFile.value[path];
    if (!existing) return;
    explanationsByFile.value = {
      ...explanationsByFile.value,
      [path]: { ...existing, collapsed: !existing.collapsed },
    };
  }

  function closeExplanation(path: string) {
    if (!(path in explanationsByFile.value)) return;
    const copy = { ...explanationsByFile.value };
    delete copy[path];
    explanationsByFile.value = copy;
  }

  async function openFileInEditor(path: string, line?: number | null) {
    if (!repoContext.value) return;
    try {
      await invokeOpenInEditor(repoContext.value.rootPath, path, line ?? null);
    } catch (err) {
      notify(formatError(err));
    }
  }

  async function copyFileLocation(path: string, line?: number | null) {
    const text = line != null ? `${path}:${line}` : path;
    try {
      await copyTextToClipboard(text);
      notify(getMessages().workspace.copiedToast(text));
    } catch (err) {
      notify(getMessages().workspace.copyFailedToast(formatError(err)));
    }
  }

  function revealMechanicalDiff(path: string) {
    expandedMechanicalPaths.value.add(path);
  }

  async function forceShowLargeFile(path: string) {
    forcedFullViewPaths.value.add(path);
    await ensureFileLoaded(path, { forceReload: true, priority: "high" });
  }

  async function toggleSinceLastReview(path: string) {
    if (sinceLastReviewPaths.value.has(path)) {
      sinceLastReviewPaths.value.delete(path);
    } else {
      sinceLastReviewPaths.value.add(path);
    }
    const entry = entriesByPath.value.get(path);
    if (entry) {
      if (shouldLoadAsImage(entry) && path in fileDiffsByPath.value) {
        const copy = { ...fileDiffsByPath.value };
        delete copy[path];
        fileDiffsByPath.value = copy;
      } else if (!shouldLoadAsImage(entry) && path in imageDiffsByPath.value) {
        const copy = { ...imageDiffsByPath.value };
        delete copy[path];
        imageDiffsByPath.value = copy;
      }
    }
    await ensureFileLoaded(path, { forceReload: true, priority: "high" });
  }

  async function saveReviewComment(comment: ReviewComment) {
    if (!repoContext.value) return;
    const reqRepoPath = repoContext.value.rootPath;
    const reqSource = compareSource.value;
    const reqTargetKey = workspaceTargetKey(repoContext.value, reqSource);
    try {
      const updated = await upsertComment(reqRepoPath, reqSource, comment);
      if (currentWorkspaceTarget.value !== reqTargetKey) return;
      session.value = updated;
      notify(getMessages().workspace.commentSaved);
    } catch (err) {
      notify(getMessages().workspace.commentSaveError(formatError(err)));
    }
  }

  async function deleteReviewComment(commentId: string) {
    if (!repoContext.value) return;
    const reqRepoPath = repoContext.value.rootPath;
    const reqSource = compareSource.value;
    const reqTargetKey = workspaceTargetKey(repoContext.value, reqSource);
    try {
      const updated = await deleteComment(reqRepoPath, reqSource, commentId);
      if (currentWorkspaceTarget.value !== reqTargetKey) return;
      session.value = updated;
      notify(getMessages().workspace.commentDeleted);
    } catch (err) {
      notify(getMessages().workspace.commentDeleteError(formatError(err)));
    }
  }

  async function updateCommentsStatus(commentIds: string[], status: CommentStatus) {
    if (!repoContext.value || commentIds.length === 0) return;
    const reqRepoPath = repoContext.value.rootPath;
    const reqSource = compareSource.value;
    const reqTargetKey = workspaceTargetKey(repoContext.value, reqSource);
    try {
      const updated = await invokeUpdateCommentsStatus(
        reqRepoPath,
        reqSource,
        commentIds,
        status,
      );
      if (currentWorkspaceTarget.value !== reqTargetKey) return;
      session.value = updated;
    } catch (err) {
      notify(getMessages().workspace.commentsUpdateError(formatError(err)));
    }
  }

  async function clearComments() {
    if (!repoContext.value || (session.value?.comments.length ?? 0) === 0) return;
    const reqRepoPath = repoContext.value.rootPath;
    const reqSource = compareSource.value;
    const reqTargetKey = workspaceTargetKey(repoContext.value, reqSource);
    try {
      const updated = await invokeClearComments(reqRepoPath, reqSource);
      if (currentWorkspaceTarget.value !== reqTargetKey) return;
      session.value = updated;
      notify(getMessages().workspace.commentsCleared);
    } catch (err) {
      notify(getMessages().workspace.commentsClearError(formatError(err)));
    }
  }

  async function resetSession() {
    if (!repoContext.value) return;
    const reqRepoPath = repoContext.value.rootPath;
    const reqSource = compareSource.value;
    const reqTargetKey = workspaceTargetKey(repoContext.value, reqSource);
    sessionResetEpochs.set(
      reqTargetKey,
      (sessionResetEpochs.get(reqTargetKey) ?? 0) + 1,
    );
    if (reqTargetKey in aiErrorsByTarget.value) {
      const nextErrors = { ...aiErrorsByTarget.value };
      delete nextErrors[reqTargetKey];
      aiErrorsByTarget.value = nextErrors;
    }
    try {
      const reset = await resetReviewSession(reqRepoPath, reqSource);
      if (currentWorkspaceTarget.value !== reqTargetKey) return;
      session.value = reset;
      selectedStageId.value = null;
      sinceLastReviewPaths.value = new Set();
      expandedMechanicalPaths.value = new Set();
      temporaryCodeViewPaths.value = new Set();
      explanationsByFile.value = {};
      clearLoadedDiffs();
      feedResetVersion.value += 1;
      await refreshEntries(false);
      notify(getMessages().workspace.sessionReset);
    } catch (err) {
      notify(getMessages().workspace.sessionResetError(formatError(err)));
    }
  }

  function maybeAutoRunAiGrouping() {
    if (!settings.value.aiCli.autoRunOnLoad || !repoContext.value) {
      return;
    }
    if (activeAiGrouping.value) {
      openRightPanel("ai");
      return;
    }
    if (groupingCandidateEntries.value.length === 0) {
      return;
    }
    openRightPanel("ai");
    if (!isRunningAi.value) {
      void triggerAiGrouping();
    }
  }

  async function triggerAiGrouping(): Promise<AiGroupingResult | null> {
    if (!repoContext.value || groupingCandidateEntries.value.length === 0) {
      return null;
    }
    const reqRepoPath = repoContext.value.rootPath;
    const reqSource = compareSource.value;
    const reqTargetKey = workspaceTargetKey(repoContext.value, reqSource);
    if (inFlightAiTargets.value.has(reqTargetKey)) return null;

    const reqEpoch = sessionResetEpochs.get(reqTargetKey) ?? 0;
    const reqEntries = groupingCandidateEntries.value;
    const includeFullDiff = settings.value.aiCli.includeFullDiff;
    const aiLocale = resolveAiLocale(settings.value.aiCli.language, getLocale());

    const nextInFlight = new Set(inFlightAiTargets.value);
    nextInFlight.add(reqTargetKey);
    inFlightAiTargets.value = nextInFlight;

    if (reqTargetKey in aiErrorsByTarget.value) {
      const nextErrors = { ...aiErrorsByTarget.value };
      delete nextErrors[reqTargetKey];
      aiErrorsByTarget.value = nextErrors;
    }

    try {
      const result = await runAiGrouping(
        reqRepoPath,
        reqSource,
        reqEntries,
        includeFullDiff,
        aiLocale,
      );
      const isSameEpoch = (sessionResetEpochs.get(reqTargetKey) ?? 0) === reqEpoch;
      if (
        currentWorkspaceTarget.value === reqTargetKey &&
        isSameEpoch &&
        session.value
      ) {
        session.value = { ...session.value, aiGrouping: result };
        if (selectedStageId.value && !selectedStage.value) {
          selectedStageId.value = null;
        }
        const stageCount =
          activeAiGrouping.value?.stages.length ?? result.stages.length;
        notify(getMessages().workspace.stagesGenerated(stageCount));
      }
      return result;
    } catch (err) {
      const isSameEpoch = (sessionResetEpochs.get(reqTargetKey) ?? 0) === reqEpoch;
      if (isSameEpoch) {
        aiErrorsByTarget.value = {
          ...aiErrorsByTarget.value,
          [reqTargetKey]: formatError(err),
        };
      }
      return null;
    } finally {
      if (inFlightAiTargets.value.has(reqTargetKey)) {
        const updated = new Set(inFlightAiTargets.value);
        updated.delete(reqTargetKey);
        inFlightAiTargets.value = updated;
      }
    }
  }

  return {
    settings,
    activeScheme,
    repoContext,
    compareSource,
    sourceLabel,
    commits,
    refs,
    entries,
    scopedEntries,
    commentedPaths,
    groupingCandidateEntries,
    totalAdditions,
    totalDeletions,
    scopedAdditions,
    scopedDeletions,
    session,
    activeAiGrouping,
    rightPanelTab,
    selectedStageId,
    selectedStage,
    selectedStageNumber,
    nextStage,
    selectedFilePath,
    feedResetVersion,
    fileDiffsByPath,
    imageDiffsByPath,
    loadingPaths,
    fileErrorsByPath,
    reviewedCount,
    draftComments,
    expandedMechanicalPaths,
    explanationsByFile,
    fileFilter,
    searchQuery,
    isLoadingEntries,
    loadingContextLabel,
    isRunningAi,
    aiError,
    statusMessage,
    notify,
    init,
    dispose,
    openRepo,
    switchBranch,
    browseAndOpenRepo,
    setCompareSource,
    refreshRepo,
    ensureFileLoaded,
    setPathVisible,
    toggleFileReviewed,
    setPathsReviewed,
    updateSettings,
    resetSettings,
    setViewMode,
    setUiZoom,
    stepUiZoom,
    toggleIgnoreWhitespace,
    toggleCollapseImports,
    toggleWordWrap,
    isFileInPreview,
    toggleFilePreview,
    showFileCodeTemporarily,
    explainFileChange,
    toggleExplanationCollapsed,
    closeExplanation,
    openFileInEditor,
    copyFileLocation,
    revealMechanicalDiff,
    forceShowLargeFile,
    toggleSinceLastReview,
    saveReviewComment,
    deleteReviewComment,
    updateCommentsStatus,
    clearComments,
    resetSession,
    openRightPanel,
    toggleRightPanel,
    toggleLeftPanel,
    setPanelWidth,
    selectStage,
    toggleStageSelection,
    findNextUnreviewedStage,
    triggerAiGrouping,
  };
}
