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
  AiCliSettings,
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
  cloned.aiCli.language = cloned.aiCli.language ?? "app";
  cloned.autoAcceptRules = cloned.autoAcceptRules.map((rule) => ({
    ...rule,
    name: resolveAutoAcceptRuleName(rule, locale.value),
  }));
  return cloned;
}

const dialogRef = ref<HTMLDialogElement | null>(null);
const resetButtonRef = ref<HTMLButtonElement | null>(null);
const activeTab = ref<"appearance" | "autoAccept" | "ai" | "cli">("appearance");
const draft = ref<AppSettings>(cloneSettings(props.settings));
const expandedRuleIds = ref<Set<string>>(new Set());
const cliStatus = ref<string | null>(null);
const isInstallingCli = ref(false);
const isConfirmingReset = ref(false);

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

const isCodex = computed(() => draft.value.aiCli.preset === "codex");
const codexModels = [
  { value: "gpt-6.3-astra", label: "GPT-6.3-Astra" },
  { value: "gpt-6.2-astra", label: "GPT-6.2-Astra" },
  { value: "gpt-6.2-sol", label: "GPT-6.2-Sol" },
  { value: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { value: "gpt-6.1-sol", label: "GPT-6.1-Sol" },
  { value: "gpt-6-astra", label: "GPT-6-Astra" },
  { value: "gpt-6-sol", label: "GPT-6-Sol" },
  { value: "gpt-6-luna", label: "GPT-6-Luna" },
  { value: "gpt-5.6-luna", label: "GPT-5.6-Luna" },
];

const antigravityModels = [
  { value: "gemini-helium", label: "Gemini Helium" },
  { value: "gemini-4-hydrogen", label: "Gemini Hydrogen" },
  { value: "gemini-4-carbon", label: "Gemini Carbon" },
  { value: "gemini-4-neon", label: "Gemini Neon" },
];

const aiModels = computed(() => [
  {
    value: "",
    label: isCodex.value
      ? m.value.settings.aiCodexModelDefault
      : m.value.settings.aiModelDefault,
  },
  ...(isCodex.value ? codexModels : antigravityModels),
]);

const aiExplainModels = computed(() => [
  { value: "", label: m.value.settings.aiExplainModelInherit },
  ...(isCodex.value ? codexModels : antigravityModels),
]);

function isCodexEffortSupported(model: string, effort: string): boolean {
  if (effort === "persistent") return model === "gpt-6.3-astra";
  if (effort === "ultra") return !model.endsWith("-luna");
  return true;
}

function effortsForModel(model: string, defaultLabel: string) {
  const labels = m.value.settings;
  const options = [
    { value: "", label: defaultLabel },
    { value: "low", label: labels.aiEffortLow },
    { value: "medium", label: labels.aiEffortMedium },
    { value: "high", label: labels.aiEffortHigh },
    { value: "xhigh", label: isCodex.value ? "XHigh" : labels.aiEffortXHigh },
  ];
  if (isCodex.value) {
    options.push({ value: "max", label: "Max" });
    if (isCodexEffortSupported(model, "ultra")) {
      options.push({ value: "ultra", label: "Ultra" });
    }
    if (isCodexEffortSupported(model, "persistent")) {
      options.push({ value: "persistent", label: "Persistent" });
    }
  }
  return options;
}

const ANTIGRAVITY_MODEL_FAMILIES = new Set([
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-4-carbon",
  "gemini-4-neon",
]);

const aiModel = computed({
  get: () => draft.value.aiCli[isCodex.value ? "codexModel" : "model"] ?? "",
  set: (value: string) => {
    if (isCodex.value) {
      draft.value.aiCli.codexModel = value || null;
      if (
        draft.value.aiCli.codexEffort &&
        !isCodexEffortSupported(value, draft.value.aiCli.codexEffort)
      ) {
        draft.value.aiCli.codexEffort = null;
      }
      if (
        !draft.value.aiCli.codexExplainModel &&
        draft.value.aiCli.codexExplainEffort &&
        !isCodexEffortSupported(value, draft.value.aiCli.codexExplainEffort)
      ) {
        draft.value.aiCli.codexExplainEffort = null;
      }
      return;
    }
    draft.value.aiCli.model = value || null;
    if (value === "gemini-4-carbon") {
      if (draft.value.aiCli.effort === "xhigh") {
        draft.value.aiCli.effort = "high";
      }
      if (
        !draft.value.aiCli.explainModel &&
        draft.value.aiCli.explainEffort === "xhigh"
      ) {
        draft.value.aiCli.explainEffort = "high";
      }
    }
  },
});

const aiEffort = computed({
  get: () => draft.value.aiCli[isCodex.value ? "codexEffort" : "effort"] ?? "",
  set: (value: string) => {
    if (isCodex.value) {
      draft.value.aiCli.codexEffort = (value || null) as AiCliSettings["codexEffort"];
    } else {
      draft.value.aiCli.effort = (value || null) as AiCliSettings["effort"];
    }
  },
});

const aiExplainModel = computed({
  get: () =>
    draft.value.aiCli[isCodex.value ? "codexExplainModel" : "explainModel"] ??
    "",
  set: (value: string) => {
    const effectiveModel = value || aiModel.value;
    if (isCodex.value) {
      draft.value.aiCli.codexExplainModel = value || null;
      if (
        draft.value.aiCli.codexExplainEffort &&
        !isCodexEffortSupported(
          effectiveModel,
          draft.value.aiCli.codexExplainEffort,
        )
      ) {
        draft.value.aiCli.codexExplainEffort = null;
      }
      return;
    }
    draft.value.aiCli.explainModel = value || null;
    if (
      effectiveModel === "gemini-4-carbon" &&
      draft.value.aiCli.explainEffort === "xhigh"
    ) {
      draft.value.aiCli.explainEffort = "high";
    }
  },
});

const aiExplainEffort = computed({
  get: () =>
    draft.value.aiCli[isCodex.value ? "codexExplainEffort" : "explainEffort"] ??
    "",
  set: (value: string) => {
    if (isCodex.value) {
      draft.value.aiCli.codexExplainEffort = (value ||
        null) as AiCliSettings["codexExplainEffort"];
    } else {
      draft.value.aiCli.explainEffort = (value ||
        null) as AiCliSettings["explainEffort"];
    }
  },
});

const effectiveExplainModel = computed(
  () => aiExplainModel.value || aiModel.value,
);

const aiEfforts = computed(() =>
  effortsForModel(aiModel.value, m.value.settings.aiEffortDefault),
);

const aiExplainEfforts = computed(() =>
  effortsForModel(
    effectiveExplainModel.value,
    m.value.settings.aiExplainEffortInherit,
  ),
);

function formatCommandPreview(rawModel: string, rawEffort: string): string {
  const model = rawModel.trim();
  const effort = rawEffort.trim();
  if (isCodex.value) {
    const parts = ["codex", "exec"];
    if (model) parts.push("--model", model);
    if (effort && isCodexEffortSupported(model, effort)) {
      parts.push("--effort", effort);
    }
    return [...parts, "-"].join(" ");
  }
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
}

const aiCommandPreview = computed(() =>
  formatCommandPreview(aiModel.value, aiEffort.value),
);

const aiExplainCommandPreview = computed(() =>
  formatCommandPreview(
    effectiveExplainModel.value,
    aiExplainEffort.value || aiEffort.value,
  ),
);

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

function submit() {
  isConfirmingReset.value = false;
  emit("save", cloneSettings(draft.value));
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

    <div class="settings-tabs" role="tablist" :aria-label="m.settings.tabsAria">
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'appearance'"
        :class="{ active: activeTab === 'appearance' }"
        @click="activeTab = 'appearance'"
      >
        {{ m.settings.tabAppearance }}
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'autoAccept'"
        :class="{ active: activeTab === 'autoAccept' }"
        @click="activeTab = 'autoAccept'"
      >
        {{ m.settings.tabAutoAccept(draft.autoAcceptRules.length) }}
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'ai'"
        :class="{ active: activeTab === 'ai' }"
        @click="activeTab = 'ai'"
      >
        {{ m.settings.tabAi }}
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'cli'"
        :class="{ active: activeTab === 'cli' }"
        @click="activeTab = 'cli'"
      >
        {{ m.settings.tabCli }}
      </button>
    </div>

    <div class="dialog-body">
      <!-- Appearance & Typography (FR-31, FR-32) -->
      <section v-if="activeTab === 'appearance'" class="form-grid">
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

      <!-- AI CLI Settings (FR-21) -->
      <section v-else-if="activeTab === 'ai'" class="form-grid">
        <div class="field-row">
          <label class="field">
            <span>{{ m.settings.aiPresetLabel }}</span>
            <select v-model="draft.aiCli.preset">
              <option value="claude">Claude (claude -p)</option>
              <option value="codex">Codex / GPT (codex exec)</option>
              <option value="antigravity">Antigravity (agy -p)</option>
              <option value="custom">{{ m.settings.aiPresetCustom }}</option>
            </select>
          </label>

          <label class="field">
            <span>{{ m.settings.aiLanguageLabel }}</span>
            <select v-model="draft.aiCli.language">
              <option value="app">{{ m.settings.aiLanguageApp }}</option>
              <option value="ru">Русский</option>
              <option value="en">English</option>
            </select>
          </label>
        </div>

        <template v-if="isCodex || draft.aiCli.preset === 'antigravity'">
          <div class="field-row">
            <label class="field">
              <span>{{ m.settings.aiModelLabel }}</span>
              <select v-model="aiModel">
                <option
                  v-for="item in aiModels"
                  :key="item.value || 'default'"
                  :value="item.value"
                >
                  {{ item.label }}
                </option>
              </select>
            </label>

            <label class="field">
              <span>{{ m.settings.aiEffortLabel }}</span>
              <select v-model="aiEffort">
                <option
                  v-for="e in aiEfforts"
                  :key="e.value || 'default'"
                  :value="e.value"
                  :disabled="
                    aiModel === 'gemini-4-carbon' && e.value === 'xhigh'
                  "
                >
                  {{ e.label }}
                </option>
              </select>
            </label>
          </div>

          <p class="muted mono">{{ m.settings.aiCommandPrefix(aiCommandPreview) }}</p>

          <div class="settings-group">
            <h3>{{ m.settings.aiExplainSection }}</h3>
            <div class="field-row">
              <label class="field">
                <span>{{ m.settings.aiModelLabel }}</span>
                <select v-model="aiExplainModel">
                  <option
                    v-for="item in aiExplainModels"
                    :key="item.value || 'inherit'"
                    :value="item.value"
                  >
                    {{ item.label }}
                  </option>
                </select>
              </label>

              <label class="field">
                <span>{{ m.settings.aiEffortLabel }}</span>
                <select v-model="aiExplainEffort">
                  <option
                    v-for="e in aiExplainEfforts"
                    :key="e.value || 'inherit'"
                    :value="e.value"
                    :disabled="
                      effectiveExplainModel === 'gemini-4-carbon' &&
                      e.value === 'xhigh'
                    "
                  >
                    {{ e.label }}
                  </option>
                </select>
              </label>
            </div>

            <p class="muted mono">
              {{ m.settings.aiCommandPrefix(aiExplainCommandPreview) }}
            </p>
          </div>
        </template>

        <template v-if="draft.aiCli.preset === 'custom'">
          <label class="field">
            <span>
              {{ m.settings.aiCustomCommandLabelBefore }}
              <code>{prompt}</code>{{ m.settings.aiCustomCommandLabelAfter }}
            </span>
            <input
              v-model="draft.aiCli.customCommand"
              type="text"
              class="mono"
              placeholder="llm -m gpt-4o"
            />
          </label>

          <label class="field">
            <span>
              {{ m.settings.aiDeliveryLabelBefore }}
              <code>{prompt}</code>{{ m.settings.aiDeliveryLabelAfter }}
            </span>
            <select v-model="draft.aiCli.delivery">
              <option value="stdin">{{ m.settings.aiDeliveryStdin }}</option>
              <option value="arg">{{ m.settings.aiDeliveryArg }}</option>
            </select>
          </label>
        </template>

        <label class="checkbox-field">
          <input v-model="draft.aiCli.includeFullDiff" type="checkbox" />
          <span class="checkbox-field-body">
            <span class="checkbox-field-title">{{ m.settings.aiFullDiffTitle }}</span>
            <small class="field-hint">
              {{ m.settings.aiFullDiffHint }}
            </small>
          </span>
        </label>

        <label class="checkbox-field">
          <input v-model="draft.aiCli.autoRunOnLoad" type="checkbox" />
          <span class="checkbox-field-body">
            <span class="checkbox-field-title">
              {{ m.settings.aiAutoRunTitle }}
            </span>
            <small class="field-hint">
              {{ m.settings.aiAutoRunHint }}
            </small>
          </span>
        </label>

        <p v-if="!draft.aiCli.autoRunOnLoad" class="muted">
          {{ m.settings.aiManualNote }}
        </p>

        <p class="muted">
          {{ m.settings.aiAuthNoteBefore }}<code
            v-if="draft.aiCli.preset === 'claude'"
            >claude</code
          ><code v-else-if="draft.aiCli.preset === 'codex'">codex</code
          ><code v-else-if="draft.aiCli.preset === 'antigravity'">agy</code
          ><template v-else>{{ m.settings.aiAuthNoteCustom }}</template
          >{{ m.settings.aiAuthNoteAfter }}
        </p>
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
            <span>{{ m.settings.largeFileBytesLabel }}</span>
            <input
              v-model.number="draft.largeFileByteLimit"
              type="number"
              min="100000"
              step="100000"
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
            {{ m.settings.cliSectionTitle }} (<code>lgtmaybe [path] [ref]</code>)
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
  flex: 1;
}

.field-row {
  display: flex;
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
