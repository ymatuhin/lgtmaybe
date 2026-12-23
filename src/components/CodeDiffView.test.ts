// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { expect, it, vi } from "vitest";
import type { FileDiffDetail } from "../types/ipc";
import CodeDiffView from "./CodeDiffView.vue";

vi.mock("../api/tauri", () => ({
  expandContextLines: async () => ({
    lines: [{ kind: "context", oldLineNumber: 1, newLineNumber: 1, text: "type DisplayRow =", spans: [], moveArrow: null }],
  }),
}));

function exampleDetail(): FileDiffDetail {
  return {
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
}

it("keeps the navigation target without repeating the header after expansion", async () => {
  const detail = exampleDetail();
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

it("keeps split lines aligned across a gap when toggling word wrap", async () => {
  const detail = exampleDetail();
  const wordWrap = ref(true);
  const container = document.createElement("div");
  const app = createApp(() => h(CodeDiffView, {
    detail, viewMode: "split", wordWrap: wordWrap.value, collapseImports: false, comments: [], shikiTheme: "dark-plus",
  }));
  app.mount(container);
  try {
    wordWrap.value = false;
    await nextTick();
    const columns = container.querySelectorAll(".diff-split-column");
    expect(columns).toHaveLength(2);
    expect(columns[0].querySelector(".diff-split-empty")).toBeTruthy();
    expect(columns[1].querySelector(".diff-code")?.textContent).toBe("  string");
    container.querySelector<HTMLButtonElement>(".gap-controls button")!.click();
    await Promise.resolve();
    await nextTick();
    wordWrap.value = true;
    await nextTick();
    for (const column of columns) {
      const cells = column.querySelectorAll<HTMLElement>(".diff-split-cell");
      expect(cells).toHaveLength(2);
      expect(cells[0].querySelector(".diff-code")?.textContent).toBe("type DisplayRow =");
      expect(cells[1].style.gridRow).toBe("3");
    }
  } finally {
    app.unmount();
  }
});

it("scrolls the feed when a vertical trackpad gesture drifts sideways", () => {
  const feed = document.createElement("div");
  feed.className = "diff-feed-scroll";
  const app = createApp(CodeDiffView, {
    detail: exampleDetail(), viewMode: "split", wordWrap: false,
    collapseImports: false, comments: [], shikiTheme: "dark-plus",
  });
  app.mount(feed);
  try {
    const surface = feed.querySelector<HTMLElement>(".diff-surface")!;
    Object.defineProperty(surface, "scrollWidth", { value: 1200 });
    Object.defineProperty(surface, "clientWidth", { value: 800 });
    surface.scrollLeft = 140;
    surface.dispatchEvent(new Event("scroll"));
    const contents = feed.querySelectorAll<HTMLElement>(".diff-split-content");
    expect(Array.from(contents, el => el.style.translate)).toEqual(["-140px", "-140px"]);
    const code = surface.querySelector(".diff-code")!;
    function wheel(deltaX: number, deltaY: number) {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX, deltaY });
      code.dispatchEvent(event);
      return event.defaultPrevented;
    }

    expect(wheel(1, 100)).toBe(true);
    expect(feed.scrollTop).toBe(100);
    expect(wheel(100, 1)).toBe(false);
    expect(wheel(0, 100)).toBe(false);
    expect(feed.scrollTop).toBe(100);
  } finally {
    app.unmount();
  }
});
