// @vitest-environment happy-dom
import { createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createDefaultAutoAcceptRules,
  DEFAULT_SETTINGS,
} from "../composables/useReviewWorkspace";
import { setLanguagePreference } from "../i18n";
import type { AppSettings } from "../types/ipc";
import SettingsDialog from "./SettingsDialog.vue";

beforeEach(() => setLanguagePreference("ru"));
afterEach(() => setLanguagePreference("system"));

function cloneSettings(value: AppSettings): AppSettings {
  return JSON.parse(JSON.stringify(value)) as AppSettings;
}

async function mountSettingsDialog(options?: {
  settings?: AppSettings;
  onSave?: (settings: AppSettings) => void;
  onReset?: () => void;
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
        onReset: options?.onReset,
        onClose: options?.onClose,
      });
    },
  });
  app.mount(container);
  await nextTick();

  return {
    container,
    async openTab(labelSubstring: string) {
      const tabs = Array.from(
        container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      );
      tabs.find((t) => t.textContent?.includes(labelSubstring))?.click();
      await nextTick();
    },
    unmount() {
      app.unmount();
      container.remove();
    },
  };
}

async function mountAutoAcceptSettingsDialog(options?: {
  settings?: AppSettings;
  onSave?: (settings: AppSettings) => void;
  onClose?: () => void;
}) {
  const view = await mountSettingsDialog(options);
  await view.openTab("Автоприёмка");
  return view;
}

function getRuleDetails(container: HTMLElement): HTMLDetailsElement[] {
  return Array.from(
    container.querySelectorAll<HTMLDetailsElement>("details.rule-details"),
  );
}

it("keeps Codex options separate and clears unsupported effort on model change", async () => {
  const settings = cloneSettings(DEFAULT_SETTINGS);
  Object.assign(settings.aiCli, {
    preset: "antigravity",
    model: "gemini-4-carbon",
    effort: "low",
  });
  const onSave = vi.fn();
  const view = await mountSettingsDialog({ settings, onSave });
  try {
    await view.openTab("Этапы");
    const [preset, , model, effort] = view.container.querySelectorAll("select");
    async function select(field: HTMLSelectElement, value: string) {
      field.value = value;
      field.dispatchEvent(new Event("change"));
      await nextTick();
    }
    await select(preset, "codex");
    expect(view.container.textContent).toContain("codex exec -");
    await select(model, "gpt-6.3-astra");
    await select(effort, "persistent");
    expect(view.container.textContent).toContain(
      "codex exec --model gpt-6.3-astra --effort persistent -",
    );
    await select(model, "gpt-6-luna");
    expect(effort.value).toBe("");
    await select(effort, "xhigh");
    await select(preset, "antigravity");
    expect(model.value).toBe("gemini-4-carbon");
    expect(effort.value).toBe("low");
    await select(preset, "codex");
    view.container.querySelector<HTMLButtonElement>(".btn-primary")!.click();
    expect(onSave.mock.calls[0][0].aiCli).toMatchObject({
      ...settings.aiCli,
      preset: "codex",
      codexModel: "gpt-6-luna",
      codexEffort: "xhigh",
    });
  } finally {
    view.unmount();
  }
});

it("configures separate explain model and effort with inheritance and compatibility checks", async () => {
  const settings = cloneSettings(DEFAULT_SETTINGS);
  Object.assign(settings.aiCli, {
    preset: "antigravity",
    model: "gemini-4-neon",
    effort: "xhigh",
  });
  const onSave = vi.fn();
  const view = await mountSettingsDialog({ settings, onSave });
  try {
    await view.openTab("Этапы");
    const [preset, , , , explainModel, explainEffort] =
      view.container.querySelectorAll("select");
    async function select(field: HTMLSelectElement, value: string) {
      field.value = value;
      field.dispatchEvent(new Event("change"));
      await nextTick();
    }

    // Inherits main Antigravity model and effort by default
    expect(explainModel.value).toBe("");
    expect(explainEffort.value).toBe("");
    expect(view.container.textContent).toContain("gemini-4-neon-xhigh");

    // Overriding model to carbon clamps inherited xhigh in preview
    await select(explainModel, "gemini-4-carbon");
    expect(view.container.textContent).toContain("gemini-4-carbon-high");
    await select(explainEffort, "low");
    expect(view.container.textContent).toContain("gemini-4-carbon-low");

    // Codex stores explain overrides separately and drops incompatible efforts
    await select(preset, "codex");
    const [, , mainCodexModel, mainCodexEffort, codexExplainModel, codexExplainEffort] =
      view.container.querySelectorAll("select");
    await select(mainCodexModel, "gpt-6.3-astra");
    await select(mainCodexEffort, "persistent");
    await select(codexExplainModel, "gpt-6-luna");
    expect(view.container.textContent).toContain("codex exec --model gpt-6-luna -");
    await select(codexExplainEffort, "low");
    expect(view.container.textContent).toContain(
      "codex exec --model gpt-6-luna --effort low -",
    );

    view.container.querySelector<HTMLButtonElement>(".btn-primary")!.click();
    expect(onSave.mock.calls[0][0].aiCli).toMatchObject({
      preset: "codex",
      model: "gemini-4-neon",
      effort: "xhigh",
      explainModel: "gemini-4-carbon",
      explainEffort: "low",
      codexModel: "gpt-6.3-astra",
      codexEffort: "persistent",
      codexExplainModel: "gpt-6-luna",
      codexExplainEffort: "low",
    });
  } finally {
    view.unmount();
  }
});

it("configures AI response language separately from app language with app default", async () => {
  const settings = cloneSettings(DEFAULT_SETTINGS);
  settings.language = "ru";
  const onSave = vi.fn();
  const view = await mountSettingsDialog({ settings, onSave });
  try {
    await view.openTab("Этапы");
    const [, aiLanguage] = view.container.querySelectorAll("select");
    expect(aiLanguage.value).toBe("app");
    expect(Array.from(aiLanguage.options).map((o) => o.value)).toEqual([
      "app",
      "ru",
      "en",
    ]);

    aiLanguage.value = "en";
    aiLanguage.dispatchEvent(new Event("change"));
    await nextTick();

    view.container.querySelector<HTMLButtonElement>(".btn-primary")!.click();
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as AppSettings;
    expect(saved.language).toBe("ru");
    expect(saved.aiCli.language).toBe("en");
  } finally {
    view.unmount();
  }
});

describe("SettingsDialog auto-accept rules", () => {
  it("renders default rules collapsed initially and syncs individual toggle events", async () => {
    const view = await mountAutoAcceptSettingsDialog();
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
    const view = await mountAutoAcceptSettingsDialog();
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
    const view = await mountAutoAcceptSettingsDialog();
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
    const view = await mountAutoAcceptSettingsDialog({ onSave });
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

    const view = await mountAutoAcceptSettingsDialog({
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
    const view = await mountAutoAcceptSettingsDialog({ onSave });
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
    const view = await mountAutoAcceptSettingsDialog();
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

describe("SettingsDialog diff engine setting", () => {
  it.each([
    {
      initialEngine: "structural" as const,
      initialChecked: false,
      expectedEngine: "line" as const,
    },
    {
      initialEngine: "line" as const,
      initialChecked: true,
      expectedEngine: "structural" as const,
    },
  ])(
    "toggles diffEngine from $initialEngine to $expectedEngine and saves",
    async ({ initialEngine, initialChecked, expectedEngine }) => {
      const onSave = vi.fn();
      const settings = cloneSettings(DEFAULT_SETTINGS);
      settings.diffEngine = initialEngine;

      const view = await mountSettingsDialog({ settings, onSave });
      try {
        const label = Array.from(
          view.container.querySelectorAll<HTMLLabelElement>(
            "label.checkbox-field",
          ),
        ).find(
          (el) =>
            el.querySelector(".checkbox-field-title")?.textContent?.trim() ===
            "Использовать построчный режим",
        );
        expect(label).toBeDefined();
        expect(label?.querySelector(".field-hint")?.textContent).toContain(
          "OmniDiff",
        );

        const checkbox = label?.querySelector<HTMLInputElement>(
          'input[type="checkbox"]',
        );
        expect(checkbox?.checked).toBe(initialChecked);

        checkbox?.click();
        await nextTick();
        expect(checkbox?.checked).toBe(!initialChecked);

        view.container
          .querySelector<HTMLButtonElement>(".dialog-footer .btn-primary")
          ?.click();
        await nextTick();

        expect(onSave).toHaveBeenCalledTimes(1);
        const saved = onSave.mock.calls[0][0] as AppSettings;
        expect(saved.diffEngine).toBe(expectedEngine);
      } finally {
        view.unmount();
      }
    },
  );
});

describe("SettingsDialog reset all settings", () => {
  it("requires two clicks to emit reset and close", async () => {
    const onReset = vi.fn();
    const onSave = vi.fn();
    const onClose = vi.fn();
    const view = await mountSettingsDialog({ onReset, onSave, onClose });
    try {
      const resetButton = view.container.querySelector<HTMLButtonElement>(
        ".dialog-footer .reset-settings-btn",
      );
      expect(resetButton).not.toBeNull();
      expect(resetButton?.textContent?.trim()).toBe("Сбросить все настройки");

      // First click arms confirmation without resetting or closing
      resetButton?.click();
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Вы уверены? Сбросить");
      expect(onReset).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(onSave).not.toHaveBeenCalled();

      // Second click confirms reset and closes dialog
      resetButton?.click();
      await nextTick();
      expect(onReset).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onSave).not.toHaveBeenCalled();
      expect(resetButton?.textContent?.trim()).toBe("Сбросить все настройки");
    } finally {
      view.unmount();
    }
  });

  it("cancels pending reset confirmation on tab switch, outside click, focus shift, blur, or dialog close", async () => {
    const onReset = vi.fn();
    const onClose = vi.fn();
    const view = await mountSettingsDialog({ onReset, onClose });
    try {
      const resetButton = view.container.querySelector<HTMLButtonElement>(
        ".dialog-footer .reset-settings-btn",
      );
      expect(resetButton).not.toBeNull();

      // Clicking another tab cancels confirmation
      resetButton?.click();
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Вы уверены? Сбросить");

      await view.openTab("Этапы");
      expect(resetButton?.textContent?.trim()).toBe("Сбросить все настройки");

      // Clicking inside dialog body cancels confirmation (covers macOS WebKit where click doesn't focus buttons)
      resetButton?.click();
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Вы уверены? Сбросить");

      view.container.querySelector<HTMLElement>(".dialog-body")?.click();
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Сбросить все настройки");

      // Moving keyboard focus to another control inside dialog cancels confirmation even without button focus
      resetButton?.click();
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Вы уверены? Сбросить");

      const saveButton = view.container.querySelector<HTMLButtonElement>(
        ".dialog-footer .btn-primary",
      );
      saveButton?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Сбросить все настройки");

      // Blurring the button cancels confirmation
      resetButton?.click();
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Вы уверены? Сбросить");

      resetButton?.dispatchEvent(new FocusEvent("blur"));
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Сбросить все настройки");

      // Native dialog close resets confirmation state
      resetButton?.click();
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Вы уверены? Сбросить");

      view.container.querySelector("dialog")?.dispatchEvent(new Event("close"));
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Сбросить все настройки");
      expect(onClose).toHaveBeenCalledTimes(1);

      // Next single click arms again instead of immediately resetting
      resetButton?.click();
      await nextTick();
      expect(resetButton?.textContent?.trim()).toBe("Вы уверены? Сбросить");
      expect(onReset).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });
});
