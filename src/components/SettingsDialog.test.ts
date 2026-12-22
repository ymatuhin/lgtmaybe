// @vitest-environment happy-dom
import { createApp, h, nextTick } from "vue";
import { describe, expect, it, vi } from "vitest";

import {
  createDefaultAutoAcceptRules,
  DEFAULT_SETTINGS,
} from "../composables/useReviewWorkspace";
import type { AppSettings } from "../types/ipc";
import SettingsDialog from "./SettingsDialog.vue";

function cloneSettings(value: AppSettings): AppSettings {
  return JSON.parse(JSON.stringify(value)) as AppSettings;
}

async function mountSettingsDialog(options?: {
  settings?: AppSettings;
  onSave?: (settings: AppSettings) => void;
  onClose?: () => void;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const initialSettings = cloneSettings(options?.settings ?? DEFAULT_SETTINGS);

  const app = createApp({
    render() {
      return h(SettingsDialog, {
        open: true,
        settings: initialSettings,
        onSave: options?.onSave,
        onClose: options?.onClose,
      });
    },
  });
  app.mount(container);
  await nextTick();

  const tabs = Array.from(
    container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  );
  const autoAcceptTab = tabs.find((t) => t.textContent?.includes("Автоприёмка"));
  autoAcceptTab?.click();
  await nextTick();

  return {
    container,
    unmount() {
      app.unmount();
      container.remove();
    },
  };
}

function getRuleDetails(container: HTMLElement): HTMLDetailsElement[] {
  return Array.from(
    container.querySelectorAll<HTMLDetailsElement>("details.rule-details"),
  );
}

describe("SettingsDialog auto-accept rules", () => {
  it("renders default rules collapsed initially and syncs individual toggle events", async () => {
    const view = await mountSettingsDialog();
    try {
      const details = getRuleDetails(view.container);
      const toggleAll = view.container.querySelector<HTMLButtonElement>(
        ".rules-toggle-all",
      );
      expect(details.length).toBe(createDefaultAutoAcceptRules().length);
      expect(details.every((el) => !el.open)).toBe(true);
      expect(toggleAll?.getAttribute("aria-expanded")).toBe("false");

      for (const el of details) {
        el.open = true;
        el.dispatchEvent(new Event("toggle"));
      }
      await nextTick();
      expect(toggleAll?.getAttribute("aria-expanded")).toBe("true");
      expect(toggleAll?.textContent?.trim()).toBe("Свернуть все");

      details[0].open = false;
      details[0].dispatchEvent(new Event("toggle"));
      await nextTick();
      expect(toggleAll?.getAttribute("aria-expanded")).toBe("false");
      expect(toggleAll?.textContent?.trim()).toBe("Развернуть все");
    } finally {
      view.unmount();
    }
  });

  it("opens newly added rules expanded immediately", async () => {
    const view = await mountSettingsDialog();
    try {
      const initialCount = getRuleDetails(view.container).length;
      const addButton = Array.from(
        view.container.querySelectorAll<HTMLButtonElement>("button"),
      ).find((b) => b.textContent?.includes("+ Новое правило"));
      expect(addButton).toBeDefined();

      addButton?.click();
      await nextTick();

      const details = getRuleDetails(view.container);
      expect(details.length).toBe(initialCount + 1);
      expect(details[details.length - 1].open).toBe(true);
      expect(details.slice(0, -1).every((el) => !el.open)).toBe(true);
    } finally {
      view.unmount();
    }
  });

  it("expands and collapses all rules via the toggle-all button", async () => {
    const view = await mountSettingsDialog();
    try {
      const toggleAll = view.container.querySelector<HTMLButtonElement>(
        ".rules-toggle-all",
      );
      expect(toggleAll).not.toBeNull();
      expect(toggleAll?.getAttribute("aria-expanded")).toBe("false");
      expect(toggleAll?.textContent?.trim()).toBe("Развернуть все");

      toggleAll?.click();
      await nextTick();

      expect(getRuleDetails(view.container).every((el) => el.open)).toBe(true);
      expect(toggleAll?.getAttribute("aria-expanded")).toBe("true");
      expect(toggleAll?.textContent?.trim()).toBe("Свернуть все");

      toggleAll?.click();
      await nextTick();

      expect(getRuleDetails(view.container).every((el) => !el.open)).toBe(true);
      expect(toggleAll?.getAttribute("aria-expanded")).toBe("false");
      expect(toggleAll?.textContent?.trim()).toBe("Развернуть все");
    } finally {
      view.unmount();
    }
  });

  it("toggles rule enabled checkbox without expanding collapsed details", async () => {
    const onSave = vi.fn();
    const view = await mountSettingsDialog({ onSave });
    try {
      const firstCard = view.container.querySelector(".rule-card");
      const checkbox = firstCard?.querySelector<HTMLInputElement>(
        '.rule-enable-cell input[type="checkbox"]',
      );
      const details = firstCard?.querySelector<HTMLDetailsElement>(
        "details.rule-details",
      );
      expect(checkbox?.checked).toBe(true);
      expect(details?.open).toBe(false);

      checkbox?.click();
      await nextTick();

      expect(checkbox?.checked).toBe(false);
      expect(details?.open).toBe(false);
      expect(firstCard?.classList.contains("is-disabled")).toBe(true);

      const saveButton = view.container.querySelector<HTMLButtonElement>(
        ".dialog-footer .btn-primary",
      );
      saveButton?.click();
      await nextTick();

      expect(onSave).toHaveBeenCalledTimes(1);
      const saved = onSave.mock.calls[0][0] as AppSettings;
      expect(saved.autoAcceptRules[0].enabled).toBe(false);
    } finally {
      view.unmount();
    }
  });

  it("restores default rules collapsed when clicking reset to defaults", async () => {
    const onSave = vi.fn();
    const emptySettings = cloneSettings(DEFAULT_SETTINGS);
    emptySettings.autoAcceptRules = [];

    const view = await mountSettingsDialog({
      settings: emptySettings,
      onSave,
    });
    try {
      expect(getRuleDetails(view.container).length).toBe(0);

      const resetButton = Array.from(
        view.container.querySelectorAll<HTMLButtonElement>("button"),
      ).find((b) => b.textContent?.trim() === "По умолчанию");
      expect(resetButton).toBeDefined();

      resetButton?.click();
      await nextTick();

      const details = getRuleDetails(view.container);
      expect(details.length).toBe(createDefaultAutoAcceptRules().length);
      expect(details.every((el) => !el.open)).toBe(true);

      const saveButton = view.container.querySelector<HTMLButtonElement>(
        ".dialog-footer .btn-primary",
      );
      saveButton?.click();
      await nextTick();

      expect(onSave).toHaveBeenCalledTimes(1);
      const saved = onSave.mock.calls[0][0] as AppSettings;
      expect(saved.autoAcceptRules.map((r) => r.id)).toEqual(
        createDefaultAutoAcceptRules().map((r) => r.id),
      );
    } finally {
      view.unmount();
    }
  });

  it("allows toggling the commentsOnly AST category on a rule and saves it", async () => {
    const onSave = vi.fn();
    const view = await mountSettingsDialog({ onSave });
    try {
      const addButton = Array.from(
        view.container.querySelectorAll<HTMLButtonElement>("button"),
      ).find((b) => b.textContent?.includes("+ Новое правило"));
      addButton?.click();
      await nextTick();

      const cards = view.container.querySelectorAll(".rule-card");
      const newCard = cards[cards.length - 1];
      const commentsLabel = Array.from(
        newCard.querySelectorAll<HTMLLabelElement>(
          ".rule-cats-list label.checkbox-field",
        ),
      ).find(
        (el) =>
          el.querySelector(".checkbox-field-title")?.textContent?.trim() ===
          "Только комментарии",
      );
      expect(commentsLabel).toBeDefined();

      const checkbox = commentsLabel?.querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      );
      expect(checkbox?.checked).toBe(false);

      checkbox?.click();
      await nextTick();
      expect(checkbox?.checked).toBe(true);

      const saveButton = view.container.querySelector<HTMLButtonElement>(
        ".dialog-footer .btn-primary",
      );
      saveButton?.click();
      await nextTick();

      expect(onSave).toHaveBeenCalledTimes(1);
      const saved = onSave.mock.calls[0][0] as AppSettings;
      expect(
        saved.autoAcceptRules[saved.autoAcceptRules.length - 1]
          .mechanicalCategories,
      ).toEqual(["commentsOnly"]);
    } finally {
      view.unmount();
    }
  });

  it("shows mechanical category hints under checkboxes inside rules without top help disclosure", async () => {
    const view = await mountSettingsDialog();
    try {
      expect(view.container.querySelector(".rules-help")).toBeNull();
      expect(view.container.textContent).not.toContain(
        "Как работают условия, галочки и шаблоны пути",
      );

      const firstCard = view.container.querySelector(".rule-card");
      const categoryLabels = Array.from(
        firstCard?.querySelectorAll<HTMLLabelElement>(
          ".rule-cats-list label.checkbox-field",
        ) ?? [],
      );
      expect(categoryLabels).toHaveLength(7);

      const rendered = categoryLabels.map((label) => ({
        title: label
          .querySelector(".checkbox-field-title")
          ?.textContent?.trim(),
        hint: label.querySelector(".field-hint")?.textContent?.trim(),
      }));
      expect(rendered).toEqual([
        {
          title: "Чистый перенос файла",
          hint: "Файл переименован или перемещён без изменения содержимого",
        },
        {
          title: "Только форматирование",
          hint: "Изменились только пробелы, отступы, переносы строк, запятые или точки с запятой без изменения AST-логики",
        },
        {
          title: "Только импорты",
          hint: "Добавлены, удалены или переупорядочены только инструкции импорта (import / use / include)",
        },
        {
          title: "Только комментарии",
          hint: "Добавлены, удалены или отредактированы только комментарии без изменения кода",
        },
        {
          title: "Только типы",
          hint: "Изменились только объявления интерфейсов/типов или аннотации типов без изменения исполняемого кода",
        },
        {
          title: "Переименование символа",
          hint: "Переименована функция, класс, переменная или тип вместе с определением и обращениями в файле без изменения логики",
        },
        {
          title: "Замена идентификатора",
          hint: "В файле обновлены только обращения к переименованному идентификатору без его определения",
        },
      ]);
    } finally {
      view.unmount();
    }
  });
});
