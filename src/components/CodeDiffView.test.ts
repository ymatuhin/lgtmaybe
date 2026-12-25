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
    detail, viewMode: "unified", wordWrap: true, collapseImports: false, shikiTheme: "dark-plus",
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
    detail, viewMode: "split", wordWrap: wordWrap.value, collapseImports: false, shikiTheme: "dark-plus",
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
    collapseImports: false, shikiTheme: "dark-plus",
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

const waitForSelectionMenu = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => nextTick());

it.each(["unified", "split"] as const)("copies line references, snippets, and opens in editor in %s", async viewMode => {
  const container = document.body.appendChild(document.createElement("div"));
  const onCopyLineReference = vi.fn();
  const onCopyCodeSnippet = vi.fn();
  const onOpenInEditor = vi.fn();
  const app = createApp(CodeDiffView, {
    detail: exampleDetail(), viewMode, wordWrap: true, collapseImports: false,
    shikiTheme: "dark-plus", onCopyLineReference, onCopyCodeSnippet, onOpenInEditor,
  });
  app.mount(container);
  try {
    const menu = container.querySelector<HTMLElement>("[popover]")!;
    menu.showPopover = vi.fn();
    menu.hidePopover = vi.fn();
    const actionButtons = () => menu.querySelectorAll<HTMLButtonElement>(".selection-btn");

    const code = container.querySelector(".diff-code")!;
    const text = code.querySelector("span")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 5);
    window.getSelection()!.addRange(range);
    code.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await waitForSelectionMenu();
    expect(menu.showPopover).toHaveBeenCalledTimes(1);
    expect(actionButtons()).toHaveLength(3);

    if (viewMode === "unified") {
      actionButtons()[0].click();
      expect(onCopyLineReference).toHaveBeenCalledWith({
        startLine: 2,
        endLine: 2,
        side: "after",
      });
      expect(onCopyCodeSnippet).not.toHaveBeenCalled();
    } else {
      actionButtons()[1].click();
      expect(onCopyCodeSnippet).toHaveBeenCalledWith({
        startLine: 2,
        endLine: 2,
        side: "after",
        snippet: "str",
      });
      expect(onCopyLineReference).not.toHaveBeenCalled();
    }
    expect(menu.hidePopover).toHaveBeenCalledTimes(1);

    // Clicking the line number opens the line action menu with copy ref, snippet, and open in editor
    container.querySelector<HTMLButtonElement>("button.diff-lineno")!.click();
    await nextTick();
    expect(menu.showPopover).toHaveBeenCalledTimes(2);
    actionButtons()[2].click();
    expect(onOpenInEditor).toHaveBeenCalledWith({
      line: 2,
      side: "after",
    });
    expect(menu.hidePopover).toHaveBeenCalledTimes(2);

    // Opening line menu and clicking copy ref copies the single-line reference
    container.querySelector<HTMLButtonElement>("button.diff-lineno")!.click();
    await nextTick();
    actionButtons()[0].click();
    expect(onCopyLineReference).toHaveBeenLastCalledWith({
      startLine: 2,
      endLine: 2,
      side: "after",
    });

    // Clicking the same line number again closes the menu
    container.querySelector<HTMLButtonElement>("button.diff-lineno")!.click();
    await nextTick();
    expect(menu.showPopover).toHaveBeenCalledTimes(4);
    container.querySelector<HTMLButtonElement>("button.diff-lineno")!.click();
    await nextTick();
    expect(menu.hidePopover).toHaveBeenCalledTimes(4);
  } finally {
    window.getSelection()!.removeAllRanges();
    app.unmount();
    container.remove();
  }
});

it("strips move arrows, handles triple-click boundaries, and skips collapsed selections", async () => {
  const detail = exampleDetail();
  detail.hunks[0].lines = [
    {
      kind: "moved",
      oldLineNumber: 1,
      newLineNumber: null,
      text: "moved line",
      spans: [],
      moveArrow: { moveId: 1, targetLine: 42, direction: "to" },
    },
    {
      kind: "added",
      oldLineNumber: null,
      newLineNumber: 2,
      text: "next line",
      spans: [],
      moveArrow: null,
    },
  ];
  const container = document.body.appendChild(document.createElement("div"));
  const onCopyCodeSnippet = vi.fn();
  const app = createApp(CodeDiffView, {
    detail, viewMode: "unified", wordWrap: true, collapseImports: false,
    shikiTheme: "dark-plus", onCopyCodeSnippet,
  });
  app.mount(container);
  try {
    const menu = container.querySelector<HTMLElement>("[popover]")!;
    menu.showPopover = vi.fn();
    menu.hidePopover = vi.fn();
    const snippetBtn = () => menu.querySelectorAll<HTMLButtonElement>(".selection-btn")[1];
    const rows = container.querySelectorAll(".diff-row-unified");
    const firstCode = rows[0].querySelector(".diff-code")!;
    const nextGutter = rows[1].querySelector(".diff-lineno")!;

    // Single-line selection spanning across the move-arrow button strips its text
    const singleRange = document.createRange();
    singleRange.selectNodeContents(firstCode);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(singleRange);
    firstCode.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await waitForSelectionMenu();
    expect(menu.showPopover).toHaveBeenCalledTimes(1);
    snippetBtn().click();
    expect(onCopyCodeSnippet).toHaveBeenLastCalledWith({
      startLine: 1,
      endLine: 1,
      side: "before",
      snippet: "moved line",
    });

    // Triple-click-style range ending at offset 0 of the next row's gutter
    const tripleRange = document.createRange();
    tripleRange.setStart(firstCode, 0);
    tripleRange.setEnd(nextGutter, 0);
    sel.removeAllRanges();
    sel.addRange(tripleRange);
    firstCode.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await waitForSelectionMenu();
    expect(menu.showPopover).toHaveBeenCalledTimes(2);
    snippetBtn().click();
    expect(onCopyCodeSnippet).toHaveBeenLastCalledWith({
      startLine: 1,
      endLine: 1,
      side: "before",
      snippet: "moved line",
    });

    // Clicking on selected text collapses the selection right after mouseup, so menu stays closed
    sel.removeAllRanges();
    sel.addRange(singleRange);
    firstCode.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    sel.removeAllRanges();
    await waitForSelectionMenu();
    expect(menu.showPopover).toHaveBeenCalledTimes(2);

    // Mouseup on line-number button while selection is still active does not reopen the popover
    sel.removeAllRanges();
    sel.addRange(singleRange);
    rows[1].querySelector("button.diff-lineno")!.dispatchEvent(
      new MouseEvent("mouseup", { bubbles: true }),
    );
    await waitForSelectionMenu();
    expect(menu.showPopover).toHaveBeenCalledTimes(2);
  } finally {
    window.getSelection()!.removeAllRanges();
    app.unmount();
    container.remove();
  }
});

it("locks split column selection, opens menu on window mouseup, positions by range, and dismisses action buttons on scroll", async () => {
  const detail = exampleDetail();
  detail.hunks[0].lines = [
    { kind: "deleted", oldLineNumber: 1, newLineNumber: null, text: "old code", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 2, text: "new code", spans: [], moveArrow: null },
  ];
  const feed = document.body.appendChild(document.createElement("div"));
  feed.className = "diff-feed-scroll";
  const app = createApp(CodeDiffView, {
    detail,
    viewMode: "split",
    wordWrap: true,
    collapseImports: false,
    shikiTheme: "dark-plus",
  });
  app.mount(feed);
  try {
    const flow = feed.querySelector<HTMLElement>(".diff-rows-flow")!;
    const [beforeCol, afterCol] = feed.querySelectorAll<HTMLElement>(".diff-split-column");
    const beforeCode = beforeCol.querySelector<HTMLElement>(".diff-code")!;
    const afterCode = afterCol.querySelector<HTMLElement>(".diff-code")!;
    const menu = feed.querySelector<HTMLElement>("[popover]")!;
    menu.showPopover = vi.fn();
    menu.hidePopover = vi.fn();

    // Selecting in before column locks selection to before side
    beforeCode.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(flow.dataset.selectingSide).toBe("before");
    expect("selectingCode" in flow.dataset).toBe(true);
    expect("draggingCode" in flow.dataset).toBe(true);

    // Window blur or native dragstart releases the drag lock so overlays stay clickable
    window.dispatchEvent(new Event("blur"));
    expect("draggingCode" in flow.dataset).toBe(false);

    beforeCode.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect("draggingCode" in flow.dataset).toBe(true);
    window.dispatchEvent(new Event("dragstart"));
    expect("draggingCode" in flow.dataset).toBe(false);

    // Dragging in after column and releasing mouse outside .diff-surface still opens the menu
    afterCode.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(flow.dataset.selectingSide).toBe("after");
    expect("selectingCode" in flow.dataset).toBe(true);
    expect("draggingCode" in flow.dataset).toBe(true);

    const text = afterCode.querySelector("span")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 3);
    range.getBoundingClientRect = () => ({
      top: 220, bottom: 240, left: 200, right: 260, width: 60, height: 20,
      x: 200, y: 220, toJSON: () => ({}),
    });
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0, clientX: 900, clientY: 500 }));
    expect("draggingCode" in flow.dataset).toBe(false);
    await waitForSelectionMenu();

    expect(menu.showPopover).toHaveBeenCalledTimes(1);
    expect(menu.dataset.placement).toBe("above");
    expect(menu.style.getPropertyValue("--x")).toBe("230px");
    expect(menu.style.getPropertyValue("--y")).toBe("220px");
    expect(afterCode.closest(".diff-split-cell")!.classList.contains("diff-line-selected")).toBe(true);
    expect(beforeCode.closest(".diff-split-cell")!.classList.contains("diff-line-selected")).toBe(false);

    // Scrolling the feed dismisses the selection popover
    feed.dispatchEvent(new Event("scroll"));
    expect(menu.hidePopover).toHaveBeenCalledTimes(1);

    // When near top of viewport, popover flips below
    range.getBoundingClientRect = () => ({
      top: 20, bottom: 40, left: 200, right: 260, width: 60, height: 20,
      x: 200, y: 20, toJSON: () => ({}),
    });
    afterCode.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    await waitForSelectionMenu();
    expect(menu.dataset.placement).toBe("below");
    expect(menu.style.getPropertyValue("--y")).toBe("40px");
    expect(menu.querySelector(".selection-loc")?.textContent).toBeTruthy();
  } finally {
    window.getSelection()!.removeAllRanges();
    app.unmount();
    feed.remove();
  }
});

it("merges adjacent gaps and collapsed imports into one row with a single expand button", async () => {
  const detail = exampleDetail();
  detail.hunks = [
    {
      id: "hunk-0",
      header: "@@ -3,4 +3,3 @@",
      oldStart: 3, oldCount: 4, newStart: 3, newCount: 3,
      isImportBlock: true,
      contextHeader: "<script setup lang=\"ts\">",
      gapBefore: { id: "gap-before-0", oldStart: 1, oldEnd: 2, newStart: 1, newEnd: 2, lineCount: 2 },
      lines: [
        { kind: "context", oldLineNumber: 3, newLineNumber: 3, text: "import {", spans: [], moveArrow: null },
        { kind: "deleted", oldLineNumber: 4, newLineNumber: null, text: "  onMounted,", spans: [], moveArrow: null },
        { kind: "context", oldLineNumber: 5, newLineNumber: 4, text: "} from 'vue';", spans: [], moveArrow: null },
      ],
    },
    {
      id: "hunk-1",
      header: "@@ -30,2 +29,3 @@",
      oldStart: 30, oldCount: 2, newStart: 29, newCount: 3,
      isImportBlock: true,
      contextHeader: "<script setup lang=\"ts\">",
      gapBefore: { id: "gap-before-1", oldStart: 7, oldEnd: 29, newStart: 6, newEnd: 28, lineCount: 23 },
      lines: [
        { kind: "context", oldLineNumber: 30, newLineNumber: 29, text: "} from '../types/ipc';", spans: [], moveArrow: null },
        { kind: "added", oldLineNumber: null, newLineNumber: 30, text: "import { x } from './x';", spans: [], moveArrow: null },
        { kind: "context", oldLineNumber: 31, newLineNumber: 31, text: "import { y } from './y';", spans: [], moveArrow: null },
      ],
    },
    {
      id: "hunk-2",
      header: "@@ -42,1 +42,1 @@",
      oldStart: 42, oldCount: 1, newStart: 42, newCount: 1,
      isImportBlock: false,
      contextHeader: "<script setup lang=\"ts\">",
      gapBefore: { id: "gap-before-2", oldStart: 32, oldEnd: 41, newStart: 32, newEnd: 41, lineCount: 10 },
      lines: [
        { kind: "added", oldLineNumber: null, newLineNumber: 42, text: "const emit = defineEmits();", spans: [], moveArrow: null },
      ],
    },
  ];

  const container = document.createElement("div");
  const app = createApp(() => h(CodeDiffView, {
    detail, viewMode: "unified", wordWrap: true, collapseImports: true, shikiTheme: "dark-plus",
  }));
  app.mount(container);
  try {
    const gapRows = container.querySelectorAll(".diff-gap-row");
    expect(gapRows).toHaveLength(1);
    expect(gapRows[0].classList.contains("diff-hunk-header")).toBe(true);
    expect(gapRows[0].querySelectorAll("button")).toHaveLength(1);
    expect(gapRows[0].querySelector(".stat-add")?.textContent).toBe("+1");
    expect(gapRows[0].querySelector(".stat-del")?.textContent).toBe("−1");
    expect(gapRows[0].querySelector(".gap-imports-lines")?.textContent).toContain("41");
    expect(gapRows[0].querySelector(".hunk-context")?.textContent?.trim()).toBe("<script setup lang=\"ts\">");

    // Clicking the single expand button expands both import hunks and restores all surrounding gaps
    gapRows[0].querySelector<HTMLButtonElement>(".gap-imports-btn")!.click();
    await nextTick();
    expect(container.querySelector(".gap-imports-btn")).toBeNull();
    expect(container.textContent).toContain("onMounted,");
    expect(container.textContent).toContain("import { x } from './x';");
    const restoredGapLabels = Array.from(
      container.querySelectorAll(".diff-gap-row .gap-controls button:first-child"),
      (btn) => btn.textContent?.trim(),
    );
    expect(restoredGapLabels).toEqual(["2", "23", "10"]);
  } finally {
    app.unmount();
  }
});

it("drops redundant whole-line insert/delete spans while keeping partial word-diff spans", () => {
  const detail = exampleDetail();
  detail.hunks[0].gapBefore = null;
  detail.hunks[0].lines = [
    {
      kind: "added",
      oldLineNumber: null,
      newLineNumber: 1,
      text: "  const wholeAdded = 1;",
      spans: [{ operation: "insert", startCol: 2, endCol: 23 }],
      moveArrow: null,
    },
    {
      kind: "deleted",
      oldLineNumber: 2,
      newLineNumber: null,
      text: "  const oldName = 2;",
      spans: [{ operation: "delete", startCol: 8, endCol: 15 }],
      moveArrow: null,
    },
  ];

  const container = document.createElement("div");
  const app = createApp(() => h(CodeDiffView, {
    detail, viewMode: "unified", wordWrap: true, collapseImports: false, shikiTheme: "dark-plus",
  }));
  app.mount(container);
  try {
    expect(container.querySelectorAll(".diff-span-insert")).toHaveLength(0);
    const delSpans = container.querySelectorAll(".diff-span-delete");
    expect(delSpans).toHaveLength(1);
    expect(delSpans[0].textContent).toBe("oldName");
  } finally {
    app.unmount();
  }
});

it("expands a collapsed gap in scrollToLine when the target line is hidden inside it", async () => {
  const detail = exampleDetail();
  const container = document.createElement("div");
  const diffRef = ref<InstanceType<typeof CodeDiffView> | null>(null);
  const app = createApp(() =>
    h(CodeDiffView, {
      ref: diffRef,
      detail,
      viewMode: "unified",
      wordWrap: true,
      collapseImports: false,
      shikiTheme: "dark-plus",
    }),
  );
  app.mount(container);
  try {
    expect(container.querySelector(".diff-gap-row")).not.toBeNull();
    const ok = await diffRef.value!.scrollToLine(1, "after");
    await nextTick();
    expect(ok).toBe(true);
    expect(container.querySelector(".diff-gap-row")).toBeNull();
    expect(container.textContent).toContain("type DisplayRow =");
  } finally {
    app.unmount();
  }
});

it.each(["unified", "split"] as const)("highlights search match substring inside the target line in %s", (viewMode) => {
  const detail = exampleDetail();
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode,
      wordWrap: true,
      collapseImports: false,
      shikiTheme: "dark-plus",
      searchHighlight: {
        side: "after",
        line: 2,
        startCol: 2,
        endCol: 8,
      },
    }),
  );
  app.mount(container);
  try {
    const matches = container.querySelectorAll(".diff-search-match");
    expect(matches).toHaveLength(1);
    expect(matches[0].textContent).toBe("string");
  } finally {
    app.unmount();
  }
});

it("closes line-actions popover on second click even after light-dismiss beforetoggle, and opens editor at newLineNumber on context left gutter", async () => {
  const detail = exampleDetail();
  detail.hunks[0].lines = [
    {
      kind: "context",
      oldLineNumber: 10,
      newLineNumber: 25,
      text: "const same = true;",
      spans: [],
      moveArrow: null,
    },
  ];
  const onOpenInEditor = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: "unified",
      wordWrap: true,
      collapseImports: false,
      shikiTheme: "dark-plus",
      onOpenInEditor,
    }),
  );
  app.mount(container);
  try {
    const menu = container.querySelector<HTMLElement>("[popover]")!;
    menu.showPopover = vi.fn();
    menu.hidePopover = vi.fn();
    const leftGutter = container.querySelectorAll<HTMLButtonElement>("button.diff-lineno")[0];

    // First click opens popover
    leftGutter.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    leftGutter.click();
    await nextTick();
    expect(menu.showPopover).toHaveBeenCalledTimes(1);

    // Editor button opens at newLineNumber (25), not oldLineNumber (10)
    const buttons = menu.querySelectorAll<HTMLButtonElement>(".selection-btn");
    buttons[2].click();
    await nextTick();
    expect(onOpenInEditor).toHaveBeenCalledWith({ line: 25, side: "before" });

    // Re-open, simulate light-dismiss beforetoggle("closed") before second click
    leftGutter.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    leftGutter.click();
    await nextTick();
    expect(menu.showPopover).toHaveBeenCalledTimes(2);

    leftGutter.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const closeEvt = new Event("beforetoggle");
    Object.defineProperty(closeEvt, "newState", { value: "closed" });
    menu.dispatchEvent(closeEvt);
    leftGutter.click();
    await nextTick();
    expect(menu.showPopover).toHaveBeenCalledTimes(2);
  } finally {
    app.unmount();
    container.remove();
  }
});
