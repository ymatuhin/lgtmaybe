import { describe, expect, it } from "vitest";

import { fuzzyScore } from "./fuzzyMatch";

describe("fuzzyScore", () => {
  it("matches empty query with score 0", () => {
    expect(fuzzyScore("src/App.vue", "")).toBe(0);
    expect(fuzzyScore("src/App.vue", "   ")).toBe(0);
  });

  it("matches multi-token queries with AND semantics", () => {
    expect(fuzzyScore("src/components/AppHeader.vue", "comp head")).not.toBeNull();
    expect(fuzzyScore("src/components/AppHeader.vue", "head comp")).not.toBeNull();
    expect(fuzzyScore("src/components/AppHeader.vue", "comp missing")).toBeNull();
  });

  it("matches ordered subsequences like camelCase initials", () => {
    expect(fuzzyScore("src/components/CodeDiffView.vue", "cdv")).not.toBeNull();
    expect(fuzzyScore("src/components/QuickSearchDialog.vue", "qsd")).not.toBeNull();
    expect(fuzzyScore("src/App.vue", "vpa")).toBeNull();
  });

  it("ranks exact and basename matches above scattered subsequence matches", () => {
    const basenameScore = fuzzyScore("src/components/AppHeader.vue", "AppHeader")!;
    const scatteredScore = fuzzyScore("src/a_p_p_h_e_a_d_e_r_util.ts", "AppHeader")!;
    expect(basenameScore).toBeGreaterThan(scatteredScore);

    const exactSymbol = fuzzyScore("scrollToLine", "scrollToLine")!;
    const pathSubseq = fuzzyScore("src/components/scroll_to_other_line_helper.ts", "scrollToLine")!;
    expect(exactSymbol).toBeGreaterThan(pathSubseq);
  });

  it("is case-insensitive", () => {
    expect(fuzzyScore("src/components/CodeDiffView.vue", "CODEDIFF")).not.toBeNull();
  });
});
