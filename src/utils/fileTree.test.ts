import { describe, expect, it } from "vitest";

import type { DiffFileEntry } from "../types/ipc";
import {
  buildCompressedFileTree,
  collectFullyReviewedDirIds,
  findAncestorDirIds,
  flattenTreeEntries,
  flattenVisibleTree,
} from "./fileTree";

function makeEntry(overrides: Partial<DiffFileEntry> & { path: string }): DiffFileEntry {
  return {
    oldPath: null,
    status: "modified",
    additions: 5,
    deletions: 2,
    isBinary: false,
    isImage: false,
    isLarge: false,
    isMinified: false,
    beforeSizeBytes: 100,
    afterSizeBytes: 120,
    beforeLineCount: 10,
    afterLineCount: 13,
    contentHash: "abc",
    mechanical: null,
    autoAccepted: false,
    autoAcceptRuleName: null,
    reviewStatus: "unreviewed",
    changedDefinitions: [],
    ...overrides,
  };
}

describe("fileTree", () => {
  it("compresses single-child directories in Zed style", () => {
    const entries = [
      makeEntry({ path: "src/components/PostContent/Header.vue" }),
      makeEntry({ path: "src/components/PostContent/Footer.vue" }),
    ];

    const { mainTree } = buildCompressedFileTree(entries, {
      query: "",
      hideReviewed: false,
      hideAutoAccepted: false,
    });

    expect(mainTree).toHaveLength(1);
    expect(mainTree[0].kind).toBe("dir");
    expect(mainTree[0].name).toBe("src/components/PostContent");

    const rows = flattenVisibleTree(mainTree, new Set());
    expect(rows.map((r) => r.name)).toEqual([
      "src/components/PostContent",
      "Footer.vue",
      "Header.vue",
    ]);
  });

  it("keeps auto-accepted files in main tree and filters reviewed files", () => {
    const entries = [
      makeEntry({ path: "src/a.ts", reviewStatus: "reviewed" }),
      makeEntry({ path: "src/b.ts", reviewStatus: "unreviewed" }),
      makeEntry({
        path: "src/__snapshots__/a.snap",
        reviewStatus: "reviewed",
        autoAccepted: true,
        autoAcceptRuleName: "Snapshots",
      }),
    ];

    const shown = buildCompressedFileTree(entries, {
      query: "",
      hideReviewed: false,
      hideAutoAccepted: false,
    });
    expect(shown.visibleMainCount).toBe(3);
    expect(shown.mainTree).toHaveLength(1);
    expect(shown.mainTree[0].kind).toBe("dir");
    if (shown.mainTree[0].kind === "dir") {
      expect(shown.mainTree[0].reviewedCount).toBe(2);
      expect(shown.mainTree[0].fileCount).toBe(3);
    }

    const filtered = buildCompressedFileTree(entries, {
      query: "",
      hideReviewed: true,
      hideAutoAccepted: false,
    });
    expect(filtered.visibleMainCount).toBe(1);
  });

  it("hides only auto-accepted reviewed files when hideAutoAccepted is enabled", () => {
    const entries = [
      makeEntry({ path: "src/manual.ts", reviewStatus: "reviewed" }),
      makeEntry({ path: "src/unreviewed.ts", reviewStatus: "unreviewed" }),
      makeEntry({
        path: "src/updated.ts",
        reviewStatus: "updated",
        autoAccepted: true,
        autoAcceptRuleName: "Snapshots",
      }),
      makeEntry({
        path: "src/__snapshots__/a.snap",
        reviewStatus: "reviewed",
        autoAccepted: true,
        autoAcceptRuleName: "Snapshots",
      }),
    ];

    const withoutAuto = buildCompressedFileTree(entries, {
      query: "",
      hideReviewed: false,
      hideAutoAccepted: true,
    });
    expect(withoutAuto.visibleMainCount).toBe(3);
    expect(flattenTreeEntries(withoutAuto.mainTree).map((e) => e.path)).toEqual([
      "src/manual.ts",
      "src/unreviewed.ts",
      "src/updated.ts",
    ]);
    const rows = flattenVisibleTree(withoutAuto.mainTree, new Set());
    expect(rows.some((r) => r.fullPath === "src/__snapshots__")).toBe(false);

    const withoutReviewedAndAuto = buildCompressedFileTree(entries, {
      query: "",
      hideReviewed: true,
      hideAutoAccepted: true,
    });
    expect(withoutReviewedAndAuto.visibleMainCount).toBe(2);
    expect(
      flattenTreeEntries(withoutReviewedAndAuto.mainTree).map((e) => e.path),
    ).toEqual(["src/unreviewed.ts", "src/updated.ts"]);
  });

  it("flattens tree entries in top-to-bottom sidebar order", () => {
    const entries = [
      makeEntry({ path: "README.md" }),
      makeEntry({ path: "src/b.ts" }),
      makeEntry({ path: "src/api/tauri.ts" }),
      makeEntry({ path: "bin/diffreview" }),
    ];

    const { mainTree } = buildCompressedFileTree(entries, {
      query: "",
      hideReviewed: false,
      hideAutoAccepted: false,
    });

    expect(flattenTreeEntries(mainTree).map((e) => e.path)).toEqual([
      "bin/diffreview",
      "src/api/tauri.ts",
      "src/b.ts",
      "README.md",
    ]);

    const expandedRows = flattenVisibleTree(mainTree, new Set());
    const srcRow = expandedRows.find((r) => r.kind === "dir" && r.name === "src");
    expect(srcRow?.descendantPaths).toEqual(["src/api/tauri.ts", "src/b.ts"]);

    const collapsedRows = flattenVisibleTree(mainTree, new Set(["dir:src"]));
    const collapsedSrc = collapsedRows.find(
      (r) => r.kind === "dir" && r.name === "src",
    );
    expect(collapsedSrc?.isExpanded).toBe(false);
    expect(collapsedSrc?.descendantPaths).toEqual([
      "src/api/tauri.ts",
      "src/b.ts",
    ]);

    expect(findAncestorDirIds(mainTree, "src/api/tauri.ts")).toEqual([
      "dir:src",
      "dir:src/api",
    ]);
    expect(findAncestorDirIds(mainTree, "README.md")).toEqual([]);
    expect(findAncestorDirIds(mainTree, "missing.ts")).toBeNull();
  });

  it("collects only directories where every descendant file is reviewed", () => {
    const partial = buildCompressedFileTree(
      [
        makeEntry({ path: "src/api/tauri.ts", reviewStatus: "reviewed" }),
        makeEntry({ path: "src/b.ts", reviewStatus: "unreviewed" }),
      ],
      { query: "", hideReviewed: false, hideAutoAccepted: false },
    );
    expect(Array.from(collectFullyReviewedDirIds(partial.mainTree))).toEqual([
      "dir:src/api",
    ]);

    const complete = buildCompressedFileTree(
      [
        makeEntry({ path: "src/api/tauri.ts", reviewStatus: "reviewed" }),
        makeEntry({ path: "src/b.ts", reviewStatus: "reviewed" }),
      ],
      { query: "", hideReviewed: false, hideAutoAccepted: false },
    );
    expect(
      Array.from(collectFullyReviewedDirIds(complete.mainTree)).sort(),
    ).toEqual(["dir:src", "dir:src/api"]);
  });

  it("filters by onlyUpdated and onlyWithComments", () => {
    const entries = [
      makeEntry({ path: "src/a.ts", reviewStatus: "updated" }),
      makeEntry({ path: "src/b.ts", reviewStatus: "unreviewed" }),
      makeEntry({ path: "src/c.ts", reviewStatus: "reviewed" }),
    ];

    const updatedOnly = buildCompressedFileTree(entries, {
      query: "",
      hideReviewed: false,
      hideAutoAccepted: false,
      onlyUpdated: true,
    });
    expect(flattenTreeEntries(updatedOnly.mainTree).map((e) => e.path)).toEqual([
      "src/a.ts",
    ]);

    const commentedOnly = buildCompressedFileTree(entries, {
      query: "",
      hideReviewed: false,
      hideAutoAccepted: false,
      onlyWithComments: true,
      commentedPaths: new Set(["src/b.ts"]),
    });
    expect(
      flattenTreeEntries(commentedOnly.mainTree).map((e) => e.path),
    ).toEqual(["src/b.ts"]);
  });
});
