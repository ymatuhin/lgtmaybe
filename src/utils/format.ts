import { getMessages } from "../i18n";
import type { UiLocale } from "../types/ipc";

export function formatBytes(bytes: number, locale?: UiLocale): string {
  const { bytesUnit, kbUnit, mbUnit } = getMessages(locale).common;
  const abs = Math.abs(bytes);
  if (abs < 1024) return `${bytes} ${bytesUnit}`;
  if (abs < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ${kbUnit}`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} ${mbUnit}`;
}
