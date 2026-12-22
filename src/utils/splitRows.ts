import type { DiffLine, SplitRow } from "../types/ipc";

export function buildSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;

  while (i < lines.length) {
    if (lines[i].kind === "context") {
      rows.push({ left: lines[i], right: lines[i] });
      i += 1;
      continue;
    }

    const lefts: DiffLine[] = [];
    const rights: DiffLine[] = [];
    while (i < lines.length && lines[i].kind !== "context") {
      const line = lines[i];
      if (line.oldLineNumber != null && line.newLineNumber == null) {
        lefts.push(line);
      } else if (line.newLineNumber != null && line.oldLineNumber == null) {
        rights.push(line);
      } else {
        lefts.push(line);
        rights.push(line);
      }
      i += 1;
    }

    const maxLen = Math.max(lefts.length, rights.length);
    for (let idx = 0; idx < maxLen; idx++) {
      rows.push({
        left: lefts[idx] ?? null,
        right: rights[idx] ?? null,
      });
    }
  }

  return rows;
}
