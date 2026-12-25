// @vitest-environment happy-dom
import { createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import QuickSearchDialog from "./QuickSearchDialog.vue";
import type { DiffFileEntry } from "../types/ipc";

function makeEntry(
  path: string,
  defs: DiffFileEntry["changedDefinitions"] = [],
): DiffFileEntry {
  return {
    path,
    oldPath: null,
    status: "modified",
    additions: 5,
    deletions: 1,
    isBinary: false,
    isImage: false,
    isLarge: false,
    isMinified: false,
    beforeSizeBytes: 100,
    afterSizeBytes: 120,
    beforeLineCount: 10,
    afterLineCount: 15,
    contentHash: `hash-${path}`,
    mechanical: null,
    autoAccepted: false,
    autoAcceptRuleName: null,
    reviewStatus: "unreviewed",
    changedDefinitions: defs,
  };
}

describe("QuickSearchDialog", () => {
  beforeEach(() => setLanguagePreference("en"));
  afterEach(() => setLanguagePreference("system"));

  it("matches files and symbols via multi-token and subsequence fuzzy search and selects on Enter", async () => {
    const entries: DiffFileEntry[] = [
      makeEntry("src/components/AppHeader.vue"),
      makeEntry("src/components/CodeDiffView.vue", [
        {
          kind: "function",
          changeKind: "modified",
          name: "scrollToLine",
          qualifiedName: "scrollToLine",
          beforeName: null,
          line: 42,
          side: "after",
        },
      ]),
      makeEntry("src/utils/format.ts"),
    ];
    const onSelectFile = vi.fn();
    const onSelectSymbol = vi.fn();
    const onClose = vi.fn();

    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(QuickSearchDialog, {
          open: true,
          mode: "search",
          entries,
          onSelectFile,
          onSelectSymbol,
          onClose,
        });
      },
    });
    app.mount(container);

    try {
      const input = container.querySelector<HTMLInputElement>(".quick-input")!;

      // Subsequence match: "cdv" -> CodeDiffView.vue without pulling unrelated symbols
      input.value = "cdv";
      input.dispatchEvent(new Event("input"));
      await nextTick();
      const items1 = Array.from(container.querySelectorAll(".quick-item")).map(
        (el) => el.textContent,
      );
      expect(items1[0]).toContain("src/components/CodeDiffView.vue");
      expect(items1.some((text) => text?.includes("scrollToLine"))).toBe(false);

      // Multi-token symbol + path match still finds scrollToLine
      input.value = "scroll CodeDiff";
      input.dispatchEvent(new Event("input"));
      await nextTick();
      const itemsCombined = Array.from(container.querySelectorAll(".quick-item")).map(
        (el) => el.textContent,
      );
      expect(itemsCombined.some((text) => text?.includes("scrollToLine"))).toBe(true);

      // Multi-token match: "comp head" -> AppHeader.vue
      input.value = "comp head";
      input.dispatchEvent(new Event("input"));
      await nextTick();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      expect(onSelectFile).toHaveBeenCalledWith("src/components/AppHeader.vue");

      // Symbol match ranked first: "scrollLine" -> scrollToLine
      input.value = "scrollLine";
      input.dispatchEvent(new Event("input"));
      await nextTick();
      const items3 = container.querySelectorAll<HTMLButtonElement>(".quick-item");
      expect(items3[0].textContent).toContain("scrollToLine");
      items3[0].click();
      expect(onSelectSymbol).toHaveBeenCalledWith(
        "src/components/CodeDiffView.vue",
        42,
        "after",
      );
    } finally {
      app.unmount();
      container.remove();
    }
  });
});
