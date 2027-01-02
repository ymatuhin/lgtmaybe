<script setup lang="ts">
import AppIcon from "./AppIcon.vue";
import { computed, ref } from "vue";

import { formatError, installCliCommand } from "../api/tauri";
import { useModalDialog } from "../composables/useModalDialog";
import {
  createDefaultAutoAcceptRules,
  UI_ZOOM_STEPS,
} from "../composables/useReviewWorkspace";
import { resolveAutoAcceptRuleName, useI18n } from "../i18n";
import { ICON_PACKS } from "../utils/fileIcons";
import { COLOR_SCHEMES } from "../themes/schemes";
import type {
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
  reset: [];
}>();

const { locale, m } = useI18n();

function cloneSettings(value: AppSettings): AppSettings {
  const cloned = JSON.parse(JSON.stringify(value)) as AppSettings;
  cloned.language = cloned.language ?? "system";
  cloned.autoAcceptRules = cloned.autoAcceptRules.map((rule) => ({
    ...rule,
    name: resolveAutoAcceptRuleName(rule, locale.value),
  }));
  return cloned;
}

const dialogRef = ref<HTMLDialogElement | null>(null);
const resetButtonRef = ref<HTMLButtonElement | null>(null);
const activeTab = ref<"appearance" | "autoAccept" | "cli">("appearance");
const draft = ref<AppSettings>(cloneSettings(props.settings));
const expandedRuleIds = ref<Set<string>>(new Set());
const cliStatus = ref<string | null>(null);
const isInstallingCli = ref(false);
const isConfirmingReset = ref(false);

const BYTES_PER_MB = 1024 * 1024;
const MIN_LARGE_FILE_MB = 0.1;
const MAX_LARGE_FILE_MB = 100;
const DEFAULT_LARGE_FILE_MB = 1;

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

const largeFileLimitMb = computed({
  get() {
    return Math.round((draft.value.largeFileByteLimit / BYTES_PER_MB) * 100) / 100;
  },
  set(value: number) {
    if (Number.isFinite(value)) {
      draft.value.largeFileByteLimit = Math.round(value * BYTES_PER_MB);
    }
  },
});

const MECHANICAL_CATEGORY_ORDER: MechanicalCategory[] = [
  "pureFileRename",
  "formattingOnly",
  "importsOnly",
  "commentsOnly",
  "typesOnly",
  "symbolRename",
  "identifierReplace",
];

const mechanicalOptions = computed(() =>
  MECHANICAL_CATEGORY_ORDER.map((value) => ({
    value,
    label: m.value.settings.mechanicalOptions[value].label,
    description: m.value.settings.mechanicalOptions[value].description,
  })),
);

function describeRule(rule: AutoAcceptRule): {
  text: string;
  compact: string;
  tone: "ok" | "muted" | "warn";
} {
  const s = m.value.settings;
  if (!rule.enabled) {
    return {
      text: s.ruleDisabledText,
      compact: s.ruleDisabledCompact,
      tone: "muted",
    };
  }
  const fullParts: string[] = [];
  const compactParts: string[] = [];
  const pattern = rule.globPattern?.trim();
  if (pattern) {
    fullParts.push(s.ruleGlobCondition(pattern));
    compactParts.push(pattern);
  }
  if (rule.maxChangedLines != null) {
    fullParts.push(s.ruleMaxLinesCondition(rule.maxChangedLines));
    compactParts.push(s.ruleMaxLinesCompact(rule.maxChangedLines));
  }
  if (rule.mechanicalCategories.length > 0) {
    const labels = rule.mechanicalCategories.map(
      (cat) => s.mechanicalOptions[cat]?.label.toLowerCase() ?? cat,
    );
    fullParts.push(s.ruleKindCondition(labels.join(s.ruleKindJoiner)));
    compactParts.push(labels.join(" / "));
  }
  if (fullParts.length === 0) {
    return {
      text: s.ruleEmptyText,
      compact: s.ruleEmptyCompact,
      tone: "warn",
    };
  }
  return {
    text: s.ruleActiveText(fullParts.join(" · ")),
    compact: compactParts.join(" · "),
    tone: "ok",
  };
}

const { onDialogClick } = useModalDialog(
  dialogRef,
  () => props.open,
  () => {
    draft.value = cloneSettings(props.settings);
    expandedRuleIds.value = new Set();
    cliStatus.value = null;
    isConfirmingReset.value = false;
  },
);

function handleClose() {
  isConfirmingReset.value = false;
  emit("close");
}

function cancelResetConfirmationIfOutside(target: EventTarget | null) {
  if (
    isConfirmingReset.value &&
    !(target instanceof Node && resetButtonRef.value?.contains(target))
  ) {
    isConfirmingReset.value = false;
  }
}

function handleDialogClick(event: MouseEvent) {
  cancelResetConfirmationIfOutside(event.target);
  onDialogClick(event, handleClose);
}

function handleDialogFocusIn(event: FocusEvent) {
  cancelResetConfirmationIfOutside(event.target);
}

function handleResetClick() {
  if (!isConfirmingReset.value) {
    isConfirmingReset.value = true;
    return;
  }
  isConfirmingReset.value = false;
  emit("reset");
  emit("close");
}

const describedRules = computed(() =>
  draft.value.autoAcceptRules.map((rule) => ({
    rule,
    title: rule.name.trim() || m.value.settings.ruleUntitled,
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
  draft.value.autoAcceptRules = createDefaultAutoAcceptRules(locale.value);
  expandedRuleIds.value = new Set();
}

function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === "" || value === null || value === undefined) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampFloat(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === "" || value === null || value === undefined) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeOptionalPositiveInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

const SETTINGS_TAB_ORDER = ["appearance", "autoAccept", "cli"] as const;

function onTabsKeyDown(event: KeyboardEvent) {
  const currentIdx = SETTINGS_TAB_ORDER.indexOf(activeTab.value);
  if (currentIdx < 0) return;
  let nextIdx = -1;
  if (event.key === "ArrowRight") {
    nextIdx = (currentIdx + 1) % SETTINGS_TAB_ORDER.length;
  } else if (event.key === "ArrowLeft") {
    nextIdx =
      (currentIdx - 1 + SETTINGS_TAB_ORDER.length) % SETTINGS_TAB_ORDER.length;
  } else if (event.key === "Home") {
    nextIdx = 0;
  } else if (event.key === "End") {
    nextIdx = SETTINGS_TAB_ORDER.length - 1;
  }
  if (nextIdx < 0) return;
  event.preventDefault();
  activeTab.value = SETTINGS_TAB_ORDER[nextIdx];
  const target = (event.currentTarget as HTMLElement | null)?.querySelectorAll<HTMLButtonElement>(
    '[role="tab"]',
  )[nextIdx];
  target?.focus();
}

function submit() {
  isConfirmingReset.value = false;
  const sanitized = cloneSettings(draft.value);
  sanitized.fontSizePx = clampInt(sanitized.fontSizePx, 10, 24, 13);
  sanitized.lineHeight = clampFloat(sanitized.lineHeight, 1.1, 2.2, 1.55);
  sanitized.largeFileLineLimit = clampInt(
    sanitized.largeFileLineLimit,
    100,
    1_000_000,
    5000,
  );
  sanitized.largeFileByteLimit = Math.round(
    clampFloat(
      typeof sanitized.largeFileByteLimit === "number"
        ? sanitized.largeFileByteLimit / BYTES_PER_MB
        : undefined,
      MIN_LARGE_FILE_MB,
      MAX_LARGE_FILE_MB,
      DEFAULT_LARGE_FILE_MB,
    ) * BYTES_PER_MB,
  );
  sanitized.autoAcceptRules = sanitized.autoAcceptRules.map((rule) => ({
    ...rule,
    maxChangedLines: sanitizeOptionalPositiveInt(rule.maxChangedLines),
  }));
  emit("save", sanitized);
  emit("close");
}

function addRule() {
  const id = crypto.randomUUID();
  draft.value.autoAcceptRules.push({
    id,
    name: m.value.settings.ruleNewDefaultName,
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
    cliStatus.value = res.inPath
      ? m.value.settings.cliInstalledInPath(res.installedPath)
      : m.value.settings.cliInstalledAddPath(res.installedPath, res.binDir);
  } catch (err) {
    cliStatus.value = m.value.settings.cliError(formatError(err));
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
    @close="handleClose"
    @click="handleDialogClick"
    @focusin="handleDialogFocusIn"
  >
    <header class="dialog-header">
      <h1 id="settings-title">{{ m.settings.title }}</h1>
      <button type="button" :aria-label="m.common.close" @click="handleClose"><AppIcon name="close" /></button>
    </header>

    <div
      class="settings-tabs"
      role="tablist"
      :aria-label="m.settings.tabsAria"
      @keydown="onTabsKeyDown"
    >
      <button
        id="settings-tab-appearance"
        type="button"
        role="tab"
        aria-controls="settings-panel-appearance"
        :tabindex="activeTab === 'appearance' ? 0 : -1"
        :aria-selected="activeTab === 'appearance'"
        :class="{ active: activeTab === 'appearance' }"
        @click="activeTab = 'appearance'"
      >
        {{ m.settings.tabAppearance }}
      </button>
      <button
        id="settings-tab-autoAccept"
        type="button"
        role="tab"
        aria-controls="settings-panel-autoAccept"
        :tabindex="activeTab === 'autoAccept' ? 0 : -1"
        :aria-selected="activeTab === 'autoAccept'"
        :class="{ active: activeTab === 'autoAccept' }"
        @click="activeTab = 'autoAccept'"
      >
        {{ m.settings.tabAutoAccept(draft.autoAcceptRules.length) }}
      </button>
      <button
        id="settings-tab-cli"
        type="button"
        role="tab"
        aria-controls="settings-panel-cli"
        :tabindex="activeTab === 'cli' ? 0 : -1"
        :aria-selected="activeTab === 'cli'"
        :class="{ active: activeTab === 'cli' }"
        @click="activeTab = 'cli'"
      >
        {{ m.settings.tabCli }}
      </button>
    </div>

    <div class="dialog-body">
      <!-- Appearance & Typography (FR-31, FR-32) -->
      <section
        v-if="activeTab === 'appearance'"
        id="settings-panel-appearance"
        role="tabpanel"
        aria-labelledby="settings-tab-appearance"
        class="form-grid"
      >
        <div class="field-row">
          <label class="field">
            <span>{{ m.settings.languageLabel }}</span>
            <select v-model="draft.language">
              <option value="system">{{ m.settings.languageSystem }}</option>
              <option value="ru">Русский</option>
              <option value="en">English</option>
            </select>
          </label>

          <label class="field">
            <span>{{ m.settings.themeLabel }}</span>
            <select v-model="draft.themeMode">
              <option value="system">{{ m.settings.themeSystem }}</option>
              <option value="dark">{{ m.settings.themeDark }}</option>
              <option value="light">{{ m.settings.themeLight }}</option>
            </select>
          </label>

          <label class="field" :title="m.settings.zoomTitle">
            <span>{{ m.settings.zoomLabel }}</span>
            <select v-model.number="draft.uiZoomPercent">
              <option v-for="pct in zoomOptions" :key="pct" :value="pct">
                {{ pct }}%{{ pct === 100 ? m.settings.zoomDefaultSuffix : "" }}
              </option>
            </select>
          </label>
        </div>

        <div class="field-row">
          <label class="field">
            <span>{{ m.settings.darkSchemeLabel }}</span>
            <select v-model="draft.darkScheme">
              <option v-for="s in darkSchemes" :key="s.id" :value="s.id">
                {{ s.label }}
              </option>
            </select>
          </label>

          <label class="field">
            <span>{{ m.settings.lightSchemeLabel }}</span>
            <select v-model="draft.lightScheme">
              <option v-for="s in lightSchemes" :key="s.id" :value="s.id">
                {{ s.label }}
              </option>
            </select>
          </label>
        </div>

        <label class="field">
          <span>{{ m.settings.iconPackLabel }}</span>
          <select v-model="draft.iconPack">
            <option v-for="(label, id) in ICON_PACKS" :key="id" :value="id">
              {{ label }}
            </option>
          </select>
        </label>

        <div class="settings-group">
          <h3>{{ m.settings.codeAppearance }}</h3>
          <label class="field">
            <span>{{ m.settings.fontFamilyLabel }}</span>
            <input v-model="draft.fontFamily" type="text" class="mono" />
          </label>

          <div class="field-row">
            <label class="field">
              <span>{{ m.settings.fontSizeLabel }}</span>
              <input
                v-model.number="draft.fontSizePx"
                type="number"
                min="10"
                max="24"
              />
            </label>
            <label class="field">
              <span>{{ m.settings.lineHeightLabel }}</span>
              <input
                v-model.number="draft.lineHeight"
                type="number"
                step="0.05"
                min="1.1"
                max="2.2"
              />
            </label>
            <label class="field">
              <span>{{ m.settings.tabSizeLabel }}</span>
              <select v-model.number="draft.tabSize">
                <option :value="2">{{ m.settings.tabSpaces(2) }}</option>
                <option :value="4">{{ m.settings.tabSpaces(4) }}</option>
                <option :value="8">{{ m.settings.tabSpaces(8) }}</option>
              </select>
            </label>
          </div>

          <label class="checkbox-field">
            <input
              type="checkbox"
              :checked="draft.diffEngine === 'line'"
              @change="
                draft.diffEngine = ($event.target as HTMLInputElement).checked
                  ? 'line'
                  : 'structural'
              "
            />
            <span class="checkbox-field-body">
              <span class="checkbox-field-title">
                {{ m.settings.lineDiffTitle }}
              </span>
              <small class="field-hint">
                {{ m.settings.lineDiffHint }}
              </small>
            </span>
          </label>
        </div>
      </section>

      <!-- Auto-accept rules (FR-16) -->
      <section v-else-if="activeTab === 'autoAccept'" class="rules-section">
        <p class="muted">
          {{ m.settings.autoAcceptIntro }}
        </p>

        <div class="rules-toolbar">
          <button type="button" class="btn-subtle" @click="addRule()">
            {{ m.settings.newRuleBtn }}
          </button>
          <button
            type="button"
            class="btn-subtle"
            :title="m.settings.defaultsTitle"
            @click="resetDefaultRules"
          >
            {{ m.settings.defaultsBtn }}
          </button>
          <button
            v-if="draft.autoAcceptRules.length > 0"
            type="button"
            class="btn-subtle rules-toggle-all"
            :aria-expanded="allRulesExpanded"
            @click="toggleAllRules"
          >
            {{ allRulesExpanded ? m.settings.collapseAll : m.settings.expandAll }}
          </button>
        </div>

        <p v-if="draft.autoAcceptRules.length === 0" class="muted">
          {{ m.settings.noRulesHint }}
        </p>

        <div
          v-for="{ rule, title, summary } in describedRules"
          :key="rule.id"
          class="rule-card"
          :class="{ 'is-disabled': !rule.enabled }"
        >
          <label
            class="rule-enable-cell"
            :title="m.settings.ruleEnableTitle"
          >
            <input
              v-model="rule.enabled"
              type="checkbox"
              :aria-label="m.settings.ruleEnableAria(title)"
            />
          </label>

          <details
            class="rule-details"
            :open="expandedRuleIds.has(rule.id)"
            @toggle="onRuleToggle(rule.id, $event)"
          >
            <summary class="rule-summary-row">
              <AppIcon name="chevron" class="rule-chevron" />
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
                  <span>{{ m.settings.ruleNameLabel }}</span>
                  <input
                    v-model="rule.name"
                    type="text"
                    :placeholder="m.settings.ruleNameLabel"
                  />
                </label>
                <button
                  type="button"
                  class="btn-danger rule-remove-btn"
                  @click="removeRule(rule.id)"
                >
                  {{ m.common.delete }}
                </button>
              </div>

              <div class="field-row">
                <label class="field">
                  <span>{{ m.settings.ruleGlobLabel }}</span>
                  <input
                    :value="rule.globPattern ?? ''"
                    type="text"
                    :placeholder="m.settings.ruleGlobPlaceholder"
                    class="mono"
                    @input="
                      rule.globPattern =
                        ($event.target as HTMLInputElement).value || null
                    "
                  />
                  <small class="field-hint">
                    {{ m.settings.ruleGlobHintBefore }} <code>*.lock</code>,
                    <code>**/__snapshots__/**</code> {{ m.settings.ruleGlobHintAfter }}
                  </small>
                </label>
                <label class="field">
                  <span>{{ m.settings.ruleMaxLinesLabel }}</span>
                  <input
                    :value="rule.maxChangedLines ?? ''"
                    type="number"
                    min="1"
                    :placeholder="m.settings.ruleMaxLinesPlaceholder"
                    @input="
                      rule.maxChangedLines = ($event.target as HTMLInputElement)
                        .value
                        ? Number(($event.target as HTMLInputElement).value)
                        : null
                    "
                  />
                  <small class="field-hint">
                    {{ m.settings.ruleMaxLinesHintBefore }} <code>+</code>
                    {{ m.settings.ruleMaxLinesHintBetween }} <code>−</code>
                    {{ m.settings.ruleMaxLinesHintAfter }}
                  </small>
                </label>
              </div>

              <div class="rule-cats">
                <span class="muted">
                  {{ m.settings.ruleCategoriesLabel }}
                </span>
                <div class="rule-cats-list">
                  <label
                    v-for="opt in mechanicalOptions"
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

      <!-- Large files & CLI launcher (FR-03, FR-11) -->
      <section v-else class="form-grid">
        <div class="field-row">
          <label class="field">
            <span>{{ m.settings.largeFileLinesLabel }}</span>
            <input
              v-model.number="draft.largeFileLineLimit"
              type="number"
              min="500"
              step="500"
            />
          </label>
          <label class="field">
            <span>{{ m.settings.largeFileMbLabel }}</span>
            <input
              v-model.number="largeFileLimitMb"
              type="number"
              min="0.1"
              max="100"
              step="any"
            />
          </label>
        </div>

        <div class="settings-group">
          <h3>{{ m.settings.externalEditorTitle }}</h3>
          <label class="field">
            <span>{{ m.settings.externalEditorLabel }}</span>
            <select v-model="draft.editor.preset">
              <option value="cursor">Cursor (cursor -g)</option>
              <option value="vsCode">VS Code (code -g)</option>
              <option value="zed">Zed (zed)</option>
              <option value="webStorm">WebStorm (webstorm --line)</option>
              <option value="custom">{{ m.settings.externalEditorCustom }}</option>
            </select>
          </label>
          <label v-if="draft.editor.preset === 'custom'" class="field">
            <span>
              {{ m.settings.externalEditorCommandBefore }} <code>{path}</code>
              {{ m.settings.externalEditorCommandBetween }}
              <code>{line}</code>{{ m.settings.externalEditorCommandAfter }}
            </span>
            <input
              v-model="draft.editor.customCommand"
              type="text"
              class="mono"
              placeholder='code -g "{path}:{line}"'
            />
          </label>
        </div>

        <div class="settings-group">
          <h3>
            {{ m.settings.cliSectionTitle }} (<code>lgtmaybe [path] [ref] [--context &lt;file.json&gt;]</code>)
          </h3>
          <p class="muted">
            {{ m.settings.cliSectionDescBefore }}
            <code>~/.local/bin/lgtmaybe</code>{{ m.settings.cliSectionDescAfter }}
          </p>
          <button
            type="button"
            class="btn-subtle"
            :disabled="isInstallingCli"
            @click="handleInstallCli"
          >
            {{ isInstallingCli ? m.settings.cliInstalling : m.settings.cliInstallBtn }}
          </button>
          <p v-if="cliStatus" class="cli-status">{{ cliStatus }}</p>
        </div>
      </section>
    </div>

    <footer class="dialog-footer">
      <button
        ref="resetButtonRef"
        type="button"
        class="reset-settings-btn"
        :class="{ 'is-confirming': isConfirmingReset }"
        aria-live="polite"
        @click="handleResetClick"
        @blur="isConfirmingReset = false"
      >
        {{
          isConfirmingReset
            ? m.settings.resetAllConfirmBtn
            : m.settings.resetAllBtn
        }}
      </button>
      <button type="button" class="btn-subtle" @click="handleClose">
        {{ m.common.cancel }}
      </button>
      <button type="button" class="btn-primary" @click="submit">
        {{ m.common.save }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.dialog-header {
  padding-bottom: 6px;
  border-bottom: 0;
}

.settings-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 16px 10px;
  border-bottom: 1px solid var(--border-subtle);
}

.settings-tabs button {
  padding: 5px 10px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-secondary);
}

.settings-tabs button.active {
  color: var(--text-primary);
  background: var(--accent-soft);
}

.form-grid {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.field {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  flex: 1 1 160px;
}

.field-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: end;
}

.field input[type="text"],
.field input[type="number"],
.field select {
  width: 100%;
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
  font-size: 12px;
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
  overflow-wrap: anywhere;
}

.rule-brief {
  flex: 1 1 0;
  text-align: end;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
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
  overflow-wrap: anywhere;
  margin: 2px 0 0;
  padding-top: 6px;
  border-top: 1px dashed var(--border-subtle);
  font-size: 11px;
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

.settings-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 16px;
  border-top: 1px solid var(--border-subtle);
}

.settings-group h3 {
  margin: 0;
  font-size: 13px;
}

.settings-group > button {
  align-self: flex-start;
}

.cli-status {
  margin: 0;
  font-size: 12px;
  color: var(--accent);
}

.muted {
  color: var(--text-muted);
  font-size: 12px;
  margin: 0;
}

.reset-settings-btn {
  margin-right: auto;
  color: var(--text-muted);
}

@media (hover: hover) {
  .reset-settings-btn:hover {
    color: var(--text-primary);
  }
}

.reset-settings-btn.is-confirming {
  color: var(--diff-del-text);
  background: var(--diff-del-bg);
  border-color: var(--diff-del-text);
  font-weight: 500;
}

@media (hover: hover) {
  .reset-settings-btn.is-confirming:hover {
    color: var(--diff-del-text);
    background: color-mix(in srgb, var(--diff-del-text) 22%, transparent);
  }
}
</style>
