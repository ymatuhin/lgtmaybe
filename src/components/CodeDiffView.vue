<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import type { ThemedToken } from "shiki";

import { expandContextLines, loadFileLines } from "../api/tauri";
import {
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
  CommentStatus,
  DiffLine,
  DiffLineKind,
  FileDiffDetail,
  MoveDirection,
  ReviewComment,
  SplitRow,
  ViewMode,
} from "../types/ipc";
import { buildSplitRows } from "../utils/splitRows";
import CommentThread from "./CommentThread.vue";

const props = defineProps<{
  detail: FileDiffDetail;
  viewMode: ViewMode;
  shikiTheme: string;
  collapseImports: boolean;
  wordWrap: boolean;
  comments: ReviewComment[];
}>();

const emit = defineEmits<{
  saveComment: [comment: ReviewComment];
  deleteComment: [commentId: string];
  updateCommentsStatus: [commentIds: string[], status: CommentStatus];
  explainSelection: [
    startLine: number,
    endLine: number,
    snippet: string,
  ];
  copyLocation: [line: number];
  openInEditor: [line: number];
}>();

type DiffSide = "before" | "after";

interface GapExpansionState {
  topLines: DiffLine[];
  bottomLines: DiffLine[];
  fullyExpanded: boolean;
}

type DisplayRow =
  | {
      kind: "gap";
      id: string;
      gap: CollapsedGap;
      remaining: number;
      allowDown: boolean;
      allowUp: boolean;
    }
  | { kind: "import-collapsed"; id: string; hunkId: string; lineCount: number }
  | {
      kind: "hunk-header";
      id: string;
      hunkIndex: number;
      header: string;
      contextHeader: string | null;
    }
  | { kind: "unified-line"; id: string; line: DiffLine; tokenKey: string }
  | {
      kind: "split-row";
      id: string;
      row: SplitRow;
      leftKey: string;
      rightKey: string;
    }
  | {
      kind: "selection-action";
      id: string;
      startLine: number;
      endLine: number;
      side: DiffSide;
    }
  | {
      kind: "inline-comments";
      id: string;
      startLine: number;
      endLine: number;
      side: DiffSide;
      snippet: string;
      comments: ReviewComment[];
      composerOpen: boolean;
    };

const ROW_RENDER_STEP = 600;
const CONTEXT_STEP = 20;

const { m } = useI18n();
const containerRef = ref<HTMLElement | null>(null);
const expandedGaps = shallowRef<Record<string, GapExpansionState>>({});
const inFlightGapIds = ref(new Set<string>());
const expandedImportHunks = ref(new Set<string>());
const syntaxMap = shallowRef<Record<string, ThemedToken[]>>({});
const beforeFileTokens = shallowRef<ThemedToken[][] | null>(null);
const afterFileTokens = shallowRef<ThemedToken[][] | null>(null);
const fullFileHighlightSettled = ref(false);
const pulsedAnchor = ref<{ side: DiffSide; line: number } | null>(null);
const visibleRowLimit = ref(ROW_RENDER_STEP);

// Side-scoped line range selection & composer target
const selectionSide = ref<DiffSide | null>(null);
const selectionStart = ref<number | null>(null);
const selectionEnd = ref<number | null>(null);
const isDraggingSelection = ref(false);
const composerTarget = ref<{
  startLine: number;
  endLine: number;
  side: DiffSide;
  snippet: string;
} | null>(null);

const endSelectionDrag = () => {
  isDraggingSelection.value = false;
};

onMounted(() => window.addEventListener("mouseup", endSelectionDrag));
onUnmounted(() => window.removeEventListener("mouseup", endSelectionDrag));

function anchorKey(side: DiffSide, line: number): string {
  return `${side}:${line}`;
}

const commentsByAnchor = computed(() => {
  const map = new Map<string, ReviewComment[]>();
  for (const c of props.comments) {
    if (c.startLine == null) continue;
    const side: DiffSide = c.side ?? "after";
    const anchor = c.endLine ?? c.startLine;
    const key = anchorKey(side, anchor);
    const list = map.get(key) ?? [];
    list.push(c);
    map.set(key, list);
  }
  return map;
});

const fileIdentity = computed(() => {
  const hunks = props.detail.hunks;
  const hunkSig = `${hunks.length}:${hunks[0]?.header ?? ""}:${hunks[hunks.length - 1]?.header ?? ""}`;
  return `${props.detail.path}:${props.detail.beforeHash}:${props.detail.afterHash}:${props.detail.engineUsed}:${props.detail.isShowingSinceLastReview}:${hunkSig}`;
});

// Reset per-file state when switching files or diff modes
watch(fileIdentity, () => {
  expandedGaps.value = {};
  inFlightGapIds.value = new Set();
  expandedImportHunks.value.clear();
  syntaxMap.value = {};
  beforeFileTokens.value = null;
  afterFileTokens.value = null;
  fullFileHighlightSettled.value = false;
  selectionSide.value = null;
  selectionStart.value = null;
  selectionEnd.value = null;
  composerTarget.value = null;
  visibleRowLimit.value = ROW_RENDER_STEP;
});

const baseRows = computed<DisplayRow[]>(() => {
  const rows: DisplayRow[] = [];

  const maybePushInlineComments = (
    lineNum: number | null,
    side: DiffSide,
    text: string,
  ) => {
    if (lineNum == null) return;
    const key = anchorKey(side, lineNum);
    const existing = commentsByAnchor.value.get(key) ?? [];
    const isComposingHere =
      composerTarget.value != null &&
      composerTarget.value.side === side &&
      composerTarget.value.endLine === lineNum;

    if (existing.length > 0 || isComposingHere) {
      rows.push({
        kind: "inline-comments",
        id: `cmt:${key}`,
        startLine: isComposingHere ? composerTarget.value!.startLine : lineNum,
        endLine: lineNum,
        side,
        snippet: isComposingHere ? composerTarget.value!.snippet : text,
        comments: existing,
        composerOpen: isComposingHere,
      });
    }
  };

  const pushExpandedLines = (gapId: string, prefix: string, lines: DiffLine[]) => {
    if (props.viewMode === "unified") {
      lines.forEach((line, i) => {
        rows.push({
          kind: "unified-line",
          id: `exp:${gapId}:${prefix}:u:${i}`,
          line,
          tokenKey: `gap:${gapId}:${prefix}:${i}`,
        });
        if (line.oldLineNumber != null) {
          maybePushInlineComments(line.oldLineNumber, "before", line.text);
        }
        if (line.newLineNumber != null) {
          maybePushInlineComments(line.newLineNumber, "after", line.text);
        }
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
        if (row.left?.oldLineNumber != null) {
          maybePushInlineComments(row.left.oldLineNumber, "before", row.left.text);
        }
        if (row.right?.newLineNumber != null) {
          maybePushInlineComments(row.right.newLineNumber, "after", row.right.text);
        }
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
      rows.push({
        kind: "import-collapsed",
        id: `imp:${hunk.id}`,
        hunkId: hunk.id,
        lineCount: hunk.lines.length,
      });
      return;
    }

    rows.push({
      kind: "hunk-header",
      id: `hdr:${hunk.id}`,
      hunkIndex,
      header: hunk.header,
      contextHeader: hunk.contextHeader ?? null,
    });

    if (props.viewMode === "unified") {
      hunk.lines.forEach((line, i) => {
        rows.push({
          kind: "unified-line",
          id: `${hunk.id}:u:${i}`,
          line,
          tokenKey: `${hunk.id}:u:${i}`,
        });
        if (line.oldLineNumber != null) {
          maybePushInlineComments(line.oldLineNumber, "before", line.text);
        }
        if (line.newLineNumber != null) {
          maybePushInlineComments(line.newLineNumber, "after", line.text);
        }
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
        if (row.left?.oldLineNumber != null) {
          maybePushInlineComments(row.left.oldLineNumber, "before", row.left.text);
        }
        if (row.right?.newLineNumber != null) {
          maybePushInlineComments(row.right.newLineNumber, "after", row.right.text);
        }
      });
    }
  });

  if (props.detail.trailingGap) {
    pushGapWithExpansions(props.detail.trailingGap, {
      allowDown: true,
      allowUp: false,
    });
  }

  return rows;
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

const displayRows = computed<DisplayRow[]>(() => {
  const rows = baseRows.value;
  if (
    isDraggingSelection.value ||
    selectionSide.value == null ||
    selectionStart.value == null ||
    selectionEnd.value == null
  ) {
    return rows;
  }

  const side = selectionSide.value;
  const lo = Math.min(selectionStart.value, selectionEnd.value);
  const hi = Math.max(selectionStart.value, selectionEnd.value);
  if (
    composerTarget.value != null &&
    composerTarget.value.side === side &&
    composerTarget.value.endLine === hi
  ) {
    return rows;
  }

  const insertAfterIdx = rows.findIndex((r) => rowLineNumber(r, side) === hi);

  if (insertAfterIdx < 0) return rows;

  const actionRow: DisplayRow = {
    kind: "selection-action",
    id: `sel:${side}:${lo}-${hi}`,
    startLine: lo,
    endLine: hi,
    side,
  };
  const copy = rows.slice();
  copy.splice(insertAfterIdx + 1, 0, actionRow);
  return copy;
});

const renderedRows = computed(() =>
  displayRows.value.slice(0, visibleRowLimit.value),
);

const remainingRowCount = computed(() =>
  Math.max(0, displayRows.value.length - visibleRowLimit.value),
);

const visibleHighlightLines = computed(() => {
  const slice = baseRows.value.slice(0, visibleRowLimit.value);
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
    onCleanup(() => {
      cancelled = true;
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
      if (!lines || lines.length === 0 || lines.length > MAX_FULL_FILE_HIGHLIGHT_LINES) {
        return null;
      }
      return highlightLines(cacheKey, lines, language, shikiTheme);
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

  const slice = baseRows.value.slice(0, visibleRowLimit.value);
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
    onCleanup(() => {
      cancelled = true;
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
  for (const row of renderedRows.value) {
    if (row.kind === "unified-line") {
      map.set(
        row.id,
        mergeSyntaxAndDiffSpans(
          row.line.text,
          resolveLineTokens(row.line, beforeTokens, afterTokens, tokens[row.tokenKey]),
          row.line.spans,
        ),
      );
    } else if (row.kind === "split-row") {
      if (row.row.left) {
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
            row.row.left.spans,
          ),
        );
      }
      if (row.row.right) {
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
            row.row.right.spans,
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

function expandImportHunk(hunkId: string) {
  expandedImportHunks.value.add(hunkId);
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
    selectionSide.value === side &&
    selectionStart.value != null &&
    selectionEnd.value != null
  ) {
    const lo = Math.min(selectionStart.value, selectionEnd.value);
    const hi = Math.max(selectionStart.value, selectionEnd.value);
    if (lineNum >= lo && lineNum <= hi) {
      classes.push("diff-line-selected");
    }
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
  const classes = new Set<string>();
  if (line.oldLineNumber != null) {
    for (const c of lineClass(line.kind, "before", line.oldLineNumber).split(" ")) {
      if (c) classes.add(c);
    }
  }
  if (line.newLineNumber != null) {
    for (const c of lineClass(line.kind, "after", line.newLineNumber).split(" ")) {
      if (c) classes.add(c);
    }
  }
  return Array.from(classes).join(" ");
}

function handleLineNumberMouseDown(
  side: DiffSide,
  lineNum: number | null,
  event: MouseEvent,
) {
  if (lineNum == null || event.button !== 0) return;
  event.preventDefault();
  if (
    event.shiftKey &&
    selectionSide.value === side &&
    selectionStart.value != null
  ) {
    selectionEnd.value = lineNum;
  } else {
    selectionSide.value = side;
    selectionStart.value = lineNum;
    selectionEnd.value = lineNum;
    isDraggingSelection.value = true;
  }
}

function handleLineNumberKeySelect(side: DiffSide, lineNum: number | null) {
  if (lineNum == null) return;
  selectionSide.value = side;
  selectionStart.value = lineNum;
  selectionEnd.value = lineNum;
}

function handleLineNumberMouseEnter(side: DiffSide, lineNum: number | null) {
  if (!isDraggingSelection.value || lineNum == null || selectionSide.value !== side) {
    return;
  }
  selectionEnd.value = lineNum;
}

function clearSelection() {
  selectionSide.value = null;
  selectionStart.value = null;
  selectionEnd.value = null;
}

function openSelectionComment(side: DiffSide, startLine: number, endLine: number) {
  composerTarget.value = {
    startLine,
    endLine,
    side,
    snippet: collectSnippet(side, startLine, endLine),
  };
}

function collectSnippet(
  side: DiffSide,
  startLine: number,
  endLine: number,
): string {
  const lo = Math.min(startLine, endLine);
  const hi = Math.max(startLine, endLine);
  const byLine = new Map<number, string>();

  const scanLines = (lines: DiffLine[]) => {
    for (const line of lines) {
      const n = side === "after" ? line.newLineNumber : line.oldLineNumber;
      if (n != null && n >= lo && n <= hi) {
        byLine.set(n, line.text);
      }
    }
  };

  for (const hunk of props.detail.hunks) {
    const exp = hunk.gapBefore ? expandedGaps.value[hunk.gapBefore.id] : undefined;
    if (exp) {
      scanLines(exp.topLines);
      scanLines(exp.bottomLines);
    }
    scanLines(hunk.lines);
  }
  const trailingExp = props.detail.trailingGap
    ? expandedGaps.value[props.detail.trailingGap.id]
    : undefined;
  if (trailingExp) {
    scanLines(trailingExp.topLines);
    scanLines(trailingExp.bottomLines);
  }

  return Array.from(byLine.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, text]) => text)
    .join("\n");
}

function openLineComment(line: DiffLine, explicitSide?: DiffSide) {
  const side: DiffSide =
    explicitSide ?? (line.newLineNumber != null ? "after" : "before");
  const targetNum =
    side === "after" ? line.newLineNumber : line.oldLineNumber;
  if (targetNum == null) return;

  let startLine = targetNum;
  let endLine = targetNum;
  if (
    selectionSide.value === side &&
    selectionStart.value != null &&
    selectionEnd.value != null &&
    targetNum >= Math.min(selectionStart.value, selectionEnd.value) &&
    targetNum <= Math.max(selectionStart.value, selectionEnd.value)
  ) {
    startLine = Math.min(selectionStart.value, selectionEnd.value);
    endLine = Math.max(selectionStart.value, selectionEnd.value);
  }

  composerTarget.value = {
    startLine,
    endLine,
    side,
    snippet: collectSnippet(side, startLine, endLine) || line.text,
  };
}

function scrollToLine(
  targetLine: number,
  targetSide: DiffSide = "after",
): boolean {
  const altSide: DiffSide = targetSide === "after" ? "before" : "after";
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

  // Fallback to closest visible line if target line is inside a collapsed gap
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
    const rowEl = containerRef.value?.querySelector<HTMLElement>(
      `[data-row-id="${CSS.escape(targetRow.id)}"]`,
    );
    rowEl?.scrollIntoView({ block: "center", behavior: "smooth" });
  });
  pulsedAnchor.value = { side: effectiveSide, line: targetLine };
  setTimeout(() => {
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
  scrollToLine(targetLine, targetSide);
}

function openCommentAtSelection(): boolean {
  if (selectionSide.value != null && selectionStart.value != null) {
    const side = selectionSide.value;
    const start = Math.min(
      selectionStart.value,
      selectionEnd.value ?? selectionStart.value,
    );
    const end = Math.max(
      selectionStart.value,
      selectionEnd.value ?? selectionStart.value,
    );
    openSelectionComment(side, start, end);
    return true;
  }
  return false;
}

defineExpose({ openCommentAtSelection, scrollToLine });
</script>

<template>
  <div ref="containerRef" class="code-diff-container">
    <div v-if="displayRows.length === 0" class="no-diff-hunks">
      {{ m.codeDiff.noVisibleDiff }}
    </div>

    <div v-else class="diff-surface" :class="{ 'is-nowrap': !wordWrap }">
      <div class="diff-rows-flow">
        <div
          v-for="row in renderedRows"
          :key="row.id"
          :data-row-id="row.id"
          class="diff-flow-row"
          :class="{
            'compact-gap': row.kind === 'import-collapsed' ||
              (row.kind === 'gap' && row.remaining <= CONTEXT_STEP),
          }"
        >
          <!-- Collapsed unchanged context gap -->
          <div v-if="row.kind === 'gap'" class="diff-gap-row">
            <button
              v-if="row.remaining <= CONTEXT_STEP"
              :aria-label="m.codeDiff.expandLines(row.remaining)"
              :title="m.codeDiff.hiddenUnchangedLines(row.remaining)"
              type="button"
              class="tiny-gap-btn"
              :disabled="inFlightGapIds.has(row.gap.id)"
              @click="expandGap(row.gap, 'all')"
            >
              <span aria-hidden="true">+</span>{{ m.codeDiff.lineCount(row.remaining) }}
            </button>
            <template v-else>
              <span>{{ m.codeDiff.hiddenUnchangedLines(row.remaining) }}</span>
              <button
                v-if="row.allowDown"
                type="button"
                class="tiny-gap-btn"
                :disabled="inFlightGapIds.has(row.gap.id)"
                @click="expandGap(row.gap, 'down')"
              >
                {{ m.codeDiff.expandDown(CONTEXT_STEP) }}
              </button>
              <button
                v-if="row.allowUp"
                type="button"
                class="tiny-gap-btn"
                :disabled="inFlightGapIds.has(row.gap.id)"
                @click="expandGap(row.gap, 'up')"
              >
                {{ m.codeDiff.expandUp(CONTEXT_STEP) }}
              </button>
              <button
                type="button"
                class="tiny-gap-btn"
                :disabled="inFlightGapIds.has(row.gap.id)"
                @click="expandGap(row.gap, 'all')"
              >
                {{ m.codeDiff.expandAll(row.remaining) }}
              </button>
            </template>
          </div>

          <!-- Collapsed import block (FR-15) -->
          <div v-else-if="row.kind === 'import-collapsed'" class="diff-gap-row">
            <button
              type="button"
              class="tiny-gap-btn"
              :title="m.codeDiff.expandImports"
              :aria-label="m.codeDiff.expandImports + ' (' + row.lineCount + ')'"
              @click="expandImportHunk(row.hunkId)"
            >
              <span aria-hidden="true">+</span>{{ m.codeDiff.importCount(row.lineCount) }}
            </button>
          </div>

          <!-- Hunk header -->
          <div
            v-else-if="row.kind === 'hunk-header'"
            class="diff-hunk-header mono"
          >
            <span>{{ row.header }}</span>
            <span
              v-if="row.contextHeader"
              class="hunk-context"
              :title="row.contextHeader"
            >
              {{ row.contextHeader }}
            </span>
          </div>

          <!-- Unified code line -->
          <div
            v-else-if="row.kind === 'unified-line'"
            class="diff-row-unified"
            :class="unifiedLineClass(row.line)"
          >
            <span class="diff-gutter-action">
              <button
                type="button"
                class="diff-add-comment-btn"
                :title="m.codeDiff.addLineCommentTitle"
                :aria-label="m.codeDiff.addCommentAria"
                @click="openLineComment(row.line)"
              >
                +
              </button>
            </span>
            <button
              type="button"
              class="diff-lineno tabular"
              :disabled="row.line.oldLineNumber == null"
              @mousedown="
                handleLineNumberMouseDown('before', row.line.oldLineNumber, $event)
              "
              @mouseenter="
                handleLineNumberMouseEnter('before', row.line.oldLineNumber)
              "
              @keydown.enter.prevent="
                handleLineNumberKeySelect('before', row.line.oldLineNumber)
              "
              @keydown.space.prevent="
                handleLineNumberKeySelect('before', row.line.oldLineNumber)
              "
            >
              {{ row.line.oldLineNumber ?? "" }}
            </button>
            <button
              type="button"
              class="diff-lineno tabular"
              :disabled="row.line.newLineNumber == null"
              @mousedown="
                handleLineNumberMouseDown('after', row.line.newLineNumber, $event)
              "
              @mouseenter="
                handleLineNumberMouseEnter('after', row.line.newLineNumber)
              "
              @keydown.enter.prevent="
                handleLineNumberKeySelect('after', row.line.newLineNumber)
              "
              @keydown.space.prevent="
                handleLineNumberKeySelect('after', row.line.newLineNumber)
              "
            >
              {{ row.line.newLineNumber ?? "" }}
            </button>
            <span class="diff-marker" :class="markerClass(row.line.kind)">
              {{ markerChar(row.line.kind) }}
            </span>
            <span class="diff-code">
              <span
                v-for="(seg, sIdx) in renderedSegments.get(row.id) ?? []"
                :key="sIdx"
                :style="seg.color ? { color: seg.color } : undefined"
                :class="seg.operation ? `diff-span-${seg.operation}` : undefined"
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

          <!-- Split side-by-side row -->
          <div v-else-if="row.kind === 'split-row'" class="diff-row-split">
            <!-- Left (before) -->
            <div
              class="diff-split-cell"
              :class="
                row.row.left
                  ? lineClass(
                      row.row.left.kind,
                      'before',
                      row.row.left.oldLineNumber,
                    )
                  : 'diff-split-empty'
              "
            >
              <span class="diff-gutter-action">
                <button
                  v-if="row.row.left"
                  type="button"
                  class="diff-add-comment-btn"
                  :title="m.codeDiff.addCommentAria"
                  :aria-label="m.codeDiff.addCommentAria"
                  @click="openLineComment(row.row.left, 'before')"
                >
                  +
                </button>
              </span>
              <button
                type="button"
                class="diff-lineno tabular"
                :disabled="row.row.left?.oldLineNumber == null"
                @mousedown="
                  handleLineNumberMouseDown(
                    'before',
                    row.row.left?.oldLineNumber ?? null,
                    $event,
                  )
                "
                @mouseenter="
                  handleLineNumberMouseEnter(
                    'before',
                    row.row.left?.oldLineNumber ?? null,
                  )
                "
                @keydown.enter.prevent="
                  handleLineNumberKeySelect(
                    'before',
                    row.row.left?.oldLineNumber ?? null,
                  )
                "
                @keydown.space.prevent="
                  handleLineNumberKeySelect(
                    'before',
                    row.row.left?.oldLineNumber ?? null,
                  )
                "
              >
                {{ row.row.left?.oldLineNumber ?? "" }}
              </button>
              <span
                class="diff-marker"
                :class="row.row.left ? markerClass(row.row.left.kind) : ''"
              >
                {{ row.row.left ? markerChar(row.row.left.kind) : "" }}
              </span>
              <span v-if="row.row.left" class="diff-code">
                <span
                  v-for="(seg, sIdx) in renderedSegments.get(`${row.id}:L`) ?? []"
                  :key="sIdx"
                  :style="seg.color ? { color: seg.color } : undefined"
                  :class="
                    seg.operation ? `diff-span-${seg.operation}` : undefined
                  "
                >{{ seg.text }}</span>
                <button
                  v-if="row.row.left.moveArrow"
                  type="button"
                  class="move-arrow-pill"
                  :title="m.codeDiff.jumpToLine(row.row.left.moveArrow.targetLine)"
                  :aria-label="m.codeDiff.jumpToLine(row.row.left.moveArrow.targetLine)"
                  @click="jumpToMoveTarget(row.row.left.moveArrow.targetLine, 'to')"
                >
                  → {{ row.row.left.moveArrow.targetLine }}
                </button>
              </span>
            </div>

            <!-- Right (after) -->
            <div
              class="diff-split-cell"
              :class="
                row.row.right
                  ? lineClass(
                      row.row.right.kind,
                      'after',
                      row.row.right.newLineNumber,
                    )
                  : 'diff-split-empty'
              "
            >
              <span class="diff-gutter-action">
                <button
                  v-if="row.row.right"
                  type="button"
                  class="diff-add-comment-btn"
                  :title="m.codeDiff.addCommentAria"
                  :aria-label="m.codeDiff.addCommentAria"
                  @click="openLineComment(row.row.right, 'after')"
                >
                  +
                </button>
              </span>
              <button
                type="button"
                class="diff-lineno tabular"
                :disabled="row.row.right?.newLineNumber == null"
                @mousedown="
                  handleLineNumberMouseDown(
                    'after',
                    row.row.right?.newLineNumber ?? null,
                    $event,
                  )
                "
                @mouseenter="
                  handleLineNumberMouseEnter(
                    'after',
                    row.row.right?.newLineNumber ?? null,
                  )
                "
                @keydown.enter.prevent="
                  handleLineNumberKeySelect(
                    'after',
                    row.row.right?.newLineNumber ?? null,
                  )
                "
                @keydown.space.prevent="
                  handleLineNumberKeySelect(
                    'after',
                    row.row.right?.newLineNumber ?? null,
                  )
                "
              >
                {{ row.row.right?.newLineNumber ?? "" }}
              </button>
              <span
                class="diff-marker"
                :class="row.row.right ? markerClass(row.row.right.kind) : ''"
              >
                {{ row.row.right ? markerChar(row.row.right.kind) : "" }}
              </span>
              <span v-if="row.row.right" class="diff-code">
                <span
                  v-for="(seg, sIdx) in renderedSegments.get(`${row.id}:R`) ?? []"
                  :key="sIdx"
                  :style="seg.color ? { color: seg.color } : undefined"
                  :class="
                    seg.operation ? `diff-span-${seg.operation}` : undefined
                  "
                >{{ seg.text }}</span>
                <button
                  v-if="row.row.right.moveArrow"
                  type="button"
                  class="move-arrow-pill"
                  :title="m.codeDiff.jumpToLine(row.row.right.moveArrow.targetLine)"
                  :aria-label="m.codeDiff.jumpToLine(row.row.right.moveArrow.targetLine)"
                  @click="
                    jumpToMoveTarget(row.row.right.moveArrow.targetLine, 'from')
                  "
                >
                  ← {{ row.row.right.moveArrow.targetLine }}
                </button>
              </span>
            </div>
          </div>

          <!-- Contextual action bar after selecting a line or block -->
          <div
            v-else-if="row.kind === 'selection-action'"
            class="selection-action-bar"
          >
            <span class="selection-label tabular">
              {{
                row.startLine === row.endLine
                  ? m.codeDiff.selectedLine(row.startLine)
                  : m.codeDiff.selectedLines(row.startLine, row.endLine)
              }}
            </span>
            <button
              type="button"
              class="btn-primary selection-comment-btn"
              @click="
                openSelectionComment(row.side, row.startLine, row.endLine)
              "
            >
              {{ m.codeDiff.addCommentBtn }}
            </button>
            <button
              type="button"
              class="btn-subtle selection-comment-btn"
              @click="
                emit(
                  'explainSelection',
                  row.startLine,
                  row.endLine,
                  collectSnippet(row.side, row.startLine, row.endLine),
                )
              "
            >
              {{ m.codeDiff.explainBtn }}
            </button>
            <button
              type="button"
              class="btn-subtle selection-comment-btn"
              @click="emit('copyLocation', row.startLine)"
            >
              {{ m.codeDiff.copyPathLineBtn }}
            </button>
            <button
              type="button"
              class="btn-subtle selection-comment-btn"
              @click="emit('openInEditor', row.startLine)"
            >
              {{ m.codeDiff.inEditorBtn }}
            </button>
            <button
              type="button"
              class="btn-subtle selection-clear-btn"
              :aria-label="m.codeDiff.clearSelectionAria"
              @click="clearSelection"
            >
              <AppIcon name="close" />
            </button>
          </div>

          <!-- Inline comment thread -->
          <CommentThread
            v-else-if="row.kind === 'inline-comments'"
            :comments="row.comments"
            :composer-open="row.composerOpen"
            :file-path="detail.path"
            :start-line="row.startLine"
            :end-line="row.endLine"
            :side="row.side"
            :code-snippet="row.snippet"
            @save="emit('saveComment', $event)"
            @delete="emit('deleteComment', $event)"
            @set-status="(ids, st) => emit('updateCommentsStatus', ids, st)"
            @close-composer="composerTarget = null"
          />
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

.compact-gap {
  width: auto;
}

.tiny-gap-btn {
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  padding: 2px 8px;
}

.tiny-gap-btn:hover:not(:disabled) {
  color: var(--accent);
}

.diff-lineno {
  min-block-size: 0;
  padding: 0 8px 0 0;
  justify-content: flex-end;
  border: none;
  background: transparent;
}

.diff-lineno:disabled {
  opacity: 1;
  cursor: default;
}

.selection-action-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px 4px 56px;
  background: var(--accent-soft);
  border-top: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  font-family: var(--font-ui);
  font-size: 12px;
}

.selection-label {
  color: var(--text-primary);
  font-weight: 500;
}

.selection-comment-btn,
.selection-clear-btn {
  font-size: 11px;
  min-block-size: 22px;
  padding: 1px 8px;
}
</style>
