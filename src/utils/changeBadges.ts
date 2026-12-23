import type { ChangeBadge, DiffFileEntry } from "../types/ipc";

type FileBadge = ChangeBadge | "renameWithEdits" | "deletionsOnly" | "migration" | "configuration";

export function changeBadges(entry: DiffFileEntry) {
  const { path, status, mechanical, additions, deletions } = entry;
  const badges: FileBadge[] = [];
  if (entry.changeBadge) badges.push(entry.changeBadge);
  if (status === "renamed" && mechanical?.category !== "pureFileRename") {
    badges.push("renameWithEdits");
  }
  if (status === "modified" && additions === 0 && deletions > 0) {
    badges.push("deletionsOnly");
  }
  if (/(^|\/)(migrations?|db\/migrate)\/|(^|\/)schema\.prisma$/i.test(path)) {
    badges.push("migration");
  } else if (/(^|\/)(\.github\/workflows\/|\.gitlab-ci\.ya?ml$|[^/]+\.config\.[^/]+$|tsconfig(\.[^/]+)?\.json$|\.env(\.[^/]+)?$|Dockerfile$)/i.test(path)) {
    badges.push("configuration");
  }
  return badges;
}

export interface ReplacementGroup {
  label: string;
  title: string;
  paths: string[];
}

export function groupReplacements(entries: DiffFileEntry[]) {
  const groups = new Map<string, string[]>();
  for (const { path, status, mechanical, reviewStatus } of entries) {
    if (status !== "modified" || reviewStatus === "reviewed") continue;
    if (mechanical?.category !== "identifierReplace" && mechanical?.category !== "symbolRename") continue;
    const { oldSymbol, newSymbol } = mechanical;
    if (!oldSymbol || !newSymbol) continue;
    const label = `${oldSymbol} → ${newSymbol}`;
    const paths = groups.get(label) ?? [];
    paths.push(path);
    groups.set(label, paths);
  }

  const byPath = new Map<string, ReplacementGroup>();
  for (const [label, paths] of groups) {
    if (paths.length < 2) continue;
    const preview = paths.slice(0, 5);
    if (paths.length > preview.length) preview.push(`+${paths.length - preview.length}`);
    const group = { label, paths, title: [label, ...preview].join("\n") };
    for (const path of paths) byPath.set(path, group);
  }
  return byPath;
}
