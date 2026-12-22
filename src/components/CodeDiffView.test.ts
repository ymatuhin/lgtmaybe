// @vitest-environment happy-dom
import { createApp, h, nextTick } from "vue";
import { expect, it, vi } from "vitest";
import type { FileDiffDetail } from "../types/ipc";
import CodeDiffView from "./CodeDiffView.vue";

vi.mock("../api/tauri", () => ({
  expandContextLines: async () => ({
    lines: [{ kind: "context", oldLineNumber: 1, newLineNumber: 1, text: "type DisplayRow =", spans: [], moveArrow: null }],
  }),
}));

it("keeps the navigation target without repeating the header after expansion", async () => {
  const detail: FileDiffDetail = {
    path: "example.txt",
    oldPath: null,
    language: "text",
    engineUsed: "structural",
    isStructuralAvailable: true,
    isLarge: false,
    isMinified: false,
    isBinary: false,
    isImage: false,
    isForcedFullView: false,
    binaryInfo: null,
    trailingGap: null,
    beforeLineCount: 1,
    afterLineCount: 2,
    mechanical: null,
    canShowSinceLastReview: false,
    isShowingSinceLastReview: false,
    beforeHash: `before`,
    afterHash: `after`,
    hunks: [{
      id: "h",
      header: "@@ -2,0 +2,1 @@",
      oldStart: 2, oldCount: 0, newStart: 2, newCount: 1, isImportBlock: false,
      contextHeader: "type DisplayRow =",
      gapBefore: { id: "g", newStart: 1, oldStart: 1, newEnd: 1, oldEnd: 1, lineCount: 1 },
      lines: [{ kind: "added", newLineNumber: 2, oldLineNumber: null, text: "  string", spans: [], moveArrow: null }],
    }],
  };
  const container = document.createElement("div");
  const app = createApp(() => h(CodeDiffView, {
    detail, viewMode: "unified", wordWrap: true, collapseImports: false, comments: [], shikiTheme: "dark-plus",
  }));
  app.mount(container);
  try {
    expect(container.querySelector(".hunk-context")?.textContent).toBe("type DisplayRow =");
    container.querySelector<HTMLButtonElement>(".gap-controls button")!.click();
    await Promise.resolve();
    await nextTick();
    expect(container.querySelector(".diff-gap-row")).toBeNull();
    expect(container.querySelector(".diff-hunk-header")?.textContent).toBe("");
    expect(container.textContent?.match(/type DisplayRow =/g)).toHaveLength(1);
  } finally {
    app.unmount();
  }
});
