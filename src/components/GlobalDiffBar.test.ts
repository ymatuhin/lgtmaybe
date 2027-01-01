// @vitest-environment happy-dom
import { createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import GlobalDiffBar from "./GlobalDiffBar.vue";

function mountBar(options: {
  viewMode?: "unified" | "split";
  compactSplit?: boolean;
  onResetSession?: () => void;
  onToggleCompactSplit?: () => void;
} = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp({
    render() {
      return h(GlobalDiffBar, {
        viewMode: options.viewMode ?? "unified",
        ignoreWhitespace: false,
        collapseImports: false,
        wordWrap: true,
        compactSplit: options.compactSplit ?? false,
        allFilesCollapsed: false,
        onResetSession: options.onResetSession,
        onToggleCompactSplit: options.onToggleCompactSplit,
      });
    },
  });
  app.mount(container);

  return {
    container,
    unmount() {
      app.unmount();
      container.remove();
    },
  };
}

describe("GlobalDiffBar", () => {
  beforeEach(() => setLanguagePreference("ru"));
  afterEach(() => setLanguagePreference("system"));

  it("renders whitespace and imports filters without the Lock/Gen filter and keeps reset session in the more menu", () => {
    const onResetSession = vi.fn();
    const view = mountBar({ onResetSession });

    try {
      const labels = Array.from(
        view.container.querySelectorAll(".check-toggle"),
      ).map((el) => el.textContent?.trim());
      expect(labels).toEqual([
        "Без пробелов",
        "Свернуть импорты",
        "Перенос строк",
      ]);
      expect(view.container.textContent).not.toContain("Lock/Gen");
      const groupButtons = Array.from(
        view.container.querySelectorAll<HTMLButtonElement>(".btn-group button"),
      ).map((el) => el.getAttribute("aria-label"));
      expect(groupButtons).toEqual(["Одна колонка", "Две колонки"]);

      const toolbarButtons = Array.from(
        view.container.querySelectorAll<HTMLButtonElement>(".bar-right > button"),
      ).map((el) => el.getAttribute("aria-label"));
      expect(toolbarButtons).toEqual(["Поиск", "Свернуть все", "Другие действия"]);

      const menuItems = Array.from(
        view.container.querySelectorAll<HTMLButtonElement>(".more-menu button"),
      );
      expect(menuItems.map((el) => el.textContent?.trim())).toEqual([
        "Сбросить сессию…",
      ]);
      menuItems[0].click();
      expect(onResetSession).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it("renders help popovers for whitespace and imports filters only and tracks aria-expanded independently", async () => {
    const view = mountBar();

    try {
      expect(view.container.textContent).not.toContain("Фильтры просмотра");

      const items = Array.from(
        view.container.querySelectorAll<HTMLElement>(".filter-item"),
      );
      expect(items).toHaveLength(3);

      const [whitespaceItem, importsItem, wordWrapItem] = items;
      expect(wordWrapItem.querySelector(".filter-help-btn")).toBeNull();
      expect(wordWrapItem.querySelector("[popover]")).toBeNull();
      const whitespaceBtn =
        whitespaceItem.querySelector<HTMLButtonElement>(".filter-help-btn")!;
      const importsBtn =
        importsItem.querySelector<HTMLButtonElement>(".filter-help-btn")!;
      const whitespacePopoverId = whitespaceBtn.getAttribute("popovertarget")!;
      const importsPopoverId = importsBtn.getAttribute("popovertarget")!;

      expect(whitespacePopoverId).toBeTruthy();
      expect(importsPopoverId).toBeTruthy();
      expect(whitespacePopoverId).not.toBe(importsPopoverId);
      expect(whitespaceBtn.closest("label")).toBeNull();
      expect(importsBtn.closest("label")).toBeNull();

      const whitespacePopover = view.container.querySelector<HTMLElement>(
        `#${CSS.escape(whitespacePopoverId)}`,
      )!;
      const importsPopover = view.container.querySelector<HTMLElement>(
        `#${CSS.escape(importsPopoverId)}`,
      )!;

      expect(whitespacePopover.getAttribute("popover")).toBe("auto");
      expect(importsPopover.getAttribute("popover")).toBe("auto");

      expect(whitespacePopover.textContent).toContain("Без пробелов");
      expect(whitespacePopover.textContent).toContain("Структурном");
      expect(whitespacePopover.textContent).not.toContain("Свернуть импорты");

      expect(importsPopover.textContent).toContain("Свернуть импорты");
      expect(importsPopover.textContent).toContain("import");
      expect(importsPopover.textContent).not.toContain("Без пробелов");

      const dispatchToggle = (el: HTMLElement, newState: "open" | "closed") => {
        el.dispatchEvent(Object.assign(new Event("toggle"), { newState }));
      };

      dispatchToggle(whitespacePopover, "open");
      await nextTick();
      expect(whitespaceBtn.getAttribute("aria-expanded")).toBe("true");
      expect(importsBtn.getAttribute("aria-expanded")).toBe("false");

      // Opening second popover before first closes must keep second expanded
      dispatchToggle(importsPopover, "open");
      dispatchToggle(whitespacePopover, "closed");
      await nextTick();
      expect(whitespaceBtn.getAttribute("aria-expanded")).toBe("false");
      expect(importsBtn.getAttribute("aria-expanded")).toBe("true");
    } finally {
      view.unmount();
    }
  });

  it("shows the Hide empty rows checkbox only in split mode and emits toggleCompactSplit", () => {
    const onToggleCompactSplit = vi.fn();
    const view = mountBar({
      viewMode: "split",
      compactSplit: true,
      onToggleCompactSplit,
    });

    try {
      const toggles = Array.from(
        view.container.querySelectorAll<HTMLLabelElement>(".check-toggle"),
      );
      expect(toggles.map((el) => el.textContent?.trim())).toEqual([
        "Без пробелов",
        "Свернуть импорты",
        "Перенос строк",
        "Без пустых строк",
      ]);

      const compactInput = toggles[3].querySelector<HTMLInputElement>("input")!;
      expect(compactInput.checked).toBe(true);
      compactInput.click();
      expect(onToggleCompactSplit).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });
});
