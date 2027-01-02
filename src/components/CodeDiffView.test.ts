// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { expect, it, vi } from "vitest";
import { setLanguagePreference } from "../i18n";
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
      actionButtons()[1].click();
      expect(onCopyLineReference).toHaveBeenCalledWith({
        startLine: 2,
        endLine: 2,
        side: "after",
      });
      expect(onCopyCodeSnippet).not.toHaveBeenCalled();
    } else {
      actionButtons()[0].click();
      expect(onCopyCodeSnippet).toHaveBeenCalledWith({
        startLine: 2,
        endLine: 2,
        side: "after",
        snippet: "str",
      });
      expect(onCopyLineReference).not.toHaveBeenCalled();
    }
    expect(menu.hidePopover).toHaveBeenCalledTimes(1);

    // Clicking the line number opens the line action menu with snippet, copy ref, and open in editor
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
    actionButtons()[1].click();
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
    const snippetBtn = () => menu.querySelectorAll<HTMLButtonElement>(".selection-btn")[0];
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

it("renders split connector column, merged empty spans, block outlines, and anchor hairlines only in split mode", async () => {
  const detail = exampleDetail();
  detail.hunks[0].gapBefore = null;
  detail.hunks[0].lines = [
    { kind: "context", oldLineNumber: 1, newLineNumber: 1, text: "same", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 2, text: "added 1", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 3, text: "added 2", spans: [], moveArrow: null },
    { kind: "context", oldLineNumber: 2, newLineNumber: 4, text: "mid", spans: [], moveArrow: null },
    { kind: "deleted", oldLineNumber: 3, newLineNumber: null, text: "deleted 1", spans: [], moveArrow: null },
  ];

  const viewMode = ref<"unified" | "split">("unified");
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: viewMode.value,
      wordWrap: true,
      collapseImports: false,
      shikiTheme: "dark-plus",
    }),
  );
  app.mount(container);
  try {
    expect(container.querySelector(".diff-split-connector")).toBeNull();

    viewMode.value = "split";
    await nextTick();

    expect(container.querySelector(".diff-split-connector")).not.toBeNull();
    const [beforeCol, afterCol] = container.querySelectorAll<HTMLElement>(".diff-split-column");

    // Two consecutive empty rows on the before side merge into one spanning grid item
    const beforeEmpty = beforeCol.querySelectorAll<HTMLElement>(".diff-split-empty");
    expect(beforeEmpty).toHaveLength(1);
    expect(beforeEmpty[0].style.gridRow).toBe("3 / span 2");
    expect(beforeEmpty[0].classList.contains("diff-split-anchor-top-add")).toBe(true);

    // Matching top & bottom outlines on the right added block
    const addedCells = afterCol.querySelectorAll<HTMLElement>(".diff-line-added");
    expect(addedCells).toHaveLength(2);
    expect(addedCells[0].classList.contains("diff-split-edge-top-add")).toBe(true);
    expect(addedCells[0].classList.contains("diff-split-edge-bottom-add")).toBe(false);
    expect(addedCells[1].classList.contains("diff-split-edge-bottom-add")).toBe(true);

    const afterEmpty = afterCol.querySelectorAll<HTMLElement>(".diff-split-empty");
    expect(afterEmpty).toHaveLength(1);
    expect(afterEmpty[0].classList.contains("diff-split-anchor-top-del")).toBe(true);

    const deletedCells = beforeCol.querySelectorAll<HTMLElement>(".diff-line-deleted");
    expect(deletedCells).toHaveLength(1);
    expect(deletedCells[0].classList.contains("diff-split-edge-top-del")).toBe(true);
    expect(deletedCells[0].classList.contains("diff-split-edge-bottom-del")).toBe(true);
  } finally {
    app.unmount();
  }
});

it("measures split cells to render SVG bezier connector bands, rail masks, and cross-tone gradients", async () => {
  const detail = exampleDetail();
  detail.hunks[0].gapBefore = null;
  detail.hunks[0].lines = [
    { kind: "deleted", oldLineNumber: 1, newLineNumber: null, text: "old 1", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 1, text: "new 1", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 2, text: "new 2", spans: [], moveArrow: null },
    { kind: "context", oldLineNumber: 2, newLineNumber: 3, text: "ctx", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 4, text: "pure add", spans: [], moveArrow: null },
  ];

  const wordWrap = ref(true);
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: "split",
      wordWrap: wordWrap.value,
      collapseImports: false,
      shikiTheme: "dark-plus",
    }),
  );
  app.mount(container);
  try {
    const connector = container.querySelector<HTMLElement>(".diff-split-connector")!;
    const beforeCells = container.querySelectorAll<HTMLElement>(
      '.diff-split-column[data-side="before"] .diff-split-cell',
    );
    const afterCells = container.querySelectorAll<HTMLElement>(
      '.diff-split-column[data-side="after"] .diff-split-cell',
    );
    expect(beforeCells).toHaveLength(4);
    expect(afterCells).toHaveLength(4);

    const makeRect = (top: number, height: number, width = 24): DOMRect =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: width,
        width,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    connector.getBoundingClientRect = () => makeRect(100, 80, 24);
    beforeCells.forEach((cell, idx) => {
      cell.getBoundingClientRect = () => makeRect(100 + idx * 20, 20, 300);
    });
    afterCells.forEach((cell, idx) => {
      cell.getBoundingClientRect = () => makeRect(100 + idx * 20, 20, 300);
    });

    // Trigger post-flush measurement via wordWrap toggle
    wordWrap.value = false;
    await nextTick();

    const svg = container.querySelector<SVGSVGElement>(".diff-connector-svg");
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute("viewBox")).toBe("0 0 24 80");

    const bands = svg!.querySelectorAll(".diff-connector-band");
    expect(bands).toHaveLength(2);
    expect(bands[0].getAttribute("data-left-tone")).toBe("del");
    expect(bands[0].getAttribute("data-right-tone")).toBe("add");
    expect(bands[0].querySelector(".diff-connector-mask")?.getAttribute("fill")).toBe("var(--bg-canvas)");
    expect(bands[0].querySelector(".diff-connector-fill")?.getAttribute("d")).toBe(
      "M 0 0 L 24 0 L 24 40 C 10.56 40 13.44 20 0 20 Z",
    );
    expect(bands[0].querySelector(".diff-connector-edges")?.getAttribute("opacity")).toBe("0.18");
    const [topEdge0, botEdge0] = bands[0].querySelectorAll(".diff-connector-edge");
    expect(topEdge0.getAttribute("fill")).toContain("stroke-del-add");
    expect(topEdge0.getAttribute("stroke")).toBe("none");
    expect(botEdge0.getAttribute("fill")).toBe("none");
    expect(botEdge0.getAttribute("stroke")).toContain("stroke-del-add");

    expect(bands[1].getAttribute("data-left-tone")).toBe("add");
    expect(bands[1].getAttribute("data-right-tone")).toBe("add");
    expect(bands[1].querySelector(".diff-connector-fill")?.getAttribute("d")).toBe(
      "M 0 60 L 24 60 L 24 80 C 10.56 80 13.44 62 0 62 Z",
    );

    const gradients = svg!.querySelectorAll("linearGradient");
    expect(gradients).toHaveLength(2);
    for (const grad of gradients) {
      expect(grad.getAttribute("gradientUnits")).toBe("userSpaceOnUse");
    }
  } finally {
    app.unmount();
  }
});

it("renders compact split mode without empty filler rows and connects shifted blocks with curved top/bottom ribbons", async () => {
  const detail = exampleDetail();
  detail.hunks[0].gapBefore = null;
  detail.hunks[0].lines = [
    { kind: "context", oldLineNumber: 1, newLineNumber: 1, text: "ctx 1", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 2, text: "added 1", spans: [], moveArrow: null },
    { kind: "context", oldLineNumber: 2, newLineNumber: 3, text: "ctx 2", spans: [], moveArrow: null },
    { kind: "deleted", oldLineNumber: 3, newLineNumber: null, text: "old 3", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 4, text: "new 4", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 5, text: "new 5", spans: [], moveArrow: null },
    { kind: "context", oldLineNumber: 4, newLineNumber: 6, text: "ctx 3", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 7, text: "tail add", spans: [], moveArrow: null },
  ];

  const wordWrap = ref(true);
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: "split",
      compactSplit: true,
      wordWrap: wordWrap.value,
      collapseImports: false,
      shikiTheme: "dark-plus",
    }),
  );
  app.mount(container);
  try {
    expect(container.querySelectorAll(".diff-split-empty")).toHaveLength(0);

    const beforeSegs = container.querySelectorAll<HTMLElement>(
      '.diff-split-column[data-side="before"] .diff-split-segment',
    );
    const afterSegs = container.querySelectorAll<HTMLElement>(
      '.diff-split-column[data-side="after"] .diff-split-segment',
    );
    expect(beforeSegs).toHaveLength(1);
    expect(afterSegs).toHaveLength(1);

    const beforeCells = beforeSegs[0].querySelectorAll<HTMLElement>(".diff-split-cell");
    const afterCells = afterSegs[0].querySelectorAll<HTMLElement>(".diff-split-cell");
    // Before: ctx1, ctx2, old3, ctx3 (4 cells). After: ctx1, added1, ctx2, new4, new5, ctx3, tail add (7 cells).
    expect(beforeCells).toHaveLength(4);
    expect(afterCells).toHaveLength(7);

    // Anchor before ctx2 (top of beforeCells[1]) and after ctx3 (bottom of beforeCells[3])
    expect(beforeCells[1].classList.contains("diff-split-anchor-top-add")).toBe(true);
    expect(beforeCells[3].classList.contains("diff-split-anchor-bottom-add")).toBe(true);

    const makeRect = (top: number, height: number, width = 24): DOMRect =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: width,
        width,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const connector = container.querySelector<HTMLElement>(".diff-split-connector")!;
    connector.getBoundingClientRect = () => makeRect(100, 140, 24);
    beforeCells.forEach((cell, idx) => {
      cell.getBoundingClientRect = () => makeRect(100 + idx * 20, 20, 300);
    });
    afterCells.forEach((cell, idx) => {
      cell.getBoundingClientRect = () => makeRect(100 + idx * 20, 20, 300);
    });

    wordWrap.value = false;
    await nextTick();

    const bands = container.querySelectorAll(".diff-connector-band");
    expect(bands).toHaveLength(3);

    // 1) Pure add at slot 1 (y=20..22 on left -> y=20..40 on right)
    expect(bands[0].querySelector(".diff-connector-fill")?.getAttribute("d")).toBe(
      "M 0 20 L 24 20 L 24 40 C 10.56 40 13.44 22 0 22 Z",
    );
    // 2) Shifted 1 -> 2 replacement (left y=40..60 -> right y=60..100)
    expect(bands[1].querySelector(".diff-connector-fill")?.getAttribute("d")).toBe(
      "M 0 40 C 13.44 40 10.56 60 24 60 L 24 100 C 10.56 100 13.44 60 0 60 Z",
    );
    // 3) Trailing pure add after last before cell (left y=78..80 -> right y=120..140; bottom absDy=60 uses tall elbow)
    expect(bands[2].querySelector(".diff-connector-fill")?.getAttribute("d")).toBe(
      "M 0 78 C 13.44 78 10.56 120 24 120 L 24 140 Q 18.4 140 13.92 119 L 10.08 101 Q 5.6 80 0 80 Z",
    );
  } finally {
    app.unmount();
  }
});

it("anchors pure-added compact segments when the opposite side has zero cells", async () => {
  const detail = exampleDetail();
  detail.hunks[0].gapBefore = null;
  detail.hunks[0].lines = [
    { kind: "added", oldLineNumber: null, newLineNumber: 1, text: "line 1", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 2, text: "line 2", spans: [], moveArrow: null },
  ];

  const wordWrap = ref(true);
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: "split",
      compactSplit: true,
      wordWrap: wordWrap.value,
      collapseImports: false,
      shikiTheme: "dark-plus",
    }),
  );
  app.mount(container);
  try {
    const beforeSeg = container.querySelector<HTMLElement>(
      '.diff-split-column[data-side="before"] .diff-split-segment',
    )!;
    const afterCells = container.querySelectorAll<HTMLElement>(
      '.diff-split-column[data-side="after"] .diff-split-cell',
    );
    expect(beforeSeg.children).toHaveLength(0);
    expect(beforeSeg.classList.contains("diff-split-anchor-top-add")).toBe(true);
    expect(afterCells).toHaveLength(2);

    const makeRect = (top: number, height: number, width = 24): DOMRect =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: width,
        width,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const connector = container.querySelector<HTMLElement>(".diff-split-connector")!;
    connector.getBoundingClientRect = () => makeRect(50, 40, 24);
    beforeSeg.getBoundingClientRect = () => makeRect(50, 40, 300);
    afterCells.forEach((cell, idx) => {
      cell.getBoundingClientRect = () => makeRect(50 + idx * 20, 20, 300);
    });

    wordWrap.value = false;
    await nextTick();

    const bands = container.querySelectorAll(".diff-connector-band");
    expect(bands).toHaveLength(1);
    expect(bands[0].querySelector(".diff-connector-fill")?.getAttribute("d")).toBe(
      "M 0 0 L 24 0 L 24 40 C 10.56 40 13.44 2 0 2 Z",
    );
  } finally {
    app.unmount();
  }
});

it("snaps split connector coordinates and renders filled flat edges at fractional devicePixelRatio", async () => {
  const detail = exampleDetail();
  detail.hunks[0].gapBefore = null;
  detail.hunks[0].lines = [
    { kind: "deleted", oldLineNumber: 1, newLineNumber: null, text: "old", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 1, text: "new", spans: [], moveArrow: null },
  ];

  const prevDpr = window.devicePixelRatio;
  Object.defineProperty(window, "devicePixelRatio", {
    configurable: true,
    value: 2.4,
  });

  const wordWrap = ref(true);
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: "split",
      wordWrap: wordWrap.value,
      collapseImports: false,
      shikiTheme: "dark-plus",
    }),
  );
  app.mount(container);
  try {
    const connector = container.querySelector<HTMLElement>(".diff-split-connector")!;
    const beforeCell = container.querySelector<HTMLElement>(
      '.diff-split-column[data-side="before"] .diff-split-cell',
    )!;
    const afterCell = container.querySelector<HTMLElement>(
      '.diff-split-column[data-side="after"] .diff-split-cell',
    )!;

    // dpr = 2.4 (120% zoom on 2x Retina) -> connectorRect.top=146.49996/2.4 snaps up to 147/2.4
    // (matching WebKit's half-pixel rounding despite float32 drift),
    // cell top=200.45/2.4 snaps to 200/2.4 (delta = 53/2.4 = 22.0833),
    // cell bottom=248.49996/2.4 snaps up to 249/2.4 (delta = 102/2.4 = 42.5).
    const makeRect = (top: number, bottom: number, width = 24): DOMRect =>
      ({
        top,
        bottom,
        left: 0,
        right: width,
        width,
        height: bottom - top,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    connector.getBoundingClientRect = () => makeRect(146.49996 / 2.4, 248.49996 / 2.4, 24);
    beforeCell.getBoundingClientRect = () => makeRect(200.45 / 2.4, 248.49996 / 2.4, 300);
    afterCell.getBoundingClientRect = () => makeRect(200.45 / 2.4, 248.49996 / 2.4, 300);

    wordWrap.value = false;
    await nextTick();

    const rowsFlow = container.querySelector<HTMLElement>(".diff-rows-flow")!;
    expect(rowsFlow.style.getPropertyValue("--diff-edge-width")).toBe(`${2 / 2.4}px`);
    expect(rowsFlow.style.getPropertyValue("--diff-anchor-width")).toBe(`${4 / 2.4}px`);

    const svg = container.querySelector<SVGSVGElement>(".diff-connector-svg")!;
    expect(svg.getAttribute("preserveAspectRatio")).toBeNull();
    expect(svg.getAttribute("height")).toBe("42.5");
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 42.5");

    expect(svg.querySelector(".diff-connector-fill")?.getAttribute("d")).toBe(
      "M 0 22.0833 L 24 22.0833 L 24 42.5 L 0 42.5 Z",
    );
    const [topEdge, bottomEdge] = svg.querySelectorAll(".diff-connector-edge");
    expect(topEdge.getAttribute("stroke")).toBe("none");
    expect(topEdge.getAttribute("fill")).toContain("stroke-del-add");
    expect(topEdge.getAttribute("d")).toBe(
      "M 0 22.0833 L 24 22.0833 L 24 22.9167 L 0 22.9167 Z",
    );
    expect(bottomEdge.getAttribute("stroke")).toBe("none");
    expect(bottomEdge.getAttribute("d")).toBe(
      "M 0 41.6667 L 24 41.6667 L 24 42.5 L 0 42.5 Z",
    );
  } finally {
    app.unmount();
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: prevDpr,
    });
  }
});

it("blends mixed-tone blocks smoothly and omits +/-/~ marker glyphs in split and unified views", async () => {
  const detail = exampleDetail();
  detail.hunks[0].gapBefore = null;
  detail.hunks[0].lines = [
    { kind: "modified", oldLineNumber: 1, newLineNumber: null, text: "old 1", spans: [], moveArrow: null },
    { kind: "modified", oldLineNumber: null, newLineNumber: 1, text: "new 1", spans: [], moveArrow: null },
    { kind: "added", oldLineNumber: null, newLineNumber: 2, text: "added 2", spans: [], moveArrow: null },
  ];

  const viewMode = ref<"unified" | "split">("unified");
  const wordWrap = ref(true);
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: viewMode.value,
      wordWrap: wordWrap.value,
      collapseImports: false,
      shikiTheme: "dark-plus",
    }),
  );
  app.mount(container);
  try {
    expect(container.querySelectorAll(".diff-marker")).toHaveLength(0);

    viewMode.value = "split";
    await nextTick();
    expect(container.querySelectorAll(".diff-marker")).toHaveLength(0);

    const afterCells = container.querySelectorAll<HTMLElement>(
      '.diff-split-column[data-side="after"] .diff-split-cell',
    );
    expect(afterCells).toHaveLength(2);
    expect(afterCells[0].classList.contains("diff-split-edge-top-upd")).toBe(true);
    expect(afterCells[1].classList.contains("diff-split-edge-bottom-add")).toBe(true);

    const makeRect = (top: number, height: number, width = 24): DOMRect =>
      ({
        top,
        bottom: top + height,
        left: 0,
        right: width,
        width,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    const connector = container.querySelector<HTMLElement>(".diff-split-connector")!;
    const beforeCell = container.querySelector<HTMLElement>(
      '.diff-split-column[data-side="before"] .diff-split-cell[data-row-id]',
    )!;
    connector.getBoundingClientRect = () => makeRect(0, 40, 24);
    beforeCell.getBoundingClientRect = () => makeRect(0, 20, 300);
    afterCells.forEach((cell, idx) => {
      cell.getBoundingClientRect = () => makeRect(idx * 20, 20, 300);
    });

    wordWrap.value = false;
    await nextTick();

    const band = container.querySelector(".diff-connector-band")!;
    expect(band.querySelector(".diff-connector-blend")).not.toBeNull();
    expect(container.querySelector("mask rect")).not.toBeNull();
    const [topEdge, bottomEdge] = band.querySelectorAll(".diff-connector-edge");
    expect(topEdge.getAttribute("fill")).toBe("var(--diff-upd-text)");
    expect(bottomEdge.getAttribute("stroke")).toContain("stroke-upd-add");
  } finally {
    app.unmount();
  }
});

it("uses delete/add line and span classes for modified lines in unified mode while keeping modified/update in split mode", async () => {
  const detail = exampleDetail();
  detail.hunks[0].lines = [
    {
      kind: "modified",
      oldLineNumber: 4,
      newLineNumber: null,
      text: '  "version": "0.0.13",',
      spans: [{ startCol: 16, endCol: 20, operation: "update" }],
      moveArrow: null,
    },
    {
      kind: "modified",
      oldLineNumber: null,
      newLineNumber: 4,
      text: '  "version": "0.1.0",',
      spans: [{ startCol: 16, endCol: 19, operation: "update" }],
      moveArrow: null,
    },
  ];

  const viewMode = ref<"unified" | "split">("unified");
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: viewMode.value,
      wordWrap: true,
      collapseImports: false,
      shikiTheme: "dark-plus",
    }),
  );
  app.mount(container);
  try {
    const unifiedRows = container.querySelectorAll<HTMLElement>(".diff-row-unified");
    expect(unifiedRows).toHaveLength(2);
    expect(unifiedRows[0].classList.contains("diff-line-deleted")).toBe(true);
    expect(unifiedRows[0].classList.contains("diff-line-modified")).toBe(false);
    expect(unifiedRows[0].querySelector(".diff-span-delete")?.textContent).toBe("0.13");
    expect(unifiedRows[0].querySelector(".diff-span-update")).toBeNull();

    expect(unifiedRows[1].classList.contains("diff-line-added")).toBe(true);
    expect(unifiedRows[1].classList.contains("diff-line-modified")).toBe(false);
    expect(unifiedRows[1].querySelector(".diff-span-insert")?.textContent).toBe("1.0");
    expect(unifiedRows[1].querySelector(".diff-span-update")).toBeNull();

    viewMode.value = "split";
    await nextTick();

    const beforeCell = container.querySelector<HTMLElement>(
      '.diff-split-column[data-side="before"] .diff-split-cell[data-row-id]',
    )!;
    const afterCell = container.querySelector<HTMLElement>(
      '.diff-split-column[data-side="after"] .diff-split-cell[data-row-id]',
    )!;
    expect(beforeCell.classList.contains("diff-line-modified")).toBe(true);
    expect(beforeCell.querySelector(".diff-span-update")?.textContent).toBe("0.13");
    expect(afterCell.classList.contains("diff-line-modified")).toBe(true);
    expect(afterCell.querySelector(".diff-span-update")?.textContent).toBe("1.0");
  } finally {
    app.unmount();
  }
});

it("keeps intra-file moveArrow scrolling internally without emitting jumpToMoveTarget", async () => {
  setLanguagePreference("en");
  const detail = exampleDetail();
  detail.path = "src/main.ts";
  detail.hunks[0].gapBefore = null;
  detail.hunks[0].lines = [
    {
      kind: "moved",
      oldLineNumber: 10,
      newLineNumber: null,
      text: "const moved = 1;",
      spans: [],
      moveArrow: { direction: "to", targetLine: 42, moveId: 1 },
    },
    {
      kind: "moved",
      oldLineNumber: null,
      newLineNumber: 42,
      text: "const moved = 1;",
      spans: [],
      moveArrow: { direction: "from", targetLine: 10, moveId: 1 },
    },
  ];

  const onJumpToMoveTarget = vi.fn();
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: "unified",
      wordWrap: true,
      collapseImports: false,
      shikiTheme: "dark-plus",
      onJumpToMoveTarget,
    }),
  );
  app.mount(container);
  try {
    const pills = container.querySelectorAll<HTMLButtonElement>(".move-arrow-pill");
    expect(pills).toHaveLength(2);
    expect(pills[0].textContent?.replace(/\s+/g, " ").trim()).toBe("→ 42");
    expect(pills[0].title).toBe("Jump to line 42");
    expect(pills[0].getAttribute("aria-label")).toBe("Jump to line 42");

    pills[0].click();
    await nextTick();

    expect(onJumpToMoveTarget).not.toHaveBeenCalled();
    const targetRow = container.querySelector<HTMLElement>('.diff-code[data-after="42"]')?.closest(".diff-row-unified");
    expect(targetRow?.classList.contains("diff-line-pulse")).toBe(true);
  } finally {
    app.unmount();
    setLanguagePreference("system");
  }
});

it("renders cross-file moveArrow labels, titles, and emits jumpToMoveTarget in unified and split modes", async () => {
  setLanguagePreference("en");
  const detail = exampleDetail();
  detail.path = "src/a/index.ts";
  detail.hunks[0].gapBefore = null;
  detail.hunks[0].lines = [
    {
      kind: "moved",
      oldLineNumber: 5,
      newLineNumber: null,
      text: "export function helper() {}",
      spans: [],
      moveArrow: {
        direction: "to",
        targetLine: 15,
        targetPath: "src/utils.ts",
        moveId: 1,
      },
    },
    {
      kind: "moved",
      oldLineNumber: null,
      newLineNumber: 8,
      text: "export function sibling() {}",
      spans: [],
      moveArrow: {
        direction: "from",
        targetLine: 15,
        targetPath: "src/b/index.ts",
        moveId: 2,
      },
    },
  ];

  const viewMode = ref<"unified" | "split">("unified");
  const compactSplit = ref(false);
  const onJumpToMoveTarget = vi.fn();
  const container = document.createElement("div");
  const app = createApp(() =>
    h(CodeDiffView, {
      detail,
      viewMode: viewMode.value,
      compactSplit: compactSplit.value,
      wordWrap: true,
      collapseImports: false,
      shikiTheme: "dark-plus",
      onJumpToMoveTarget,
    }),
  );
  app.mount(container);
  try {
    // Unified mode
    let pills = container.querySelectorAll<HTMLButtonElement>(".move-arrow-pill");
    expect(pills).toHaveLength(2);
    expect(pills[0].textContent?.replace(/\s+/g, " ").trim()).toBe("→ utils.ts:15");
    expect(pills[0].title).toBe("Moved to src/utils.ts:15");
    expect(pills[0].getAttribute("aria-label")).toBe("Moved to src/utils.ts:15");
    expect(pills[1].textContent?.replace(/\s+/g, " ").trim()).toBe("← b/index.ts:15");
    expect(pills[1].title).toBe("Moved from src/b/index.ts:15");
    expect(pills[1].getAttribute("aria-label")).toBe("Moved from src/b/index.ts:15");

    pills[0].click();
    pills[1].click();
    expect(onJumpToMoveTarget).toHaveBeenNthCalledWith(1, {
      path: "src/utils.ts",
      line: 15,
      side: "after",
    });
    expect(onJumpToMoveTarget).toHaveBeenNthCalledWith(2, {
      path: "src/b/index.ts",
      line: 15,
      side: "before",
    });

    // Aligned split mode
    onJumpToMoveTarget.mockClear();
    viewMode.value = "split";
    await nextTick();

    const beforePill = container.querySelector<HTMLButtonElement>(
      '.diff-split-column[data-side="before"] .move-arrow-pill',
    )!;
    const afterPill = container.querySelector<HTMLButtonElement>(
      '.diff-split-column[data-side="after"] .move-arrow-pill',
    )!;
    expect(beforePill.textContent?.replace(/\s+/g, " ").trim()).toBe("→ utils.ts:15");
    expect(beforePill.title).toBe("Moved to src/utils.ts:15");
    expect(beforePill.getAttribute("aria-label")).toBe("Moved to src/utils.ts:15");
    expect(afterPill.textContent?.replace(/\s+/g, " ").trim()).toBe("← b/index.ts:15");
    expect(afterPill.title).toBe("Moved from src/b/index.ts:15");
    expect(afterPill.getAttribute("aria-label")).toBe("Moved from src/b/index.ts:15");

    beforePill.click();
    afterPill.click();
    expect(onJumpToMoveTarget).toHaveBeenNthCalledWith(1, {
      path: "src/utils.ts",
      line: 15,
      side: "after",
    });
    expect(onJumpToMoveTarget).toHaveBeenNthCalledWith(2, {
      path: "src/b/index.ts",
      line: 15,
      side: "before",
    });

    // Compact split mode
    onJumpToMoveTarget.mockClear();
    compactSplit.value = true;
    await nextTick();

    pills = container.querySelectorAll<HTMLButtonElement>(".move-arrow-pill");
    expect(pills).toHaveLength(2);
    expect(pills[0].textContent?.replace(/\s+/g, " ").trim()).toBe("→ utils.ts:15");
    expect(pills[0].title).toBe("Moved to src/utils.ts:15");
    expect(pills[1].textContent?.replace(/\s+/g, " ").trim()).toBe("← b/index.ts:15");
    expect(pills[1].title).toBe("Moved from src/b/index.ts:15");

    pills[0].click();
    pills[1].click();
    expect(onJumpToMoveTarget).toHaveBeenNthCalledWith(1, {
      path: "src/utils.ts",
      line: 15,
      side: "after",
    });
    expect(onJumpToMoveTarget).toHaveBeenNthCalledWith(2, {
      path: "src/b/index.ts",
      line: 15,
      side: "before",
    });
  } finally {
    app.unmount();
    setLanguagePreference("system");
  }
});
