import { describe, expect, it } from "vitest";

import type { DiffLine } from "../types/ipc";
import { buildSplitRows } from "./splitRows";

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
