<script setup lang="ts">
import { computed, ref } from "vue";

import { formatError, installCliCommand } from "../api/tauri";
import { useModalDialog } from "../composables/useModalDialog";
import {
  createDefaultAutoAcceptRules,
  UI_ZOOM_STEPS,
} from "../composables/useReviewWorkspace";
import { COLOR_SCHEMES } from "../themes/schemes";
import type {
  AiReasoningEffort,
  AppSettings,
  AutoAcceptRule,
  MechanicalCategory,
} from "../types/ipc";

const props = defineProps<{
  open: boolean;
  settings: AppSettings;
}>();

const emit = defineEmits<{
  close: [];
  save: [settings: AppSettings];
}>();

function cloneSettings(value: AppSettings): AppSettings {
  return JSON.parse(JSON.stringify(value)) as AppSettings;
}

const dialogRef = ref<HTMLDialogElement | null>(null);
const activeTab = ref<"appearance" | "autoAccept" | "ai" | "cli">("appearance");
const draft = ref<AppSettings>(cloneSettings(props.settings));
const expandedRuleIds = ref<Set<string>>(new Set());
const cliStatus = ref<string | null>(null);
const isInstallingCli = ref(false);

const darkSchemes = computed(() =>
  COLOR_SCHEMES.filter((s) => s.mode === "dark"),
);
const lightSchemes = computed(() =>
  COLOR_SCHEMES.filter((s) => s.mode === "light"),
);
const zoomOptions = computed(() => {
  const values = new Set<number>(UI_ZOOM_STEPS);
  if (Number.isFinite(draft.value.uiZoomPercent)) {
    values.add(draft.value.uiZoomPercent);
  }
  return Array.from(values).sort((a, b) => a - b);
});

const MECHANICAL_OPTIONS: Array<{
  value: MechanicalCategory;
  label: string;
  description: string;
}> = [
  {
    value: "pureFileRename",
    label: "Чистый перенос файла",
    description: "Файл переименован или перемещён без изменения содержимого",
  },
  {
    value: "formattingOnly",
    label: "Только форматирование",
    description:
      "Изменились только пробелы, отступы, переносы строк, запятые или точки с запятой без изменения AST-логики",
  },
  {
    value: "importsOnly",
    label: "Только импорты",
    description:
      "Добавлены, удалены или переупорядочены только инструкции импорта (import / use / include)",
  },
  {
    value: "commentsOnly",
    label: "Только комментарии",
    description:
      "Добавлены, удалены или отредактированы только комментарии без изменения кода",
  },
  {
    value: "typesOnly",
    label: "Только типы",
    description:
      "Изменились только объявления интерфейсов/типов или аннотации типов без изменения исполняемого кода",
  },
  {
    value: "symbolRename",
    label: "Переименование символа",
    description:
      "Переименована функция, класс, переменная или тип вместе с определением и обращениями в файле без изменения логики",
  },
  {
    value: "identifierReplace",
    label: "Замена идентификатора",
    description:
      "В файле обновлены только обращения к переименованному идентификатору без его определения",
  },
];

function describeRule(rule: AutoAcceptRule): {
  text: string;
  compact: string;
  tone: "ok" | "muted" | "warn";
} {
  if (!rule.enabled) {
    return {
      text: "Правило выключено и не применяется",
      compact: "выключено",
      tone: "muted",
    };
  }
  const fullParts: string[] = [];
  const compactParts: string[] = [];
  const pattern = rule.globPattern?.trim();
  if (pattern) {
    fullParts.push(`путь или имя «${pattern}»`);
    compactParts.push(pattern);
  }
  if (rule.maxChangedLines != null) {
    fullParts.push(
      `не более ${rule.maxChangedLines} изменённых строк (+ и − вместе)`,
    );
    compactParts.push(`≤ ${rule.maxChangedLines} стр.`);
  }
  if (rule.mechanicalCategories.length > 0) {
    const labels = rule.mechanicalCategories.map(
      (cat) =>
        MECHANICAL_OPTIONS.find((opt) => opt.value === cat)?.label.toLowerCase() ??
        cat,
    );
    fullParts.push(`вид: ${labels.join(" или ")}`);
    compactParts.push(labels.join(" / "));
  }
  if (fullParts.length === 0) {
    return {
      text: "Не сработает: задайте шаблон пути, лимит строк или отметьте вид изменения",
      compact: "условия не заданы",
      tone: "warn",
    };
  }
  return {
    text: `Автопримет файл, если совпадут все условия: ${fullParts.join(" · ")}`,
    compact: compactParts.join(" · "),
    tone: "ok",
  };
}

const ANTIGRAVITY_MODELS: Array<{ value: string; label: string }> = [
  { value: "", label: "По умолчанию (из agy)" },
  { value: "gemini-helium", label: "Gemini Helium" },
  { value: "gemini-4-hydrogen", label: "Gemini Hydrogen" },
  { value: "gemini-4-carbon", label: "Gemini Carbon" },
  { value: "gemini-4-neon", label: "Gemini Neon" },
];

const ANTIGRAVITY_EFFORTS: Array<{ value: "" | AiReasoningEffort; label: string }> = [
  { value: "", label: "По умолчанию" },
  { value: "low", label: "Low (быстрее)" },
  { value: "medium", label: "Medium (баланс)" },
  { value: "high", label: "High (глубже)" },
  { value: "xhigh", label: "XHigh (максимум)" },
];

const ANTIGRAVITY_MODEL_FAMILIES = new Set([
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-4-carbon",
  "gemini-4-neon",
]);

const antigravityModel = computed({
  get: () => draft.value.aiCli.model ?? "",
  set: (value: string) => {
    draft.value.aiCli.model = value || null;
    if (value === "gemini-4-carbon" && draft.value.aiCli.effort === "xhigh") {
      draft.value.aiCli.effort = "high";
    }
  },
});

const antigravityEffort = computed({
  get: () => draft.value.aiCli.effort ?? "",
  set: (value: string) => {
    draft.value.aiCli.effort = (value || null) as AiReasoningEffort | null;
  },
});

const antigravityCommandPreview = computed(() => {
  const model = antigravityModel.value.trim();
  const effort = antigravityEffort.value.trim();
  const parts = ["agy", "--disable-slash-commands"];

  if (model && ANTIGRAVITY_MODEL_FAMILIES.has(model)) {
    const effectiveEffort =
      model === "gemini-4-carbon" && effort === "xhigh"
        ? "high"
        : effort || "medium";
    parts.push("--model", `${model}-${effectiveEffort}`);
  } else if (model) {
    parts.push("--model", model);
    if (effort) parts.push("--effort", effort);
  } else if (effort) {
    parts.push("--effort", effort);
  }

  parts.push("-p", "…");
  return parts.join(" ");
});

const { onDialogClick } = useModalDialog(
  dialogRef,
  () => props.open,
  () => {
    draft.value = cloneSettings(props.settings);
    expandedRuleIds.value = new Set();
    cliStatus.value = null;
  },
);

const describedRules = computed(() =>
  draft.value.autoAcceptRules.map((rule) => ({
    rule,
    title: rule.name.trim() || "Без названия",
    summary: describeRule(rule),
  })),
);

const allRulesExpanded = computed(
  () =>
    draft.value.autoAcceptRules.length > 0 &&
    draft.value.autoAcceptRules.every((rule) =>
      expandedRuleIds.value.has(rule.id),
    ),
);

function setRuleExpanded(id: string, isOpen: boolean) {
  const next = new Set(expandedRuleIds.value);
  if (isOpen) {
    next.add(id);
  } else {
    next.delete(id);
  }
  expandedRuleIds.value = next;
}

function onRuleToggle(id: string, event: Event) {
  const details = event.currentTarget as HTMLDetailsElement | null;
  if (!details) return;
  const isOpen = details.open;
  if (expandedRuleIds.value.has(id) !== isOpen) {
    setRuleExpanded(id, isOpen);
  }
}

function toggleAllRules() {
  if (allRulesExpanded.value) {
    expandedRuleIds.value = new Set();
  } else {
    expandedRuleIds.value = new Set(
      draft.value.autoAcceptRules.map((rule) => rule.id),
    );
  }
}

function resetDefaultRules() {
  draft.value.autoAcceptRules = createDefaultAutoAcceptRules();
  expandedRuleIds.value = new Set();
}

function submit() {
  emit("save", cloneSettings(draft.value));
  emit("close");
}

function addRule() {
  const id = crypto.randomUUID();
  draft.value.autoAcceptRules.push({
    id,
    name: "Новое правило",
    enabled: true,
    globPattern: null,
    mechanicalCategories: [],
    maxChangedLines: null,
  });
  setRuleExpanded(id, true);
}

function removeRule(id: string) {
  draft.value.autoAcceptRules = draft.value.autoAcceptRules.filter(
    (r) => r.id !== id,
  );
  if (expandedRuleIds.value.has(id)) {
    setRuleExpanded(id, false);
  }
}

function toggleRuleCategory(rule: AutoAcceptRule, cat: MechanicalCategory) {
  const idx = rule.mechanicalCategories.indexOf(cat);
  if (idx >= 0) {
    rule.mechanicalCategories.splice(idx, 1);
  } else {
    rule.mechanicalCategories.push(cat);
  }
}

async function handleInstallCli() {
  isInstallingCli.value = true;
  try {
    const res = await installCliCommand();
    cliStatus.value = res.message;
  } catch (err) {
    cliStatus.value = `Ошибка: ${formatError(err)}`;
  } finally {
    isInstallingCli.value = false;
  }
}
</script>

<template>
  <dialog
    ref="dialogRef"
    aria-labelledby="settings-title"
    closedby="any"
    @close="emit('close')"
    @click="onDialogClick($event, () => emit('close'))"
  >
    <header class="dialog-header">
      <h1 id="settings-title">Настройки</h1>
      <button type="button" aria-label="Закрыть" @click="emit('close')">✕</button>
    </header>

    <div class="settings-tabs" role="tablist" aria-label="Разделы настроек">
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'appearance'"
        :class="{ active: activeTab === 'appearance' }"
        @click="activeTab = 'appearance'"
      >
        Внешний вид
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'autoAccept'"
        :class="{ active: activeTab === 'autoAccept' }"
        @click="activeTab = 'autoAccept'"
      >
        Автоприёмка ({{ draft.autoAcceptRules.length }})
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'ai'"
        :class="{ active: activeTab === 'ai' }"
        @click="activeTab = 'ai'"
      >
        НейроГруппировка
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'cli'"
        :class="{ active: activeTab === 'cli' }"
        @click="activeTab = 'cli'"
      >
        Файлы и CLI
      </button>
    </div>

    <div class="dialog-body">
      <!-- Appearance & Typography (FR-31, FR-32) -->
      <section v-if="activeTab === 'appearance'" class="form-grid">
        <div class="field-row">
          <label class="field">
            <span>Тема оформления</span>
            <select v-model="draft.themeMode">
              <option value="system">Системная (ОС)</option>
              <option value="dark">Тёмная</option>
              <option value="light">Светлая</option>
            </select>
          </label>

          <label class="field" title="Горячие клавиши: ⌘+ / ⌘− / ⌘0">
            <span>Масштаб интерфейса</span>
            <select v-model.number="draft.uiZoomPercent">
              <option v-for="pct in zoomOptions" :key="pct" :value="pct">
                {{ pct }}%{{ pct === 100 ? " (по умолчанию)" : "" }}
              </option>
            </select>
          </label>
        </div>

        <label class="field">
          <span>Тёмная цветовая схема</span>
          <select v-model="draft.darkScheme">
            <option v-for="s in darkSchemes" :key="s.id" :value="s.id">
              {{ s.label }}
            </option>
          </select>
        </label>

        <label class="field">
          <span>Светлая цветовая схема</span>
          <select v-model="draft.lightScheme">
            <option v-for="s in lightSchemes" :key="s.id" :value="s.id">
              {{ s.label }}
            </option>
          </select>
        </label>

        <label class="field">
          <span>Моноширинный шрифт кода</span>
          <input v-model="draft.fontFamily" type="text" class="mono" />
        </label>

        <div class="field-row">
          <label class="field">
            <span>Размер шрифта (px)</span>
            <input
              v-model.number="draft.fontSizePx"
              type="number"
              min="10"
              max="24"
            />
          </label>
          <label class="field">
            <span>Межстрочный интервал</span>
            <input
              v-model.number="draft.lineHeight"
              type="number"
              step="0.05"
              min="1.1"
              max="2.2"
            />
          </label>
          <label class="field">
            <span>Ширина табуляции</span>
            <select v-model.number="draft.tabSize">
              <option :value="2">2 пробела</option>
              <option :value="4">4 пробела</option>
              <option :value="8">8 пробелов</option>
            </select>
          </label>
        </div>
      </section>

      <!-- Auto-accept rules (FR-16) -->
      <section v-else-if="activeTab === 'autoAccept'" class="rules-section">
        <p class="muted">
          Файлы, подходящие под любое включённое правило, автоматически
          помечаются зелёной галочкой прямо в дереве (и сворачиваются в ленте
          диффа). Если снять галочку с файла вручную, он вернётся в
          непросмотренные до следующего изменения.
        </p>

        <div class="rules-toolbar">
          <button type="button" class="btn-subtle" @click="addRule()">
            + Новое правило
          </button>
          <button
            type="button"
            class="btn-subtle"
            title="Загрузить стандартный набор правил автоприёмки"
            @click="resetDefaultRules"
          >
            По умолчанию
          </button>
          <button
            v-if="draft.autoAcceptRules.length > 0"
            type="button"
            class="btn-subtle rules-toggle-all"
            :aria-expanded="allRulesExpanded"
            @click="toggleAllRules"
          >
            {{ allRulesExpanded ? "Свернуть все" : "Развернуть все" }}
          </button>
        </div>

        <p v-if="draft.autoAcceptRules.length === 0" class="muted">
          Глобальных правил пока нет — добавьте своё правило или нажмите
          «По умолчанию».
        </p>

        <div
          v-for="{ rule, title, summary } in describedRules"
          :key="rule.id"
          class="rule-card"
          :class="{ 'is-disabled': !rule.enabled }"
        >
          <label
            class="rule-enable-cell"
            title="Включить или временно отключить правило"
          >
            <input
              v-model="rule.enabled"
              type="checkbox"
              :aria-label="`Включить правило «${title}»`"
            />
          </label>

          <details
            class="rule-details"
            :open="expandedRuleIds.has(rule.id)"
            @toggle="onRuleToggle(rule.id, $event)"
          >
            <summary class="rule-summary-row">
              <svg
                class="rule-chevron"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M6 3.5L10.5 8L6 12.5"
                  stroke="currentColor"
                  stroke-width="1.75"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
              <span class="rule-title">{{ title }}</span>
              <span
                class="rule-brief"
                :class="`is-${summary.tone}`"
                :title="summary.text"
              >
                {{ summary.compact }}
              </span>
            </summary>

            <div class="rule-body">
              <div class="rule-head">
                <label class="field">
                  <span>Название правила</span>
                  <input
                    v-model="rule.name"
                    type="text"
                    placeholder="Название правила"
                  />
                </label>
                <button
                  type="button"
                  class="btn-danger rule-remove-btn"
                  @click="removeRule(rule.id)"
                >
                  Удалить
                </button>
              </div>

              <div class="field-row">
                <label class="field">
                  <span>Glob-паттерн пути</span>
                  <input
                    :value="rule.globPattern ?? ''"
                    type="text"
                    placeholder="например: **/__snapshots__/**"
                    class="mono"
                    @input="
                      rule.globPattern =
                        ($event.target as HTMLInputElement).value || null
                    "
                  />
                  <small class="field-hint">
                    Путь или имя файла: <code>*.lock</code>,
                    <code>**/__snapshots__/**</code> (пусто — любые файлы)
                  </small>
                </label>
                <label class="field">
                  <span>Макс. изменённых строк</span>
                  <input
                    :value="rule.maxChangedLines ?? ''"
                    type="number"
                    min="1"
                    placeholder="без лимита"
                    @input="
                      rule.maxChangedLines = ($event.target as HTMLInputElement)
                        .value
                        ? Number(($event.target as HTMLInputElement).value)
                        : null
                    "
                  />
                  <small class="field-hint">
                    Сумма <code>+</code> и <code>−</code> строк (пусто — без лимита)
                  </small>
                </label>
              </div>

              <div class="rule-cats">
                <span class="muted">
                  Вид изменения (AST — достаточно одного из отмеченных; если ничего
                  не выбрано — любой):
                </span>
                <div class="rule-cats-list">
                  <label
                    v-for="opt in MECHANICAL_OPTIONS"
                    :key="opt.value"
                    class="checkbox-field"
                  >
                    <input
                      type="checkbox"
                      :checked="rule.mechanicalCategories.includes(opt.value)"
                      @change="toggleRuleCategory(rule, opt.value)"
                    />
                    <span class="checkbox-field-body">
                      <span class="checkbox-field-title">{{ opt.label }}</span>
                      <small class="field-hint">{{ opt.description }}</small>
                    </span>
                  </label>
                </div>
              </div>

              <p
                class="rule-summary"
                :class="`is-${summary.tone}`"
              >
                {{ summary.text }}
              </p>
            </div>
          </details>
        </div>
      </section>

      <!-- AI CLI Settings (FR-21) -->
      <section v-else-if="activeTab === 'ai'" class="form-grid">
        <label class="field">
          <span>Пресет CLI</span>
          <select v-model="draft.aiCli.preset">
            <option value="claude">Claude (claude -p)</option>
            <option value="codex">Codex / GPT (codex exec)</option>
            <option value="antigravity">Antigravity (agy -p)</option>
            <option value="custom">Произвольная CLI-команда</option>
          </select>
        </label>

        <template v-if="draft.aiCli.preset === 'antigravity'">
          <div class="field-row">
            <label class="field">
              <span>Модель</span>
              <select v-model="antigravityModel">
                <option
                  v-for="m in ANTIGRAVITY_MODELS"
                  :key="m.value || 'default'"
                  :value="m.value"
                >
                  {{ m.label }}
                </option>
              </select>
            </label>

            <label class="field">
              <span>Уровень рассуждений (effort)</span>
              <select v-model="antigravityEffort">
                <option
                  v-for="e in ANTIGRAVITY_EFFORTS"
                  :key="e.value || 'default'"
                  :value="e.value"
                  :disabled="
                    antigravityModel === 'gemini-4-carbon' && e.value === 'xhigh'
                  "
                >
                  {{ e.label }}
                </option>
              </select>
            </label>
          </div>

          <p class="muted mono">Команда: {{ antigravityCommandPreview }}</p>
        </template>

        <template v-if="draft.aiCli.preset === 'custom'">
          <label class="field">
            <span>Команда (можно указать плейсхолдер <code>{prompt}</code>)</span>
            <input
              v-model="draft.aiCli.customCommand"
              type="text"
              class="mono"
              placeholder="llm -m gpt-4o"
            />
          </label>

          <label class="field">
            <span>Передача промпта (если нет <code>{prompt}</code>)</span>
            <select v-model="draft.aiCli.delivery">
              <option value="stdin">Через stdin</option>
              <option value="arg">Последним аргументом</option>
            </select>
          </label>
        </template>

        <div class="ai-options">
          <label class="checkbox-field">
            <input v-model="draft.aiCli.includeFullDiff" type="checkbox" />
            <span class="checkbox-field-body">
              <span class="checkbox-field-title">Отправлять полный дифф</span>
              <small class="field-hint">
                По умолчанию отправляется компактная сводка файлов и AST-символов.
                Включите, чтобы передавать в модель полный текст изменений (до 120 КБ).
              </small>
            </span>
          </label>

          <label class="checkbox-field">
            <input v-model="draft.aiCli.autoRunOnLoad" type="checkbox" />
            <span class="checkbox-field-body">
              <span class="checkbox-field-title">
                Автоматически запускать НейроГруппировку и открывать панель
              </span>
              <small class="field-hint">
                Сразу после загрузки проекта или коммита откроет правую панель и
                отправит запрос, если для этой цели ещё нет сохранённых этапов.
              </small>
            </span>
          </label>
        </div>

        <p v-if="!draft.aiCli.autoRunOnLoad" class="muted">
          Внешний ИИ вызывается только вручную по кнопке «Запустить НейроГруппировку».
        </p>

        <p class="muted">
          Перед первым запуском авторизуйтесь в выбранном CLI в терминале (<code
            v-if="draft.aiCli.preset === 'claude'"
            >claude</code
          ><code v-else-if="draft.aiCli.preset === 'codex'">codex</code
          ><code v-else-if="draft.aiCli.preset === 'antigravity'">agy</code
          ><template v-else>ваша CLI-команда</template>), иначе запрос откроет
          окно входа или завершится по таймауту.
        </p>
      </section>

      <!-- Large files & CLI launcher (FR-03, FR-11) -->
      <section v-else class="form-grid">
        <div class="field-row">
          <label class="field">
            <span>Порог большого файла (строк)</span>
            <input
              v-model.number="draft.largeFileLineLimit"
              type="number"
              min="500"
              step="500"
            />
          </label>
          <label class="field">
            <span>Порог большого файла (байт)</span>
            <input
              v-model.number="draft.largeFileByteLimit"
              type="number"
              min="100000"
              step="100000"
            />
          </label>
        </div>

        <div class="cli-box">
          <h3>Внешний редактор</h3>
          <label class="field">
            <span>Редактор для кнопки «Открыть в редакторе»</span>
            <select v-model="draft.editor.preset">
              <option value="cursor">Cursor (cursor -g)</option>
              <option value="vsCode">VS Code (code -g)</option>
              <option value="zed">Zed (zed)</option>
              <option value="webStorm">WebStorm (webstorm --line)</option>
              <option value="custom">Произвольная команда</option>
            </select>
          </label>
          <label v-if="draft.editor.preset === 'custom'" class="field">
            <span>Команда (плейсхолдеры <code>{path}</code> и <code>{line}</code>)</span>
            <input
              v-model="draft.editor.customCommand"
              type="text"
              class="mono"
              placeholder='code -g "{path}:{line}"'
            />
          </label>
        </div>

        <div class="cli-box">
          <h3>Запуск из терминала (<code>diffreview [path] [ref]</code>)</h3>
          <p class="muted">
            Устанавливает исполняемую обёртку в <code>~/.local/bin/diffreview</code>.
          </p>
          <button
            type="button"
            class="btn-subtle"
            :disabled="isInstallingCli"
            @click="handleInstallCli"
          >
            {{ isInstallingCli ? "Установка…" : "Установить команду diffreview" }}
          </button>
          <p v-if="cliStatus" class="cli-status">{{ cliStatus }}</p>
        </div>
      </section>
    </div>

    <footer class="dialog-footer">
      <button type="button" class="btn-subtle" @click="emit('close')">
        Отмена
      </button>
      <button type="button" class="btn-primary" @click="submit">
        Сохранить
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.settings-tabs {
  display: flex;
  gap: 2px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-canvas);
}

.settings-tabs button {
  border-radius: 0;
  padding: 8px 12px;
  border-bottom: 2px solid transparent;
  color: var(--text-secondary);
}

.settings-tabs button.active {
  color: var(--text-primary);
  border-bottom-color: var(--accent);
}

.form-grid {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  flex: 1;
}

.field-row {
  display: flex;
  gap: 10px;
  align-items: end;
}

.field input[type="text"],
.field input[type="number"],
.field select {
  width: 100%;
}

.ai-options {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
}

.checkbox-field {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  cursor: pointer;
}

.checkbox-field input[type="checkbox"] {
  margin: 2px 0 0;
  cursor: pointer;
  flex-shrink: 0;
}

.checkbox-field-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.checkbox-field-title {
  font-size: 12.5px;
  color: var(--text-primary);
}

.rules-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rules-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.rules-toggle-all {
  margin-left: auto;
}

.rule-card {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: start;
  gap: 0 8px;
}

.rule-card.is-disabled {
  opacity: 0.65;
}

.rule-card .field-row {
  align-items: start;
}

.rule-enable-cell {
  min-height: 36px;
  display: flex;
  align-items: center;
  padding-left: 10px;
  cursor: pointer;
}

.rule-enable-cell input[type="checkbox"] {
  margin: 0;
  cursor: pointer;
}

.rule-details {
  min-width: 0;
}

.rule-summary-row {
  list-style: none;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 6px 10px 6px 0;
  cursor: pointer;
  user-select: none;
}

.rule-summary-row::-webkit-details-marker {
  display: none;
}

.rule-summary-row:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-radius: var(--radius-sm);
}

.rule-chevron {
  flex-shrink: 0;
  color: var(--text-muted);
  display: block;
}

.rule-details[open] > .rule-summary-row .rule-chevron {
  transform: rotate(90deg);
}

@media (prefers-reduced-motion: no-preference) {
  .rule-chevron {
    transition: transform 0.14s ease;
  }

  .rule-details::details-content {
    transition:
      block-size 0.2s ease-in-out,
      content-visibility 0.2s ease-in-out allow-discrete;
  }
}

.rule-details::details-content {
  interpolate-size: allow-keywords;
  overflow: clip;
  contain: layout;
}

.rule-details:not([open])::details-content {
  block-size: 0;
}

.rule-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 0 1 auto;
}

.rule-brief {
  margin-left: auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--text-secondary);
}

.rule-body {
  padding: 8px 10px 10px 0;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rule-head {
  display: flex;
  align-items: end;
  gap: 8px;
}

.rule-remove-btn {
  height: 32px;
}

.field-hint {
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.35;
}

.rule-cats {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  font-size: 12px;
}

.rule-cats-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rule-summary {
  margin: 2px 0 0;
  padding-top: 6px;
  border-top: 1px dashed var(--border-subtle);
  font-size: 11.5px;
  color: var(--text-secondary);
}

.rule-brief.is-muted,
.rule-summary.is-muted {
  color: var(--text-muted);
}

.rule-brief.is-warn,
.rule-summary.is-warn {
  color: var(--diff-upd-text);
}

.cli-box {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  padding: 12px;
}

.cli-box h3 {
  margin: 0 0 4px;
  font-size: 13px;
}

.cli-status {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--accent);
}

.muted {
  color: var(--text-muted);
  font-size: 12px;
  margin: 0;
}
</style>
