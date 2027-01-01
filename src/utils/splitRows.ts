import type { DiffLine, DiffSide, SplitRow } from "../types/ipc";

export const SPLIT_CONNECTOR_WIDTH = 24;
export const ANCHOR_HAIRLINE_PX = 2;
const DEFAULT_EDGE_STROKE_PX = 1;

export type DiffTone = "add" | "del" | "upd" | "move";

export interface SplitDisplayEntry {
  id: string;
  splitRow: SplitRow | null;
}

export interface SplitToneRun {
  tone: DiffTone;
  startRowId: string;
  endRowId: string;
  count: number;
}

export interface SplitGradientStop {
  offset: number;
  tone: DiffTone;
}

export interface SplitChangeBlock {
  id: string;
  segmentIndex: number;
  startGridRow: number;
  leftStartRowId: string | null;
  leftEndRowId: string | null;
  rightStartRowId: string | null;
  rightEndRowId: string | null;
  leftSlotIndex: number;
  rightSlotIndex: number;
  leftCount: number;
  rightCount: number;
  leftTone: DiffTone;
  rightTone: DiffTone;
  leftTopTone: DiffTone;
  leftBottomTone: DiffTone;
  rightTopTone: DiffTone;
  rightBottomTone: DiffTone;
  leftToneRuns: SplitToneRun[];
  rightToneRuns: SplitToneRun[];
  anchorSide: DiffSide | null;
}

export interface SplitConnectorMetrics {
  leftTop: number;
  leftBottom: number;
  rightTop: number;
  rightBottom: number;
  width?: number;
  edgeStrokeWidth?: number;
  leftStops?: SplitGradientStop[] | null;
  rightStops?: SplitGradientStop[] | null;
}

export interface SplitConnectorShape {
  id: string;
  fillPath: string;
  topEdgePath: string;
  bottomEdgePath: string;
  topEdgeIsFlat: boolean;
  bottomEdgeIsFlat: boolean;
  leftTone: DiffTone;
  rightTone: DiffTone;
  leftTopTone: DiffTone;
  rightTopTone: DiffTone;
  leftBottomTone: DiffTone;
  rightBottomTone: DiffTone;
  leftGradientStops: SplitGradientStop[] | null;
  rightGradientStops: SplitGradientStop[] | null;
  gradientMinY: number;
  gradientMaxY: number;
}

export function buildSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;

  while (i < lines.length) {
    if (lines[i].kind === "context") {
      rows.push({ left: lines[i], right: lines[i] });
      i += 1;
      continue;
    }

    const lefts: DiffLine[] = [];
    const rights: DiffLine[] = [];
    while (i < lines.length && lines[i].kind !== "context") {
      const line = lines[i];
      if (line.oldLineNumber != null && line.newLineNumber == null) {
        lefts.push(line);
      } else if (line.newLineNumber != null && line.oldLineNumber == null) {
        rights.push(line);
      } else {
        lefts.push(line);
        rights.push(line);
      }
      i += 1;
    }

    const maxLen = Math.max(lefts.length, rights.length);
    for (let idx = 0; idx < maxLen; idx++) {
      rows.push({
        left: lefts[idx] ?? null,
        right: rights[idx] ?? null,
      });
    }
  }

  return rows;
}

function lineTone(line: DiffLine, fallback: DiffTone): DiffTone {
  if (line.kind === "moved") return "move";
  if (line.kind === "modified") return "upd";
  if (line.kind === "added") return "add";
  if (line.kind === "deleted") return "del";
  return fallback;
}

function buildToneRuns(
  items: ReadonlyArray<{ rowId: string; line: DiffLine }>,
  fallback: DiffTone,
): SplitToneRun[] {
  const runs: SplitToneRun[] = [];
  for (const { rowId, line } of items) {
    const tone = lineTone(line, fallback);
    const prev = runs[runs.length - 1];
    if (prev && prev.tone === tone) {
      prev.endRowId = rowId;
      prev.count += 1;
    } else {
      runs.push({ tone, startRowId: rowId, endRowId: rowId, count: 1 });
    }
  }
  return runs;
}

function dominantTone(runs: ReadonlyArray<SplitToneRun>, fallback: DiffTone): DiffTone {
  if (runs.length === 0) return fallback;
  if (runs.length === 1) return runs[0].tone;
  const totals = new Map<DiffTone, number>();
  for (const run of runs) {
    totals.set(run.tone, (totals.get(run.tone) ?? 0) + run.count);
  }
  let bestTone = runs[0].tone;
  let bestCount = totals.get(bestTone) ?? 0;
  for (const [tone, count] of totals) {
    if (count > bestCount) {
      bestTone = tone;
      bestCount = count;
    }
  }
  return bestTone;
}

export function extractSplitChangeBlocks(
  entries: ReadonlyArray<SplitDisplayEntry>,
): SplitChangeBlock[] {
  const blocks: SplitChangeBlock[] = [];
  let segmentIndex = -1;
  let inSegment = false;
  let leftSlot = 0;
  let rightSlot = 0;

  let active: {
    id: string;
    segmentIndex: number;
    startGridRow: number;
    leftStartRowId: string | null;
    leftEndRowId: string | null;
    rightStartRowId: string | null;
    rightEndRowId: string | null;
    leftSlotIndex: number;
    rightSlotIndex: number;
    leftItems: Array<{ rowId: string; line: DiffLine }>;
    rightItems: Array<{ rowId: string; line: DiffLine }>;
    seenLeftNull: boolean;
    seenRightNull: boolean;
  } | null = null;

  const flush = () => {
    if (!active) return;
    const leftCount = active.leftItems.length;
    const rightCount = active.rightItems.length;
    if (leftCount > 0 || rightCount > 0) {
      const leftToneRuns = buildToneRuns(active.leftItems, "del");
      const rightToneRuns = buildToneRuns(active.rightItems, "add");

      let leftTone: DiffTone;
      let rightTone: DiffTone;
      let leftTopTone: DiffTone;
      let leftBottomTone: DiffTone;
      let rightTopTone: DiffTone;
      let rightBottomTone: DiffTone;
      let anchorSide: DiffSide | null;

      if (leftCount === 0) {
        rightTone = dominantTone(rightToneRuns, "add");
        rightTopTone = rightToneRuns[0]?.tone ?? rightTone;
        rightBottomTone = rightToneRuns[rightToneRuns.length - 1]?.tone ?? rightTone;
        leftTone = rightTone;
        leftTopTone = rightTopTone;
        leftBottomTone = rightBottomTone;
        anchorSide = "before";
      } else if (rightCount === 0) {
        leftTone = dominantTone(leftToneRuns, "del");
        leftTopTone = leftToneRuns[0]?.tone ?? leftTone;
        leftBottomTone = leftToneRuns[leftToneRuns.length - 1]?.tone ?? leftTone;
        rightTone = leftTone;
        rightTopTone = leftTopTone;
        rightBottomTone = leftBottomTone;
        anchorSide = "after";
      } else {
        leftTone = dominantTone(leftToneRuns, "del");
        rightTone = dominantTone(rightToneRuns, "add");
        leftTopTone = leftToneRuns[0]?.tone ?? leftTone;
        leftBottomTone = leftToneRuns[leftToneRuns.length - 1]?.tone ?? leftTone;
        rightTopTone = rightToneRuns[0]?.tone ?? rightTone;
        rightBottomTone = rightToneRuns[rightToneRuns.length - 1]?.tone ?? rightTone;
        anchorSide = null;
      }

      blocks.push({
        id: active.id,
        segmentIndex: active.segmentIndex,
        startGridRow: active.startGridRow,
        leftStartRowId: active.leftStartRowId,
        leftEndRowId: active.leftEndRowId,
        rightStartRowId: active.rightStartRowId,
        rightEndRowId: active.rightEndRowId,
        leftSlotIndex: active.leftSlotIndex,
        rightSlotIndex: active.rightSlotIndex,
        leftCount,
        rightCount,
        leftTone,
        rightTone,
        leftTopTone,
        leftBottomTone,
        rightTopTone,
        rightBottomTone,
        leftToneRuns,
        rightToneRuns,
        anchorSide,
      });
    }
    active = null;
  };

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const gridRow = i + 1;
    const splitRow = entry.splitRow;
    if (!splitRow) {
      flush();
      inSegment = false;
      continue;
    }

    if (!inSegment) {
      segmentIndex += 1;
      inSegment = true;
      leftSlot = 0;
      rightSlot = 0;
    }

    const { left, right } = splitRow;
    const isContext =
      (left == null && right == null) ||
      left?.kind === "context" ||
      right?.kind === "context";
    if (isContext) {
      flush();
      if (left) leftSlot += 1;
      if (right) rightSlot += 1;
      continue;
    }

    if (
      active &&
      ((active.seenLeftNull && left != null) ||
        (active.seenRightNull && right != null))
    ) {
      flush();
    }

    if (!active) {
      active = {
        id: entry.id,
        segmentIndex,
        startGridRow: gridRow,
        leftStartRowId: null,
        leftEndRowId: null,
        rightStartRowId: null,
        rightEndRowId: null,
        leftSlotIndex: leftSlot,
        rightSlotIndex: rightSlot,
        leftItems: [],
        rightItems: [],
        seenLeftNull: false,
        seenRightNull: false,
      };
    }

    if (left) {
      active.leftStartRowId ??= entry.id;
      active.leftEndRowId = entry.id;
      active.leftItems.push({ rowId: entry.id, line: left });
      leftSlot += 1;
    } else {
      active.seenLeftNull = true;
    }

    if (right) {
      active.rightStartRowId ??= entry.id;
      active.rightEndRowId = entry.id;
      active.rightItems.push({ rowId: entry.id, line: right });
      rightSlot += 1;
    } else {
      active.seenRightNull = true;
    }
  }

  flush();
  return blocks;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function buildSideGradientStops(
  runs: ReadonlyArray<{ top: number; bottom: number; tone: DiffTone }>,
  minY: number,
  maxY: number,
): SplitGradientStop[] | null {
  if (runs.length <= 1 || maxY <= minY) return null;
  const span = maxY - minY;
  const stops: SplitGradientStop[] = [{ offset: 0, tone: runs[0].tone }];

  for (let i = 0; i < runs.length - 1; i += 1) {
    const curr = runs[i];
    const next = runs[i + 1];
    const currHeight = Math.max(0, curr.bottom - curr.top);
    const nextHeight = Math.max(0, next.bottom - next.top);
    const blend = Math.min(4, currHeight * 0.35, nextHeight * 0.35);
    const boundary = curr.bottom;
    stops.push({
      offset: Number(clamp01((boundary - blend - minY) / span).toFixed(4)),
      tone: curr.tone,
    });
    stops.push({
      offset: Number(clamp01((boundary + blend - minY) / span).toFixed(4)),
      tone: next.tone,
    });
  }

  stops.push({ offset: 1, tone: runs[runs.length - 1].tone });
  return stops;
}

function fmt(value: number): string {
  return String(Number(value.toFixed(4)));
}

function buildEdgeSegment(
  y0: number,
  y1: number,
  width: number,
  reverse: boolean,
): string {
  const dy = y1 - y0;
  const absDy = Math.abs(dy);
  if (absDy < 0.05) {
    return reverse ? `L 0 ${fmt(y0)}` : `L ${fmt(width)} ${fmt(y1)}`;
  }

  if (absDy <= width * 2.2) {
    const c1x = width * 0.56;
    const c2x = width * 0.44;
    return reverse
      ? `C ${fmt(c2x)} ${fmt(y1)} ${fmt(c1x)} ${fmt(y0)} 0 ${fmt(y0)}`
      : `C ${fmt(c1x)} ${fmt(y0)} ${fmt(c2x)} ${fmt(y1)} ${fmt(width)} ${fmt(y1)}`;
  }

  const sign = dy > 0 ? 1 : -1;
  const xElbow = width * 0.42;
  const dxMid = width - 2 * xElbow;
  const b = Math.min(absDy * 0.35, width);
  const dyMid = absDy - 2 * b;
  const q1x = xElbow - (b / dyMid) * dxMid;
  const q2x = width - q1x;
  const y1a = y0 + sign * b;
  const y1b = y1 - sign * b;

  return reverse
    ? `Q ${fmt(q2x)} ${fmt(y1)} ${fmt(width - xElbow)} ${fmt(y1b)} L ${fmt(xElbow)} ${fmt(y1a)} Q ${fmt(q1x)} ${fmt(y0)} 0 ${fmt(y0)}`
    : `Q ${fmt(q1x)} ${fmt(y0)} ${fmt(xElbow)} ${fmt(y1a)} L ${fmt(width - xElbow)} ${fmt(y1b)} Q ${fmt(q2x)} ${fmt(y1)} ${fmt(width)} ${fmt(y1)}`;
}

export function buildSplitConnectorShape(
  block: SplitChangeBlock,
  metrics: SplitConnectorMetrics,
): SplitConnectorShape | null {
  const width = metrics.width ?? SPLIT_CONNECTOR_WIDTH;
  if (width <= 0) return null;
  const edgeStrokeWidth =
    metrics.edgeStrokeWidth && metrics.edgeStrokeWidth > 0
      ? metrics.edgeStrokeWidth
      : DEFAULT_EDGE_STROKE_PX;
  const anchorHeight = edgeStrokeWidth * ANCHOR_HAIRLINE_PX;
  const halfStroke = edgeStrokeWidth * 0.5;

  const resolvedLeftTop = metrics.leftTop;
  let resolvedLeftBottom = Math.max(resolvedLeftTop, metrics.leftBottom);
  const resolvedRightTop = metrics.rightTop;
  let resolvedRightBottom = Math.max(resolvedRightTop, metrics.rightBottom);

  if (block.leftCount === 0 && resolvedLeftBottom <= resolvedLeftTop) {
    resolvedLeftBottom =
      Math.abs(resolvedLeftTop - resolvedRightTop) < 0.05 &&
      resolvedRightBottom > resolvedRightTop
        ? Math.min(resolvedLeftTop + anchorHeight, resolvedRightBottom)
        : resolvedLeftTop + anchorHeight;
  }
  if (block.rightCount === 0 && resolvedRightBottom <= resolvedRightTop) {
    resolvedRightBottom =
      Math.abs(resolvedLeftTop - resolvedRightTop) < 0.05 &&
      resolvedLeftBottom > resolvedLeftTop
        ? Math.min(resolvedRightTop + anchorHeight, resolvedLeftBottom)
        : resolvedRightTop + anchorHeight;
  }

  if (
    resolvedLeftBottom <= resolvedLeftTop ||
    resolvedRightBottom <= resolvedRightTop
  ) {
    return null;
  }

  const topFillSegment = buildEdgeSegment(
    resolvedLeftTop,
    resolvedRightTop,
    width,
    false,
  );
  const bottomFillSegment = buildEdgeSegment(
    resolvedLeftBottom,
    resolvedRightBottom,
    width,
    true,
  );
  const fillPath = `M 0 ${fmt(resolvedLeftTop)} ${topFillSegment} L ${fmt(width)} ${fmt(resolvedRightBottom)} ${bottomFillSegment} Z`;

  const topEdgeIsFlat = Math.abs(resolvedLeftTop - resolvedRightTop) < 0.05;
  const lt = resolvedLeftTop + halfStroke;
  const rt = resolvedRightTop + halfStroke;
  const topEdgePath = topEdgeIsFlat
    ? (() => {
        const topH = Math.min(
          edgeStrokeWidth,
          resolvedLeftBottom - resolvedLeftTop,
          resolvedRightBottom - resolvedRightTop,
        );
        return `M 0 ${fmt(resolvedLeftTop)} L ${fmt(width)} ${fmt(resolvedRightTop)} L ${fmt(width)} ${fmt(resolvedRightTop + topH)} L 0 ${fmt(resolvedLeftTop + topH)} Z`;
      })()
    : `M 0 ${fmt(lt)} ${buildEdgeSegment(lt, rt, width, false)}`;

  const bottomEdgeIsFlat =
    Math.abs(resolvedLeftBottom - resolvedRightBottom) < 0.05;
  const lb = Math.max(lt, resolvedLeftBottom - halfStroke);
  const rb = Math.max(rt, resolvedRightBottom - halfStroke);
  const bottomEdgePath = bottomEdgeIsFlat
    ? (() => {
        const botH = Math.min(
          edgeStrokeWidth,
          resolvedLeftBottom - resolvedLeftTop,
          resolvedRightBottom - resolvedRightTop,
        );
        return `M 0 ${fmt(resolvedLeftBottom - botH)} L ${fmt(width)} ${fmt(resolvedRightBottom - botH)} L ${fmt(width)} ${fmt(resolvedRightBottom)} L 0 ${fmt(resolvedLeftBottom)} Z`;
      })()
    : `M 0 ${fmt(lb)} ${buildEdgeSegment(lb, rb, width, false)}`;

  const gradientMinY = Math.min(resolvedLeftTop, resolvedRightTop);
  const gradientMaxY = Math.max(resolvedLeftBottom, resolvedRightBottom);

  return {
    id: block.id,
    fillPath,
    topEdgePath,
    bottomEdgePath,
    topEdgeIsFlat,
    bottomEdgeIsFlat,
    leftTone: block.leftTone,
    rightTone: block.rightTone,
    leftTopTone: block.leftTopTone,
    rightTopTone: block.rightTopTone,
    leftBottomTone: block.leftBottomTone,
    rightBottomTone: block.rightBottomTone,
    leftGradientStops: metrics.leftStops ?? null,
    rightGradientStops: metrics.rightStops ?? null,
    gradientMinY,
    gradientMaxY,
  };
}
