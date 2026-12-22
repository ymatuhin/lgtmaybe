import { getMessages } from "../i18n";
import type { ReviewComment, UiLocale } from "../types/ipc";

const EXT_TO_LANG: Record<string, string> = {
  ts: "ts",
  mts: "ts",
  cts: "ts",
  tsx: "tsx",
  js: "js",
  mjs: "js",
  cjs: "js",
  jsx: "jsx",
  vue: "vue",
  rs: "rust",
  py: "python",
  go: "go",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  css: "css",
  scss: "scss",
  html: "html",
  htm: "html",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  md: "markdown",
  markdown: "markdown",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  sql: "sql",
  xml: "xml",
  svg: "xml",
};

function fenceLanguageForPath(filePath: string): string {
  const dotIdx = filePath.lastIndexOf(".");
  if (dotIdx < 0) return "";
  const ext = filePath.slice(dotIdx + 1).toLowerCase();
  return EXT_TO_LANG[ext] ?? "";
}

export function formatDraftCommentsAsMarkdown(
  comments: ReviewComment[],
  repoName: string,
  sourceLabel: string,
  generalNote?: string,
  locale?: UiLocale,
): { markdown: string; draftIds: string[] } {
  const drafts = comments.filter((c) => c.status === "draft");
  if (drafts.length === 0) {
    return { markdown: "", draftIds: [] };
  }

  const msg = getMessages(locale).promptExport;
  const byFile = new Map<string, ReviewComment[]>();
  for (const comment of drafts) {
    const list = byFile.get(comment.filePath) ?? [];
    list.push(comment);
    byFile.set(comment.filePath, list);
  }

  const sections: string[] = [
    msg.mdHeader(repoName, sourceLabel),
    "",
    msg.mdIntro,
    "",
  ];

  const trimmedNote = generalNote?.trim();
  if (trimmedNote) {
    sections.push(trimmedNote);
    sections.push("");
  }

  for (const [filePath, fileComments] of byFile.entries()) {
    sections.push(`## \`${filePath}\``);
    sections.push("");

    const lang = fenceLanguageForPath(filePath);
    const sorted = [...fileComments].sort(
      (a, b) => (a.startLine ?? 0) - (b.startLine ?? 0),
    );

    for (const comment of sorted) {
      const location =
        comment.startLine == null
          ? msg.mdWholeFile
          : comment.endLine != null && comment.endLine !== comment.startLine
            ? msg.mdLines(comment.startLine, comment.endLine)
            : msg.mdLine(comment.startLine);

      sections.push(`### ${location}`);
      if (comment.codeSnippet && comment.codeSnippet.trim().length > 0) {
        sections.push(`\`\`\`${lang}`);
        sections.push(comment.codeSnippet.trimEnd());
        sections.push("```");
      }
      sections.push(comment.body.trim());
      sections.push("");
    }
  }

  return {
    markdown: sections.join("\n").trimEnd() + "\n",
    draftIds: drafts.map((c) => c.id),
  };
}
