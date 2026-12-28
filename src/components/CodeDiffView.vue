<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import {
  computed,
  nextTick,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import type { ThemedToken } from "shiki";

import { expandContextLines, loadFileLines } from "../api/tauri";
import {
  filterRedundantWholeLineSpans,
  getCachedHighlightLines,
  highlightLines,
  isSupportedSyntaxLanguage,
  MAX_FULL_FILE_HIGHLIGHT_LINES,
  mergeSyntaxAndDiffSpans,
  resolveLineTokens,
  type RenderedSegment,
} from "../composables/useSyntaxHighlighter";
import { useI18n } from "../i18n";
import type {
  CollapsedGap,
  DiffLine,
  DiffLineKind,
  DiffSide,
  FileDiffDetail,
  MoveDirection,
  SplitRow,
  ViewMode,
} from "../types/ipc";
import { buildSplitRows } from "../utils/splitRows";

const props = defineProps<{
  detail: FileDiffDetail;
  viewMode: ViewMode;
  shikiTheme: string;
  collapseImports: boolean;
  wordWrap: boolean;
  searchHighlight?: {
    side: DiffSide;
    line: number;
    startCol: number;
    endCol: number;
  } | null;
}>();

const emit = defineEmits<{
  copyLineReference: [
    payload: { startLine: number; endLine: number; side: DiffSide },
  ];
  copyCodeSnippet: [
    payload: {
      startLine: number;
      endLine: number;
      side: DiffSide;
      snippet: string;
    },
  ];
  openInEditor: [payload: { line: number; side: DiffSide }];
}>();

interface GapExpansionState {
  topLines: DiffLine[];
  bottomLines: DiffLine[];
  fullyExpanded: boolean;
}

type GapRow = {
  kind: "gap";
  id: string;
  gap: CollapsedGap;
  contextHeader?: string | null;
  remaining: number;
  allowDown: boolean;
  allowUp: boolean;
};

type ImportCollapsedRow = {
  kind: "import-collapsed";
  id: string;
  hunkIds: string[];
  added: number;
  deleted: number;
  hiddenLines: number;
  contextHeader?: string | null;
};

type DisplayRow =
  | GapRow
  | ImportCollapsedRow
  | { kind: "hunk-header"; id: string }
  | { kind: "unified-line"; id: string; line: DiffLine; tokenKey: string }
  | {
      kind: "split-row";
      id: string;
      row: SplitRow;
      leftKey: string;
      rightKey: string;
    };

function countChangedLines(lines: DiffLine[]): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const line of lines) {
    if (line.kind === "context") continue;
    if (line.newLineNumber != null) added += 1;
    if (line.oldLineNumber != null) deleted += 1;
  }
  return { added, deleted };
}

function isGapLikeRow(row: DisplayRow | undefined): boolean {
  return row?.kind === "gap" || row?.kind === "import-collapsed";
}

function mergeCollapsedImportRuns(rawRows: DisplayRow[]): DisplayRow[] {
  const merged: DisplayRow[] = [];
  let i = 0;
  while (i < rawRows.length) {
    if (!isGapLikeRow(rawRows[i])) {
      merged.push(rawRows[i]);
      i += 1;
      continue;
    }

    let j = i;
    const hunkIds: string[] = [];
    let added = 0;
    let deleted = 0;
    let hiddenLines = 0;
    let firstImportId = "";

    while (j < rawRows.length && isGapLikeRow(rawRows[j])) {
      const item = rawRows[j];
      if (item.kind === "import-collapsed") {
        if (!firstImportId) firstImportId = item.id;
        hunkIds.push(...item.hunkIds);
        added += item.added;
        deleted += item.deleted;
        hiddenLines += item.hiddenLines;
      } else if (item.kind === "gap") {
        hiddenLines += item.remaining;
      }
      j += 1;
    }

    if (hunkIds.length === 0) {
      for (let k = i; k < j; k += 1) {
        merged.push(rawRows[k]);
      }
    } else {
      const last = rawRows[j - 1];
      const row: ImportCollapsedRow = {
        kind: "import-collapsed",
        id: firstImportId,
        hunkIds,
        added,
        deleted,
        hiddenLines,
      };
      if (last.kind === "gap" && "contextHeader" in last) {
        row.contextHeader = last.contextHeader;
      }
      merged.push(row);
    }
    i = j;
  }
  return merged;
}

const ROW_RENDER_STEP = 600;
const CONTEXT_STEP = 20;
const POPOVER_CLEARANCE = 64;

const { m } = useI18n();
const containerRef = ref<HTMLElement | null>(null);
const surfaceRef = ref<HTMLElement | null>(null);
const rowsFlowRef = ref<HTMLElement | null>(null);

// Even a small horizontal delta can make the browser scroll the code
// instead of passing a mostly vertical trackpad gesture to the feed.
function onDiffWheel(event: WheelEvent) {
  if (
    props.wordWrap ||
    !event.cancelable ||
    event.ctrlKey ||
    event.shiftKey ||
    event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
    !event.deltaX ||
    Math.abs(event.deltaY) <= Math.abs(event.deltaX)
  ) return;

  const surface = event.currentTarget as HTMLElement;
  const feed = surface.closest<HTMLElement>(".diff-feed-scroll");
  if (!feed || surface.scrollWidth <= surface.clientWidth) return;

  event.preventDefault();
  feed.scrollTop += event.deltaY;
}

const splitContents = ref<HTMLElement[]>([]);
let lastSplitWidth = -1;

function resetSplitScrollStyles() {
  lastSplitWidth = -1;
  for (const content of splitContents.value) {
    content.style.width = "";
    content.style.translate = "";
  }
  if (surfaceRef.value) {
    surfaceRef.value.scrollLeft = 0;
  }
}

function syncSplitScroll(event: Event) {
  dismissSelectionPopover();
  if (props.viewMode !== "split") return;
  const surface = event.currentTarget as HTMLElement;
  const offset = -surface.scrollLeft;
  const width = surface.scrollWidth - surface.clientWidth / 2;
  const widthChanged = width !== lastSplitWidth;
  if (widthChanged) {
    lastSplitWidth = width;
  }
  for (const content of splitContents.value) {
    // Extend row backgrounds on the shorter side without changing intrinsic sizing.
    if (widthChanged) {
      content.style.width = `max(100%, ${width}px)`;
    }
    content.style.translate = `${offset}px`;
  }
}

const expandedGaps = shallowRef<Record<string, GapExpansionState>>({});
const inFlightGapIds = ref(new Set<string>());
const expandedImportHunks = ref(new Set<string>());
const syntaxMap = shallowRef<Record<string, ThemedToken[]>>({});
const beforeFileTokens = shallowRef<ThemedToken[][] | null>(null);
const afterFileTokens = shallowRef<ThemedToken[][] | null>(null);
const fullFileHighlightSettled = ref(false);
const pulsedAnchor = ref<{ side: DiffSide; line: number } | null>(null);
const visibleRowLimit = ref(ROW_RENDER_STEP);

interface CodeSelection {
  startLine: number;
  endLine: number;
  side: DiffSide;
  snippet: string;
  editorLine?: number;
}

const selection = ref<CodeSelection | null>(null);
const popover = ref<HTMLElement | null>(null);
let selectionTimer: ReturnType<typeof setTimeout> | null = null;
let pendingMouseUp: ((event: MouseEvent) => void) | null = null;
let scrollDismissTarget: HTMLElement | null = null;
let dismissOnScroll = false;
let suppressNextLineMenuClick: { side: DiffSide; line: number } | null = null;
let lastLineTriggerEl: HTMLElement | null = null;

function clearSelectionTimer() {
  if (selectionTimer != null) {
    clearTimeout(selectionTimer);
    selectionTimer = null;
  }
}

function endCodeDrag() {
  if (rowsFlowRef.value) {
    delete rowsFlowRef.value.dataset.draggingCode;
  }
  if (pendingMouseUp) {
    window.removeEventListener("mouseup", pendingMouseUp);
    pendingMouseUp = null;
  }
  window.removeEventListener("blur", endCodeDrag);
  window.removeEventListener("dragstart", endCodeDrag);
}

function dismissSelectionPopover() {
  if (selection.value && dismissOnScroll) {
    popover.value?.hidePopover?.();
  }
}

function setScrollDismiss(active: boolean) {
  dismissOnScroll = active;
  if (scrollDismissTarget) {
    scrollDismissTarget.removeEventListener("scroll", dismissSelectionPopover);
    scrollDismissTarget = null;
  }
  if (!active) return;
  const feed = containerRef.value?.closest<HTMLElement>(".diff-feed-scroll");
  if (feed) {
    scrollDismissTarget = feed;
    feed.addEventListener("scroll", dismissSelectionPopover, { passive: true });
  }
}

function clearSelectionLock() {
  const flow = rowsFlowRef.value;
  if (!flow) return;
  delete flow.dataset.selectingSide;
  delete flow.dataset.selectingCode;
  delete flow.dataset.draggingCode;
}

function resetSelectionState() {
  setScrollDismiss(false);
  selection.value = null;
}

let pulseTimer: ReturnType<typeof setTimeout> | null = null;
let jumpSeq = 0;

function clearPulseTimer() {
  if (pulseTimer) {
    clearTimeout(pulseTimer);
    pulseTimer = null;
  }
}

onUnmounted(() => {
  clearSelectionTimer();
  clearPulseTimer();
  endCodeDrag();
  setScrollDismiss(false);
});

const fileIdentity = computed(() => {
  const hunks = props.detail.hunks;
  const hunkSig = `${hunks.length}:${hunks[0]?.header ?? ""}:${hunks[hunks.length - 1]?.header ?? ""}`;
  return `${props.detail.path}:${props.detail.beforeHash}:${props.detail.afterHash}:${props.detail.engineUsed}:${props.detail.isShowingSinceLastReview}:${hunkSig}`;
});

// Reset per-file state when switching files or diff modes
watch(fileIdentity, () => {
  jumpSeq += 1;
  expandedGaps.value = {};
  inFlightGapIds.value = new Set();
  expandedImportHunks.value.clear();
  syntaxMap.value = {};
  beforeFileTokens.value = null;
  afterFileTokens.value = null;
  fullFileHighlightSettled.value = false;
  clearSelectionTimer();
  clearPulseTimer();
  endCodeDrag();
  clearSelectionLock();
  resetSelectionState();
  resetSplitScrollStyles();
  popover.value?.hidePopover?.();
  visibleRowLimit.value = ROW_RENDER_STEP;
});

watch(
  [() => props.viewMode, () => props.wordWrap],
  () => {
    clearSelectionLock();
    resetSplitScrollStyles();
  },
);

const displayRows = computed<DisplayRow[]>(() => {
  const rows: DisplayRow[] = [];

  const pushExpandedLines = (gapId: string, prefix: string, lines: DiffLine[]) => {
    if (props.viewMode === "unified") {
      lines.forEach((line, i) => {
        rows.push({
          kind: "unified-line",
          id: `exp:${gapId}:${prefix}:u:${i}`,
          line,
          tokenKey: `gap:${gapId}:${prefix}:${i}`,
        });
      });
    } else {
      const splitRows = buildSplitRows(lines);
      splitRows.forEach((row, i) => {
        rows.push({
          kind: "split-row",
          id: `exp:${gapId}:${prefix}:s:${i}`,
          row,
          leftKey: `gap:${gapId}:${prefix}:${i}`,
          rightKey: `gap:${gapId}:${prefix}:${i}`,
        });
      });
    }
  };

  const pushGapWithExpansions = (
    gap: CollapsedGap,
    options: { allowDown: boolean; allowUp: boolean },
  ) => {
    const exp = expandedGaps.value[gap.id];
    if (!exp) {
      rows.push({
        kind: "gap",
        id: gap.id,
        gap,
        remaining: gap.lineCount,
        allowDown: options.allowDown,
        allowUp: options.allowUp,
      });
      return;
    }
    if (exp.topLines.length > 0) {
      pushExpandedLines(gap.id, "top", exp.topLines);
    }
    const remaining = Math.max(
      0,
      gap.lineCount - exp.topLines.length - exp.bottomLines.length,
    );
    if (!exp.fullyExpanded && remaining > 0) {
      rows.push({
        kind: "gap",
        id: gap.id,
        gap,
        remaining,
        allowDown: options.allowDown,
        allowUp: options.allowUp,
      });
    }
    if (exp.bottomLines.length > 0) {
      pushExpandedLines(gap.id, "bot", exp.bottomLines);
    }
  };

  props.detail.hunks.forEach((hunk, hunkIndex) => {
    if (hunk.gapBefore) {
      pushGapWithExpansions(hunk.gapBefore, {
        allowDown: hunkIndex > 0,
        allowUp: true,
      });
    }

    if (
      props.collapseImports &&
      hunk.isImportBlock &&
      !expandedImportHunks.value.has(hunk.id)
    ) {
      const { added, deleted } = countChangedLines(hunk.lines);
      rows.push({
        kind: "import-collapsed",
        id: `imp:${hunk.id}`,
        hunkIds: [hunk.id],
        added,
        deleted,
        hiddenLines: hunk.newCount,
      });
      return;
    }

    const previous = rows[rows.length - 1];
    if (previous?.kind === "gap") {
      previous.contextHeader = hunk.contextHeader ?? null;
    } else {
      rows.push({ kind: "hunk-header", id: `hdr:${hunk.id}` });
    }

    if (props.viewMode === "unified") {
      hunk.lines.forEach((line, i) => {
        rows.push({
          kind: "unified-line",
          id: `${hunk.id}:u:${i}`,
          line,
          tokenKey: `${hunk.id}:u:${i}`,
        });
      });
    } else {
      const oldKeyMap = new Map<number, string>();
      const newKeyMap = new Map<number, string>();
      hunk.lines.forEach((line, i) => {
        if (line.oldLineNumber != null) {
          oldKeyMap.set(line.oldLineNumber, `${hunk.id}:u:${i}`);
        }
        if (line.newLineNumber != null) {
          newKeyMap.set(line.newLineNumber, `${hunk.id}:u:${i}`);
        }
      });

      const splitRows = buildSplitRows(hunk.lines);
      splitRows.forEach((row, i) => {
        const leftKey =
          row.left?.oldLineNumber != null
            ? (oldKeyMap.get(row.left.oldLineNumber) ?? "")
            : "";
        const rightKey =
          row.right?.newLineNumber != null
            ? (newKeyMap.get(row.right.newLineNumber) ?? "")
            : "";
        rows.push({
          kind: "split-row",
          id: `${hunk.id}:s:${i}`,
          row,
          leftKey,
          rightKey,
        });
      });
    }
  });

  if (props.detail.trailingGap) {
    pushGapWithExpansions(props.detail.trailingGap, {
      allowDown: true,
      allowUp: false,
    });
  }

  return mergeCollapsedImportRuns(rows);
});

function rowLineNumber(row: DisplayRow, side: DiffSide): number | null {
  if (row.kind === "unified-line") {
    return side === "after" ? row.line.newLineNumber : row.line.oldLineNumber;
  }
  if (row.kind === "split-row") {
    return side === "after"
      ? (row.row.right?.newLineNumber ?? null)
      : (row.row.left?.oldLineNumber ?? null);
  }
  return null;
}

const renderedRows = computed(() =>
  displayRows.value.slice(0, visibleRowLimit.value),
);

// Keep the same grid row on both sides, including collapsed gaps.
const fullWidthRows = computed(() =>
  renderedRows.value.flatMap((row, index) =>
    row.kind === "split-row"
      ? []
      : [
          {
            row,
            gridRow: index + 1,
            followsGap:
              isGapLikeRow(row) && isGapLikeRow(renderedRows.value[index - 1]),
          },
        ],
  ),
);

const splitColumns = computed(() => {
  if (props.viewMode !== "split") return [];
  return (["before", "after"] as const).map((side) => ({
    side,
    cells: renderedRows.value.flatMap((row, index) => {
      if (row.kind !== "split-row") return [];
      return [{
        id: row.id,
        gridRow: index + 1,
        line: side === "before" ? row.row.left : row.row.right,
        lineNumber: rowLineNumber(row, side),
        segmentKey: `${row.id}:${side === "before" ? "L" : "R"}`,
      }];
    }),
  }));
});

const remainingRowCount = computed(() =>
  Math.max(0, displayRows.value.length - visibleRowLimit.value),
);

const visibleHighlightLines = computed(() => {
  if (!visibleNeedsFallbackHighlight.value) {
    return { keys: [] as string[], texts: [] as string[] };
  }
  const slice = displayRows.value.slice(0, visibleRowLimit.value);
  const keys: string[] = [];
  const texts: string[] = [];
  const seen = new Set<string>();

  const push = (key: string, text: string) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    keys.push(key);
    texts.push(text);
  };

  for (const row of slice) {
    if (row.kind === "unified-line") {
      push(row.tokenKey, row.line.text);
    } else if (row.kind === "split-row") {
      if (row.row.left) push(row.leftKey, row.row.left.text);
      if (row.row.right) push(row.rightKey, row.row.right.text);
    }
  }

  return { keys, texts };
});

// Async syntax highlighting of full before/after file sides so multi-line constructs
// and embedded blocks (e.g. Vue SFC <script>/<template>/<style>) keep accurate state.
watch(
  [fileIdentity, () => props.detail.language, () => props.shikiTheme],
  async ([_identity, language, shikiTheme], _prev, onCleanup) => {
    let cancelled = false;
    const controller = new AbortController();
    onCleanup(() => {
      cancelled = true;
      controller.abort();
    });

    fullFileHighlightSettled.value = false;

    if (
      props.detail.isBinary ||
      props.detail.hunks.length === 0 ||
      !isSupportedSyntaxLanguage(language)
    ) {
      beforeFileTokens.value = null;
      afterFileTokens.value = null;
      fullFileHighlightSettled.value = true;
      return;
    }

    const highlightFullSide = async (
      hash: string,
      lineCount: number,
    ): Promise<ThemedToken[][] | null> => {
      if (!hash || lineCount === 0 || lineCount > MAX_FULL_FILE_HIGHLIGHT_LINES) {
        return null;
      }
      const cacheKey = `file:${hash}`;
      const cached = getCachedHighlightLines(cacheKey, language, shikiTheme);
      if (cached) return cached;

      const lines = await loadFileLines(hash).catch(() => null);
      if (cancelled || !lines || lines.length === 0 || lines.length > MAX_FULL_FILE_HIGHLIGHT_LINES) {
        return null;
      }
      return highlightLines(cacheKey, lines, language, shikiTheme, {
        signal: controller.signal,
      });
    };

    const needsBefore = props.detail.hunks.some((hunk) =>
      hunk.lines.some((line) => line.newLineNumber == null && line.oldLineNumber != null),
    );
    const needsAfter = props.detail.afterLineCount > 0;

    const afterPromise = needsAfter
      ? highlightFullSide(props.detail.afterHash, props.detail.afterLineCount)
      : Promise.resolve(null);
    const beforePromise = needsBefore
      ? props.detail.beforeHash === props.detail.afterHash && needsAfter
        ? afterPromise
        : highlightFullSide(props.detail.beforeHash, props.detail.beforeLineCount)
      : Promise.resolve(null);

    const [nextBefore, nextAfter] = await Promise.all([beforePromise, afterPromise]);
    if (cancelled) return;

    beforeFileTokens.value = nextBefore;
    afterFileTokens.value = nextAfter;
    fullFileHighlightSettled.value = true;
  },
  { immediate: true },
);

const visibleNeedsFallbackHighlight = computed(() => {
  const before = beforeFileTokens.value;
  const after = afterFileTokens.value;
  if (before && after) return false;

  const slice = displayRows.value.slice(0, visibleRowLimit.value);
  const lineNeedsFallback = (line: DiffLine | null) => {
    if (!line) return false;
    if (line.newLineNumber != null) return !after;
    if (line.oldLineNumber != null) return !before;
    return false;
  };

  for (const row of slice) {
    if (row.kind === "unified-line" && lineNeedsFallback(row.line)) {
      return true;
    }
    if (
      row.kind === "split-row" &&
      (lineNeedsFallback(row.row.left) || lineNeedsFallback(row.row.right))
    ) {
      return true;
    }
  }
  return false;
});

// Fallback slice highlighting for huge files (> MAX_FULL_FILE_HIGHLIGHT_LINES) or cache misses
watch(
  [
    visibleHighlightLines,
    fullFileHighlightSettled,
    visibleNeedsFallbackHighlight,
    () => props.detail.language,
    () => props.shikiTheme,
    fileIdentity,
  ],
  async (
    [{ keys, texts }, settled, needsFallback, language, shikiTheme, identity],
    _prev,
    onCleanup,
  ) => {
    if (!settled) return;

    let cancelled = false;
    const controller = new AbortController();
    onCleanup(() => {
      cancelled = true;
      controller.abort();
    });

    if (!needsFallback || keys.length === 0) {
      if (Object.keys(syntaxMap.value).length > 0) {
        syntaxMap.value = {};
      }
      return;
    }

    const firstKey = keys[0];
    const lastKey = keys[keys.length - 1];
    const expandedKeySig = Object.keys(expandedGaps.value).sort().join(",");
    const cacheKey = `${identity}:${props.viewMode}:${props.collapseImports ? 1 : 0}:${expandedKeySig}:${keys.length}:${firstKey}:${lastKey}`;
    const tokenLines = await highlightLines(
      cacheKey,
      texts,
      language,
      shikiTheme,
      { signal: controller.signal },
    );

    if (cancelled) return;

    const nextMap: Record<string, ThemedToken[]> = {};
    keys.forEach((k, i) => {
      nextMap[k] = tokenLines[i] ?? [];
    });
    syntaxMap.value = nextMap;
  },
  { immediate: true },
);

const renderedSegments = computed(() => {
  const map = new Map<string, RenderedSegment[]>();
  const tokens = syntaxMap.value;
  const beforeTokens = beforeFileTokens.value;
  const afterTokens = afterFileTokens.value;
  const hl = props.searchHighlight ?? null;
  const hlRange = hl ? { startCol: hl.startCol, endCol: hl.endCol } : null;

  for (const row of renderedRows.value) {
    if (row.kind === "unified-line") {
      const matchRange =
        hl &&
        ((hl.side === "after" && row.line.newLineNumber === hl.line) ||
          (hl.side === "before" && row.line.oldLineNumber === hl.line))
          ? hlRange
          : null;
      map.set(
        row.id,
        mergeSyntaxAndDiffSpans(
          row.line.text,
          resolveLineTokens(row.line, beforeTokens, afterTokens, tokens[row.tokenKey]),
          filterRedundantWholeLineSpans(row.line),
          matchRange,
        ),
      );
    } else if (row.kind === "split-row") {
      if (row.row.left) {
        const leftMatch =
          hl && hl.side === "before" && row.row.left.oldLineNumber === hl.line
            ? hlRange
            : null;
        map.set(
          `${row.id}:L`,
          mergeSyntaxAndDiffSpans(
            row.row.left.text,
            resolveLineTokens(
              row.row.left,
              beforeTokens,
              afterTokens,
              tokens[row.leftKey],
            ),
            filterRedundantWholeLineSpans(row.row.left),
            leftMatch,
          ),
        );
      }
      if (row.row.right) {
        const rightMatch =
          hl && hl.side === "after" && row.row.right.newLineNumber === hl.line
            ? hlRange
            : null;
        map.set(
          `${row.id}:R`,
          mergeSyntaxAndDiffSpans(
            row.row.right.text,
            resolveLineTokens(
              row.row.right,
              beforeTokens,
              afterTokens,
              tokens[row.rightKey],
            ),
            filterRedundantWholeLineSpans(row.row.right),
            rightMatch,
          ),
        );
      }
    }
  }
  return map;
});

function showMoreRows() {
  visibleRowLimit.value += ROW_RENDER_STEP;
}

function showAllRows() {
  visibleRowLimit.value = displayRows.value.length;
}

async function expandGap(
  gap: CollapsedGap,
  direction: "down" | "up" | "all",
) {
  if (inFlightGapIds.value.has(gap.id)) return;
  const identityAtRequest = fileIdentity.value;
  const prev: GapExpansionState = expandedGaps.value[gap.id] ?? {
    topLines: [],
    bottomLines: [],
    fullyExpanded: false,
  };
  const remStartNew = gap.newStart + prev.topLines.length;
  const remStartOld = gap.oldStart + prev.topLines.length;
  const remEndNew = gap.newEnd - prev.bottomLines.length;
  const remaining = remEndNew - remStartNew + 1;
  if (remaining <= 0) return;

  const expandAll = direction === "all" || remaining <= CONTEXT_STEP;
  let reqOldStart = remStartOld;
  let reqNewStart = remStartNew;
  let reqNewEnd = remEndNew;

  if (!expandAll && direction === "down") {
    reqNewEnd = Math.min(remEndNew, remStartNew + CONTEXT_STEP - 1);
  } else if (!expandAll && direction === "up") {
    reqNewStart = Math.max(remStartNew, remEndNew - CONTEXT_STEP + 1);
    reqOldStart = remStartOld + (reqNewStart - remStartNew);
  }

  const nextInFlight = new Set(inFlightGapIds.value);
  nextInFlight.add(gap.id);
  inFlightGapIds.value = nextInFlight;

  try {
    const expansion = await expandContextLines({
      afterHash: props.detail.afterHash,
      oldStart: reqOldStart,
      newStart: reqNewStart,
      newEnd: reqNewEnd,
    });
    if (fileIdentity.value !== identityAtRequest) return;
    const latest: GapExpansionState = expandedGaps.value[gap.id] ?? {
      topLines: [],
      bottomLines: [],
      fullyExpanded: false,
    };
    if (
      latest.fullyExpanded ||
      latest.topLines.length !== prev.topLines.length ||
      latest.bottomLines.length !== prev.bottomLines.length
    ) {
      return;
    }
    const nextState: GapExpansionState = expandAll
      ? {
          topLines: [...latest.topLines, ...expansion.lines, ...latest.bottomLines],
          bottomLines: [],
          fullyExpanded: true,
        }
      : direction === "down"
        ? {
            topLines: [...latest.topLines, ...expansion.lines],
            bottomLines: latest.bottomLines,
            fullyExpanded: false,
          }
        : {
            topLines: latest.topLines,
            bottomLines: [...expansion.lines, ...latest.bottomLines],
            fullyExpanded: false,
          };
    expandedGaps.value = { ...expandedGaps.value, [gap.id]: nextState };
  } catch {
    // Cache miss handled silently
  } finally {
    if (inFlightGapIds.value.has(gap.id)) {
      const updated = new Set(inFlightGapIds.value);
      updated.delete(gap.id);
      inFlightGapIds.value = updated;
    }
  }
}

function expandImportHunks(hunkIds: string[]) {
  for (const hunkId of hunkIds) {
    expandedImportHunks.value.add(hunkId);
  }
}

function lineClass(
  kind: DiffLineKind,
  side: DiffSide,
  lineNum: number | null,
): string {
  const classes: string[] = [];
  if (kind === "added") classes.push("diff-line-added");
  else if (kind === "deleted") classes.push("diff-line-deleted");
  else if (kind === "modified") classes.push("diff-line-modified");
  else if (kind === "moved") classes.push("diff-line-moved");

  if (
    lineNum != null &&
    selection.value?.side === side &&
    lineNum >= selection.value.startLine &&
    lineNum <= selection.value.endLine
  ) {
    classes.push("diff-line-selected");
  }

  if (
    lineNum != null &&
    pulsedAnchor.value?.side === side &&
    pulsedAnchor.value?.line === lineNum
  ) {
    classes.push("diff-line-pulse");
  }
  return classes.join(" ");
}

function markerChar(kind: DiffLineKind): string {
  if (kind === "added") return "+";
  if (kind === "deleted") return "-";
  if (kind === "modified") return "~";
  if (kind === "moved") return "↕";
  return " ";
}

function markerClass(kind: DiffLineKind): string {
  if (kind === "added") return "diff-marker-added";
  if (kind === "deleted") return "diff-marker-deleted";
  if (kind === "modified") return "diff-marker-modified";
  if (kind === "moved") return "diff-marker-moved";
  return "";
}

function unifiedLineClass(line: DiffLine): string {
  const classes: string[] = [];
  if (line.kind === "added") classes.push("diff-line-added");
  else if (line.kind === "deleted") classes.push("diff-line-deleted");
  else if (line.kind === "modified") classes.push("diff-line-modified");
  else if (line.kind === "moved") classes.push("diff-line-moved");

  const sel = selection.value;
  if (
    sel &&
    ((sel.side === "before" &&
      line.oldLineNumber != null &&
      line.oldLineNumber >= sel.startLine &&
      line.oldLineNumber <= sel.endLine) ||
      (sel.side === "after" &&
        line.newLineNumber != null &&
        line.newLineNumber >= sel.startLine &&
        line.newLineNumber <= sel.endLine))
  ) {
    classes.push("diff-line-selected");
  }

  const pulse = pulsedAnchor.value;
  if (
    pulse &&
    ((pulse.side === "before" && line.oldLineNumber === pulse.line) ||
      (pulse.side === "after" && line.newLineNumber === pulse.line))
  ) {
    classes.push("diff-line-pulse");
  }
  return classes.join(" ");
}

function nodeElement(node: Node) {
  return node instanceof Element ? node : node.parentElement;
}

function codeCell(node: Node) {
  return nodeElement(node)?.closest<HTMLElement>(".diff-code") ?? null;
}

const selectionLocationLabel = computed(() => {
  if (!selection.value) return "";
  const { startLine, endLine } = selection.value;
  return startLine === endLine
    ? m.value.codeDiff.lineLocation(startLine)
    : m.value.codeDiff.linesLocation(startLine, endLine);
});

function openSelectionMenu(
  target: CodeSelection,
  x: number,
  y: number,
  placement: "above" | "below" = "below",
) {
  clearSelectionTimer();
  const menu = popover.value;
  if (!menu) return;
  selection.value = target;
  menu.dataset.placement = placement;
  menu.style.setProperty("--x", `${x}px`);
  menu.style.setProperty("--y", `${y}px`);
  setScrollDismiss(true);
  menu.showPopover?.();
}

function openMenuFromTextSelection(x: number, y: number) {
  const selected = window.getSelection();
  if (!selected?.rangeCount || selected.isCollapsed) return;
  const range = selected.getRangeAt(0);
  const container = containerRef.value;
  if (!container?.contains(range.commonAncestorContainer)) return;

  const first = codeCell(range.startContainer);
  const last = codeCell(range.endContainer);
  const fragment = range.cloneContents();
  if (fragment.querySelectorAll(".diff-split-column").length > 1) return;
  fragment.querySelectorAll(".move-arrow-pill").forEach((button) => button.remove());

  let cells: HTMLElement[];
  let snippet: string;
  if (first && first === last) {
    cells = [first];
    snippet = fragment.textContent ?? "";
  } else {
    // Keep partial lines, excluding gutters and move links.
    cells = Array.from(fragment.querySelectorAll<HTMLElement>(".diff-code"));
    if (
      cells.length > 1 &&
      last &&
      range.endOffset === 0 &&
      !cells[cells.length - 1].textContent
    ) {
      cells.pop();
    }
    snippet = cells.map((cell) => cell.textContent ?? "").join("\n");
  }
  const lastCell = cells[cells.length - 1];
  if (!lastCell || !snippet.trim()) return;

  // Anchor mixed unified selections on the last line's side.
  const side: DiffSide = lastCell.dataset.after ? "after" : "before";
  const startLine = Number(cells.find((cell) => cell.dataset[side])?.dataset[side]);
  const endLine = Number(lastCell.dataset[side]);
  if (!startLine || !endLine) return;

  let menuX = x;
  let menuY = y;
  let placement: "above" | "below" = "below";
  const rect = range.getBoundingClientRect();
  if (rect.width > 0 || rect.height > 0) {
    menuX = rect.left + rect.width / 2;
    if (rect.top >= POPOVER_CLEARANCE) {
      menuY = rect.top;
      placement = "above";
    } else if (rect.bottom <= window.innerHeight - POPOVER_CLEARANCE) {
      menuY = rect.bottom;
      placement = "below";
    } else if (rect.top >= window.innerHeight - rect.bottom) {
      menuY = rect.top;
      placement = "above";
    } else {
      menuY = rect.bottom;
      placement = "below";
    }
  }

  openSelectionMenu({ startLine, endLine, side, snippet }, menuX, menuY, placement);
}

function scheduleSelectionMenu(clientX: number, clientY: number) {
  clearSelectionTimer();
  // Wait for the browser's default mouseup action (e.g. collapsing selection when clicking on it).
  selectionTimer = setTimeout(() => {
    selectionTimer = null;
    openMenuFromTextSelection(clientX, clientY);
  }, 0);
}

function onSurfaceMouseDown(event: MouseEvent) {
  if (event.button !== 0) return;
  const target = event.target instanceof Element ? event.target : null;
  const flow = rowsFlowRef.value;
  if (!target) {
    if (flow) delete flow.dataset.selectingCode;
    return;
  }
  if (target.closest("button, a, input, textarea, select, .diff-gap-row, .diff-more-rows-bar")) {
    return;
  }

  endCodeDrag();
  if (flow) {
    flow.dataset.selectingCode = "";
    flow.dataset.draggingCode = "";
    const side = target.closest<HTMLElement>(".diff-split-column")?.dataset.side;
    if (side === "before" || side === "after") {
      flow.dataset.selectingSide = side;
    }
  }

  pendingMouseUp = (upEvent: MouseEvent) => {
    endCodeDrag();
    if (upEvent.button !== 0) return;
    if (upEvent.target instanceof Node && surfaceRef.value?.contains(upEvent.target)) {
      return;
    }
    scheduleSelectionMenu(upEvent.clientX, upEvent.clientY);
  };
  window.addEventListener("mouseup", pendingMouseUp, { once: true });
  window.addEventListener("blur", endCodeDrag, { once: true });
  window.addEventListener("dragstart", endCodeDrag, { once: true });
}

function showSelection(event: MouseEvent) {
  endCodeDrag();
  if (
    event.button !== 0 ||
    (event.target instanceof Element &&
      event.target.closest("button, a, input, textarea, select, .diff-gap-row, .diff-more-rows-bar"))
  ) {
    return;
  }
  scheduleSelectionMenu(event.clientX, event.clientY);
}

function onMenuToggle(event: ToggleEvent) {
  if (event.newState === "closed") {
    const active = document.activeElement;
    const focusWasInside = Boolean(
      popover.value && active && popover.value.contains(active),
    );
    const shouldRestoreFocus =
      Boolean(lastLineTriggerEl) &&
      (focusWasInside || active === document.body || active == null);
    const trigger = lastLineTriggerEl;
    lastLineTriggerEl = null;
    resetSelectionState();
    if (shouldRestoreFocus && trigger?.isConnected) {
      trigger.focus();
    }
  }
}

function closeSelectionMenu() {
  const trigger = lastLineTriggerEl;
  const active = document.activeElement;
  const focusWasInside = Boolean(
    popover.value && active && popover.value.contains(active),
  );
  lastLineTriggerEl = null;
  window.getSelection()?.removeAllRanges();
  resetSelectionState();
  popover.value?.hidePopover?.();
  if (focusWasInside && trigger?.isConnected) {
    trigger.focus();
  }
}

function copySelectedReference() {
  if (!selection.value) return;
  const { startLine, endLine, side } = selection.value;
  emit("copyLineReference", { startLine, endLine, side });
  closeSelectionMenu();
}

function copySelectedSnippet() {
  if (!selection.value) return;
  const { startLine, endLine, side, snippet } = selection.value;
  emit("copyCodeSnippet", { startLine, endLine, side, snippet });
  closeSelectionMenu();
}

function openSelectedInEditor() {
  if (!selection.value) return;
  const { startLine, editorLine, side } = selection.value;
  emit("openInEditor", { line: editorLine ?? startLine, side });
  closeSelectionMenu();
}

function onLineButtonPointerDown(line: DiffLine, side: DiffSide) {
  const targetNum =
    side === "after" ? line.newLineNumber : line.oldLineNumber;
  if (
    targetNum != null &&
    selection.value &&
    selection.value.side === side &&
    selection.value.startLine === targetNum &&
    selection.value.endLine === targetNum
  ) {
    suppressNextLineMenuClick = { side, line: targetNum };
  } else {
    suppressNextLineMenuClick = null;
  }
}

function openLineMenu(event: MouseEvent, line: DiffLine, side: DiffSide) {
  const targetNum =
    side === "after" ? line.newLineNumber : line.oldLineNumber;
  if (targetNum == null) {
    suppressNextLineMenuClick = null;
    return;
  }
  const suppressed =
    suppressNextLineMenuClick?.side === side &&
    suppressNextLineMenuClick?.line === targetNum;
  suppressNextLineMenuClick = null;
  if (
    suppressed ||
    (selection.value &&
      selection.value.side === side &&
      selection.value.startLine === targetNum &&
      selection.value.endLine === targetNum)
  ) {
    closeSelectionMenu();
    return;
  }
  window.getSelection()?.removeAllRanges();
  const targetEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  lastLineTriggerEl = targetEl;
  const rect = targetEl?.getBoundingClientRect();
  let x = event.clientX;
  let y = event.clientY;
  let placement: "above" | "below" = "below";
  if (rect && (rect.width > 0 || rect.height > 0)) {
    x = rect.right + 8;
    if (rect.top >= POPOVER_CLEARANCE) {
      y = rect.top;
      placement = "above";
    } else {
      y = rect.bottom;
      placement = "below";
    }
  }
  openSelectionMenu(
    {
      startLine: targetNum,
      endLine: targetNum,
      side,
      snippet: line.text,
      editorLine: line.newLineNumber ?? targetNum,
    },
    x,
    y,
    placement,
  );
  if (event.detail === 0) {
    void nextTick(() => {
      popover.value?.querySelector<HTMLButtonElement>(".selection-btn")?.focus();
    });
  }
}

function findGapContainingLine(
  targetLine: number,
  side: DiffSide,
): CollapsedGap | null {
  const gaps: CollapsedGap[] = [];
  for (const hunk of props.detail.hunks) {
    if (hunk.gapBefore) gaps.push(hunk.gapBefore);
  }
  if (props.detail.trailingGap) {
    gaps.push(props.detail.trailingGap);
  }
  for (const gap of gaps) {
    const exp = expandedGaps.value[gap.id];
    if (exp?.fullyExpanded) continue;
    const topLen = exp?.topLines.length ?? 0;
    const botLen = exp?.bottomLines.length ?? 0;
    const start = (side === "after" ? gap.newStart : gap.oldStart) + topLen;
    const end = (side === "after" ? gap.newEnd : gap.oldEnd) - botLen;
    if (start <= end && targetLine >= start && targetLine <= end) {
      return gap;
    }
  }
  return null;
}

async function scrollToLine(
  targetLine: number,
  targetSide: DiffSide = "after",
): Promise<boolean> {
  const myJumpSeq = ++jumpSeq;
  const identityAtJump = fileIdentity.value;
  const altSide: DiffSide = targetSide === "after" ? "before" : "after";

  if (props.collapseImports) {
    let expandedAny = false;
    const nextExpanded = new Set(expandedImportHunks.value);
    for (const hunk of props.detail.hunks) {
      if (!hunk.isImportBlock || nextExpanded.has(hunk.id)) continue;
      const containsTarget = hunk.lines.some(
        (line) =>
          (targetSide === "after" ? line.newLineNumber : line.oldLineNumber) ===
            targetLine ||
          (altSide === "after" ? line.newLineNumber : line.oldLineNumber) ===
            targetLine,
      );
      if (containsTarget) {
        nextExpanded.add(hunk.id);
        expandedAny = true;
      }
    }
    if (expandedAny) {
      expandedImportHunks.value = nextExpanded;
    }
  }

  let effectiveSide = targetSide;
  let idx = displayRows.value.findIndex(
    (row) => rowLineNumber(row, targetSide) === targetLine,
  );
  if (idx < 0) {
    idx = displayRows.value.findIndex(
      (row) => rowLineNumber(row, altSide) === targetLine,
    );
    if (idx >= 0) effectiveSide = altSide;
  }

  // If the target line is inside a collapsed gap, expand that gap and retry
  if (idx < 0) {
    const gapOnTarget = findGapContainingLine(targetLine, targetSide);
    const gapOnAlt = gapOnTarget ? null : findGapContainingLine(targetLine, altSide);
    const containingGap = gapOnTarget ?? gapOnAlt;
    if (containingGap) {
      await expandGap(containingGap, "all");
      if (myJumpSeq !== jumpSeq || fileIdentity.value !== identityAtJump) {
        return false;
      }
      effectiveSide = targetSide;
      idx = displayRows.value.findIndex(
        (row) => rowLineNumber(row, targetSide) === targetLine,
      );
      if (idx < 0) {
        idx = displayRows.value.findIndex(
          (row) => rowLineNumber(row, altSide) === targetLine,
        );
        if (idx >= 0) effectiveSide = altSide;
      }
    }
  }

  // Fallback to closest visible line if target line is still not present
  if (idx < 0) {
    let bestDist = Number.POSITIVE_INFINITY;
    displayRows.value.forEach((row, i) => {
      const n =
        rowLineNumber(row, targetSide) ?? rowLineNumber(row, altSide);
      if (n != null) {
        const dist = Math.abs(n - targetLine);
        if (dist < bestDist) {
          bestDist = dist;
          idx = i;
        }
      }
    });
  }

  if (idx < 0) return false;
  const targetRow = displayRows.value[idx];
  if (idx >= visibleRowLimit.value) {
    visibleRowLimit.value = idx + 50;
  }
  void nextTick(() => {
    if (myJumpSeq !== jumpSeq || fileIdentity.value !== identityAtJump) return;
    const rowEl = containerRef.value?.querySelector<HTMLElement>(
      `[data-row-id="${CSS.escape(targetRow.id)}"]`,
    );
    rowEl?.scrollIntoView({ block: "center", behavior: "smooth" });
  });
  pulsedAnchor.value = { side: effectiveSide, line: targetLine };
  clearPulseTimer();
  pulseTimer = setTimeout(() => {
    pulseTimer = null;
    if (
      pulsedAnchor.value?.side === effectiveSide &&
      pulsedAnchor.value?.line === targetLine
    ) {
      pulsedAnchor.value = null;
    }
  }, 1600);
  return true;
}

function jumpToMoveTarget(targetLine: number, direction: MoveDirection) {
  const targetSide: DiffSide = direction === "to" ? "after" : "before";
  void scrollToLine(targetLine, targetSide);
}

function copySelectedLocation(): boolean {
  if (!selection.value) return false;
  copySelectedReference();
  return true;
}

defineExpose({ copySelectedLocation, scrollToLine });
</script>

<template>
  <div ref="containerRef" class="code-diff-container">
    <div v-if="displayRows.length === 0" class="no-diff-hunks">
      {{ m.codeDiff.noVisibleDiff }}
    </div>

    <div
      v-else
      ref="surfaceRef"
      class="diff-surface"
      :class="{ 'is-nowrap': !wordWrap }"
      @mousedown="onSurfaceMouseDown"
      @mouseup="showSelection"
      @scroll="syncSplitScroll"
      @wheel="onDiffWheel"
    >
      <div ref="rowsFlowRef" class="diff-rows-flow" :class="{ 'is-split': viewMode === 'split' }">
        <div
          v-for="{ side, cells } in splitColumns"
          :key="side"
          :data-side="side"
          class="diff-split-column"
          :style="{ gridRow: `1 / span ${renderedRows.length}` }"
        >
          <div ref="splitContents" class="diff-split-content">
            <div
              v-for="{ id, gridRow, line, lineNumber, segmentKey } in cells"
              :key="id"
              :data-row-id="id"
              :style="{ gridRow }"
              class="diff-split-cell"
              :class="line ? lineClass(line.kind, side, lineNumber) : 'diff-split-empty'"
            >
              <button
                v-if="line && lineNumber != null"
                type="button"
                class="diff-lineno tabular"
                :title="m.codeDiff.lineActionsTitle"
                :aria-label="m.codeDiff.lineActionsAria(lineNumber)"
                @pointerdown="onLineButtonPointerDown(line, side)"
                @click="openLineMenu($event, line, side)"
              >
                {{ lineNumber }}
              </button>
              <span v-else class="diff-lineno tabular" />
              <span class="diff-marker" :class="line ? markerClass(line.kind) : ''">
                {{ line ? markerChar(line.kind) : "" }}
              </span>
              <span
                v-if="line"
                class="diff-code"
                :data-before="side === 'before' ? lineNumber : null"
                :data-after="side === 'after' ? lineNumber : null"
              >
                <span
                  v-for="(seg, sIdx) in renderedSegments.get(segmentKey) ?? []"
                  :key="sIdx"
                  :style="seg.color ? { color: seg.color } : undefined"
                  :class="[
                    seg.operation ? `diff-span-${seg.operation}` : undefined,
                    seg.searchMatch ? 'diff-search-match' : undefined,
                  ]"
                >{{ seg.text }}</span>
                <button
                  v-if="line.moveArrow"
                  type="button"
                  class="move-arrow-pill"
                  :title="m.codeDiff.jumpToLine(line.moveArrow.targetLine)"
                  :aria-label="m.codeDiff.jumpToLine(line.moveArrow.targetLine)"
                  @click="jumpToMoveTarget(line.moveArrow.targetLine, side === 'before' ? 'to' : 'from')"
                >
                  {{ side === "before" ? "→" : "←" }} {{ line.moveArrow.targetLine }}
                </button>
              </span>
            </div>
          </div>
        </div>

        <div
          v-for="{ row, gridRow, followsGap } in fullWidthRows"
          :style="{ gridRow }"
          :key="row.id"
          :data-row-id="row.id"
          class="diff-flow-row"
        >
          <!-- Keep a navigation target when the context is fully visible. -->
          <div v-if="row.kind === 'hunk-header'" class="diff-hunk-header" />
          <div
            v-else-if="row.kind === 'gap'"
            class="diff-gap-row"
            :class="{
              'diff-hunk-header': 'contextHeader' in row,
              'follows-gap': followsGap,
            }"
          >
            <div class="gap-controls">
              <button
                type="button"
                :aria-label="m.codeDiff.expandLines(row.remaining)"
                :title="m.codeDiff.expandAll(row.remaining)"
                :disabled="inFlightGapIds.has(row.gap.id)"
                @click="expandGap(row.gap, 'all')"
              >
                <AppIcon name="expand" small />{{ row.remaining }}
              </button>
              <template v-if="row.remaining > CONTEXT_STEP">
                <button
                  v-if="row.allowDown"
                  type="button"
                  class="gap-step"
                  :aria-label="m.codeDiff.expandDown(CONTEXT_STEP)"
                  :title="m.codeDiff.expandDown(CONTEXT_STEP)"
                  :disabled="inFlightGapIds.has(row.gap.id)"
                  @click="expandGap(row.gap, 'down')"
                >
                  <AppIcon name="down" small />
                </button>
                <button
                  v-if="row.allowUp"
                  type="button"
                  class="gap-step"
                  :aria-label="m.codeDiff.expandUp(CONTEXT_STEP)"
                  :title="m.codeDiff.expandUp(CONTEXT_STEP)"
                  :disabled="inFlightGapIds.has(row.gap.id)"
                  @click="expandGap(row.gap, 'up')"
                >
                  <AppIcon name="up" small />
                </button>
              </template>
            </div>
            <span v-if="row.contextHeader" class="hunk-context" :title="row.contextHeader">
              {{ row.contextHeader }}
            </span>
          </div>

          <div
            v-else-if="row.kind === 'import-collapsed'"
            class="diff-gap-row diff-imports-row"
            :class="{
              'diff-hunk-header': 'contextHeader' in row,
              'follows-gap': followsGap,
            }"
          >
            <div class="gap-controls">
              <button
                type="button"
                class="gap-imports-btn"
                :title="m.codeDiff.expandImports"
                :aria-label="m.codeDiff.expandImportsAria(row.added, row.deleted)"
                @click="expandImportHunks(row.hunkIds)"
              >
                <AppIcon name="chevron" small />
                <span>{{ m.codeDiff.importsLabel }}</span>
                <span v-if="row.added > 0" class="stat-add tabular">+{{ row.added }}</span>
                <span v-if="row.deleted > 0" class="stat-del tabular">−{{ row.deleted }}</span>
                <span v-if="row.hiddenLines > 0" class="gap-imports-lines">· {{ m.codeDiff.lineCount(row.hiddenLines) }}</span>
              </button>
            </div>
            <span v-if="row.contextHeader" class="hunk-context" :title="row.contextHeader">
              {{ row.contextHeader }}
            </span>
          </div>

          <!-- Unified code line -->
          <div
            v-else-if="row.kind === 'unified-line'"
            class="diff-row-unified"
            :class="unifiedLineClass(row.line)"
          >
            <button
              v-if="row.line.oldLineNumber != null"
              type="button"
              class="diff-lineno tabular"
              :title="m.codeDiff.lineActionsTitle"
              :aria-label="m.codeDiff.lineActionsAria(row.line.oldLineNumber)"
              @pointerdown="onLineButtonPointerDown(row.line, 'before')"
              @click="openLineMenu($event, row.line, 'before')"
            >
              {{ row.line.oldLineNumber }}
            </button>
            <span v-else class="diff-lineno tabular" />
            <button
              v-if="row.line.newLineNumber != null"
              type="button"
              class="diff-lineno tabular"
              :title="m.codeDiff.lineActionsTitle"
              :aria-label="m.codeDiff.lineActionsAria(row.line.newLineNumber)"
              @pointerdown="onLineButtonPointerDown(row.line, 'after')"
              @click="openLineMenu($event, row.line, 'after')"
            >
              {{ row.line.newLineNumber }}
            </button>
            <span v-else class="diff-lineno tabular" />
            <span class="diff-marker" :class="markerClass(row.line.kind)">
              {{ markerChar(row.line.kind) }}
            </span>
            <span
              class="diff-code"
              :data-before="row.line.oldLineNumber"
              :data-after="row.line.newLineNumber"
            >
              <span
                v-for="(seg, sIdx) in renderedSegments.get(row.id) ?? []"
                :key="sIdx"
                :style="seg.color ? { color: seg.color } : undefined"
                :class="[
                  seg.operation ? `diff-span-${seg.operation}` : undefined,
                  seg.searchMatch ? 'diff-search-match' : undefined,
                ]"
              >{{ seg.text }}</span>
              <button
                v-if="row.line.moveArrow"
                type="button"
                class="move-arrow-pill"
                :title="m.codeDiff.jumpToLine(row.line.moveArrow.targetLine)"
                :aria-label="m.codeDiff.jumpToLine(row.line.moveArrow.targetLine)"
                @click="
                  jumpToMoveTarget(
                    row.line.moveArrow.targetLine,
                    row.line.moveArrow.direction,
                  )
                "
              >
                {{ row.line.moveArrow.direction === "to" ? "→" : "←" }}
                {{ row.line.moveArrow.targetLine }}
              </button>
            </span>
          </div>
        </div>

        <div v-if="remainingRowCount > 0" class="diff-more-rows-bar">
          <span class="muted">
            {{ m.codeDiff.shownRows(renderedRows.length, displayRows.length) }}
          </span>
          <button type="button" class="btn-subtle" @click="showMoreRows">
            {{ m.codeDiff.showMore(Math.min(ROW_RENDER_STEP, remainingRowCount)) }}
          </button>
          <button type="button" class="btn-subtle" @click="showAllRows">
            {{ m.codeDiff.showAll(remainingRowCount) }}
          </button>
        </div>
      </div>
    </div>
    <div
      ref="popover"
      popover="auto"
      class="selection-menu"
      @beforetoggle="onMenuToggle"
    >
      <div class="selection-actions">
        <span class="selection-loc tabular">{{ selectionLocationLabel }}</span>
        <button
          type="button"
          class="btn-primary selection-btn"
          :title="m.codeDiff.copySnippetTitle"
          @click="copySelectedSnippet"
        >
          <AppIcon name="copy" small />
          <span>{{ m.codeDiff.copySnippet }}</span>
        </button>
        <button
          type="button"
          class="btn-subtle selection-btn"
          :title="m.codeDiff.copyReferenceTitle"
          @click="copySelectedReference"
        >
          <AppIcon name="copy" small />
          <span>{{ m.codeDiff.copyReference }}</span>
        </button>
        <button
          type="button"
          class="btn-subtle selection-btn"
          :title="m.codeDiff.openInEditorTitle"
          @click="openSelectedInEditor"
        >
          <AppIcon name="external" small />
          <span>{{ m.codeDiff.openInEditor }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.code-diff-container {
  display: flex;
  flex-direction: column;
}

.diff-rows-flow {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  width: 100%;
}

.diff-rows-flow.is-split {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

/* Both sides size the same track. The second half of the viewport
   reserves space for the after column. */
.is-nowrap .diff-rows-flow.is-split {
  width: max-content;
  min-width: 100%;
  grid-template-columns: 1fr 50cqw;
  padding-bottom: 12px;
}

.is-nowrap .is-split > .diff-flow-row,
.is-nowrap .is-split > .diff-more-rows-bar {
  position: sticky;
  left: 0;
  width: 100cqw;
}

.diff-flow-row,
.diff-more-rows-bar {
  grid-column: 1 / -1;
}

.is-split > .diff-flow-row {
  z-index: 1;
}

.diff-flow-row {
  flex: none;
  width: 100%;
}

.diff-more-rows-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 12px;
  border-top: 1px solid var(--border-subtle);
  background: transparent;
  font-family: var(--font-ui);
  font-size: 12px;
  -webkit-user-select: none;
  user-select: none;
}

.diff-more-rows-bar .muted {
  color: var(--text-muted);
}

.no-diff-hunks {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px 12px;
  background: transparent;
  color: var(--text-muted);
  font-size: 13px;
}

.selection-menu {
  inset: var(--y) auto auto var(--x);
  width: max-content;
  margin: 0;
  padding: 5px 6px;
  max-width: calc(100vw - 16px);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
  color: var(--text-primary);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
  font-family: var(--font-ui);
  translate:
    clamp(8px - var(--x), -50%, 100vw - var(--x) - 100% - 8px)
    clamp(8px - var(--y), 8px, 100vh - var(--y) - 100% - 8px);
}

.selection-menu[data-placement="above"] {
  translate:
    clamp(8px - var(--x), -50%, 100vw - var(--x) - 100% - 8px)
    clamp(8px - var(--y), calc(-100% - 8px), 100vh - var(--y) - 100% - 8px);
}

.selection-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.selection-loc {
  padding: 0 4px;
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
}

.selection-btn {
  min-block-size: 24px;
  padding: 2px 8px;
  font-size: 12px;
  gap: 4px;
}
</style>
