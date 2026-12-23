import { computed, ref } from "vue";

import type {
  AutoAcceptRule,
  LanguagePreference,
  MechanicalSummary,
  UiLocale,
} from "../types/ipc";
import { enMessages } from "./en";
import { detectSystemLocale, resolveLocale } from "./locale";
import { ruMessages, type Messages } from "./ru";

export { detectSystemLocale, resolveAiLocale, resolveLocale } from "./locale";
export type { Messages } from "./ru";

const languagePreference = ref<LanguagePreference>("system");
const systemLocale = ref<UiLocale>(detectSystemLocale());

export const currentLocale = computed<UiLocale>(() =>
  resolveLocale(languagePreference.value, systemLocale.value),
);

export const messages = computed(() => getMessages());

function syncDocumentLang(locale: UiLocale) {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

syncDocumentLang(currentLocale.value);

export function setLanguagePreference(preference: LanguagePreference): UiLocale {
  languagePreference.value = preference;
  const resolved = currentLocale.value;
  syncDocumentLang(resolved);
  return resolved;
}

export function refreshSystemLocale(): UiLocale {
  systemLocale.value = detectSystemLocale();
  const resolved = currentLocale.value;
  syncDocumentLang(resolved);
  return resolved;
}

export function getLocale(): UiLocale {
  return currentLocale.value;
}

export function getMessages(locale?: UiLocale): Messages {
  const effective = locale ?? currentLocale.value;
  return effective === "ru" ? ruMessages : enMessages;
}

export function useI18n() {
  return {
    locale: currentLocale,
    m: messages,
  };
}

export function resolveAutoAcceptRuleName(
  rule: Pick<AutoAcceptRule, "id" | "name">,
  locale?: UiLocale,
): string {
  const ruDefault = ruMessages.defaultRules[rule.id];
  const enDefault = enMessages.defaultRules[rule.id];
  if (
    ruDefault &&
    enDefault &&
    (rule.name === ruDefault || rule.name === enDefault)
  ) {
    return getMessages(locale).defaultRules[rule.id] ?? rule.name;
  }
  return rule.name;
}

export function localizeAutoAcceptRuleName(
  id: string | null | undefined,
  name: string,
  locale?: UiLocale,
): string {
  return id ? resolveAutoAcceptRuleName({ id, name }, locale) : name;
}

export function formatMechanicalSummary(
  summary: MechanicalSummary,
  locale?: UiLocale,
): { headline: string; details: string | null } {
  const msg = getMessages(locale).mechanical;
  switch (summary.category) {
    case "pureFileRename":
      return {
        headline: summary.headline,
        details: msg.pureFileRenameDetails,
      };
    case "formattingOnly":
      return {
        headline:
          summary.occurrences != null
            ? msg.formattingHeadline(summary.occurrences)
            : summary.headline,
        details: msg.formattingDetails,
      };
    case "commentsOnly":
      return {
        headline:
          summary.occurrences != null
            ? msg.commentsHeadline(summary.occurrences)
            : summary.headline,
        details: msg.commentsDetails,
      };
    case "importsOnly":
      return {
        headline:
          summary.importsAdded != null && summary.importsRemoved != null
            ? msg.importsHeadline(summary.importsAdded, summary.importsRemoved)
            : summary.headline,
        details: msg.importsDetails,
      };
    case "symbolRename": {
      if (
        summary.oldSymbol &&
        summary.newSymbol &&
        summary.occurrences != null
      ) {
        const kindKey = summary.symbolKind ?? "symbol";
        const kindLabel = msg.symbolKinds[kindKey] ?? msg.symbolKinds.symbol;
        return {
          headline: msg.symbolRenameHeadline(
            kindLabel,
            summary.oldSymbol,
            summary.newSymbol,
            summary.occurrences,
          ),
          details: msg.symbolRenameDetails,
        };
      }
      return {
        headline: summary.headline,
        details: msg.symbolRenameDetails,
      };
    }
    case "identifierReplace":
      return {
        headline:
          summary.oldSymbol &&
          summary.newSymbol &&
          summary.occurrences != null
            ? msg.identifierReplaceHeadline(
                summary.oldSymbol,
                summary.newSymbol,
                summary.occurrences,
              )
            : summary.headline,
        details: msg.identifierReplaceDetails,
      };
    case "typesOnly":
      return {
        headline:
          summary.occurrences != null
            ? msg.typesHeadline(summary.occurrences)
            : summary.headline,
        details: msg.typesDetails,
      };
  }
}
