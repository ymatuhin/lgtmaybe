import type { ReviewComment } from "../types/ipc";

export function createDraftComment(
  { filePath, startLine, endLine, side, codeSnippet }: Pick<
    ReviewComment, "filePath" | "startLine" | "endLine" | "side" | "codeSnippet"
  >,
  body: string,
): ReviewComment {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: crypto.randomUUID(),
    filePath,
    startLine,
    endLine,
    side,
    codeSnippet,
    body,
    status: "draft",
    createdAt: now,
    updatedAt: now,
  };
}
