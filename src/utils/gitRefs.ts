import type { GitRefEntry } from "../types/ipc";

export function pickDefaultBaseRef(refs: GitRefEntry[]): string {
  return (
    refs.find((r) => r.name === "main" || r.name === "master")?.name ??
    refs[0]?.name ??
    "HEAD~1"
  );
}
