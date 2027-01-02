<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import type { UnlistenFn } from "@tauri-apps/api/event";

import {
  closeCurrentWindow,
  confirmDestructiveAction,
  isMacOsTauri,
  listenCloseTab,
  listenNewTab,
  listenOpenSettings,
  listenOpenTab,
  watchWindowFullscreen,
} from "./api/tauri";

import AppHeader from "./components/AppHeader.vue";
import CodeDiffView from "./components/CodeDiffView.vue";
import DiffSearchBar from "./components/DiffSearchBar.vue";
import FileHeaderBar from "./components/FileHeaderBar.vue";
import FileSummaryCard from "./components/FileSummaryCard.vue";
import FileTreeSidebar from "./components/FileTreeSidebar.vue";
import GlobalDiffBar from "./components/GlobalDiffBar.vue";
import ImageDiffView from "./components/ImageDiffView.vue";
import MarkdownDiffView from "./components/MarkdownDiffView.vue";
import QuickSearchDialog from "./components/QuickSearchDialog.vue";
import ReviewContextPanel from "./components/ReviewContextPanel.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import TabBar from "./components/TabBar.vue";
import { useKeyboardNavigation } from "./composables/useKeyboardNavigation";
import { useResizablePane } from "./composables/useResizablePane";
import {
  getPreviewFileType,
  PANEL_WIDTH_BOUNDS,
  useReviewWorkspace,
} from "./composables/useReviewWorkspace";
import {
  type TabUiSnapshot,
  type WorkspaceTab,
  useWorkspaceTabs,
} from "./composables/useWorkspaceTabs";
import { useI18n } from "./i18n";
import type {
  ChangedDefinitionSummary,
  DiffFileEntry,
  DiffSearchMatch,
  DiffSide,
  MechanicalSummary,
  OpenTabPayload,
} from "./types/ipc";
import { groupReplacements } from "./utils/changeBadges";
import { buildCompressedFileTree, flattenTreeEntries } from "./utils/fileTree";
import { pickDefaultBaseRef } from "./utils/gitRefs";

const workspace = useReviewWorkspace();
const tabState = useWorkspaceTabs();
const { m } = useI18n();

const leftPane = useResizablePane({
  getWidth: () => workspace.settings.value.leftPanelWidthPx,
  minWidth: PANEL_WIDTH_BOUNDS.left.min,
  maxWidth: PANEL_WIDTH_BOUNDS.left.max,
  edge: "right",
  onCommit: (width) => workspace.setPanelWidth("left", width),
});

const rightPane = useResizablePane({
  getWidth: () => workspace.settings.value.rightPanelWidthPx,
  minWidth: PANEL_WIDTH_BOUNDS.right.min,
  maxWidth: PANEL_WIDTH_BOUNDS.right.max,
  edge: "left",
  onCommit: (width) => workspace.setPanelWidth("right", width),
});

const settingsOpen = ref(false);
const quickDialogOpen = ref(false);
const quickDialogMode = ref<"search" | "shortcuts">("search");
const diffSearchOpen = ref(false);
const diffSearchBarRef = ref<InstanceType<typeof DiffSearchBar> | null>(null);
const activeSearchMatch = ref<DiffSearchMatch | null>(null);
const pendingLineJump = ref<{
  path: string;
  line: number;
  side: "before" | "after";
} | null>(null);

watch(diffSearchOpen, (open) => {
  if (!open) {
    activeSearchMatch.value = null;
  }
});

const UPDATED_BADGE_VIEW_MS = 2000;
const NARROW_BOTH_PANELS_PX = 1040;
const COMPACT_SINGLE_PANEL_PX = 720;

const viewportWidth = ref(
  typeof window === "undefined" ? 1400 : window.innerWidth,
);
const responsiveHiddenSide = ref<"none" | "right" | "left" | "both">("none");
const compactManualSide = ref<"none" | "left" | "right">("none");

watch(
  [
    viewportWidth,
    () => workspace.settings.value.leftPanelOpen,
    () => workspace.isRightPanelOpen.value,
  ],
  ([width, leftOpen, rightOpen], prev) => {
    const prevWidth = prev?.[0];
    if (width >= NARROW_BOTH_PANELS_PX) {
      responsiveHiddenSide.value = "none";
      compactManualSide.value = "none";
      return;
    }
    if (width >= COMPACT_SINGLE_PANEL_PX) {
      compactManualSide.value = "none";
      if (leftOpen && rightOpen) {
        if (responsiveHiddenSide.value !== "left") {
          responsiveHiddenSide.value = "right";
        }
      } else {
        responsiveHiddenSide.value = "none";
      }
      return;
    }
    if (prevWidth === undefined || prevWidth >= COMPACT_SINGLE_PANEL_PX) {
      compactManualSide.value = "none";
      responsiveHiddenSide.value = "both";
    }
  },
  { immediate: true },
);

const effectiveLeftPanelOpen = computed(() => {
  if (viewportWidth.value < COMPACT_SINGLE_PANEL_PX) {
    return compactManualSide.value === "left";
  }
  if (!workspace.settings.value.leftPanelOpen) return false;
  return (
    responsiveHiddenSide.value !== "left" &&
    responsiveHiddenSide.value !== "both"
  );
});

const effectiveRightPanelOpen = computed(() => {
  if (viewportWidth.value < COMPACT_SINGLE_PANEL_PX) {
    return compactManualSide.value === "right";
  }
  if (!workspace.isRightPanelOpen.value) return false;
  return (
    responsiveHiddenSide.value !== "right" &&
    responsiveHiddenSide.value !== "both"
  );
});

function handleToggleLeftPanel() {
  if (viewportWidth.value < COMPACT_SINGLE_PANEL_PX) {
    if (compactManualSide.value === "left") {
      compactManualSide.value = "none";
      responsiveHiddenSide.value = "both";
    } else {
      compactManualSide.value = "left";
      responsiveHiddenSide.value = "right";
    }
    return;
  }
  if (viewportWidth.value < NARROW_BOTH_PANELS_PX) {
    if (effectiveLeftPanelOpen.value) {
      workspace.toggleLeftPanel();
      if (responsiveHiddenSide.value === "right") {
        responsiveHiddenSide.value = "none";
      }
    } else {
      if (!workspace.settings.value.leftPanelOpen) {
        workspace.toggleLeftPanel();
      }
      responsiveHiddenSide.value = workspace.isRightPanelOpen.value
        ? "right"
        : "none";
    }
    return;
  }
  workspace.toggleLeftPanel();
}

function handleToggleRightPanel() {
  if (viewportWidth.value < COMPACT_SINGLE_PANEL_PX) {
    if (compactManualSide.value === "right") {
      compactManualSide.value = "none";
      responsiveHiddenSide.value = "both";
    } else {
      compactManualSide.value = "right";
      responsiveHiddenSide.value = "left";
    }
    return;
  }
  if (viewportWidth.value < NARROW_BOTH_PANELS_PX) {
    if (effectiveRightPanelOpen.value) {
      workspace.toggleRightPanel();
      if (responsiveHiddenSide.value === "left") {
        responsiveHiddenSide.value = "none";
      }
    } else {
      if (!workspace.isRightPanelOpen.value) {
        workspace.toggleRightPanel();
      }
      responsiveHiddenSide.value = workspace.settings.value.leftPanelOpen
        ? "left"
        : "none";
    }
    return;
  }
  workspace.toggleRightPanel();
}

function onWindowResize() {
  viewportWidth.value = window.innerWidth;
}

const feedScrollRef = ref<HTMLElement | null>(null);
const feedListRef = ref<HTMLElement | null>(null);
const collapsedFilePaths = ref(new Set<string>());
const manuallyExpandedPaths = ref(new Set<string>());
const pinnedFeedPaths = ref(new Set<string>());
const retainedUpdatedFilterPaths = ref(new Set<string>());
const isWindowActive = ref(
  typeof document === "undefined"
    ? true
    : document.visibilityState !== "hidden",
);

const sectionElements = new Map<string, HTMLElement>();
const codeDiffRefs = new Map<string, InstanceType<typeof CodeDiffView>>();
let pinnedScrollTarget: { path: string; offsetWithin?: number } | null = null;
let viewportAnchor: {
  path: string;
  offsetTop: number;
  offsetWithinAnchor: number;
} | null = null;
let programmaticScrollUntil = 0;
let scrollSpyRaf = 0;
let isTogglingReviewedFromKeyboard = false;

function setSectionRef(path: string, el: unknown) {
  if (el instanceof HTMLElement) {
    sectionElements.set(path, el);
  } else {
    sectionElements.delete(path);
  }
}

function setCodeDiffRef(path: string, instance: unknown) {
  if (instance && typeof instance === "object" && "copySelectedLocation" in instance) {
    codeDiffRefs.set(path, instance as InstanceType<typeof CodeDiffView>);
  } else {
    codeDiffRefs.delete(path);
  }
}

const treeData = computed(() =>
  buildCompressedFileTree(workspace.scopedEntries.value, {
    query: workspace.searchQuery.value,
    filter: workspace.fileFilter.value,
    retainPaths:
      workspace.fileFilter.value === "updated"
        ? retainedUpdatedFilterPaths.value
        : undefined,
  }),
);

const filteredEntries = computed(() => flattenTreeEntries(treeData.value.mainTree));
const replacements = computed(() => groupReplacements(filteredEntries.value));

const feedEntries = computed<DiffFileEntry[]>(() => {
  const ordered = filteredEntries.value;
  if (pinnedFeedPaths.value.size === 0) {
    return ordered;
  }
  const seen = new Set(ordered.map((e) => e.path));
  const extra: DiffFileEntry[] = [];
  for (const entry of workspace.entries.value) {
    if (pinnedFeedPaths.value.has(entry.path) && !seen.has(entry.path)) {
      extra.push(entry);
    }
  }
  return extra.length > 0 ? [...ordered, ...extra] : ordered;
});

function canShowSinceLastReviewFor(path: string): boolean {
  return (
    workspace.fileDiffsByPath.value[path]?.canShowSinceLastReview ??
    workspace.imageDiffsByPath.value[path]?.canShowSinceLastReview ??
    false
  );
}

function isShowingSinceLastReviewFor(path: string): boolean {
  return (
    workspace.fileDiffsByPath.value[path]?.isShowingSinceLastReview ??
    workspace.imageDiffsByPath.value[path]?.isShowingSinceLastReview ??
    false
  );
}

function resolveLocationPath(entry: DiffFileEntry, side: DiffSide): string {
  return side === "before" ? (entry.oldPath ?? entry.path) : entry.path;
}

function isSvgPath(path: string): boolean {
  return getPreviewFileType(path) === "svg";
}

function isMarkdownPath(path: string): boolean {
  return getPreviewFileType(path) === "markdown";
}

function hasMarkdownBothSides(entry: DiffFileEntry): boolean {
  const detail = workspace.fileDiffsByPath.value[entry.path];
  if (detail) {
    return Boolean(
      detail.beforeHash &&
        detail.afterHash &&
        detail.beforeLineCount > 0 &&
        detail.afterLineCount > 0,
    );
  }
  return (
    entry.status !== "added" &&
    entry.status !== "untracked" &&
    entry.status !== "deleted" &&
    entry.beforeSizeBytes > 0 &&
    entry.afterSizeBytes > 0
  );
}

const MECHANICAL_RENAME_SUMMARY_MIN_OCCURRENCES = 6;

function shouldCollapseMechanicalSummary(
  mechanical: MechanicalSummary | null,
): boolean {
  if (!mechanical) return false;
  if (mechanical.category === "formattingOnly") return true;
  if (
    mechanical.category === "symbolRename" ||
    mechanical.category === "identifierReplace"
  ) {
    return (
      (mechanical.occurrences ?? 0) >=
      MECHANICAL_RENAME_SUMMARY_MIN_OCCURRENCES
    );
  }
  return false;
}

function estimateSectionBodyHeight(entry: DiffFileEntry): number {
  if (entry.isImage) {
    return 340;
  }
  if (
    entry.isBinary ||
    entry.isLarge ||
    entry.isMinified ||
    entry.mechanical?.category === "pureFileRename" ||
    shouldCollapseMechanicalSummary(entry.mechanical)
  ) {
    return 140;
  }
  return Math.min(1400, Math.max(76, (entry.additions + entry.deletions + 12) * 21));
}

function definitionChangePrefix(changeKind: string): string {
  if (changeKind === "added") return "+";
  if (changeKind === "removed") return "−";
  if (changeKind === "renamed") return "→";
  if (changeKind === "moved") return "↕";
  return "~";
}

function summaryCardModeFor(
  path: string,
): "pureFileRename" | "mechanical" | "large" | "binary" | null {
  const detail = workspace.fileDiffsByPath.value[path];
  if (!detail) return null;
  if (detail.isBinary && !detail.isImage) return "binary";
  if (
    detail.mechanical?.category === "pureFileRename" &&
    !workspace.expandedMechanicalPaths.value.has(detail.path)
  ) {
    return "pureFileRename";
  }
  if ((detail.isLarge || detail.isMinified) && !detail.isForcedFullView) {
    return "large";
  }
  if (
    shouldCollapseMechanicalSummary(detail.mechanical) &&
    !workspace.expandedMechanicalPaths.value.has(detail.path) &&
    !detail.isShowingSinceLastReview
  ) {
    return "mechanical";
  }
  return null;
}

const allFilesCollapsed = computed(
  () =>
    feedEntries.value.length > 0 &&
    feedEntries.value.every((entry) => collapsedFilePaths.value.has(entry.path)),
);

const searchScopePaths = computed<string[] | null>(() =>
  workspace.selectedStage.value
    ? workspace.scopedEntries.value.map((e) => e.path)
    : null,
);

function toggleCollapseAll() {
  if (feedEntries.value.length === 0) return;
  captureViewportAnchor();
  suppressScrollSpy(500);
  if (allFilesCollapsed.value) {
    const nextCollapsed = new Set(collapsedFilePaths.value);
    const nextManual = new Set(manuallyExpandedPaths.value);
    for (const entry of feedEntries.value) {
      nextCollapsed.delete(entry.path);
      nextManual.add(entry.path);
    }
    collapsedFilePaths.value = nextCollapsed;
    manuallyExpandedPaths.value = nextManual;
    if (workspace.selectedFilePath.value) {
      workspace.ensureFileLoaded(workspace.selectedFilePath.value, {
        priority: "high",
      });
    }
    void nextTick(() => syncVisibleExpandedSections());
  } else {
    const nextCollapsed = new Set(collapsedFilePaths.value);
    const nextManual = new Set(manuallyExpandedPaths.value);
    for (const entry of feedEntries.value) {
      nextCollapsed.add(entry.path);
      nextManual.delete(entry.path);
    }
    collapsedFilePaths.value = nextCollapsed;
    manuallyExpandedPaths.value = nextManual;
  }
  void nextTick(() => restoreFeedScrollAnchor());
}

function syncVisibleExpandedSections() {
  const containerRect = feedScrollRef.value?.getBoundingClientRect();
  for (const entry of feedEntries.value) {
    if (collapsedFilePaths.value.has(entry.path)) continue;
    const el = sectionElements.get(entry.path);
    const isNearViewport =
      containerRect &&
      el &&
      el.getBoundingClientRect().bottom >= containerRect.top - 60 &&
      el.getBoundingClientRect().top <= containerRect.bottom + 500;
    if (workspace.selectedFilePath.value === entry.path || isNearViewport) {
      workspace.setPathVisible(entry.path, true);
      workspace.ensureFileLoaded(entry.path, {
        priority:
          workspace.selectedFilePath.value === entry.path ? "high" : "normal",
      });
    }
  }
}

function expandFile(path: string, loadPriority?: "high" | "normal") {
  if (collapsedFilePaths.value.has(path)) {
    const next = new Set(collapsedFilePaths.value);
    next.delete(path);
    collapsedFilePaths.value = next;
    const nextManual = new Set(manuallyExpandedPaths.value);
    nextManual.add(path);
    manuallyExpandedPaths.value = nextManual;
    workspace.setPathVisible(path, true);
    if (loadPriority) {
      workspace.ensureFileLoaded(path, { priority: loadPriority });
    }
  }
}

function jumpToFileLine(
  path: string,
  line: number | null,
  side: "before" | "after" | null = "after",
) {
  if (
    workspace.selectedStageId.value &&
    !workspace.scopedEntries.value.some((e) => e.path === path)
  ) {
    workspace.selectStage(null);
    pinnedFeedPaths.value = new Set();
  }
  if (
    workspace.isFileInPreview(path) &&
    (isMarkdownPath(path) || (isSvgPath(path) && line != null))
  ) {
    workspace.showFileCodeTemporarily(path);
  }
  if (line != null) {
    workspace.revealMechanicalDiff(path);
  }
  scrollToFile(path, { expand: true });
  if (line == null) {
    pendingLineJump.value = null;
    return;
  }
  const effectiveSide = side ?? "after";
  const diffView = codeDiffRefs.get(path);
  if (diffView && workspace.fileDiffsByPath.value[path]) {
    pendingLineJump.value = null;
    clearPinnedScrollTarget();
    void nextTick(() => {
      codeDiffRefs.get(path)?.scrollToLine(line, effectiveSide);
    });
  } else {
    pendingLineJump.value = { path, line, side: effectiveSide };
  }
}

watch(
  [pendingLineJump, () => workspace.fileDiffsByPath.value],
  ([target]) => {
    if (!target) return;
    if (!workspace.fileDiffsByPath.value[target.path]) return;
    if (collapsedFilePaths.value.has(target.path)) return;
    if (summaryCardModeFor(target.path) !== null) return;
    const { path, line, side } = target;
    pendingLineJump.value = null;
    clearPinnedScrollTarget();
    void nextTick(() => {
      codeDiffRefs.get(path)?.scrollToLine(line, side);
    });
  },
  { flush: "post" },
);

function handleJumpToDefinition(path: string, def: ChangedDefinitionSummary) {
  activeSearchMatch.value = null;
  jumpToFileLine(path, def.line ?? null, def.side ?? "after");
}

function handleJumpToSearchMatch(match: DiffSearchMatch) {
  activeSearchMatch.value = match;
  jumpToFileLine(match.path, match.lineNumber, match.side);
}

function clearPinnedScrollTarget() {
  pinnedScrollTarget = null;
  viewportAnchor = null;
}

function resetFeedPosition() {
  pinnedFeedPaths.value = new Set();
  pinnedScrollTarget = null;
  viewportAnchor = null;
  programmaticScrollUntil = 0;
  if (feedScrollRef.value) {
    feedScrollRef.value.scrollTop = 0;
  }
}

function handleToggleStageSelection(stageId: string) {
  workspace.toggleStageSelection(stageId);
  resetFeedPosition();
}

function handleClearStageSelection() {
  workspace.selectStage(null);
  resetFeedPosition();
}

function handleSelectNextStage() {
  const next = workspace.nextStage.value;
  if (!next) return;
  workspace.selectStage(next.id);
  resetFeedPosition();
}

function handleSelectStageFile(
  path: string,
  stageId: string,
  symbol?: string | null,
) {
  if (
    workspace.selectedStageId.value &&
    workspace.selectedStageId.value !== stageId
  ) {
    workspace.selectStage(stageId);
    pinnedFeedPaths.value = new Set();
  }
  if (symbol) {
    const entry = workspace.entries.value.find((e) => e.path === path);
    const needle = symbol.trim().toLowerCase();
    const matchedDef = entry?.changedDefinitions.find(
      (d) =>
        d.name.toLowerCase() === needle ||
        d.qualifiedName.toLowerCase() === needle ||
        d.qualifiedName.toLowerCase().endsWith(`.${needle}`) ||
        d.qualifiedName.toLowerCase().endsWith(`::${needle}`),
    );
    if (matchedDef?.line != null) {
      jumpToFileLine(path, matchedDef.line, matchedDef.side ?? "after");
      return;
    }
  }
  scrollToFile(path, { expand: true });
}

function handleQuickSearchSelectFile(path: string) {
  if (
    workspace.selectedStageId.value &&
    !workspace.scopedEntries.value.some((e) => e.path === path)
  ) {
    workspace.selectStage(null);
    pinnedFeedPaths.value = new Set();
  }
  scrollToFile(path, { expand: true });
}

// Reset per-feed UI state when opening/reopening a repo or switching compare source
watch(
  () => workspace.feedResetVersion.value,
  () => {
    collapsedFilePaths.value = new Set();
    manuallyExpandedPaths.value = new Set();
    retainedUpdatedFilterPaths.value = new Set();
    pendingLineJump.value = null;
    activeSearchMatch.value = null;
    diffSearchOpen.value = false;
    resetFeedPosition();
  },
);

watch(
  () => workspace.fileFilter.value,
  (filter) => {
    if (filter !== "updated" && retainedUpdatedFilterPaths.value.size > 0) {
      retainedUpdatedFilterPaths.value = new Set();
    }
  },
);

// Dismiss the `updated` badge after the user views the loaded, expanded file for a couple of seconds;
// the badge automatically returns if a newer version of the file arrives.
const activeUpdatedCandidate = computed(() => {
  if (!isWindowActive.value) return null;
  const path = workspace.selectedFilePath.value;
  if (!path || collapsedFilePaths.value.has(path)) return null;
  const entry = workspace.entries.value.find((e) => e.path === path);
  if (!entry || entry.reviewStatus !== "updated") return null;
  if (workspace.loadingPaths.value.has(path)) return null;
  const hasLoadedDetail =
    path in workspace.fileDiffsByPath.value ||
    path in workspace.imageDiffsByPath.value;
  if (!hasLoadedDetail) return null;
  return `${path}\0${entry.beforeHash ?? ""}\0${entry.contentHash}`;
});

watch(activeUpdatedCandidate, (candidate, _prev, onCleanup) => {
  if (!candidate) return;
  const path = candidate.slice(0, candidate.indexOf("\0"));
  const timer = setTimeout(() => {
    if (activeUpdatedCandidate.value !== candidate) return;
    if (workspace.fileFilter.value === "updated") {
      const next = new Set(retainedUpdatedFilterPaths.value);
      next.add(path);
      retainedUpdatedFilterPaths.value = next;
    }
    workspace.acknowledgeUpdatedFile(path);
  }, UPDATED_BADGE_VIEW_MS);
  onCleanup(() => {
    clearTimeout(timer);
  });
});

// Keep selectedFilePath synced with top of feed in tree order when feed resets/updates
watch(
  feedEntries,
  (list) => {
    if (list.length === 0) {
      workspace.selectedFilePath.value = null;
      return;
    }
    if (
      !workspace.selectedFilePath.value ||
      !list.some((e) => e.path === workspace.selectedFilePath.value)
    ) {
      workspace.selectedFilePath.value = list[0].path;
    }
  },
  { immediate: true },
);

function suppressScrollSpy(durationMs: number) {
  programmaticScrollUntil = Math.max(
    programmaticScrollUntil,
    Date.now() + durationMs,
  );
  if (scrollSpyRaf !== 0) {
    cancelAnimationFrame(scrollSpyRaf);
    scrollSpyRaf = 0;
  }
}

function captureViewportAnchor() {
  const container = feedScrollRef.value;
  const list = feedEntries.value;
  if (!container || list.length === 0) return;

  const top = container.scrollTop;
  const found = top > 4 ? findLastSectionAtOrAbove(list, top) : null;
  const path = found?.path ?? list[0].path;
  const offsetTop =
    found?.offsetTop ?? sectionElements.get(path)?.offsetTop ?? 0;
  viewportAnchor = {
    path,
    offsetTop,
    offsetWithinAnchor: Math.max(0, top - offsetTop),
  };
}

function restoreFeedScrollAnchor() {
  const container = feedScrollRef.value;
  if (!container) return;

  if (pinnedScrollTarget) {
    const targetEl = sectionElements.get(pinnedScrollTarget.path);
    if (targetEl) {
      const maxScrollTop = Math.max(
        0,
        container.scrollHeight - container.clientHeight,
      );
      const desiredOffset = collapsedFilePaths.value.has(pinnedScrollTarget.path)
        ? 0
        : Math.min(
            pinnedScrollTarget.offsetWithin ?? 0,
            Math.max(0, targetEl.offsetHeight - 1),
          );
      const desiredTop = Math.min(targetEl.offsetTop + desiredOffset, maxScrollTop);
      if (Math.abs(container.scrollTop - desiredTop) > 1) {
        suppressScrollSpy(300);
        container.scrollTop = desiredTop;
      }
      viewportAnchor = {
        path: pinnedScrollTarget.path,
        offsetTop: targetEl.offsetTop,
        offsetWithinAnchor: desiredOffset,
      };
    }
    return;
  }

  if (!viewportAnchor) return;
  const anchorEl = sectionElements.get(viewportAnchor.path);
  if (!anchorEl) return;

  const newOffsetTop = anchorEl.offsetTop;
  const clampedWithin = collapsedFilePaths.value.has(viewportAnchor.path)
    ? 0
    : Math.min(
        viewportAnchor.offsetWithinAnchor,
        Math.max(0, anchorEl.offsetHeight - 1),
      );
  const moved =
    newOffsetTop !== viewportAnchor.offsetTop ||
    clampedWithin !== viewportAnchor.offsetWithinAnchor;
  if (!moved) return;

  const desiredTop = Math.max(0, newOffsetTop + clampedWithin);
  suppressScrollSpy(300);
  if (Math.abs(container.scrollTop - desiredTop) > 1) {
    container.scrollTop = desiredTop;
  }
  viewportAnchor = {
    path: viewportAnchor.path,
    offsetTop: newOffsetTop,
    offsetWithinAnchor: clampedWithin,
  };
}

// Auto-collapse reviewed / auto-accepted files in the feed unless explicitly expanded by user
watch(
  () => workspace.entries.value,
  (nextEntries, prevEntries) => {
    const prevReviewed = new Set(
      (prevEntries ?? [])
        .filter((e) => e.reviewStatus === "reviewed")
        .map((e) => e.path),
    );
    const nextCollapsed = new Set(collapsedFilePaths.value);
    const nextManual = new Set(manuallyExpandedPaths.value);
    const newlyExpandedPaths: string[] = [];
    let collapsedChanged = false;
    let manualChanged = false;

    for (const entry of nextEntries) {
      if (entry.reviewStatus === "reviewed") {
        if (!nextManual.has(entry.path) && !nextCollapsed.has(entry.path)) {
          nextCollapsed.add(entry.path);
          collapsedChanged = true;
        }
      } else if (prevReviewed.has(entry.path)) {
        if (nextCollapsed.delete(entry.path)) {
          collapsedChanged = true;
          newlyExpandedPaths.push(entry.path);
        }
        if (nextManual.delete(entry.path)) {
          manualChanged = true;
        }
      }
    }

    if (collapsedChanged) {
      captureViewportAnchor();
      suppressScrollSpy(600);
      collapsedFilePaths.value = nextCollapsed;
      void nextTick(() => {
        restoreFeedScrollAnchor();
        if (newlyExpandedPaths.length === 0) return;
        const containerRect = feedScrollRef.value?.getBoundingClientRect();
        for (const path of newlyExpandedPaths) {
          const el = sectionElements.get(path);
          const isNearViewport =
            containerRect &&
            el &&
            el.getBoundingClientRect().bottom >= containerRect.top - 60 &&
            el.getBoundingClientRect().top <= containerRect.bottom + 500;
          if (workspace.selectedFilePath.value === path || isNearViewport) {
            workspace.setPathVisible(path, true);
            workspace.ensureFileLoaded(path, {
              priority:
                workspace.selectedFilePath.value === path ? "high" : "normal",
            });
          }
        }
      });
    }
    if (manualChanged) {
      manuallyExpandedPaths.value = nextManual;
    }
  },
  { immediate: true },
);

// Lazy-load diffs as file sections approach viewport
const feedPathSignature = computed(() =>
  feedEntries.value.map((e) => e.path).join("\0"),
);

watch(
  [feedScrollRef, feedPathSignature],
  ([container], _prev, onCleanup) => {
    viewportAnchor = null;
    if (!container || typeof IntersectionObserver === "undefined") return;

    const loadObserver = new IntersectionObserver(
      (observerEntries) => {
        for (const item of observerEntries) {
          const path = (item.target as HTMLElement).dataset.filePath;
          if (!path) continue;
          const isCollapsed = collapsedFilePaths.value.has(path);
          workspace.setPathVisible(path, item.isIntersecting && !isCollapsed);
          if (item.isIntersecting && !isCollapsed) {
            workspace.ensureFileLoaded(path, { priority: "normal" });
          }
        }
      },
      {
        root: container,
        rootMargin: "60px 0px 500px 0px",
        threshold: 0,
      },
    );

    for (const entry of feedEntries.value) {
      const el = sectionElements.get(entry.path);
      if (el) {
        loadObserver.observe(el);
      }
    }

    onCleanup(() => {
      loadObserver.disconnect();
    });
  },
  { flush: "post" },
);

// Keep scroll position anchored when sections above viewport load/resize,
// and keep explicit jump targets pinned until the user manually scrolls.
watch(
  [feedScrollRef, feedListRef],
  ([container, listEl], _prev, onCleanup) => {
    if (!container || !listEl || typeof ResizeObserver === "undefined") return;
    const resizeObserver = new ResizeObserver(() => {
      restoreFeedScrollAnchor();
    });

    resizeObserver.observe(listEl);
    onCleanup(() => {
      resizeObserver.disconnect();
    });
  },
  { flush: "post" },
);

function findLastSectionAtOrAbove(
  list: DiffFileEntry[],
  threshold: number,
): { path: string; offsetTop: number } | null {
  let lo = 0;
  let hi = list.length - 1;
  let bestIdx = -1;
  let missingMid = false;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const el = sectionElements.get(list[mid].path);
    if (!el) {
      missingMid = true;
      break;
    }
    if (el.offsetTop <= threshold) {
      bestIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (missingMid) {
    let fallback: { path: string; offsetTop: number } | null = null;
    for (const entry of list) {
      const el = sectionElements.get(entry.path);
      if (el && el.offsetTop <= threshold) {
        fallback = { path: entry.path, offsetTop: el.offsetTop };
      }
    }
    return fallback;
  }

  if (bestIdx < 0) return null;
  const path = list[bestIdx].path;
  const el = sectionElements.get(path);
  return el ? { path, offsetTop: el.offsetTop } : null;
}

function onFeedScroll() {
  if (Date.now() < programmaticScrollUntil) return;
  if (scrollSpyRaf !== 0) return;
  scrollSpyRaf = requestAnimationFrame(() => {
    scrollSpyRaf = 0;
    if (Date.now() < programmaticScrollUntil) return;
    const container = feedScrollRef.value;
    const list = feedEntries.value;
    if (!container || list.length === 0) return;

    const top = container.scrollTop;
    let activePath = list[0].path;
    if (top > 4) {
      const active = findLastSectionAtOrAbove(list, top + 56);
      if (active) {
        activePath = active.path;
      }
      const anchor = findLastSectionAtOrAbove(list, top);
      const anchorPath = anchor?.path ?? list[0].path;
      const anchorTop =
        anchor?.offsetTop ?? sectionElements.get(anchorPath)?.offsetTop ?? 0;
      viewportAnchor = {
        path: anchorPath,
        offsetTop: anchorTop,
        offsetWithinAnchor: Math.max(0, top - anchorTop),
      };
    } else {
      const firstTop = sectionElements.get(list[0].path)?.offsetTop ?? 0;
      viewportAnchor = {
        path: list[0].path,
        offsetTop: firstTop,
        offsetWithinAnchor: Math.max(0, top - firstTop),
      };
    }
    if (workspace.selectedFilePath.value !== activePath) {
      workspace.selectedFilePath.value = activePath;
    }
  });
}

function scrollToFile(path: string, options?: { expand?: boolean }) {
  const shouldExpand = options?.expand ?? true;
  if (shouldExpand) {
    expandFile(path);
  }
  if (!feedEntries.value.some((e) => e.path === path)) {
    const nextPinned = new Set(pinnedFeedPaths.value);
    nextPinned.add(path);
    pinnedFeedPaths.value = nextPinned;
  }

  pinnedScrollTarget = { path };
  workspace.selectedFilePath.value = path;
  suppressScrollSpy(600);
  if (!collapsedFilePaths.value.has(path)) {
    workspace.ensureFileLoaded(path, { priority: "high" });
  }

  void nextTick(() => {
    const container = feedScrollRef.value;
    const section = sectionElements.get(path);
    if (container && section) {
      container.scrollTop = section.offsetTop;
      viewportAnchor = {
        path,
        offsetTop: section.offsetTop,
        offsetWithinAnchor: 0,
      };
    }
  });
}

function toggleFileCollapse(path: string) {
  captureViewportAnchor();
  suppressScrollSpy(400);
  const next = new Set(collapsedFilePaths.value);
  const nextManual = new Set(manuallyExpandedPaths.value);
  if (next.has(path)) {
    next.delete(path);
    nextManual.add(path);
    collapsedFilePaths.value = next;
    manuallyExpandedPaths.value = nextManual;
    workspace.setPathVisible(path, true);
    workspace.ensureFileLoaded(path, { priority: "high" });
  } else {
    next.add(path);
    nextManual.delete(path);
    collapsedFilePaths.value = next;
    manuallyExpandedPaths.value = nextManual;
  }
  void nextTick(() => restoreFeedScrollAnchor());
}

function findNextUnreviewedPath(
  orderedPaths: string[],
  currentEntries: DiffFileEntry[],
  fromPath: string,
): string | null {
  const currentByPath = new Map(
    currentEntries.map((entry) => [entry.path, entry]),
  );
  const startIdx = orderedPaths.indexOf(fromPath);
  if (startIdx >= 0 && orderedPaths.length > 0) {
    for (let step = 1; step <= orderedPaths.length; step++) {
      const candidatePath =
        orderedPaths[(startIdx + step) % orderedPaths.length];
      const candidate = currentByPath.get(candidatePath);
      if (
        candidate &&
        candidate.path !== fromPath &&
        candidate.reviewStatus !== "reviewed"
      ) {
        return candidate.path;
      }
    }
  }
  const fallback = currentEntries.find(
    (entry) => entry.path !== fromPath && entry.reviewStatus !== "reviewed",
  );
  return fallback?.path ?? null;
}

async function handleToggleReviewed(
  path: string,
  options?: { advanceOnReviewed?: boolean },
) {
  const orderedPathsBefore = options?.advanceOnReviewed
    ? feedEntries.value.map((e) => e.path)
    : [];
  const nextReviewed = await workspace.toggleFileReviewed(path);
  if (nextReviewed === null) return;
  const nextCollapsed = new Set(collapsedFilePaths.value);
  const nextManual = new Set(manuallyExpandedPaths.value);
  nextManual.delete(path);
  const wasCollapsed = nextCollapsed.has(path);
  let collapsedChanged = false;
  if (nextReviewed) {
    if (!wasCollapsed) {
      nextCollapsed.add(path);
      collapsedChanged = true;
    }
  } else {
    if (wasCollapsed) {
      nextCollapsed.delete(path);
      collapsedChanged = true;
    }
    workspace.setPathVisible(path, true);
    workspace.ensureFileLoaded(path, { priority: "high" });
  }
  const nextPath =
    nextReviewed && options?.advanceOnReviewed
      ? findNextUnreviewedPath(orderedPathsBefore, feedEntries.value, path)
      : null;
  manuallyExpandedPaths.value = nextManual;
  if (nextPath) {
    if (collapsedChanged) {
      collapsedFilePaths.value = nextCollapsed;
    }
    scrollToFile(nextPath, { expand: true });
    return;
  }
  if (collapsedChanged) {
    captureViewportAnchor();
    suppressScrollSpy(600);
    collapsedFilePaths.value = nextCollapsed;
    void nextTick(() => restoreFeedScrollAnchor());
  }
  if (nextReviewed && options?.advanceOnReviewed) {
    workspace.notify(m.value.app.allFilesReviewed);
  }
}

async function handleSetPathsReviewed(
  paths: string[],
  reviewed: boolean,
): Promise<boolean> {
  const ok = await workspace.setPathsReviewed(paths, reviewed);
  if (!ok) return false;
  const nextCollapsed = new Set(collapsedFilePaths.value);
  const nextManual = new Set(manuallyExpandedPaths.value);
  const containerRect = !reviewed
    ? feedScrollRef.value?.getBoundingClientRect()
    : undefined;
  let collapsedChanged = false;

  for (const path of paths) {
    nextManual.delete(path);
    if (reviewed) {
      if (!nextCollapsed.has(path)) {
        nextCollapsed.add(path);
        collapsedChanged = true;
      }
    } else {
      if (nextCollapsed.delete(path)) {
        collapsedChanged = true;
      }
      const el = sectionElements.get(path);
      const isNearViewport =
        containerRect &&
        el &&
        el.getBoundingClientRect().bottom >= containerRect.top - 60 &&
        el.getBoundingClientRect().top <= containerRect.bottom + 500;
      if (workspace.selectedFilePath.value === path || isNearViewport) {
        workspace.setPathVisible(path, true);
        workspace.ensureFileLoaded(path, {
          priority: workspace.selectedFilePath.value === path ? "high" : "normal",
        });
      }
    }
  }
  if (collapsedChanged) {
    captureViewportAnchor();
    suppressScrollSpy(600);
    collapsedFilePaths.value = nextCollapsed;
    void nextTick(() => restoreFeedScrollAnchor());
  }
  manuallyExpandedPaths.value = nextManual;
  return true;
}

async function handleToggleStageReviewed(
  paths: string[],
  reviewed: boolean,
  stageId: string,
) {
  const ok = await handleSetPathsReviewed(paths, reviewed);
  if (!ok || !reviewed || workspace.selectedStageId.value !== stageId) return;
  const next = workspace.findNextUnreviewedStage(stageId);
  if (!next) return;
  workspace.selectStage(next.id);
  resetFeedPosition();
}

function selectRelativeFile(delta: 1 | -1) {
  const list = feedEntries.value;
  if (list.length === 0) return;
  const currentIdx = list.findIndex(
    (e) => e.path === workspace.selectedFilePath.value,
  );
  const nextIdx =
    currentIdx < 0 ? 0 : (currentIdx + delta + list.length) % list.length;
  scrollToFile(list[nextIdx].path, { expand: false });
}

function selectNextUnreviewed() {
  const list = feedEntries.value;
  if (list.length === 0) return;
  const currentIdx = list.findIndex(
    (e) => e.path === workspace.selectedFilePath.value,
  );
  for (let step = 1; step <= list.length; step++) {
    const candidate = list[(currentIdx + step) % list.length];
    if (candidate.reviewStatus !== "reviewed") {
      scrollToFile(candidate.path, { expand: true });
      return;
    }
  }
  workspace.notify(m.value.app.allFilesReviewed);
}

function jumpFeedHunk(direction: 1 | -1) {
  clearPinnedScrollTarget();
  const container = feedScrollRef.value;
  if (!container) return;
  const containerTop = container.getBoundingClientRect().top;
  const hunks = Array.from(
    container.querySelectorAll<HTMLElement>(".diff-hunk-header"),
  );

  if (direction === 1) {
    const maxScrollTop = Math.max(
      0,
      container.scrollHeight - container.clientHeight,
    );
    const nextHunk = hunks.find(
      (el) => el.getBoundingClientRect().top - containerTop > 48,
    );
    if (nextHunk) {
      const targetTop = Math.max(
        0,
        container.scrollTop +
          (nextHunk.getBoundingClientRect().top - containerTop) -
          44,
      );
      if (
        container.scrollTop < maxScrollTop - 1 &&
        targetTop > container.scrollTop + 1
      ) {
        container.scrollTo({ top: targetTop, behavior: "smooth" });
        return;
      }
    }
  } else {
    const prevHunk = [...hunks]
      .reverse()
      .find((el) => el.getBoundingClientRect().top - containerTop < 36);
    if (prevHunk) {
      const targetTop =
        container.scrollTop +
        (prevHunk.getBoundingClientRect().top - containerTop) -
        44;
      container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
      return;
    }
  }

  selectRelativeFile(direction);
}

async function handleResetSession() {
  const confirmed = await confirmDestructiveAction(
    m.value.app.confirmResetSession,
    m.value.app.confirmResetSessionOk,
  );
  if (confirmed) void workspace.resetSession();
}

function resetFileFilters() {
  workspace.fileFilter.value = "all";
  workspace.searchQuery.value = "";
}

function showLatestCommit() {
  const latest = workspace.commits.value[0];
  if (latest) void workspace.setCompareSource({ kind: "commit", sha: latest.sha });
}

// Hidden while refs load and when the current branch is itself the default base
const canCompareWithDefaultBase = computed(
  () =>
    workspace.refs.value.length > 0 &&
    pickDefaultBaseRef(workspace.refs.value) !==
      workspace.repoContext.value?.currentBranch,
);

function compareWithDefaultBase() {
  void workspace.setCompareSource({
    kind: "range",
    base: pickDefaultBaseRef(workspace.refs.value),
    head: "HEAD",
  });
}

function openSettingsDialog() {
  quickDialogOpen.value = false;
  settingsOpen.value = true;
}

let tabSwitchSeq = 0;
let loadedTabId: string | null = tabState.activeTabId.value;

function captureTabSnapshot(): TabUiSnapshot | undefined {
  if (loadedTabId !== tabState.activeTabId.value) return undefined;
  const scrollTop = feedScrollRef.value?.scrollTop ?? 0;
  let scrollAnchorPath: string | null = null;
  let scrollAnchorOffset = 0;
  if (pinnedScrollTarget) {
    scrollAnchorPath = pinnedScrollTarget.path;
    scrollAnchorOffset = Math.max(0, pinnedScrollTarget.offsetWithin ?? 0);
  } else if (feedScrollRef.value && feedEntries.value.length > 0 && scrollTop > 4) {
    const list = feedEntries.value;
    const found = findLastSectionAtOrAbove(list, scrollTop);
    if (found && (found.offsetTop > 0 || found.path === list[0].path)) {
      scrollAnchorPath = found.path;
      scrollAnchorOffset = Math.max(0, scrollTop - found.offsetTop);
    } else if (
      viewportAnchor &&
      list.some((e) => e.path === viewportAnchor!.path)
    ) {
      scrollAnchorPath = viewportAnchor.path;
      scrollAnchorOffset = Math.max(0, viewportAnchor.offsetWithinAnchor);
    } else {
      scrollAnchorPath = workspace.selectedFilePath.value;
      scrollAnchorOffset = 0;
    }
  }
  return {
    selectedFilePath: workspace.selectedFilePath.value,
    selectedStageId: workspace.selectedStageId.value,
    scrollTop,
    scrollAnchorPath,
    scrollAnchorOffset,
    collapsedFilePaths: [...collapsedFilePaths.value],
    fileFilter: workspace.fileFilter.value,
    searchQuery: workspace.searchQuery.value,
    isRightPanelOpen: workspace.isRightPanelOpen.value,
    seenUpdatedVersions: workspace.exportSeenUpdatedVersions(),
  };
}

async function loadTabIntoWorkspace(tab: WorkspaceTab) {
  const seq = ++tabSwitchSeq;
  const savedSnapshot = tab.snapshot;
  if (!tab.repoPath) {
    loadedTabId = tab.id;
    workspace.clearRepo();
    return;
  }

  const openReviewPanel = tab.openReviewPanelOnActivate;
  const pendingRefArg = tab.pendingRefArg;

  const opened = await workspace.openRepo(tab.repoPath, pendingRefArg, null, {
    compareSource: pendingRefArg ? null : tab.compareSource,
    openReviewPanel,
  });
  if (seq !== tabSwitchSeq || tabState.activeTabId.value !== tab.id) return;

  tab.pendingRefArg = null;
  tab.openReviewPanelOnActivate = false;
  tab.snapshot = null;
  const pendingError = tab.pendingContextError ?? null;
  tab.pendingContextError = null;
  loadedTabId = tab.id;

  if (!opened) {
    workspace.clearRepo();
    return;
  }

  if (pendingError) {
    workspace.notify(m.value.workspace.contextLoadError(pendingError));
  }

  if (savedSnapshot) {
    workspace.restoreSeenUpdatedVersions(savedSnapshot.seenUpdatedVersions);
    workspace.fileFilter.value = savedSnapshot.fileFilter;
    workspace.searchQuery.value = savedSnapshot.searchQuery;
    if (typeof savedSnapshot.isRightPanelOpen === "boolean") {
      workspace.isRightPanelOpen.value = savedSnapshot.isRightPanelOpen;
    }
    if (savedSnapshot.selectedStageId) {
      workspace.selectStage(savedSnapshot.selectedStageId);
      if (!workspace.selectedStage.value) {
        workspace.selectStage(null);
      }
    }
    const savedCollapsed = new Set(savedSnapshot.collapsedFilePaths);
    const reconciledCollapsed = new Set<string>();
    for (const entry of workspace.entries.value) {
      if (entry.reviewStatus === "updated") continue;
      if (
        entry.reviewStatus === "reviewed" ||
        savedCollapsed.has(entry.path)
      ) {
        reconciledCollapsed.add(entry.path);
      }
    }
    collapsedFilePaths.value = reconciledCollapsed;
    if (
      savedSnapshot.selectedFilePath &&
      feedEntries.value.some(
        (e) => e.path === savedSnapshot.selectedFilePath,
      )
    ) {
      workspace.selectedFilePath.value = savedSnapshot.selectedFilePath;
    }
    await nextTick();
    if (seq !== tabSwitchSeq || tabState.activeTabId.value !== tab.id) return;
    const targetAnchorPath =
      savedSnapshot.scrollAnchorPath &&
      feedEntries.value.some((e) => e.path === savedSnapshot.scrollAnchorPath)
        ? savedSnapshot.scrollAnchorPath
        : savedSnapshot.scrollTop > 4 &&
            savedSnapshot.selectedFilePath &&
            feedEntries.value.some(
              (e) => e.path === savedSnapshot.selectedFilePath,
            )
          ? savedSnapshot.selectedFilePath
          : null;
    if (targetAnchorPath && feedScrollRef.value) {
      const targetEl = sectionElements.get(targetAnchorPath);
      if (targetEl) {
        const rawOffset =
          savedSnapshot.scrollAnchorPath === targetAnchorPath
            ? Math.max(0, savedSnapshot.scrollAnchorOffset ?? 0)
            : 0;
        const desiredOffset = collapsedFilePaths.value.has(targetAnchorPath)
          ? 0
          : rawOffset;
        const immediateOffset =
          targetEl.offsetHeight > 0
            ? Math.min(desiredOffset, Math.max(0, targetEl.offsetHeight - 1))
            : desiredOffset;
        pinnedScrollTarget = {
          path: targetAnchorPath,
          offsetWithin: desiredOffset,
        };
        suppressScrollSpy(600);
        feedScrollRef.value.scrollTop = Math.max(
          0,
          targetEl.offsetTop + immediateOffset,
        );
        viewportAnchor = {
          path: targetAnchorPath,
          offsetTop: targetEl.offsetTop,
          offsetWithinAnchor: immediateOffset,
        };
        if (!collapsedFilePaths.value.has(targetAnchorPath)) {
          workspace.setPathVisible(targetAnchorPath, true);
          workspace.ensureFileLoaded(targetAnchorPath, { priority: "high" });
        }
        syncVisibleExpandedSections();
      }
    } else if (feedScrollRef.value && savedSnapshot.scrollTop > 0) {
      feedScrollRef.value.scrollTop = savedSnapshot.scrollTop;
      syncVisibleExpandedSections();
    }
  }
}

function handleNewTab() {
  tabSwitchSeq += 1;
  const created = tabState.createTab(captureTabSnapshot());
  loadedTabId = created.id;
  workspace.clearRepo();
}

function handleSelectTab(tabId: string) {
  const next = tabState.activateTab(tabId, captureTabSnapshot());
  if (next) {
    void loadTabIntoWorkspace(next);
  }
}

function handleSelectTabIndex(index: number) {
  const effectiveIndex =
    index === 8 ? tabState.tabs.value.length - 1 : index;
  const next = tabState.activateTabByIndex(effectiveIndex, captureTabSnapshot());
  if (next) {
    void loadTabIntoWorkspace(next);
  }
}

function handleRelativeTab(delta: 1 | -1) {
  const next = tabState.activateRelativeTab(delta, captureTabSnapshot());
  if (next) {
    void loadTabIntoWorkspace(next);
  }
}

function handleCloseTab(tabId: string) {
  const result = tabState.closeTab(tabId);
  if (result.closedLast) {
    void closeCurrentWindow();
    return;
  }
  if (result.nextActive) {
    void loadTabIntoWorkspace(result.nextActive);
  }
}

function handleIncomingOpenTab(payload: OpenTabPayload) {
  const outcome = tabState.receiveIncomingLaunch(payload);
  if (outcome.kind === "load-active") {
    void loadTabIntoWorkspace(outcome.tab).then(() => {
      if (outcome.contextError) {
        workspace.notify(m.value.workspace.contextLoadError(outcome.contextError));
      }
    });
  }
}

watch(
  [() => workspace.repoContext.value, () => workspace.compareSource.value],
  ([ctx, source]) => {
    if (loadedTabId !== tabState.activeTabId.value) return;
    tabState.syncActiveFromWorkspace(ctx, source);
  },
);

useKeyboardNavigation({
  nextFile: () => selectRelativeFile(1),
  prevFile: () => selectRelativeFile(-1),
  nextHunk: () => jumpFeedHunk(1),
  prevHunk: () => jumpFeedHunk(-1),
  nextUnreviewed: selectNextUnreviewed,
  toggleReviewed: () => {
    const path = workspace.selectedFilePath.value;
    if (!path || isTogglingReviewedFromKeyboard) return;
    isTogglingReviewedFromKeyboard = true;
    void handleToggleReviewed(path, { advanceOnReviewed: true }).finally(() => {
      isTogglingReviewedFromKeyboard = false;
    });
  },
  copyLocation: () => {
    for (const diffView of codeDiffRefs.values()) {
      if (diffView.copySelectedLocation()) return;
    }
    const path = workspace.selectedFilePath.value;
    if (path) {
      void workspace.copyFileLocation(path);
    }
  },
  toggleViewMode: () => {
    if (!workspace.repoContext.value) return;
    void workspace.setViewMode(
      workspace.settings.value.viewMode === "unified" ? "split" : "unified",
    );
  },
  openQuickSearch: () => {
    if (!workspace.repoContext.value) return;
    settingsOpen.value = false;
    quickDialogMode.value = "search";
    quickDialogOpen.value = true;
  },
  openDiffSearch: () => {
    if (!workspace.repoContext.value) return;
    if (diffSearchOpen.value) {
      diffSearchBarRef.value?.focusInput();
    } else {
      diffSearchOpen.value = true;
    }
  },
  openSettings: openSettingsDialog,
  openShortcutsHelp: () => {
    quickDialogMode.value = "shortcuts";
    quickDialogOpen.value = true;
  },
  zoomIn: () => {
    void workspace.stepUiZoom(1);
  },
  zoomOut: () => {
    void workspace.stepUiZoom(-1);
  },
  resetZoom: () => {
    void workspace.setUiZoom(100);
  },
  newTab: handleNewTab,
  closeTab: () => handleCloseTab(tabState.activeTabId.value),
  selectTabIndex: handleSelectTabIndex,
  nextTab: () => handleRelativeTab(1),
  prevTab: () => handleRelativeTab(-1),
});

function onWindowKeyDownForScroll(event: KeyboardEvent) {
  if (
    pinnedScrollTarget &&
    (event.key === "PageDown" ||
      event.key === "PageUp" ||
      event.key === "Home" ||
      event.key === "End" ||
      event.key === " ")
  ) {
    clearPinnedScrollTarget();
  }
}

function onWindowFocusForBadge() {
  isWindowActive.value = !document.hidden;
}

function onWindowBlurForBadge() {
  isWindowActive.value = false;
}

function onVisibilityChangeForBadge() {
  isWindowActive.value = !document.hidden;
}

let isUnmounted = false;
let unlistenOpenSettings: UnlistenFn | null = null;
let unlistenOpenTab: UnlistenFn | null = null;
let unlistenNewTab: UnlistenFn | null = null;
let unlistenCloseTab: UnlistenFn | null = null;
let unlistenWindowFullscreen: UnlistenFn | null = null;
const hasOverlayTitlebar = ref(isMacOsTauri());

onMounted(() => {
  window.addEventListener("resize", onWindowResize, { passive: true });
  window.addEventListener("keydown", onWindowKeyDownForScroll, { passive: true });
  window.addEventListener("focus", onWindowFocusForBadge);
  window.addEventListener("blur", onWindowBlurForBadge);
  document.addEventListener("visibilitychange", onVisibilityChangeForBadge);
  void listenOpenSettings(openSettingsDialog)
    .then((unlisten) => {
      if (isUnmounted) {
        unlisten();
      } else {
        unlistenOpenSettings = unlisten;
      }
    })
    .catch(() => {
      // Non-Tauri preview
    });
  void listenOpenTab(handleIncomingOpenTab)
    .then((unlisten) => {
      if (isUnmounted) {
        unlisten();
      } else {
        unlistenOpenTab = unlisten;
      }
    })
    .catch(() => {
      // Non-Tauri preview
    });
  void listenNewTab(() => {
    if (document.querySelector("dialog[open]")) return;
    handleNewTab();
  })
    .then((unlisten) => {
      if (isUnmounted) {
        unlisten();
      } else {
        unlistenNewTab = unlisten;
      }
    })
    .catch(() => {
      // Non-Tauri preview
    });
  void listenCloseTab(() => {
    if (document.querySelector("dialog[open]")) return;
    handleCloseTab(tabState.activeTabId.value);
  })
    .then((unlisten) => {
      if (isUnmounted) {
        unlisten();
      } else {
        unlistenCloseTab = unlisten;
      }
    })
    .catch(() => {
      // Non-Tauri preview
    });
  if (hasOverlayTitlebar.value) {
    void watchWindowFullscreen((isFullscreen) => {
      hasOverlayTitlebar.value = !isFullscreen;
    })
      .then((unlisten) => {
        if (isUnmounted) {
          unlisten();
        } else {
          unlistenWindowFullscreen = unlisten;
        }
      })
      .catch(() => {
        // Non-Tauri preview
      });
  }
  void workspace.init();
});

onUnmounted(() => {
  isUnmounted = true;
  unlistenOpenSettings?.();
  unlistenOpenSettings = null;
  unlistenOpenTab?.();
  unlistenOpenTab = null;
  unlistenNewTab?.();
  unlistenNewTab = null;
  unlistenCloseTab?.();
  unlistenCloseTab = null;
  unlistenWindowFullscreen?.();
  unlistenWindowFullscreen = null;
  window.removeEventListener("resize", onWindowResize);
  window.removeEventListener("keydown", onWindowKeyDownForScroll);
  window.removeEventListener("focus", onWindowFocusForBadge);
  window.removeEventListener("blur", onWindowBlurForBadge);
  document.removeEventListener("visibilitychange", onVisibilityChangeForBadge);
  if (scrollSpyRaf !== 0) {
    cancelAnimationFrame(scrollSpyRaf);
    scrollSpyRaf = 0;
  }
  workspace.dispose();
});
</script>

<template>
  <div class="app-shell">
    <TabBar
      :tabs="tabState.tabs.value"
      :active-tab-id="tabState.activeTabId.value"
      :overlay-titlebar="hasOverlayTitlebar"
      @select="handleSelectTab($event)"
      @close="handleCloseTab($event)"
      @new-tab="handleNewTab()"
    />

    <AppHeader
      v-if="workspace.repoContext.value"
      :repo-context="workspace.repoContext.value"
      :compare-source="workspace.compareSource.value"
      :commits="workspace.commits.value"
      :range-commits="workspace.rangeCommits.value"
      :is-loading-range-commits="workspace.isLoadingRangeCommits.value"
      :range-origin="workspace.rangeOrigin.value"
      :refs="workspace.refs.value"
      :is-loading="workspace.isLoadingEntries.value"
      :loading-label="workspace.loadingContextLabel.value"
      :left-panel-open="effectiveLeftPanelOpen"
      :right-panel-open="effectiveRightPanelOpen"
      :default-range-merge-base="workspace.settings.value.rangeMergeBase"
      @open-repo="workspace.openRepo($event)"
      @browse-repo="workspace.browseAndOpenRepo()"
      @change-source="workspace.setCompareSource($event)"
      @select-range-commit="workspace.openRangeCommit($event)"
      @return-to-range="workspace.returnToRange()"
      @update-range-merge-base-preference="
        workspace.setRangeMergeBasePreference($event)
      "
      @toggle-left-panel="handleToggleLeftPanel()"
      @toggle-right-panel="handleToggleRightPanel()"
      @refresh="workspace.refreshRepo()"
      @open-settings="openSettingsDialog()"
    />

    <!-- Welcome screen when no repository is open -->
    <main v-if="!workspace.repoContext.value" class="welcome-screen">
      <section class="welcome-card">
        <h1>lgtmaybe</h1>
        <p class="welcome-sub">
          {{ m.app.welcomeSubtitle }}
        </p>
        <button
          type="button"
          class="btn-primary"
          :disabled="Boolean(workspace.loadingContextLabel.value)"
          @click="workspace.browseAndOpenRepo()"
        >
          {{ m.app.openGitRepo }}
        </button>

        <div
          v-if="workspace.loadingContextLabel.value"
          class="welcome-loading"
          role="status"
        >
          <span class="spinner spinner-sm" aria-hidden="true" />
          <span>{{ workspace.loadingContextLabel.value }}</span>
        </div>

        <div
          v-if="workspace.settings.value.recentRepos.length > 0"
          class="recent-block"
        >
          <h2>{{ m.app.recentRepos }}</h2>
          <ul class="recent-list">
            <li
              v-for="repo in workspace.settings.value.recentRepos"
              :key="repo.path"
            >
              <button
                type="button"
                class="recent-item"
                :disabled="Boolean(workspace.loadingContextLabel.value)"
                @click="workspace.openRepo(repo.path)"
              >
                <span class="recent-name">{{ repo.name }}</span>
                <span class="recent-path mono">{{ repo.path }}</span>
              </button>
            </li>
          </ul>
        </div>

        <p class="welcome-hint">
          {{ m.app.welcomeHintBefore }} <kbd class="mono">?</kbd>{{ m.app.welcomeHintAfter }}
        </p>
      </section>
    </main>

    <!-- Main 3-pane review workspace (Left Tree | Center Diff | Right Overview) -->
    <div v-else class="workspace">
      <template v-if="effectiveLeftPanelOpen">
        <FileTreeSidebar
          v-model:search-query="workspace.searchQuery.value"
          v-model:file-filter="workspace.fileFilter.value"
          :entries="workspace.scopedEntries.value"
          :tree-data="treeData"
          :selected-file-path="workspace.selectedFilePath.value"
          :selected-stage="workspace.selectedStage.value"
          :selected-stage-number="workspace.selectedStageNumber.value"
          :next-stage="workspace.nextStage.value"
          :total-additions="workspace.scopedAdditions.value"
          :total-deletions="workspace.scopedDeletions.value"
          :is-switching="Boolean(workspace.loadingContextLabel.value)"
          :icon-pack="workspace.settings.value.iconPack"
          :icon-theme-mode="workspace.activeScheme.value.mode"
          :width="leftPane.width.value"
          @select-file="scrollToFile($event, { expand: true })"
          @toggle-reviewed="handleToggleReviewed($event)"
          @toggle-paths-reviewed="handleSetPathsReviewed"
          @toggle-stage-reviewed="handleToggleStageReviewed"
          @clear-stage-selection="handleClearStageSelection()"
          @select-next-stage="handleSelectNextStage()"
        />

        <div
          class="resize-sash"
          :class="{ 'is-dragging': leftPane.isDragging.value }"
          role="separator"
          aria-orientation="vertical"
          :aria-label="m.app.resizeFileTreeAria"
          @pointerdown="leftPane.onPointerDown"
          @pointermove="leftPane.onPointerMove"
          @pointerup="leftPane.onPointerUp"
          @pointercancel="leftPane.onPointerCancel"
          @lostpointercapture="leftPane.onLostPointerCapture"
        />
      </template>

      <main class="diff-workspace">
        <GlobalDiffBar
          :view-mode="workspace.settings.value.viewMode"
          :ignore-whitespace="workspace.settings.value.ignoreWhitespace"
          :collapse-imports="workspace.settings.value.collapseImports"
          :word-wrap="workspace.settings.value.wordWrap"
          :compact-split="workspace.settings.value.compactSplit"
          :all-files-collapsed="allFilesCollapsed"
          @change-view-mode="workspace.setViewMode($event)"
          @toggle-ignore-whitespace="
            workspace.toggleIgnoreWhitespace();
            void nextTick(() => syncVisibleExpandedSections());
          "
          @toggle-collapse-imports="workspace.toggleCollapseImports()"
          @toggle-word-wrap="workspace.toggleWordWrap()"
          @toggle-compact-split="workspace.toggleCompactSplit()"
          @toggle-collapse-all="toggleCollapseAll()"
          @open-diff-search="diffSearchOpen = true"
          @reset-session="handleResetSession()"
        />

        <DiffSearchBar
          v-if="workspace.repoContext.value"
          ref="diffSearchBarRef"
          :open="diffSearchOpen"
          :repo-path="workspace.repoContext.value.rootPath"
          :source="workspace.compareSource.value"
          :scope-paths="searchScopePaths"
          @close="diffSearchOpen = false"
          @jump-to-match="handleJumpToSearchMatch"
        />

        <div
          v-if="workspace.loadingContextLabel.value"
          class="loading-state"
          role="status"
        >
          <span class="spinner" aria-hidden="true" />
          <span>{{ workspace.loadingContextLabel.value }}</span>
        </div>

        <div
          v-else-if="feedEntries.length > 0"
          ref="feedScrollRef"
          class="diff-feed-scroll"
          @scroll="onFeedScroll"
          @wheel.passive="clearPinnedScrollTarget"
          @touchstart.passive="clearPinnedScrollTarget"
          @pointerdown="clearPinnedScrollTarget"
        >
          <div ref="feedListRef" class="diff-feed-list">
            <section
              v-for="entry in feedEntries"
              :key="entry.path"
              :ref="(el) => setSectionRef(entry.path, el)"
              :data-file-path="entry.path"
              class="diff-file-section"
              :class="{
                'is-active-file': entry.path === workspace.selectedFilePath.value,
                'is-collapsed-file': collapsedFilePaths.has(entry.path),
              }"
            >
              <FileHeaderBar
                :replacement="replacements.get(entry.path)"
                @accept-replacement="handleSetPathsReviewed($event, true)"
                :entry="entry"
                :can-show-since-last-review="canShowSinceLastReviewFor(entry.path)"
                :is-showing-since-last-review="isShowingSinceLastReviewFor(entry.path)"
                :collapsed="collapsedFilePaths.has(entry.path)"
                :active="entry.path === workspace.selectedFilePath.value"
                :icon-pack="workspace.settings.value.iconPack"
                :icon-theme-mode="workspace.activeScheme.value.mode"
                :is-svg="isSvgPath(entry.path)"
                :is-svg-code-view="isSvgPath(entry.path) && !workspace.isFileInPreview(entry.path)"
                :is-markdown="isMarkdownPath(entry.path)"
                :is-markdown-preview="isMarkdownPath(entry.path) && workspace.isFileInPreview(entry.path)"
                :markdown-preview-mode="workspace.markdownPreviewMode.value"
                :has-markdown-both-sides="hasMarkdownBothSides(entry)"
                @select="workspace.selectedFilePath.value = entry.path"
                @toggle-collapse="toggleFileCollapse(entry.path)"
                @toggle-reviewed="handleToggleReviewed(entry.path)"
                @toggle-since-last-review="workspace.toggleSinceLastReview(entry.path)"
                @toggle-svg-code-view="workspace.toggleFilePreview(entry.path)"
                @select-markdown-mode="workspace.setMarkdownViewMode(entry.path, $event)"
                @copy-path="workspace.copyFileLocation(entry.path)"
                @open-in-editor="workspace.openFileInEditor(entry.path)"
              />

              <div
                v-if="!collapsedFilePaths.has(entry.path)"
                class="diff-file-body"
                :style="{ '--estimated-body-height': `${estimateSectionBodyHeight(entry)}px` }"
              >
                <div
                  v-if="workspace.reviewNotesByPath.value.get(entry.path)?.length"
                  class="file-review-note"
                  role="note"
                  :aria-label="m.app.reviewNoteAria"
                >
                  <p
                    v-for="(note, nIdx) in workspace.reviewNotesByPath.value.get(entry.path)"
                    :key="nIdx"
                    class="file-review-note-text"
                  >
                    {{ note }}
                  </p>
                </div>

                <div
                  v-if="entry.changedDefinitions.length > 0"
                  role="group"
                  class="changed-symbols-bar"
                  :aria-label="m.app.changedSymbolsAria"
                >
                  <button
                    v-for="(def, dIdx) in entry.changedDefinitions"
                    :key="`${def.qualifiedName}:${def.line ?? dIdx}`"
                    type="button"
                    class="symbol-pill mono"
                    :class="`symbol-${def.changeKind}`"
                    :title="
                      def.changeKind === 'renamed' &&
                      def.beforeName &&
                      def.beforeName !== def.name
                        ? `${def.changeKind} ${def.kind} ${def.beforeName} → ${def.qualifiedName}${def.line ? ` (L${def.line})` : ''}`
                        : `${def.changeKind} ${def.kind} ${def.qualifiedName}${def.line ? ` (L${def.line})` : ''}`
                    "
                    @click="handleJumpToDefinition(entry.path, def)"
                  >
                    <template
                      v-if="
                        def.changeKind === 'renamed' &&
                        def.beforeName &&
                        def.beforeName !== def.name
                      "
                    >
                      <span class="symbol-old">{{ def.beforeName }}</span>
                      <span class="symbol-prefix">→</span>
                      <span>{{ def.name }}</span>
                    </template>
                    <template v-else>
                      <span class="symbol-prefix">{{
                        definitionChangePrefix(def.changeKind)
                      }}</span>
                      <span>{{ def.name }}</span>
                    </template>
                  </button>
                </div>

                <div
                  v-if="workspace.fileErrorsByPath.value[entry.path]"
                  class="diff-file-placeholder is-error"
                >
                  <span>
                    {{ m.app.loadError(workspace.fileErrorsByPath.value[entry.path]) }}
                  </span>
                  <button
                    type="button"
                    class="btn-subtle"
                    @click="
                      workspace.ensureFileLoaded(entry.path, {
                        forceReload: true,
                        priority: 'high',
                      })
                    "
                  >
                    {{ m.common.retry }}
                  </button>
                </div>

                <ImageDiffView
                  v-else-if="
                    workspace.imageDiffsByPath.value[entry.path] &&
                    (!isSvgPath(entry.path) || workspace.isFileInPreview(entry.path))
                  "
                  :image-diff="workspace.imageDiffsByPath.value[entry.path]"
                />

                <MarkdownDiffView
                  v-else-if="
                    workspace.fileDiffsByPath.value[entry.path] &&
                    isMarkdownPath(entry.path) &&
                    workspace.isFileInPreview(entry.path)
                  "
                  :detail="workspace.fileDiffsByPath.value[entry.path]"
                  :status="entry.status"
                  :preview-mode="workspace.markdownPreviewMode.value"
                  :shiki-theme="workspace.activeScheme.value.shikiTheme"
                />

                <FileSummaryCard
                  v-else-if="
                    workspace.fileDiffsByPath.value[entry.path] &&
                    summaryCardModeFor(entry.path)
                  "
                  :detail="workspace.fileDiffsByPath.value[entry.path]"
                  :mode="summaryCardModeFor(entry.path)!"
                  @show-full-diff="
                    summaryCardModeFor(entry.path) === 'large'
                      ? workspace.forceShowLargeFile(entry.path)
                      : workspace.revealMechanicalDiff(entry.path)
                  "
                />

                <CodeDiffView
                  v-else-if="workspace.fileDiffsByPath.value[entry.path]"
                  :ref="(inst) => setCodeDiffRef(entry.path, inst)"
                  :detail="workspace.fileDiffsByPath.value[entry.path]"
                  :view-mode="workspace.settings.value.viewMode"
                  :shiki-theme="workspace.activeScheme.value.shikiTheme"
                  :collapse-imports="workspace.settings.value.collapseImports"
                  :word-wrap="workspace.settings.value.wordWrap"
                  :compact-split="workspace.settings.value.compactSplit"
                  :search-highlight="
                    activeSearchMatch?.path === entry.path
                      ? {
                          side: activeSearchMatch.side,
                          line: activeSearchMatch.lineNumber,
                          startCol: activeSearchMatch.matchStartCol,
                          endCol: activeSearchMatch.matchEndCol,
                        }
                      : null
                  "
                  @copy-line-reference="
                    workspace.copyFileLocation(
                      resolveLocationPath(entry, $event.side),
                      $event.startLine,
                      $event.endLine,
                      $event.side,
                    )
                  "
                  @copy-code-snippet="
                    workspace.copyCodeSnippet(
                      resolveLocationPath(entry, $event.side),
                      $event.startLine,
                      $event.endLine,
                      $event.snippet,
                      workspace.fileDiffsByPath.value[entry.path]?.language,
                      $event.side,
                    )
                  "
                  @open-in-editor="
                    workspace.openFileInEditor(entry.path, $event.line)
                  "
                  @jump-to-move-target="
                    jumpToFileLine($event.path, $event.line, $event.side)
                  "
                />

                <div v-else class="diff-file-placeholder">
                  <span v-if="workspace.loadingPaths.value.has(entry.path)">
                    {{ m.app.loadingDiff }}
                  </span>
                  <button
                    v-else
                    type="button"
                    class="btn-subtle"
                    @click="
                      workspace.ensureFileLoaded(entry.path, { priority: 'high' })
                    "
                  >
                    {{ m.app.loadDiff }}
                  </button>
                </div>
              </div>
            </section>
          </div>
        </div>

        <div v-else class="empty-diff-state">
          <p v-if="workspace.isLoadingEntries.value">{{ m.app.scanningChanges }}</p>
          <template v-else-if="workspace.entries.value.length === 0">
            <p>{{ m.app.noChanges(workspace.sourceLabel.value) }}</p>
            <div class="empty-actions">
              <template v-if="workspace.compareSource.value.kind === 'uncommitted'">
                <button
                  v-if="workspace.commits.value.length > 0"
                  type="button"
                  class="btn-subtle"
                  @click="showLatestCommit()"
                >
                  {{ m.app.openLatestCommit }}
                </button>
                <button
                  v-if="canCompareWithDefaultBase"
                  type="button"
                  class="btn-subtle"
                  @click="compareWithDefaultBase()"
                >
                  {{ m.app.compareWithBase(pickDefaultBaseRef(workspace.refs.value)) }}
                </button>
              </template>
              <button
                v-else
                type="button"
                class="btn-subtle"
                @click="workspace.setCompareSource({ kind: 'uncommitted' })"
              >
                {{ m.app.showUncommitted }}
              </button>
            </div>
          </template>
          <template v-else>
            <p>
              {{
                workspace.selectedStage.value
                  ? m.app.stageFilesHidden
                  : m.app.filesHidden
              }}
            </p>
            <div class="empty-actions">
              <button type="button" class="btn-subtle" @click="resetFileFilters()">
                {{ m.app.resetFilter }}
              </button>
            </div>
          </template>
        </div>
      </main>

      <template v-if="effectiveRightPanelOpen">
        <div
          class="resize-sash"
          :class="{ 'is-dragging': rightPane.isDragging.value }"
          role="separator"
          aria-orientation="vertical"
          :aria-label="m.app.resizeRightPanelAria"
          @pointerdown="rightPane.onPointerDown"
          @pointermove="rightPane.onPointerMove"
          @pointerup="rightPane.onPointerUp"
          @pointercancel="rightPane.onPointerCancel"
          @lostpointercapture="rightPane.onLostPointerCapture"
        />

        <aside
          class="right-sidebar"
          :style="{ width: `${rightPane.width.value}px` }"
          :aria-label="m.app.rightPanelAria"
        >
          <div class="right-sidebar-header">
            <span class="right-sidebar-title">
              {{ m.app.reviewPanelTitle }}
              <span
                v-if="(workspace.activeReviewContext.value?.stages.length ?? 0) > 0"
                class="segment-chip tabular"
              >
                {{ workspace.activeReviewContext.value?.stages.length }}
              </span>
            </span>
          </div>

          <ReviewContextPanel
            :entries="workspace.entries.value"
            :selected-file-path="workspace.selectedFilePath.value"
            :review-context="workspace.activeReviewContext.value"
            :selected-stage-id="workspace.selectedStageId.value"
            @select-file="handleSelectStageFile"
            @toggle-stage-selection="handleToggleStageSelection($event)"
            @clear-stage-selection="handleClearStageSelection()"
            @toggle-stage-reviewed="handleToggleStageReviewed"
          />
        </aside>
      </template>
    </div>

    <SettingsDialog
      :open="settingsOpen"
      :settings="workspace.settings.value"
      @close="settingsOpen = false"
      @save="
        void workspace.updateSettings($event).then(() => {
          void nextTick(() => syncVisibleExpandedSections());
        })
      "
      @reset="workspace.resetSettings()"
    />

    <QuickSearchDialog
      :open="quickDialogOpen"
      :mode="quickDialogMode"
      :entries="workspace.entries.value"
      @close="quickDialogOpen = false"
      @select-file="handleQuickSearchSelectFile($event)"
      @select-symbol="jumpToFileLine"
    />

    <p role="status" class="toast-region">
      {{ workspace.statusMessage.value }}
    </p>
  </div>
</template>

<style scoped>
.app-shell {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.workspace {
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: hidden;
}

.resize-sash {
  margin-inline: -2px;
  width: 5px;
  flex-shrink: 0;
  cursor: col-resize;
  background: transparent;
  position: relative;
  z-index: 5;
  touch-action: none;
}

.resize-sash::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 2px;
  width: 1px;
  background: var(--border-subtle);
}

.resize-sash:hover::after,
.resize-sash.is-dragging::after {
  left: 1px;
  width: 3px;
  background: var(--accent);
}

.diff-workspace {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  background: var(--bg-canvas);
}

.diff-feed-scroll {
  flex: 1;
  /* Clip the seam above the sticky file header at fractional zoom. */
  clip-path: inset(1px 0 0);
  overflow-y: auto;
  overflow-x: hidden;
  overflow-anchor: none;
  position: relative;
  background: var(--bg-canvas);
  padding-bottom: 40vh;
}

.diff-feed-list {
  position: relative;
}

.diff-file-section {
  --file-border: var(--border-strong);
  position: relative;
  border-radius: 0 0 var(--radius-md) var(--radius-md);
  background-color: var(--bg-canvas);
  margin: 0 8px 12px;
}

/* Keep the bottom border above the sticky header at the end of the file. */
.diff-file-section::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  z-index: 5;
  height: var(--radius-md);
  border: 1px solid var(--file-border);
  border-top: 0;
  border-radius: inherit;
  box-shadow: 0 4px 0 4px var(--bg-canvas);
  pointer-events: none;
}

.diff-file-section.is-active-file {
  --file-border: color-mix(in srgb, var(--accent) 45%, var(--border-strong));
}

.diff-file-section.is-collapsed-file {
  margin-bottom: 0;
}

.diff-file-section.is-collapsed-file::after {
  display: none;
}

.diff-file-body {
  border: 1px solid var(--file-border);
  border-top: 0;
  border-bottom-color: transparent;
  border-radius: 0 0 var(--radius-md) var(--radius-md);
  overflow: clip;
  background: transparent;
  content-visibility: auto;
  contain-intrinsic-block-size: auto var(--estimated-body-height, 76px);
}

.diff-file-section.is-active-file .diff-file-body {
  content-visibility: visible;
}

.diff-file-placeholder {
  min-height: 76px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 14px 16px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
}

.diff-file-placeholder.is-error {
  color: var(--diff-del-text);
}

.right-sidebar {
  display: flex;
  flex-direction: column;
  max-width: min(540px, 38vw);
  background: var(--bg-surface);
  flex-shrink: 0;
  overflow: hidden;
}

.right-sidebar-header {
  height: 36px;
  display: flex;
  align-items: center;
  padding: 0 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-toolbar);
  user-select: none;
  flex-shrink: 0;
}

.right-sidebar-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.segment-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
}

.file-review-note {
  padding: 6px 12px;
  border-bottom: 1px solid var(--border-subtle);
  border-left: 2px solid var(--accent);
  background: color-mix(in srgb, var(--accent-soft) 28%, var(--bg-surface));
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-secondary);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.file-review-note-text {
  margin: 0;
}

.changed-symbols-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  background: color-mix(in srgb, var(--bg-surface) 65%, var(--bg-canvas));
  border-bottom: 1px solid var(--border-subtle);
}

.symbol-pill {
  min-block-size: 20px;
  padding: 1px 7px;
  font-size: 11px;
  gap: 4px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-elevated);
  color: var(--text-secondary);
}

.symbol-pill:hover {
  color: var(--text-primary);
  border-color: var(--accent);
}

.symbol-prefix {
  font-weight: 600;
}

.symbol-old {
  color: var(--text-muted);
  text-decoration: line-through;
}

.symbol-added .symbol-prefix {
  color: var(--diff-add-text);
}

.symbol-removed .symbol-prefix {
  color: var(--diff-del-text);
}

.symbol-renamed .symbol-prefix,
.symbol-moved .symbol-prefix {
  color: var(--diff-move-text);
}

.symbol-modified .symbol-prefix {
  color: var(--diff-upd-text);
}



.welcome-screen {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px;
}

.welcome-card {
  max-width: 520px;
  width: 100%;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  padding: 28px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
}

.welcome-card h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
}

.welcome-sub {
  margin: 0;
  color: var(--text-secondary);
}

.welcome-loading {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.welcome-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.welcome-hint kbd {
  padding: 0 5px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-canvas);
}

.recent-block {
  width: 100%;
  margin-top: 8px;
  border-top: 1px solid var(--border-subtle);
  padding-top: 12px;
}

.recent-block h2 {
  margin: 0 0 8px;
  font-size: 12px;
  color: var(--text-muted);
  font-weight: 500;
}

.recent-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.recent-item {
  width: 100%;
  justify-content: space-between;
  padding: 6px 8px;
}

.recent-name {
  font-weight: 500;
}

.recent-path {
  color: var(--text-muted);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.loading-state,
.empty-diff-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  font-size: 13px;
  color: var(--text-muted);
}

.empty-diff-state p {
  margin: 0;
}

.empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
</style>
