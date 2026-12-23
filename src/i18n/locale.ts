import type {
  AiLanguagePreference,
  LanguagePreference,
  UiLocale,
} from "../types/ipc";

// Cyrillic-script and post-Soviet / Russian-adjacent primary language subtags
const RUSSIAN_LIKE_PRIMARY_LANGS = new Set([
  "ru", // Russian
  "be", // Belarusian
  "uk", // Ukrainian
  "kk", // Kazakh
  "ky", // Kyrgyz
  "bg", // Bulgarian
  "sr", // Serbian
  "mk", // Macedonian
  "mn", // Mongolian
  "tg", // Tajik
  "tt", // Tatar
  "ba", // Bashkir
  "cv", // Chuvash
  "ce", // Chechen
  "os", // Ossetic
  "sah", // Sakha (Yakut)
  "kv", // Komi
  "udm", // Udmurt
  "mhr", // Eastern Mari
  "myv", // Erzya
  "ab", // Abkhaz
  "uz", // Uzbek
  "az", // Azerbaijani
  "hy", // Armenian
  "ka", // Georgian
  "tk", // Turkmen
  "mo", // Moldovan (legacy tag)
]);

function extractPrimaryTag(
  languages?: readonly string[] | string | null,
): string {
  if (typeof languages === "string") {
    return languages.trim();
  }
  if (Array.isArray(languages)) {
    return (languages[0] ?? "").trim();
  }
  if (typeof navigator !== "undefined") {
    const first =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages[0]
        : navigator.language;
    return (first ?? "").trim();
  }
  return "";
}

export function detectSystemLocale(
  languages?: readonly string[] | string | null,
): UiLocale {
  const rawTag = extractPrimaryTag(languages);
  if (!rawTag) return "en";

  const parts = rawTag
    .replace(/_/g, "-")
    .split("-")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

  if (parts.length === 0) return "en";

  const primaryLang = parts[0];
  const script = parts.slice(1).find((part) => /^[a-z]{4}$/.test(part));
  const region = parts
    .slice(1)
    .find((part) => /^[a-z]{2}$/.test(part) || /^\d{3}$/.test(part));

  if (script === "cyrl") return "ru";
  if (RUSSIAN_LIKE_PRIMARY_LANGS.has(primaryLang)) return "ru";
  if (primaryLang === "ro" && region === "md") return "ru";

  return "en";
}

export function resolveLocale(
  preference: LanguagePreference,
  languages?: readonly string[] | string | null,
): UiLocale {
  if (preference === "ru" || preference === "en") {
    return preference;
  }
  return detectSystemLocale(languages);
}

export function resolveAiLocale(
  preference: AiLanguagePreference | null | undefined,
  appLocale: UiLocale,
): UiLocale {
  if (preference === "ru" || preference === "en") {
    return preference;
  }
  return appLocale;
}
