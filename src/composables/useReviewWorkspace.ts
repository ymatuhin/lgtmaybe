import defaultRules from "../defaultAutoAcceptRules.json";
import { computed, markRaw, ref, shallowRef } from "vue";
import type { UnlistenFn } from "@tauri-apps/api/event";

import {
  copyTextToClipboard,
  formatError,
  getLaunchTarget,
  getSettings,
  listenDiffSummariesEnriched,
  listenRepoChanged,
  loadCommits,
  loadDiffEntries,
  loadFileDiff,
  loadImageDiff,
  loadRangeCommits,
  loadRefs,
  loadRepoContext,
  openInEditor as invokeOpenInEditor,
  openRepo as invokeOpenRepo,
  pickRepoDirectory,
  pruneRecentRepos,
  resetReviewSession,
  saveSettings,
  setFileReviewed,
  setFilesReviewed,
  syncAppLocale,
} from "../api/tauri";
import {
  getMessages,
  messages,
  refreshSystemLocale,
  setLanguagePreference,
} from "../i18n";
import { resolveScheme } from "../themes/schemes";
import { type FileFilter } from "../utils/fileTree";
import type {
  AppSettings,
  AutoAcceptRule,
  CommitEntry,
  CompareSource,
  DiffFileEntry,
  DiffSide,
  EntryAstSummaryUpdate,
  FileDiffDetail,
  GitRefEntry,
  ImageDiffDetail,
  MarkdownPreviewMode,
  RecentRepo,
  RepoContext,
  ReviewContext,
  ReviewSession,
  ReviewStage,
  UiLocale,
  ViewMode,
} from "../types/ipc";

export type PreviewFileType = "markdown" | "svg";

export interface RangeOrigin {
  base: string;
  head: string;
  mergeBase?: boolean;
  commits: CommitEntry[];
}

export function getPreviewFileType(path: string): PreviewFileType | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".svg")) return "svg";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  return null;
}

function defaultPreviewForFileType(fileType: PreviewFileType): boolean {
  return fileType === "svg";
}

function defaultMarkdownPreviewMode(viewMode: ViewMode): MarkdownPreviewMode {
  return viewMode === "split" ? "split" : "after";
}

export function formatFileLocation(
  path: string,
  startLine?: number | null,
  endLine?: number | null,
  side?: DiffSide | null,
): string {
  if (startLine == null) return path;
  const base =
    endLine != null && endLine !== startLine
      ? `${path}:${startLine}-${endLine}`
      : `${path}:${startLine}`;
  return side === "before" ? `${base} (old)` : base;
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
  rangeMergeBase: false,
  wordWrap: true,
  compactSplit: false,
  leftPanelOpen: true,
  leftPanelWidthPx: PANEL_WIDTH_BOUNDS.left.default,
  rightPanelWidthPx: PANEL_WIDTH_BOUNDS.right.default,
  previewByFileType: {},
  markdownPreviewMode: null,
  largeFileLineLimit: 5000,
  largeFileByteLimit: 1048576,
  autoAcceptRules: createDefaultAutoAcceptRules(),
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
    editor: { ...DEFAULT_SETTINGS.editor },
    recentRepos: recentRepos.map((repo) => ({ ...repo })),
  };
}

export const OUTSIDE_STAGES_ID = "__outside_stages__";

export function getOutsideStageEntries(
  entries: DiffFileEntry[],
  reviewContext: ReviewContext | null,
): DiffFileEntry[] {
  if (!reviewContext || reviewContext.stages.length === 0) {
    return [];
  }
  const stagedPaths = new Set<string>();
  for (const stage of reviewContext.stages) {
    for (const file of stage.files) {
      stagedPaths.add(file.path);
    }
  }
  return entries.filter(
    (entry) =>
      !stagedPaths.has(entry.path) &&
      !(entry.autoAccepted && entry.reviewStatus === "reviewed"),
  );
}

const MAX_CONCURRENT_FILE_LOADS = 4;

type LoadPriority = "high" | "normal";

function compareSourceTargetKey(source: CompareSource): string {
  if (source.kind === "uncommitted") {
    if (source.scope === "staged") return "uncommitted:staged";
    if (source.scope === "worktree") return "uncommitted:worktree";
    return "uncommitted";
  }
  if (source.kind === "commit") return `commit:${source.sha}`;
  return source.mergeBase
    ? `range:${source.base}...${source.head}`
    : `range:${source.base}..${source.head}`;
}

function matchesSessionTargetKey(
  targetKey: string | undefined,
  source: CompareSource,
  headSha: string | null,
): boolean {
  const baseKey = compareSourceTargetKey(source);
  if (source.kind === "uncommitted") {
    return (
      targetKey === baseKey ||
      targetKey === `${baseKey}:${headSha || "unborn"}`
    );
  }
  return targetKey === baseKey;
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
    rangeMergeBase: raw.rangeMergeBase ?? DEFAULT_SETTINGS.rangeMergeBase,
    wordWrap: raw.wordWrap ?? DEFAULT_SETTINGS.wordWrap,
    compactSplit: raw.compactSplit ?? DEFAULT_SETTINGS.compactSplit,
    leftPanelWidthPx: clampPanelWidthPx("left", raw.leftPanelWidthPx),
    rightPanelWidthPx: clampPanelWidthPx("right", raw.rightPanelWidthPx),
    previewByFileType: { ...(raw.previewByFileType ?? {}) },
    markdownPreviewMode:
      raw.markdownPreviewMode === "after" || raw.markdownPreviewMode === "split"
        ? raw.markdownPreviewMode
        : null,
    editor: {
      ...DEFAULT_SETTINGS.editor,
      ...(raw.editor ?? {}),
    },
  };
}

function sameRecentRepoPaths(a: RecentRepo[], b: RecentRepo[]): boolean {
  return a.length === b.length && a.every((item, idx) => item.path === b[idx]?.path);
}

function entryVersionKey(
  entry: Pick<DiffFileEntry, "beforeHash" | "contentHash">,
): string {
  return `${entry.beforeHash ?? ""}\0${entry.contentHash}`;
}

function hasEntryDiffChanged(prev: DiffFileEntry, next: DiffFileEntry): boolean {
  return (
    prev.contentHash !== next.contentHash ||
    prev.beforeHash !== next.beforeHash ||
    prev.status !== next.status ||
    prev.oldPath !== next.oldPath ||
    prev.additions !== next.additions ||
    prev.deletions !== next.deletions ||
    prev.beforeSizeBytes !== next.beforeSizeBytes ||
    prev.afterSizeBytes !== next.afterSizeBytes ||
    prev.reviewStatus !== next.reviewStatus ||
    prev.isBinary !== next.isBinary ||
    prev.isImage !== next.isImage ||
    prev.isLarge !== next.isLarge ||
    prev.isMinified !== next.isMinified
  );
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
  const rangeCommits = ref<CommitEntry[]>([]);
  const isLoadingRangeCommits = ref(false);
  const rangeOrigin = ref<RangeOrigin | null>(null);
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

  // Sidebar filter toggles & right panel UI state
  const fileFilter = ref<FileFilter>("all");
  const searchQuery = ref("");
  const selectedStageId = ref<string | null>(null);
  const isRightPanelOpen = ref(false);

  // Loading & error states
  const isLoadingEntries = ref(false);
  const loadingContextLabel = ref<string | null>(null);
  const statusMessage = ref("");

  let statusTimer: ReturnType<typeof setTimeout> | null = null;
  let unlistenWatcher: UnlistenFn | null = null;
  let unlistenEnrichment: UnlistenFn | null = null;
  let refreshDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingGitChanged = false;
  let mediaQueryList: MediaQueryList | null = null;
  let mediaChangeHandler: ((ev: MediaQueryListEvent) => void) | null = null;
  let entriesRequestSeq = 0;
  let repoSwitchSeq = 0;
  let repoContextSeq = 0;
  let refsRequestSeq = 0;
  let rangeCommitsSeq = 0;
  let contextLoadingSeq = 0;
  let feedGeneration = 0;
  const pathRequestSeq = new Map<string, number>();
  const seenUpdatedVersions = new Map<string, string>();
  let settingsSaveSeq = 0;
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

  function matchesActiveTargetKey(targetKey: string | undefined): boolean {
    if (!targetKey) return false;
    const baseKey = compareSourceTargetKey(compareSource.value);
    if (compareSource.value.kind === "uncommitted") {
      const sessionKey = session.value?.targetKey;
      const matchesLoadedSession = Boolean(
        sessionKey &&
          (sessionKey === baseKey ||
            (sessionKey.startsWith(`${baseKey}:`) &&
              !sessionKey.slice(baseKey.length + 1).includes(":"))) &&
          targetKey === sessionKey,
      );
      return (
        matchesLoadedSession ||
        matchesSessionTargetKey(
          targetKey,
          compareSource.value,
          repoContext.value?.headSha ?? null,
        )
      );
    }
    return matchesSessionTargetKey(targetKey, compareSource.value, null);
  }

  const activeReviewContext = computed<ReviewContext | null>(() => {
    const ctx = session.value?.reviewContext;
    if (!repoContext.value || !ctx || entries.value.length === 0) {
      return null;
    }
    if (
      !matchesSessionTargetKey(
        session.value?.targetKey,
        compareSource.value,
        repoContext.value.headSha ?? null,
      )
    ) {
      return null;
    }
    const existing = entriesByPath.value;
    const stages: ReviewStage[] = [];
    for (const stage of ctx.stages) {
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
    const summary = ctx.summary?.trim() || null;
    if (!summary && stages.length === 0) {
      return null;
    }
    return { ...ctx, summary, stages };
  });

  const outsideStageEntries = computed<DiffFileEntry[]>(() =>
    getOutsideStageEntries(entries.value, activeReviewContext.value),
  );

  const outsideStage = computed<ReviewStage | null>(() => {
    const list = outsideStageEntries.value;
    if (list.length === 0 || !activeReviewContext.value) return null;
    return {
      id: OUTSIDE_STAGES_ID,
      title: messages.value.reviewContext.outsideStagesLabel,
      description: "",
      order: activeReviewContext.value.stages.length + 1,
      files: list.map((entry) => ({
        path: entry.path,
        note: null,
        symbol: null,
      })),
    };
  });

  const selectedStageIndex = computed<number>(() => {
    if (
      !selectedStageId.value ||
      selectedStageId.value === OUTSIDE_STAGES_ID ||
      !activeReviewContext.value
    ) {
      return -1;
    }
    return activeReviewContext.value.stages.findIndex(
      (s) => s.id === selectedStageId.value,
    );
  });

  const selectedStage = computed<ReviewStage | null>(() => {
    if (selectedStageId.value === OUTSIDE_STAGES_ID) {
      return outsideStage.value;
    }
    return selectedStageIndex.value >= 0
      ? (activeReviewContext.value?.stages[selectedStageIndex.value] ?? null)
      : null;
  });

  const selectedStageNumber = computed<number | null>(() =>
    selectedStageIndex.value >= 0 ? selectedStageIndex.value + 1 : null,
  );

  const nextStage = computed<ReviewStage | null>(() => {
    if (selectedStageIndex.value < 0 || !activeReviewContext.value) return null;
    return activeReviewContext.value.stages[selectedStageIndex.value + 1] ?? null;
  });

  const reviewNotesByPath = computed<Map<string, string[]>>(() => {
    const map = new Map<string, string[]>();
    const ctx = activeReviewContext.value;
    if (!ctx || selectedStage.value?.id === OUTSIDE_STAGES_ID) return map;
    const stages = selectedStage.value ? [selectedStage.value] : ctx.stages;
    for (const stage of stages) {
      for (const file of stage.files) {
        const note = file.note?.trim();
        if (!note) continue;
        const existing = map.get(file.path);
        if (existing) {
          if (!existing.includes(note)) existing.push(note);
        } else {
          map.set(file.path, [note]);
        }
      }
    }
    return map;
  });

  function isStageFullyReviewed(stage: ReviewStage): boolean {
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

  function findNextUnreviewedStage(fromStageId: string): ReviewStage | null {
    const stages = activeReviewContext.value?.stages;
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

  function toggleRightPanel() {
    isRightPanelOpen.value = !isRightPanelOpen.value;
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

  const sourceLabel = computed(() => {
    const src = compareSource.value;
    const msg = messages.value.workspace;
    if (src.kind === "uncommitted") {
      if (src.scope === "staged") return msg.uncommittedStagedSource;
      if (src.scope === "worktree") return msg.uncommittedWorktreeSource;
      return msg.uncommittedSource;
    }
    if (src.kind === "commit") return msg.commitSource(src.sha.slice(0, 7));
    return src.mergeBase ? `${src.base}...${src.head}` : `${src.base}..${src.head}`;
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

  async function refreshRepoContext(): Promise<{
    changedHeadOrBranch: boolean;
    rootPath: string;
  } | null> {
    const current = repoContext.value;
    if (!current) return null;
    const switchId = repoSwitchSeq;
    const seq = ++repoContextSeq;
    try {
      const next = await loadRepoContext(current.rootPath);
      if (switchId !== repoSwitchSeq || seq !== repoContextSeq) return null;
      if (!sameRecentRepoPaths(settings.value.recentRepos, next.recentRepos)) {
        settings.value = { ...settings.value, recentRepos: next.recentRepos };
      }
      if (next.rootPath !== current.rootPath) return null;
      const changedHeadOrBranch =
        next.headSha !== current.headSha ||
        next.currentBranch !== current.currentBranch;
      repoContext.value = next;
      return { changedHeadOrBranch, rootPath: next.rootPath };
    } catch {
      if (switchId === repoSwitchSeq && seq === repoContextSeq) {
        void refreshRecentRepos();
      }
      return null;
    }
  }

  function handleWindowFocus() {
    const current = repoContext.value;
    if (current) {
      const switchId = repoSwitchSeq;
      const refsSeq = ++refsRequestSeq;
      void refreshRepoContext().then((res) => {
        if (
          !res ||
          !res.changedHeadOrBranch ||
          switchId !== repoSwitchSeq
        ) {
          return;
        }
        void refreshEntries(true);
        if (compareSource.value.kind === "range") {
          void refreshRangeCommits(res.rootPath, compareSource.value);
        }
        void loadCommits(res.rootPath)
          .then((commitList) => {
            if (switchId !== repoSwitchSeq) return;
            commits.value = commitList;
          })
          .catch(() => {
            // Non-Tauri preview or unavailable repo
          });
      });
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
          !repoContext.value ||
          repoContext.value.rootPath !== repoPath
        ) {
          return;
        }
        if (
          (compareSource.value.kind !== "uncommitted" ||
            compareSource.value.scope === "staged") &&
          !gitChanged
        ) {
          return;
        }
        pendingGitChanged = pendingGitChanged || gitChanged;
        if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
        refreshDebounceTimer = setTimeout(() => {
          const hadGitChange = pendingGitChanged;
          pendingGitChanged = false;
          refreshDebounceTimer = null;
          void handleLiveRepoChange(hadGitChange);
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
          !matchesActiveTargetKey(payload.targetKey) ||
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
          if (
            !upd ||
            upd.contentHash !== entry.contentHash ||
            (upd.beforeHash && entry.beforeHash && upd.beforeHash !== entry.beforeHash)
          ) {
            return entry;
          }
          const existingRec = session.value?.reviewedFiles?.[entry.path];
          const hasManualReview = Boolean(existingRec && !existingRec.autoAccepted);
          const isManuallyUnreviewed =
            session.value?.manuallyUnreviewedHashes?.[entry.path] === entry.contentHash;
          const canAutoAccept =
            Boolean(upd.autoAccepted) &&
            entry.reviewStatus === "unreviewed" &&
            !isManuallyUnreviewed &&
            !hasManualReview;
          anyChanged = true;
          return {
            ...entry,
            changeBadge: upd.changeBadge,
            mechanical: upd.mechanical,
            changedDefinitions: upd.changedDefinitions,
            ...(canAutoAccept
              ? {
                  reviewStatus: "reviewed" as const,
                  autoAccepted: true,
                  autoAcceptRuleId: upd.autoAcceptRuleId ?? null,
                  autoAcceptRuleName: upd.autoAcceptRuleName ?? null,
                }
              : {}),
          };
        });
        if (anyChanged) {
          entries.value = nextEntries;
          if (selectedStageId.value && !selectedStage.value) {
            selectedStageId.value = null;
          }
        }
      });
    } catch {
      // Non-Tauri preview
    }

    // Check URL query params first (multi-window CLI launch), then backend launch target
    const params = new URLSearchParams(window.location.search);
    const queryRepo = params.get("repo");
    const queryRef = params.get("ref");
    const queryContext = params.get("context");
    if (queryRepo) {
      await openRepo(queryRepo, queryRef, queryContext);
      return;
    }

    try {
      const target = await getLaunchTarget();
      if (target.repoPath) {
        await openRepo(
          target.repoPath,
          target.initialRefArg,
          target.contextPath,
        );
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
    pendingGitChanged = false;
  }

  async function refreshRangeCommits(
    rootPath: string,
    source: CompareSource,
  ): Promise<void> {
    if (source.kind !== "range") {
      rangeCommitsSeq += 1;
      rangeCommits.value = [];
      isLoadingRangeCommits.value = false;
      return;
    }
    const seq = ++rangeCommitsSeq;
    isLoadingRangeCommits.value = true;
    const list = await loadRangeCommits(
      rootPath,
      source.base,
      source.head,
      Boolean(source.mergeBase),
    ).catch(() => []);
    if (seq !== rangeCommitsSeq || repoContext.value?.rootPath !== rootPath) {
      return;
    }
    rangeCommits.value = list;
    isLoadingRangeCommits.value = false;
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
      if (compareSource.value.kind === "range") {
        tasks.push(refreshRangeCommits(rootPath, compareSource.value));
      }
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
    expandedMechanicalPaths.value = new Set();
    forcedFullViewPaths.value = new Set();
    sinceLastReviewPaths.value = new Set();
    temporaryCodeViewPaths.value = new Set();
    seenUpdatedVersions.clear();
    clearLoadedDiffs();
  }

  function applySeenUpdatedVersions(rawEntries: DiffFileEntry[]): DiffFileEntry[] {
    const currentPaths = new Set(rawEntries.map((e) => e.path));
    for (const path of seenUpdatedVersions.keys()) {
      if (!currentPaths.has(path)) {
        seenUpdatedVersions.delete(path);
      }
    }
    return rawEntries.map((entry) => {
      if (entry.reviewStatus !== "updated") {
        seenUpdatedVersions.delete(entry.path);
        return entry;
      }
      const ver = entryVersionKey(entry);
      if (seenUpdatedVersions.get(entry.path) === ver) {
        return { ...entry, reviewStatus: "unreviewed" };
      }
      // Clear any stale acknowledged version so a future revert to it also re-badges
      seenUpdatedVersions.delete(entry.path);
      return entry;
    });
  }

  function acknowledgeUpdatedFile(path: string): boolean {
    const entry = entriesByPath.value.get(path);
    if (!entry || entry.reviewStatus !== "updated") return false;
    seenUpdatedVersions.set(path, entryVersionKey(entry));
    entries.value = entries.value.map((item) =>
      item.path === path ? { ...item, reviewStatus: "unreviewed" } : item,
    );
    return true;
  }

  function exportSeenUpdatedVersions(): Record<string, string> {
    return Object.fromEntries(seenUpdatedVersions.entries());
  }

  function restoreSeenUpdatedVersions(
    saved: Record<string, string> | undefined,
  ) {
    seenUpdatedVersions.clear();
    if (!saved) return;
    let changed = false;
    const nextEntries = entries.value.map((entry) => {
      if (entry.reviewStatus !== "updated") return entry;
      const ver = entryVersionKey(entry);
      if (saved[entry.path] === ver) {
        seenUpdatedVersions.set(entry.path, ver);
        changed = true;
        return { ...entry, reviewStatus: "unreviewed" as const };
      }
      return entry;
    });
    if (changed) {
      entries.value = nextEntries;
    }
  }

  async function runRepoTransition(options: {
    initialLabel: string;
    execute: () => Promise<{
      ctx: RepoContext;
      nextSource: CompareSource;
      scanLabel: string;
      openReviewPanel?: boolean;
      warningMessage?: string | null;
    }>;
    errorPrefix: string;
    onError?: () => void;
  }): Promise<boolean> {
    if (refreshDebounceTimer) {
      clearTimeout(refreshDebounceTimer);
      refreshDebounceTimer = null;
    }
    pendingGitChanged = false;
    const switchId = ++repoSwitchSeq;
    const loadToken = ++contextLoadingSeq;
    loadingContextLabel.value = options.initialLabel;
    isLoadingEntries.value = true;
    try {
      const {
        ctx,
        nextSource,
        scanLabel,
        openReviewPanel,
        warningMessage,
      } = await options.execute();
      if (switchId !== repoSwitchSeq) return false;
      if (refreshDebounceTimer) {
        clearTimeout(refreshDebounceTimer);
        refreshDebounceTimer = null;
      }
      pendingGitChanged = false;

      repoContextSeq += 1;
      const refsSeq = ++refsRequestSeq;
      rangeCommitsSeq += 1;
      repoContext.value = ctx;
      if (!sameRecentRepoPaths(settings.value.recentRepos, ctx.recentRepos)) {
        settings.value = { ...settings.value, recentRepos: ctx.recentRepos };
      }
      compareSource.value = nextSource;
      commits.value = [];
      rangeCommits.value = [];
      isLoadingRangeCommits.value = false;
      rangeOrigin.value = null;
      refs.value = [];
      resetDiffState();
      isRightPanelOpen.value = false;
      loadingContextLabel.value = scanLabel;

      // Load commits, refs, and range commits in parallel with diff entries so git log doesn't block diff display
      const metaPromise = Promise.all([
        loadCommits(ctx.rootPath).catch(() => []),
        loadRefs(ctx.rootPath).catch(() => []),
        nextSource.kind === "range"
          ? refreshRangeCommits(ctx.rootPath, nextSource)
          : Promise.resolve(),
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
        if (openReviewPanel && activeReviewContext.value) {
          isRightPanelOpen.value = true;
        }
        if (warningMessage) {
          notify(warningMessage);
        }
      }
      await metaPromise;
      return switchId === repoSwitchSeq;
    } catch (err) {
      if (switchId === repoSwitchSeq) {
        options.onError?.();
        notify(`${options.errorPrefix}: ${formatError(err)}`);
      }
      return false;
    } finally {
      if (switchId === repoSwitchSeq) {
        if (loadToken === contextLoadingSeq) {
          loadingContextLabel.value = null;
        }
        isLoadingEntries.value = false;
      }
    }
  }

  async function openRepo(
    path: string,
    refArg?: string | null,
    contextPath?: string | null,
    options?: {
      compareSource?: CompareSource | null;
      openReviewPanel?: boolean;
    },
  ): Promise<boolean> {
    const repoName = path.replace(/\/+$/, "").split("/").pop() || path;
    const msg = getMessages().workspace;
    return runRepoTransition({
      initialLabel: msg.openingRepo(repoName),
      execute: async () => {
        const res = await invokeOpenRepo(path, refArg, contextPath);
        return {
          ctx: res.repoContext,
          nextSource:
            options?.compareSource ??
            res.compareSource ?? { kind: "uncommitted" },
          scanLabel: getMessages().workspace.scanningChanges(
            res.repoContext.displayName,
          ),
          openReviewPanel: res.contextApplied || Boolean(options?.openReviewPanel),
          warningMessage: res.contextError
            ? getMessages().workspace.contextLoadError(res.contextError)
            : null,
        };
      },
      errorPrefix: msg.openRepoError,
      onError: () => {
        void refreshRecentRepos();
      },
    });
  }

  function clearRepo() {
    if (refreshDebounceTimer) {
      clearTimeout(refreshDebounceTimer);
      refreshDebounceTimer = null;
    }
    pendingGitChanged = false;
    repoSwitchSeq += 1;
    contextLoadingSeq += 1;
    entriesRequestSeq += 1;
    repoContextSeq += 1;
    refsRequestSeq += 1;
    rangeCommitsSeq += 1;
    repoContext.value = null;
    compareSource.value = { kind: "uncommitted" };
    commits.value = [];
    rangeCommits.value = [];
    isLoadingRangeCommits.value = false;
    rangeOrigin.value = null;
    refs.value = [];
    isRightPanelOpen.value = false;
    loadingContextLabel.value = null;
    isLoadingEntries.value = false;
    resetDiffState();
    void refreshRecentRepos();
  }

  async function browseAndOpenRepo() {
    const dir = await pickRepoDirectory();
    if (dir) {
      await openRepo(dir);
    }
  }

  async function setCompareSource(
    source: CompareSource,
    options?: { preserveRangeOrigin?: boolean },
  ) {
    const loadToken = ++contextLoadingSeq;
    const msg = getMessages().workspace;
    const label =
      source.kind === "uncommitted"
        ? msg.loadingUncommitted
        : source.kind === "commit"
          ? msg.loadingCommit(source.sha.slice(0, 7))
          : msg.loadingRange(source.base, source.head, source.mergeBase);
    if (!options?.preserveRangeOrigin) {
      rangeOrigin.value = null;
    }
    compareSource.value = source;
    resetDiffState();
    loadingContextLabel.value = label;
    const rangePromise = repoContext.value
      ? refreshRangeCommits(repoContext.value.rootPath, source)
      : (() => {
          rangeCommitsSeq += 1;
          rangeCommits.value = [];
          isLoadingRangeCommits.value = false;
          return Promise.resolve();
        })();
    try {
      await refreshEntries(false);
    } finally {
      if (loadToken === contextLoadingSeq) {
        loadingContextLabel.value = null;
      }
    }
    await rangePromise;
  }

  async function openRangeCommit(sha: string) {
    if (compareSource.value.kind === "range") {
      rangeOrigin.value = {
        base: compareSource.value.base,
        head: compareSource.value.head,
        mergeBase: compareSource.value.mergeBase,
        commits: [...rangeCommits.value],
      };
    }
    await setCompareSource(
      { kind: "commit", sha },
      { preserveRangeOrigin: true },
    );
  }

  async function returnToRange() {
    if (!rangeOrigin.value) return;
    const { base, head, mergeBase } = rangeOrigin.value;
    rangeOrigin.value = null;
    await setCompareSource({
      kind: "range",
      base,
      head,
      ...(mergeBase ? { mergeBase: true } : {}),
    });
  }

  async function refreshEntries(preserveSelection: boolean) {
    if (!repoContext.value) return;
    const reqId = ++entriesRequestSeq;
    const prevEntriesByPath = new Map(entries.value.map((e) => [e.path, e]));
    isLoadingEntries.value = true;
    try {
      const res = await loadDiffEntries(repoContext.value.rootPath, compareSource.value);
      if (reqId !== entriesRequestSeq) return;
      const nextEntries = applySeenUpdatedVersions(res.entries);
      entries.value = nextEntries;
      session.value = res.session;
      totalAdditions.value = res.totalAdditions;
      totalDeletions.value = res.totalDeletions;
      if (selectedStageId.value && !selectedStage.value) {
        selectedStageId.value = null;
      }

      const nextPaths = new Set(nextEntries.map((e) => e.path));

      if (!preserveSelection) {
        clearLoadedDiffs();
        selectedFilePath.value = null;
        return;
      }

      for (const path of Array.from(visiblePaths)) {
        if (!nextPaths.has(path)) visiblePaths.delete(path);
      }
      for (const path of Array.from(sinceLastReviewPaths.value)) {
        const entry = entriesByPath.value.get(path);
        if (!entry || entry.reviewStatus === "reviewed") {
          sinceLastReviewPaths.value.delete(path);
        }
      }
      for (const path of Array.from(expandedMechanicalPaths.value)) {
        if (!nextPaths.has(path)) expandedMechanicalPaths.value.delete(path);
      }
      for (const path of Array.from(forcedFullViewPaths.value)) {
        if (!nextPaths.has(path)) forcedFullViewPaths.value.delete(path);
      }
      if (temporaryCodeViewPaths.value.size > 0) {
        let tempPruned = false;
        const nextTemp = new Set<string>();
        for (const path of temporaryCodeViewPaths.value) {
          if (nextPaths.has(path)) {
            nextTemp.add(path);
          } else {
            tempPruned = true;
          }
        }
        if (tempPruned) temporaryCodeViewPaths.value = nextTemp;
      }

      // Prune removed files from per-file caches
      const prunedFileDiffs: Record<string, FileDiffDetail> = {};
      let fileDiffsPruned = false;
      for (const [p, detail] of Object.entries(fileDiffsByPath.value)) {
        if (nextPaths.has(p)) {
          prunedFileDiffs[p] = detail;
        } else {
          fileDiffsPruned = true;
        }
      }

      const prunedImageDiffs: Record<string, ImageDiffDetail> = {};
      let imageDiffsPruned = false;
      for (const [p, img] of Object.entries(imageDiffsByPath.value)) {
        if (nextPaths.has(p)) {
          prunedImageDiffs[p] = img;
        } else {
          imageDiffsPruned = true;
        }
      }

      if (selectedFilePath.value && !nextPaths.has(selectedFilePath.value)) {
        selectedFilePath.value = nextEntries[0]?.path ?? null;
      } else if (!selectedFilePath.value && nextEntries.length > 0) {
        const firstUnreviewed = nextEntries.find((e) => e.reviewStatus !== "reviewed");
        selectedFilePath.value = (firstUnreviewed ?? nextEntries[0]).path;
      }

      // Incrementally reload only visible/selected files; evict offscreen changed files for lazy reload
      const pathsToCheck = new Set<string>([
        ...Object.keys(prunedFileDiffs),
        ...Object.keys(prunedImageDiffs),
        ...visiblePaths,
      ]);
      if (selectedFilePath.value) {
        pathsToCheck.add(selectedFilePath.value);
      }

      const hasActiveViewport = visiblePaths.size > 0;
      const diffSetChanged =
        nextEntries.length !== prevEntriesByPath.size ||
        nextEntries.some((nextEntry) => {
          const prevEntry = prevEntriesByPath.get(nextEntry.path);
          return !prevEntry || hasEntryDiffChanged(prevEntry, nextEntry);
        });
      const refreshAllCodeDiffs =
        diffSetChanged &&
        (nextEntries.length >= 2 || prevEntriesByPath.size >= 2);
      for (const path of pathsToCheck) {
        const nextEntry = entriesByPath.value.get(path);
        if (!nextEntry) continue;
        const prevEntry = prevEntriesByPath.get(path);
        const loadAsImage = shouldLoadAsImage(nextEntry);
        const alreadyLoaded = loadAsImage
          ? path in prunedImageDiffs
          : path in prunedFileDiffs;
        const changed = !prevEntry || hasEntryDiffChanged(prevEntry, nextEntry);
        const needsCrossFileRefresh =
          refreshAllCodeDiffs && !loadAsImage && alreadyLoaded;
        const isActiveOrVisible =
          visiblePaths.has(path) || path === selectedFilePath.value;
        const shouldReloadHere = !hasActiveViewport || isActiveOrVisible;

        if (changed || needsCrossFileRefresh) {
          if (hasActiveViewport && !isActiveOrVisible) {
            if (path in prunedFileDiffs) {
              delete prunedFileDiffs[path];
              fileDiffsPruned = true;
            }
            if (changed && path in prunedImageDiffs) {
              delete prunedImageDiffs[path];
              imageDiffsPruned = true;
            }
            continue;
          }
          if (changed) {
            if (loadAsImage && path in prunedFileDiffs) {
              delete prunedFileDiffs[path];
              fileDiffsPruned = true;
            } else if (!loadAsImage && path in prunedImageDiffs) {
              delete prunedImageDiffs[path];
              imageDiffsPruned = true;
            }
          }
        }
        if ((!alreadyLoaded || changed || needsCrossFileRefresh) && shouldReloadHere) {
          ensureFileLoaded(path, {
            forceReload: true,
            priority: path === selectedFilePath.value ? "high" : "normal",
          });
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
      for (const p of targetPaths) {
        seenUpdatedVersions.delete(p);
      }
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
      resetWindowUi?: boolean;
    },
  ) {
    settingsSaveSeq += 1;
    try {
      settings.value = normalizeSettings(await saveSettings(next));
      if (options.resetWindowUi) {
        isRightPanelOpen.value = false;
        if (temporaryCodeViewPaths.value.size > 0) {
          temporaryCodeViewPaths.value = new Set();
        }
      }
      applyThemeAndTypography();
      if (repoContext.value) {
        clearLoadedDiffs(true);
        await refreshEntries(true);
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
        resetWindowUi: true,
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

  const markdownPreviewMode = computed<MarkdownPreviewMode>(
    () =>
      settings.value.markdownPreviewMode ??
      defaultMarkdownPreviewMode(settings.value.viewMode),
  );

  function setMarkdownPreviewMode(mode: MarkdownPreviewMode) {
    if (markdownPreviewMode.value === mode) return;
    patchSettings({ markdownPreviewMode: mode });
  }

  function setMarkdownViewMode(
    path: string,
    mode: "code" | "preview" | "after" | "split",
  ) {
    if (mode === "code") {
      if (isFileInPreview(path)) {
        toggleFilePreview(path);
      }
      return;
    }
    if (mode === "preview") {
      if (!isFileInPreview(path)) {
        toggleFilePreview(path);
      }
      return;
    }
    setMarkdownPreviewMode(mode);
    if (!isFileInPreview(path)) {
      toggleFilePreview(path);
    }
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

  function toggleCompactSplit() {
    patchSettings({ compactSplit: !settings.value.compactSplit });
  }

  function setRangeMergeBasePreference(enabled: boolean) {
    if (settings.value.rangeMergeBase === enabled) return;
    patchSettings({ rangeMergeBase: enabled });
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

  async function openFileInEditor(path: string, line?: number | null) {
    if (!repoContext.value) return;
    try {
      await invokeOpenInEditor(repoContext.value.rootPath, path, line ?? null);
    } catch (err) {
      notify(formatError(err));
    }
  }

  async function copyFileLocation(
    path: string,
    startLine?: number | null,
    endLine?: number | null,
    side?: DiffSide | null,
  ) {
    const text = formatFileLocation(path, startLine, endLine, side);
    try {
      await copyTextToClipboard(text);
      notify(getMessages().workspace.copiedToast(text));
    } catch (err) {
      notify(getMessages().workspace.copyFailedToast(formatError(err)));
    }
  }

  async function copyCodeSnippet(
    path: string,
    startLine: number,
    endLine: number,
    snippet: string,
    language?: string,
    side?: DiffSide | null,
  ) {
    const location = formatFileLocation(path, startLine, endLine, side);
    const body = snippet.trimEnd();
    let maxBackticks = 0;
    for (const match of body.matchAll(/`+/g)) {
      if (match[0].length > maxBackticks) {
        maxBackticks = match[0].length;
      }
    }
    const fence = "`".repeat(Math.max(3, maxBackticks + 1));
    const fenceLang = language && language !== "text" ? language : "";
    const payload = `\`${location}\`\n${fence}${fenceLang}\n${body}\n${fence}`;
    try {
      await copyTextToClipboard(payload);
      notify(getMessages().workspace.copiedToast(location));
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

  async function resetSession() {
    if (!repoContext.value) return;
    const reqRepoPath = repoContext.value.rootPath;
    const reqSource = compareSource.value;
    const reqTargetKey = workspaceTargetKey(repoContext.value, reqSource);
    try {
      const reset = await resetReviewSession(reqRepoPath, reqSource);
      if (currentWorkspaceTarget.value !== reqTargetKey) return;
      session.value = reset;
      selectedStageId.value = null;
      sinceLastReviewPaths.value = new Set();
      expandedMechanicalPaths.value = new Set();
      forcedFullViewPaths.value = new Set();
      temporaryCodeViewPaths.value = new Set();
      seenUpdatedVersions.clear();
      clearLoadedDiffs();
      feedResetVersion.value += 1;
      await refreshEntries(false);
      notify(getMessages().workspace.sessionReset);
    } catch (err) {
      notify(getMessages().workspace.sessionResetError(formatError(err)));
    }
  }

  return {
    settings,
    activeScheme,
    repoContext,
    compareSource,
    sourceLabel,
    commits,
    rangeCommits,
    isLoadingRangeCommits,
    rangeOrigin,
    refs,
    entries,
    scopedEntries,
    totalAdditions,
    totalDeletions,
    scopedAdditions,
    scopedDeletions,
    session,
    activeReviewContext,
    outsideStageEntries,
    reviewNotesByPath,
    isRightPanelOpen,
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
    expandedMechanicalPaths,
    fileFilter,
    searchQuery,
    isLoadingEntries,
    loadingContextLabel,
    statusMessage,
    notify,
    init,
    dispose,
    openRepo,
    clearRepo,
    browseAndOpenRepo,
    setCompareSource,
    openRangeCommit,
    returnToRange,
    refreshRepo,
    ensureFileLoaded,
    setPathVisible,
    acknowledgeUpdatedFile,
    exportSeenUpdatedVersions,
    restoreSeenUpdatedVersions,
    toggleFileReviewed,
    setPathsReviewed,
    updateSettings,
    resetSettings,
    setViewMode,
    markdownPreviewMode,
    setMarkdownPreviewMode,
    setMarkdownViewMode,
    setUiZoom,
    stepUiZoom,
    toggleIgnoreWhitespace,
    toggleCollapseImports,
    toggleWordWrap,
    toggleCompactSplit,
    setRangeMergeBasePreference,
    isFileInPreview,
    toggleFilePreview,
    showFileCodeTemporarily,
    openFileInEditor,
    copyFileLocation,
    copyCodeSnippet,
    revealMechanicalDiff,
    forceShowLargeFile,
    toggleSinceLastReview,
    resetSession,
    toggleRightPanel,
    toggleLeftPanel,
    setPanelWidth,
    selectStage,
    toggleStageSelection,
    findNextUnreviewedStage,
  };
}
