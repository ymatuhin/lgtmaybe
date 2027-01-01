import { describe, expect, it } from "vitest";

import type { DiffLine } from "../types/ipc";
import {
  SPLIT_CONNECTOR_WIDTH,
  buildSideGradientStops,
  buildSplitConnectorShape,
  buildSplitRows,
  extractSplitChangeBlocks,
  type SplitDisplayEntry,
} from "./splitRows";

function makeLine(
  kind: DiffLine["kind"],
  oldLineNumber: number | null,
  newLineNumber: number | null,
  text: string,
): DiffLine {
  return {
    kind,
    oldLineNumber,
    newLineNumber,
    text,
    spans: [],
    moveArrow: null,
  };
}

function toEntries(
  rows: ReturnType<typeof buildSplitRows>,
  prefix = "r",
): SplitDisplayEntry[] {
  return rows.map((splitRow, idx) => ({ id: `${prefix}:${idx}`, splitRow }));
}

describe("buildSplitRows", () => {
  it("pairs context lines on both sides and aligns unequal delete/insert blocks", () => {
    const lines: DiffLine[] = [
      makeLine("context", 1, 1, "const a = 1;"),
      makeLine("deleted", 2, null, "const b = 2;"),
      makeLine("deleted", 3, null, "const c = 3;"),
      makeLine("added", null, 2, "const b = 20;"),
      makeLine("context", 4, 3, "return a + b;"),
    ];

    const rows = buildSplitRows(lines);
    expect(rows).toHaveLength(4);
    expect(rows[0].left?.text).toBe("const a = 1;");
    expect(rows[0].right?.text).toBe("const a = 1;");
    expect(rows[1].left?.text).toBe("const b = 2;");
    expect(rows[1].right?.text).toBe("const b = 20;");
    expect(rows[2].left?.text).toBe("const c = 3;");
    expect(rows[2].right).toBeNull();
    expect(rows[3].left?.text).toBe("return a + b;");
    expect(rows[3].right?.text).toBe("return a + b;");
  });
});

describe("extractSplitChangeBlocks", () => {
  it("extracts pure insertion and pure deletion with anchor sides and tones", () => {
    const addRows = buildSplitRows([
      makeLine("context", 1, 1, "a"),
      makeLine("added", null, 2, "b"),
      makeLine("added", null, 3, "c"),
      makeLine("context", 2, 4, "d"),
    ]);
    expect(extractSplitChangeBlocks(toEntries(addRows))).toEqual([
      {
        id: "r:1",
        segmentIndex: 0,
        startGridRow: 2,
        leftStartRowId: null,
        leftEndRowId: null,
        rightStartRowId: "r:1",
        rightEndRowId: "r:2",
        leftSlotIndex: 1,
        rightSlotIndex: 1,
        leftCount: 0,
        rightCount: 2,
        leftTone: "add",
        rightTone: "add",
        leftTopTone: "add",
        leftBottomTone: "add",
        rightTopTone: "add",
        rightBottomTone: "add",
        leftToneRuns: [],
        rightToneRuns: [
          { tone: "add", startRowId: "r:1", endRowId: "r:2", count: 2 },
        ],
        anchorSide: "before",
      },
    ]);

    const moveAddRows = buildSplitRows([
      makeLine("moved", null, 1, "moved in"),
    ]);
    expect(extractSplitChangeBlocks(toEntries(moveAddRows))[0]).toMatchObject({
      segmentIndex: 0,
      leftCount: 0,
      rightCount: 1,
      leftTone: "move",
      rightTone: "move",
      anchorSide: "before",
    });

    const delRows = buildSplitRows([
      makeLine("deleted", 1, null, "old 1"),
      makeLine("deleted", 2, null, "old 2"),
    ]);
    expect(extractSplitChangeBlocks(toEntries(delRows))).toEqual([
      {
        id: "r:0",
        segmentIndex: 0,
        startGridRow: 1,
        leftStartRowId: "r:0",
        leftEndRowId: "r:1",
        rightStartRowId: null,
        rightEndRowId: null,
        leftSlotIndex: 0,
        rightSlotIndex: 0,
        leftCount: 2,
        rightCount: 0,
        leftTone: "del",
        rightTone: "del",
        leftTopTone: "del",
        leftBottomTone: "del",
        rightTopTone: "del",
        rightBottomTone: "del",
        leftToneRuns: [
          { tone: "del", startRowId: "r:0", endRowId: "r:1", count: 2 },
        ],
        rightToneRuns: [],
        anchorSide: "after",
      },
    ]);
  });

  it("extracts unequal replacements for line-diff and structural modified+added blocks", () => {
    const expandRows = buildSplitRows([
      makeLine("deleted", 1, null, "old"),
      makeLine("added", null, 1, "new 1"),
      makeLine("added", null, 2, "new 2"),
      makeLine("added", null, 3, "new 3"),
    ]);
    expect(extractSplitChangeBlocks(toEntries(expandRows))).toEqual([
      {
        id: "r:0",
        segmentIndex: 0,
        startGridRow: 1,
        leftStartRowId: "r:0",
        leftEndRowId: "r:0",
        rightStartRowId: "r:0",
        rightEndRowId: "r:2",
        leftSlotIndex: 0,
        rightSlotIndex: 0,
        leftCount: 1,
        rightCount: 3,
        leftTone: "del",
        rightTone: "add",
        leftTopTone: "del",
        leftBottomTone: "del",
        rightTopTone: "add",
        rightBottomTone: "add",
        leftToneRuns: [
          { tone: "del", startRowId: "r:0", endRowId: "r:0", count: 1 },
        ],
        rightToneRuns: [
          { tone: "add", startRowId: "r:0", endRowId: "r:2", count: 3 },
        ],
        anchorSide: null,
      },
    ]);

    const contractRows = buildSplitRows([
      makeLine("modified", 1, null, "a"),
      makeLine("deleted", 2, null, "b"),
      makeLine("deleted", 3, null, "c"),
      makeLine("modified", null, 1, "a2"),
    ]);
    expect(extractSplitChangeBlocks(toEntries(contractRows))).toEqual([
      {
        id: "r:0",
        segmentIndex: 0,
        startGridRow: 1,
        leftStartRowId: "r:0",
        leftEndRowId: "r:2",
        rightStartRowId: "r:0",
        rightEndRowId: "r:0",
        leftSlotIndex: 0,
        rightSlotIndex: 0,
        leftCount: 3,
        rightCount: 1,
        leftTone: "del",
        rightTone: "upd",
        leftTopTone: "upd",
        leftBottomTone: "del",
        rightTopTone: "upd",
        rightBottomTone: "upd",
        leftToneRuns: [
          { tone: "upd", startRowId: "r:0", endRowId: "r:0", count: 1 },
          { tone: "del", startRowId: "r:1", endRowId: "r:2", count: 2 },
        ],
        rightToneRuns: [
          { tone: "upd", startRowId: "r:0", endRowId: "r:0", count: 1 },
        ],
        anchorSide: null,
      },
    ]);

    const structuralExpandRows = buildSplitRows([
      makeLine("modified", 6, null, "old"),
      makeLine("modified", null, 6, "new"),
      makeLine("added", null, 7, "extra"),
    ]);
    expect(extractSplitChangeBlocks(toEntries(structuralExpandRows))[0]).toMatchObject({
      leftCount: 1,
      rightCount: 2,
      leftTone: "upd",
      rightTone: "upd",
      leftTopTone: "upd",
      leftBottomTone: "upd",
      rightTopTone: "upd",
      rightBottomTone: "add",
      rightToneRuns: [
        { tone: "upd", startRowId: "r:0", endRowId: "r:0", count: 1 },
        { tone: "add", startRowId: "r:1", endRowId: "r:1", count: 1 },
      ],
      anchorSide: null,
    });
  });

  it("tracks segmentIndex and per-side slots across non-split gap rows", () => {
    const hunk1 = buildSplitRows([
      makeLine("context", 1, 1, "ctx"),
      makeLine("added", null, 2, "ins"),
    ]);
    const hunk2 = buildSplitRows([
      makeLine("deleted", 10, null, "del"),
      makeLine("context", 11, 11, "ctx2"),
    ]);

    const entries: SplitDisplayEntry[] = [
      { id: "gap:0", splitRow: null },
      ...toEntries(hunk1, "h1"),
      { id: "gap:1", splitRow: null },
      { id: "hdr:1", splitRow: null },
      ...toEntries(hunk2, "h2"),
    ];

    const blocks = extractSplitChangeBlocks(entries);
    expect(blocks).toMatchObject([
      {
        id: "h1:1",
        segmentIndex: 0,
        startGridRow: 3,
        leftStartRowId: null,
        leftEndRowId: null,
        rightStartRowId: "h1:1",
        rightEndRowId: "h1:1",
        leftSlotIndex: 1,
        rightSlotIndex: 1,
        leftCount: 0,
        rightCount: 1,
        leftTone: "add",
        rightTone: "add",
        anchorSide: "before",
      },
      {
        id: "h2:0",
        segmentIndex: 1,
        startGridRow: 6,
        leftStartRowId: "h2:0",
        leftEndRowId: "h2:0",
        rightStartRowId: null,
        rightEndRowId: null,
        leftSlotIndex: 0,
        rightSlotIndex: 0,
        leftCount: 1,
        rightCount: 0,
        leftTone: "del",
        rightTone: "del",
        anchorSide: "after",
      },
    ]);
  });

  it("flushes into a new block if a side resumes after a null filler row", () => {
    const entries: SplitDisplayEntry[] = [
      { id: "r:0", splitRow: { left: null, right: makeLine("added", null, 1, "a") } },
      { id: "r:1", splitRow: { left: makeLine("deleted", 1, null, "b"), right: null } },
    ];
    expect(extractSplitChangeBlocks(entries)).toMatchObject([
      {
        id: "r:0",
        segmentIndex: 0,
        startGridRow: 1,
        leftStartRowId: null,
        leftEndRowId: null,
        rightStartRowId: "r:0",
        rightEndRowId: "r:0",
        leftSlotIndex: 0,
        rightSlotIndex: 0,
        leftCount: 0,
        rightCount: 1,
        leftTone: "add",
        rightTone: "add",
        anchorSide: "before",
      },
      {
        id: "r:1",
        segmentIndex: 0,
        startGridRow: 2,
        leftStartRowId: "r:1",
        leftEndRowId: "r:1",
        rightStartRowId: null,
        rightEndRowId: null,
        leftSlotIndex: 0,
        rightSlotIndex: 1,
        leftCount: 1,
        rightCount: 0,
        leftTone: "del",
        rightTone: "del",
        anchorSide: "after",
      },
    ]);
  });
});

describe("buildSideGradientStops", () => {
  it("returns null for single-run sides and soft-blended stops for mixed-tone runs", () => {
    expect(
      buildSideGradientStops([{ top: 0, bottom: 20, tone: "upd" }], 0, 20),
    ).toBeNull();
    expect(
      buildSideGradientStops(
        [
          { top: 0, bottom: 20, tone: "upd" },
          { top: 20, bottom: 40, tone: "add" },
        ],
        0,
        40,
      ),
    ).toEqual([
      { offset: 0, tone: "upd" },
      { offset: 0.4, tone: "upd" },
      { offset: 0.6, tone: "add" },
      { offset: 1, tone: "add" },
    ]);
  });
});

describe("buildSplitConnectorShape", () => {
  const baseBlock = {
    segmentIndex: 0,
    startGridRow: 1,
    leftStartRowId: "r:0",
    leftEndRowId: "r:0",
    rightStartRowId: "r:0",
    rightEndRowId: "r:0",
    leftSlotIndex: 0,
    rightSlotIndex: 0,
    leftTopTone: "upd" as const,
    leftBottomTone: "upd" as const,
    rightTopTone: "upd" as const,
    rightBottomTone: "upd" as const,
    leftToneRuns: [],
    rightToneRuns: [],
  };

  it("builds a straight band with filled flat top/bottom edge rectangles", () => {
    const shape = buildSplitConnectorShape(
      {
        ...baseBlock,
        id: "b1",
        leftCount: 2,
        rightCount: 2,
        leftTone: "upd",
        rightTone: "upd",
        anchorSide: null,
      },
      { leftTop: 20, leftBottom: 60, rightTop: 20, rightBottom: 60 },
    );

    expect(shape).toEqual({
      id: "b1",
      fillPath: `M 0 20 L ${SPLIT_CONNECTOR_WIDTH} 20 L ${SPLIT_CONNECTOR_WIDTH} 60 L 0 60 Z`,
      topEdgePath: `M 0 20 L ${SPLIT_CONNECTOR_WIDTH} 20 L ${SPLIT_CONNECTOR_WIDTH} 21 L 0 21 Z`,
      bottomEdgePath: `M 0 59 L ${SPLIT_CONNECTOR_WIDTH} 59 L ${SPLIT_CONNECTOR_WIDTH} 60 L 0 60 Z`,
      topEdgeIsFlat: true,
      bottomEdgeIsFlat: true,
      leftTone: "upd",
      rightTone: "upd",
      leftTopTone: "upd",
      rightTopTone: "upd",
      leftBottomTone: "upd",
      rightBottomTone: "upd",
      leftGradientStops: null,
      rightGradientStops: null,
      gradientMinY: 20,
      gradientMaxY: 60,
    });
  });

  it("builds smooth S-curves for short/medium transitions and rounded elbows for tall transitions", () => {
    const aligned = buildSplitConnectorShape(
      {
        ...baseBlock,
        id: "b2",
        leftCount: 1,
        rightCount: 3,
        leftTone: "del",
        rightTone: "add",
        leftTopTone: "del",
        leftBottomTone: "del",
        rightTopTone: "add",
        rightBottomTone: "add",
        anchorSide: null,
      },
      { leftTop: 40, leftBottom: 60, rightTop: 40, rightBottom: 100 },
    );

    expect(aligned?.fillPath).toBe(
      "M 0 40 L 24 40 L 24 100 C 10.56 100 13.44 60 0 60 Z",
    );
    expect(aligned?.topEdgeIsFlat).toBe(true);
    expect(aligned?.bottomEdgeIsFlat).toBe(false);
    expect(aligned?.topEdgePath).toBe("M 0 40 L 24 40 L 24 41 L 0 41 Z");
    expect(aligned?.bottomEdgePath).toBe("M 0 59.5 C 13.44 59.5 10.56 99.5 24 99.5");

    const shifted = buildSplitConnectorShape(
      {
        ...baseBlock,
        id: "b3",
        leftCount: 1,
        rightCount: 2,
        leftTone: "upd",
        rightTone: "upd",
        anchorSide: null,
      },
      { leftTop: 40, leftBottom: 60, rightTop: 60, rightBottom: 100 },
    );

    expect(shifted?.fillPath).toBe(
      "M 0 40 C 13.44 40 10.56 60 24 60 L 24 100 C 10.56 100 13.44 60 0 60 Z",
    );
    expect(shifted?.topEdgeIsFlat).toBe(false);
    expect(shifted?.bottomEdgeIsFlat).toBe(false);
    expect(shifted?.topEdgePath).toBe("M 0 40.5 C 13.44 40.5 10.56 60.5 24 60.5");
    expect(shifted?.bottomEdgePath).toBe("M 0 59.5 C 13.44 59.5 10.56 99.5 24 99.5");

    // Tall block (absDy = 900 > 24 * 2.2) uses smooth quadratic elbows + diagonal
    const tall = buildSplitConnectorShape(
      {
        ...baseBlock,
        id: "b-tall",
        leftCount: 2,
        rightCount: 45,
        leftTone: "upd",
        rightTone: "add",
        anchorSide: null,
      },
      { leftTop: 0, leftBottom: 40, rightTop: 0, rightBottom: 940 },
    );
    expect(tall?.topEdgeIsFlat).toBe(true);
    expect(tall?.bottomEdgeIsFlat).toBe(false);
    expect(tall?.bottomEdgePath).toContain(" Q ");
    expect(tall?.bottomEdgePath).toContain(" L ");
    expect(tall?.fillPath).toContain(" Q ");
  });

  it("clamps empty side to 2px anchor stripe for pure insertions and deletions (including bottom-anchored)", () => {
    const ins = buildSplitConnectorShape(
      {
        ...baseBlock,
        id: "ins",
        startGridRow: 2,
        leftStartRowId: null,
        leftEndRowId: null,
        leftCount: 0,
        rightCount: 1,
        leftTone: "add",
        rightTone: "add",
        leftTopTone: "add",
        leftBottomTone: "add",
        rightTopTone: "add",
        rightBottomTone: "add",
        anchorSide: "before",
      },
      { leftTop: 20, leftBottom: 20, rightTop: 20, rightBottom: 40 },
    );
    expect(ins?.fillPath).toBe(
      "M 0 20 L 24 20 L 24 40 C 10.56 40 13.44 22 0 22 Z",
    );
    expect(ins?.topEdgeIsFlat).toBe(true);
    expect(ins?.bottomEdgeIsFlat).toBe(false);
    expect(ins?.topEdgePath).toBe("M 0 20 L 24 20 L 24 21 L 0 21 Z");
    expect(ins?.bottomEdgePath).toBe("M 0 21.5 C 13.44 21.5 10.56 39.5 24 39.5");

    const bottomAnchoredIns = buildSplitConnectorShape(
      {
        ...baseBlock,
        id: "ins-bot",
        leftStartRowId: null,
        leftEndRowId: null,
        leftCount: 0,
        rightCount: 1,
        leftTone: "add",
        rightTone: "add",
        leftTopTone: "add",
        leftBottomTone: "add",
        rightTopTone: "add",
        rightBottomTone: "add",
        anchorSide: "before",
      },
      { leftTop: 58, leftBottom: 60, rightTop: 80, rightBottom: 100 },
    );
    expect(bottomAnchoredIns?.fillPath).toBe(
      "M 0 58 C 13.44 58 10.56 80 24 80 L 24 100 C 10.56 100 13.44 60 0 60 Z",
    );
    expect(bottomAnchoredIns?.topEdgePath).toBe("M 0 58.5 C 13.44 58.5 10.56 80.5 24 80.5");
    expect(bottomAnchoredIns?.bottomEdgePath).toBe("M 0 59.5 C 13.44 59.5 10.56 99.5 24 99.5");

    const del = buildSplitConnectorShape(
      {
        ...baseBlock,
        id: "del",
        startGridRow: 2,
        rightStartRowId: null,
        rightEndRowId: null,
        leftCount: 1,
        rightCount: 0,
        leftTone: "del",
        rightTone: "del",
        leftTopTone: "del",
        leftBottomTone: "del",
        rightTopTone: "del",
        rightBottomTone: "del",
        anchorSide: "after",
      },
      { leftTop: 20, leftBottom: 40, rightTop: 20, rightBottom: 20 },
    );
    expect(del?.fillPath).toBe(
      "M 0 20 L 24 20 L 24 22 C 10.56 22 13.44 40 0 40 Z",
    );
    expect(del?.bottomEdgePath).toBe("M 0 39.5 C 13.44 39.5 10.56 21.5 24 21.5");
  });

  it("returns null for degenerate zero-width or non-positive height metrics", () => {
    const block = {
      ...baseBlock,
      id: "deg",
      leftCount: 1,
      rightCount: 1,
      leftTone: "upd" as const,
      rightTone: "upd" as const,
      anchorSide: null,
    };
    expect(
      buildSplitConnectorShape(block, { leftTop: 20, leftBottom: 20, rightTop: 20, rightBottom: 20 }),
    ).toBeNull();
    expect(
      buildSplitConnectorShape(block, { leftTop: 20, leftBottom: 10, rightTop: 20, rightBottom: 15 }),
    ).toBeNull();
    expect(
      buildSplitConnectorShape(block, { leftTop: 20, leftBottom: 40, rightTop: 20, rightBottom: 40, width: 0 }),
    ).toBeNull();
  });

  it("sizes flat edges, curved stroke offsets, and anchor hairlines by custom edgeStrokeWidth", () => {
    const edgeStrokeWidth = 2 / 2.4; // 120% zoom on 2x Retina (~0.8333px)
    const band = buildSplitConnectorShape(
      {
        ...baseBlock,
        id: "zoom-band",
        leftCount: 1,
        rightCount: 1,
        leftTone: "del",
        rightTone: "add",
        leftTopTone: "del",
        leftBottomTone: "del",
        rightTopTone: "add",
        rightBottomTone: "add",
        anchorSide: null,
      },
      { leftTop: 10, leftBottom: 30, rightTop: 10, rightBottom: 30, edgeStrokeWidth },
    );
    expect(band?.topEdgeIsFlat).toBe(true);
    expect(band?.bottomEdgeIsFlat).toBe(true);
    expect(band?.topEdgePath).toBe("M 0 10 L 24 10 L 24 10.8333 L 0 10.8333 Z");
    expect(band?.bottomEdgePath).toBe("M 0 29.1667 L 24 29.1667 L 24 30 L 0 30 Z");

    const add = buildSplitConnectorShape(
      {
        ...baseBlock,
        id: "zoom-add",
        leftStartRowId: null,
        leftEndRowId: null,
        leftCount: 0,
        rightCount: 1,
        leftTone: "add",
        rightTone: "add",
        leftTopTone: "add",
        leftBottomTone: "add",
        rightTopTone: "add",
        rightBottomTone: "add",
        anchorSide: "before",
      },
      { leftTop: 10, leftBottom: 10, rightTop: 10, rightBottom: 30, edgeStrokeWidth },
    );
    expect(add?.fillPath).toBe("M 0 10 L 24 10 L 24 30 C 10.56 30 13.44 11.6667 0 11.6667 Z");
    expect(add?.topEdgeIsFlat).toBe(true);
    expect(add?.bottomEdgeIsFlat).toBe(false);
    expect(add?.topEdgePath).toBe("M 0 10 L 24 10 L 24 10.8333 L 0 10.8333 Z");
    expect(add?.bottomEdgePath).toBe("M 0 11.25 C 13.44 11.25 10.56 29.5833 24 29.5833");
  });
});
