import { marked } from "marked";

import { copyTextToClipboard } from "../api/tauri";
import {
  highlightLines,
  isSupportedSyntaxLanguage,
} from "../composables/useSyntaxHighlighter";
import { getMessages } from "../i18n";

export type MarkdownRenderMode = "full" | "compact";

export interface SafeRenderMarkdownOptions {
  mode?: MarkdownRenderMode;
}

export interface HighlightCodeBlocksOptions {
  shikiTheme: string;
  cacheKeyPrefix: string;
  isCancelled?: () => boolean;
}

const ALLOWED_ELEMENTS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "blockquote",
  "pre",
  "code",
  "strong",
  "b",
  "em",
  "i",
  "del",
  "s",
  "mark",
  "kbd",
  "sup",
  "sub",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "input",
  "span",
  "div",
  "details",
  "summary",
];

const ALLOWED_ATTRIBUTES = [
  "href",
  "src",
  "alt",
  "title",
  "class",
  "type",
  "checked",
  "disabled",
  "align",
  "open",
  "start",
];

const SAFE_LANGUAGE_CLASS_RE = /^language-([a-z0-9_+#.-]+)$/i;
const GITHUB_ALERT_RE =
  /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*(?:\r?\n|$))/i;

const MAX_HIGHLIGHT_LINES = 500;
const MAX_HIGHLIGHT_CHARS = 32 * 1024;
const COPY_FEEDBACK_MS = 1500;

const LANGUAGE_ALIASES: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  py: "python",
  rb: "ruby",
  rs: "rust",
  yml: "yaml",
  md: "markdown",
  dockerfile: "docker",
  cs: "csharp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  h: "c",
  hpp: "cpp",
  kt: "kotlin",
  kts: "kotlin",
  objc: "objective-c",
  "obj-c": "objective-c",
  makefile: "make",
  mk: "make",
  ps1: "powershell",
  pwsh: "powershell",
  tf: "terraform",
  tfvars: "hcl",
  gql: "graphql",
  tex: "latex",
  env: "dotenv",
  svg: "xml",
  xhtml: "xml",
  plist: "xml",
  patch: "diff",
  cmd: "bat",
  nu: "nushell",
};

const LANGUAGE_LABELS: Record<string, string> = {
  typescript: "TypeScript",
  tsx: "TSX",
  javascript: "JavaScript",
  jsx: "JSX",
  vue: "Vue",
  svelte: "Svelte",
  astro: "Astro",
  rust: "Rust",
  python: "Python",
  go: "Go",
  java: "Java",
  kotlin: "Kotlin",
  swift: "Swift",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  html: "HTML",
  xml: "XML",
  json: "JSON",
  jsonc: "JSONC",
  json5: "JSON5",
  yaml: "YAML",
  toml: "TOML",
  markdown: "Markdown",
  mdx: "MDX",
  bash: "Shell",
  fish: "Fish",
  powershell: "PowerShell",
  sql: "SQL",
  graphql: "GraphQL",
  diff: "Diff",
  docker: "Dockerfile",
  make: "Makefile",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  php: "PHP",
  ruby: "Ruby",
  mermaid: "Mermaid",
};

type AlertKind = "note" | "tip" | "important" | "warning" | "caution";

const ALERT_ICON_PATHS: Record<AlertKind, string> = {
  note: "M12 16v-4m0-4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  tip: "M9 18h6m-5 3h4M12 3a6 6 0 0 0-3.7 10.7c.7.6 1.2 1.4 1.3 2.3h4.8c.1-.9.6-1.7 1.3-2.3A6 6 0 0 0 12 3Z",
  important: "M12 8v4m0 4h.01M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4V5Z",
  warning: "M12 9v4m0 4h.01M10.3 3.8 2.6 17.2A1.8 1.8 0 0 0 4.2 20h15.6a1.8 1.8 0 0 0 1.6-2.8L13.7 3.8a1.9 1.9 0 0 0-3.4 0Z",
  caution: "M12 8v4m0 4h.01M7.9 3h8.2L21 7.9v8.2L16.1 21H7.9L3 16.1V7.9L7.9 3Z",
};

const COPY_ICON_PATH =
  "M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM5 16q-2 0-2-2V5q0-2 2-2h9q2 0 2 2";
const CHECK_ICON_PATH = "m4 12 5 5L20 6";

type DomPurifyInstance = typeof import("dompurify")["default"];
let domPurifyPromise: Promise<DomPurifyInstance> | null = null;

function loadDomPurify(): Promise<DomPurifyInstance> {
  domPurifyPromise ??= import("dompurify").then((mod) => {
    const raw = (mod.default ?? mod) as unknown as DomPurifyInstance &
      ((win: Window) => DomPurifyInstance);
    return typeof raw.sanitize === "function" ? raw : raw(window);
  });
  return domPurifyPromise;
}

function isSafeUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return false;
  }
  if (/^[/\\]{2}/.test(trimmed)) {
    return false;
  }
  if (trimmed.startsWith("#")) {
    return true;
  }
  try {
    const parsed = new URL(trimmed, "https://example.invalid");
    if (
      trimmed.startsWith("/") ||
      trimmed.startsWith("./") ||
      trimmed.startsWith("../")
    ) {
      return parsed.origin === "https://example.invalid";
    }
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

function createIconSvg(pathData: string, size = 14): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", pathData);
  svg.append(path);
  return svg;
}

export function normalizeCodeLanguage(raw: string): string {
  const lower = raw.trim().toLowerCase();
  return LANGUAGE_ALIASES[lower] ?? lower;
}

function formatLanguageLabel(rawLang: string): string {
  const normalized = normalizeCodeLanguage(rawLang);
  return LANGUAGE_LABELS[normalized] ?? rawLang;
}

export interface SanitizeMarkdownHtmlOptions {
  mode?: MarkdownRenderMode;
  preserveClassPrefix?: string;
}

function scrubUntrustedClasses(
  container: HTMLElement,
  preserveClassPrefix?: string,
) {
  for (const node of container.querySelectorAll<HTMLElement>("[class]")) {
    const kept: string[] = [];
    if (node.tagName === "CODE" && node.parentElement?.tagName === "PRE") {
      const safeLangClass = Array.from(node.classList).find((cls) =>
        SAFE_LANGUAGE_CLASS_RE.test(cls),
      );
      if (safeLangClass) kept.push(safeLangClass);
    }
    if (preserveClassPrefix) {
      for (const cls of node.classList) {
        if (cls.startsWith(preserveClassPrefix)) {
          kept.push(cls);
        }
      }
    }
    if (kept.length > 0) {
      node.className = kept.join(" ");
    } else {
      node.removeAttribute("class");
    }
  }
}

function trimLeadingCheckboxSpace(checkbox: HTMLInputElement) {
  const next = checkbox.nextSibling;
  if (next && next.nodeType === Node.TEXT_NODE && next.nodeValue) {
    next.nodeValue = next.nodeValue.replace(/^[ \t]+/, "");
  }
}

function findDirectTaskListItem(
  checkbox: HTMLInputElement,
): HTMLLIElement | null {
  const parent = checkbox.parentElement;
  if (!parent) return null;
  if (parent.tagName === "LI" && parent.firstElementChild === checkbox) {
    return parent as HTMLLIElement;
  }
  if (
    parent.tagName === "P" &&
    parent.firstElementChild === checkbox &&
    parent.parentElement?.tagName === "LI" &&
    parent.parentElement.firstElementChild === parent
  ) {
    return parent.parentElement as HTMLLIElement;
  }
  return null;
}

function scrubRenderedLinksAndInputs(container: HTMLElement) {
  for (const anchor of container.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const rawHref = anchor.getAttribute("href") ?? "";
    const trimmed = rawHref.trim();
    const isNavigableExternalOrAnchor =
      /^(https?:|mailto:)/i.test(trimmed) || trimmed.startsWith("#");
    if (!isSafeUrl(rawHref) || !isNavigableExternalOrAnchor) {
      if (isSafeUrl(rawHref) && trimmed && !anchor.getAttribute("title")) {
        anchor.setAttribute("title", trimmed);
      }
      anchor.removeAttribute("href");
    } else if (/^https?:/i.test(trimmed)) {
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    }
  }
  for (const img of container.querySelectorAll<HTMLImageElement>("img[src]")) {
    const src = img.getAttribute("src") ?? "";
    if (!isSafeUrl(src)) {
      img.removeAttribute("src");
    }
  }
  for (const input of container.querySelectorAll<HTMLInputElement>("input")) {
    if (input.getAttribute("type")?.toLowerCase() !== "checkbox") {
      input.remove();
      continue;
    }
    input.disabled = true;
    const taskItem = findDirectTaskListItem(input);
    if (taskItem) {
      input.classList.add("md-task-checkbox");
      taskItem.classList.add("md-task-item");
      if (input.checked) {
        taskItem.classList.add("md-task-checked");
      }
      trimLeadingCheckboxSpace(input);
    }
  }
}

function getAlertTitle(kind: AlertKind): string {
  const md = getMessages().markdownDiff;
  switch (kind) {
    case "note":
      return md.alertNote;
    case "tip":
      return md.alertTip;
    case "important":
      return md.alertImportant;
    case "warning":
      return md.alertWarning;
    case "caution":
      return md.alertCaution;
  }
}

function enhanceGitHubAlerts(container: HTMLElement) {
  for (const blockquote of container.querySelectorAll("blockquote")) {
    const firstEl = blockquote.firstElementChild;
    if (!firstEl || firstEl.tagName !== "P") continue;
    const firstNode = firstEl.firstChild;
    if (!firstNode || firstNode.nodeType !== Node.TEXT_NODE || !firstNode.nodeValue) {
      continue;
    }
    const match = firstNode.nodeValue.match(GITHUB_ALERT_RE);
    if (!match) continue;

    const kind = match[1].toLowerCase() as AlertKind;
    const remainder = firstNode.nodeValue.slice(match[0].length);
    firstNode.nodeValue = remainder;

    if (remainder === "" && firstNode.nextSibling?.nodeName === "BR") {
      firstNode.nextSibling.remove();
    }
    const removedEmptyLead =
      firstEl.childElementCount === 0 &&
      (firstEl.textContent ?? "").trim() === "";
    const transferredClasses = removedEmptyLead
      ? Array.from(firstEl.classList)
      : [];
    if (removedEmptyLead) {
      firstEl.remove();
    }

    blockquote.classList.add("md-alert", `md-alert-${kind}`);
    const title = document.createElement("div");
    title.className = "md-alert-title";
    if (transferredClasses.length > 0) {
      title.classList.add(...transferredClasses);
    }
    const label = document.createElement("span");
    label.textContent = getAlertTitle(kind);
    title.append(createIconSvg(ALERT_ICON_PATHS[kind], 15), label);
    blockquote.prepend(title);
  }
}

function wrapRenderedTables(container: HTMLElement) {
  for (const table of container.querySelectorAll("table")) {
    if (table.parentElement?.classList.contains("md-table-wrapper")) continue;
    const wrapper = document.createElement("div");
    wrapper.className = "md-table-wrapper";
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", getMessages().common.tableAriaLabel);
    table.replaceWith(wrapper);
    wrapper.append(table);
  }
}

function extractRawCodeLanguage(codeEl: HTMLElement): string | null {
  for (const cls of codeEl.classList) {
    const match = cls.match(SAFE_LANGUAGE_CLASS_RE);
    if (match) return match[1];
  }
  return null;
}

function enhanceCodeBlocks(container: HTMLElement) {
  const md = getMessages().markdownDiff;
  let codeBlockIndex = 0;
  for (const pre of container.querySelectorAll("pre")) {
    if (pre.parentElement?.classList.contains("md-code-block")) continue;
    const codeEl =
      pre.firstElementChild?.tagName === "CODE"
        ? (pre.firstElementChild as HTMLElement)
        : null;
    if (codeEl) {
      codeEl.dataset.codeBlockId = String(codeBlockIndex++);
    }
    const rawLang = codeEl ? extractRawCodeLanguage(codeEl) : null;

    const wrapper = document.createElement("div");
    wrapper.className = "md-code-block";

    const header = document.createElement("div");
    header.className = "md-code-header";

    const langSpan = document.createElement("span");
    langSpan.className = "md-code-lang";
    langSpan.textContent = rawLang ? formatLanguageLabel(rawLang) : "";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "md-code-copy";
    copyBtn.setAttribute("aria-label", md.copyCodeAria);
    const copyLabel = document.createElement("span");
    copyLabel.textContent = md.copyCode;
    copyBtn.append(createIconSvg(COPY_ICON_PATH, 13), copyLabel);

    let resetTimer: ReturnType<typeof setTimeout> | null = null;
    let copySeq = 0;
    copyBtn.addEventListener("click", () => {
      const rawText = (codeEl ?? pre).textContent ?? "";
      const seq = ++copySeq;
      if (resetTimer !== null) {
        clearTimeout(resetTimer);
        resetTimer = null;
      }
      void copyTextToClipboard(rawText).then(
        () => {
          if (seq !== copySeq) return;
          copyBtn.classList.remove("is-error");
          copyBtn.classList.add("is-copied");
          copyBtn.replaceChildren(
            createIconSvg(CHECK_ICON_PATH, 13),
            Object.assign(document.createElement("span"), {
              textContent: md.copiedCode,
            }),
          );
          resetTimer = setTimeout(() => {
            if (seq !== copySeq) return;
            resetTimer = null;
            copyBtn.classList.remove("is-copied");
            copyBtn.replaceChildren(
              createIconSvg(COPY_ICON_PATH, 13),
              Object.assign(document.createElement("span"), {
                textContent: md.copyCode,
              }),
            );
          }, COPY_FEEDBACK_MS);
        },
        () => {
          if (seq !== copySeq) return;
          copyBtn.classList.remove("is-copied");
          copyBtn.classList.add("is-error");
          copyBtn.replaceChildren(
            createIconSvg(COPY_ICON_PATH, 13),
            Object.assign(document.createElement("span"), {
              textContent: md.copyCodeFailed,
            }),
          );
          resetTimer = setTimeout(() => {
            if (seq !== copySeq) return;
            resetTimer = null;
            copyBtn.classList.remove("is-error");
            copyBtn.replaceChildren(
              createIconSvg(COPY_ICON_PATH, 13),
              Object.assign(document.createElement("span"), {
                textContent: md.copyCode,
              }),
            );
          }, COPY_FEEDBACK_MS);
        },
      );
    });

    header.append(langSpan, copyBtn);
    pre.replaceWith(wrapper);
    wrapper.append(header, pre);
  }
}

interface CodeDiffMarkRange {
  start: number;
  end: number;
  className: string;
}

function collectCodeDiffMarkRanges(codeEl: HTMLElement): CodeDiffMarkRange[] {
  const ranges: CodeDiffMarkRange[] = [];
  let offset = 0;
  const walker = document.createTreeWalker(codeEl, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode() as Text | null;
  while (node) {
    const len = node.nodeValue?.length ?? 0;
    if (len > 0) {
      const mark = node.parentElement?.closest<HTMLElement>(
        "mark.md-diff-span-add, mark.md-diff-span-del",
      );
      if (mark) {
        const className = mark.classList.contains("md-diff-span-del")
          ? "md-diff-span-del"
          : "md-diff-span-add";
        const prev = ranges[ranges.length - 1];
        if (prev && prev.end === offset && prev.className === className) {
          prev.end = offset + len;
        } else {
          ranges.push({ start: offset, end: offset + len, className });
        }
      }
      offset += len;
    }
    node = walker.nextNode() as Text | null;
  }
  return ranges;
}

function appendCodeSlice(
  parent: DocumentFragment,
  text: string,
  color: string | undefined,
  markClass: string | null,
) {
  if (!text) return;
  let leaf: Node;
  if (color) {
    const span = document.createElement("span");
    span.style.color = color;
    span.textContent = text;
    leaf = span;
  } else {
    leaf = document.createTextNode(text);
  }
  if (markClass) {
    const mark = document.createElement("mark");
    mark.className = markClass;
    mark.append(leaf);
    parent.append(mark);
  } else {
    parent.append(leaf);
  }
}

export async function highlightRenderedCodeBlocks(
  container: HTMLElement,
  options: HighlightCodeBlocksOptions,
): Promise<void> {
  const { shikiTheme, cacheKeyPrefix, isCancelled } = options;
  const codeEls = Array.from(
    container.querySelectorAll<HTMLElement>("pre > code[class]"),
  );
  if (codeEls.length === 0) return;

  await Promise.all(
    codeEls.map(async (codeEl, index) => {
      if (codeEl.dataset.shikiTheme === shikiTheme) return;
      const rawLang = extractRawCodeLanguage(codeEl);
      if (!rawLang) return;
      const language = normalizeCodeLanguage(rawLang);
      if (!isSupportedSyntaxLanguage(language)) return;

      const text = codeEl.textContent ?? "";
      if (text.length === 0 || text.length > MAX_HIGHLIGHT_CHARS) return;

      const lines = text.split("\n");
      if (lines.length > MAX_HIGHLIGHT_LINES) return;

      const markRanges = collectCodeDiffMarkRanges(codeEl);
      const blockKey = codeEl.dataset.codeBlockId ?? String(index);
      const tokensByLine = await highlightLines(
        `md:${cacheKeyPrefix}:${blockKey}`,
        lines,
        language,
        shikiTheme,
      );
      if (isCancelled?.() || !codeEl.isConnected) return;

      const frag = document.createDocumentFragment();
      let charCursor = 0;
      let markIdx = 0;

      const emitSegment = (segmentText: string, color: string | undefined) => {
        if (!segmentText) return;
        const segStart = charCursor;
        const segEnd = segStart + segmentText.length;
        charCursor = segEnd;

        if (markRanges.length === 0) {
          appendCodeSlice(frag, segmentText, color, null);
          return;
        }

        let pos = segStart;
        while (pos < segEnd) {
          while (markIdx < markRanges.length && markRanges[markIdx].end <= pos) {
            markIdx++;
          }
          const active = markRanges[markIdx];
          if (!active || active.start >= segEnd) {
            appendCodeSlice(
              frag,
              segmentText.slice(pos - segStart),
              color,
              null,
            );
            break;
          }
          if (active.start > pos) {
            const nextPos = Math.min(active.start, segEnd);
            appendCodeSlice(
              frag,
              segmentText.slice(pos - segStart, nextPos - segStart),
              color,
              null,
            );
            pos = nextPos;
            continue;
          }
          const nextPos = Math.min(active.end, segEnd);
          appendCodeSlice(
            frag,
            segmentText.slice(pos - segStart, nextPos - segStart),
            color,
            active.className,
          );
          pos = nextPos;
        }
      };

      for (let lineIdx = 0; lineIdx < tokensByLine.length; lineIdx++) {
        if (lineIdx > 0) {
          emitSegment("\n", undefined);
        }
        const lineTokens = tokensByLine[lineIdx];
        for (const tok of lineTokens) {
          if (!tok.content) continue;
          emitSegment(tok.content, tok.color);
        }
      }
      codeEl.replaceChildren(frag);
      codeEl.dataset.shikiTheme = shikiTheme;
    }),
  );
}

export async function sanitizeMarkdownHtml(
  rawHtml: string,
  isCancelled?: () => boolean,
  options?: SanitizeMarkdownHtmlOptions,
): Promise<HTMLDivElement | null> {
  const mode = options?.mode ?? "full";
  const tmp = document.createElement("div");

  if ("setHTML" in Element.prototype) {
    (
      tmp as unknown as {
        setHTML: (
          html: string,
          opts?: { sanitizer?: { elements: string[]; attributes: string[] } },
        ) => void;
      }
    ).setHTML(rawHtml, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRIBUTES,
      },
    });
  } else {
    const DOMPurify = await loadDomPurify();
    if (isCancelled?.()) return null;
    const fragment = DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS: [...ALLOWED_ELEMENTS, "#text"],
      ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      KEEP_CONTENT: false,
      RETURN_DOM_FRAGMENT: true,
    });
    if (fragment) {
      tmp.replaceChildren(fragment);
    }
  }

  if (isCancelled?.()) return null;
  scrubUntrustedClasses(tmp, options?.preserveClassPrefix);
  scrubRenderedLinksAndInputs(tmp);
  enhanceGitHubAlerts(tmp);
  wrapRenderedTables(tmp);
  if (mode === "full") {
    enhanceCodeBlocks(tmp);
  }
  return tmp;
}

export async function safeRenderMarkdown(
  el: HTMLElement,
  markdown: string,
  isCancelled?: () => boolean,
  options?: SafeRenderMarkdownOptions,
): Promise<void> {
  const rawHtml = marked.parse(markdown, {
    gfm: true,
    breaks: false,
    async: false,
  }) as string;

  const tmp = await sanitizeMarkdownHtml(rawHtml, isCancelled, {
    mode: options?.mode,
  });
  if (!tmp || isCancelled?.()) return;
  el.replaceChildren(...tmp.childNodes);
}
