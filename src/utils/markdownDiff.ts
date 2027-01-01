import { marked, type Renderer, type Token, type Tokens } from "marked";

import { getMessages } from "../i18n";
import type { DiffHunk } from "../types/ipc";
import {
  sanitizeMarkdownHtml,
  type MarkdownRenderMode,
} from "./markdownPreview";

interface LineRange {
  minLine: number;
  maxLine: number;
}

interface DiffChangeRegion {
  before: LineRange | null;
  after: LineRange | null;
}

interface DiffChangeData {
  changedBeforeLines: Set<number>;
  changedAfterLines: Set<number>;
  regions: DiffChangeRegion[];
}

interface RegisteredBlock {
  minLine: number;
  maxLine: number;
  isListLead?: boolean;
  isBlockquote?: boolean;
  rangeOnly?: boolean;
}

interface TrackedBlock {
  el: HTMLElement;
  minLine: number;
  maxLine: number;
  isPre: boolean;
}

interface DocumentHeading {
  line: number;
  text: string;
}

interface RenderedTrackedDocument {
  container: HTMLDivElement;
  blocks: TrackedBlock[];
  elementRanges: WeakMap<HTMLElement, LineRange>;
  headings: DocumentHeading[];
  totalLines: number;
}

interface WordToken {
  key: string;
  start: number;
  end: number;
  isWhitespace: boolean;
  isWord: boolean;
}

interface CharRange {
  start: number;
  end: number;
}

interface TextSegment {
  node: Text | null;
  start: number;
  end: number;
}

interface ExtractedBlockText {
  text: string;
  segments: TextSegment[];
  tokens: WordToken[];
}

export interface MarkdownListGroup {
  listId: number;
  tag: "ul" | "ol";
  itemNumber: number;
}

export interface MarkdownDiffBlockUnit {
  minLine: number;
  maxLine: number;
  el: HTMLElement;
  listGroup?: MarkdownListGroup;
  isChanged: boolean;
  headingText?: string;
}

export interface MarkdownDiffRow {
  id: string;
  kind: "context" | "change";
  beforeUnits: MarkdownDiffBlockUnit[];
  afterUnits: MarkdownDiffBlockUnit[];
}

export interface MarkdownDiffBandSection {
  kind: "band";
  id: string;
  rows: MarkdownDiffRow[];
}

export interface MarkdownDiffGapSection {
  kind: "gap";
  id: string;
  beforeUnits: MarkdownDiffBlockUnit[];
  afterUnits: MarkdownDiffBlockUnit[];
  hiddenLineCount: number;
  contextHeader: string | null;
  allowDown: boolean;
  allowUp: boolean;
  isHunkAnchor: boolean;
}

export type MarkdownDiffSection =
  | MarkdownDiffBandSection
  | MarkdownDiffGapSection;

export interface BuildMarkdownDiffOptions {
  beforeMarkdown: string;
  afterMarkdown: string;
  hunks: DiffHunk[];
  includeBefore: boolean;
  includeAfter: boolean;
  isCancelled?: () => boolean;
}

export interface MarkdownDiffBuildResult {
  sections: MarkdownDiffSection[];
  reapplyBefore: () => void;
  reapplyAfter: () => void;
}

const BLOCK_TOKEN_TYPES = new Set([
  "list",
  "paragraph",
  "code",
  "blockquote",
  "table",
  "heading",
  "hr",
]);

const NON_WRAPPABLE_PARENTS = new Set([
  "TR",
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "UL",
  "OL",
]);

const MIN_PAIR_SIMILARITY = 0.3;
const MAX_LCS_CELLS = 200_000;
const WORD_TOKEN_RE = /[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu;
const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}_]/u;

let renderNonceCounter = 0;

function countNewlines(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

function countLeadingNewlines(text: string): number {
  let count = 0;
  while (count < text.length && text.charCodeAt(count) === 10) {
    count++;
  }
  return count;
}

function expandRange(range: LineRange | null, line: number): LineRange {
  if (!range) return { minLine: line, maxLine: line };
  return {
    minLine: Math.min(range.minLine, line),
    maxLine: Math.max(range.maxLine, line),
  };
}

function rangesOverlap(a: LineRange, b: LineRange): boolean {
  return a.minLine <= b.maxLine && b.minLine <= a.maxLine;
}

function hasChangedLineInRange(
  range: LineRange,
  changedLines: Set<number>,
): boolean {
  for (let line = range.minLine; line <= range.maxLine; line++) {
    if (changedLines.has(line)) return true;
  }
  return false;
}

function extractDiffChangeData(hunks: DiffHunk[]): DiffChangeData {
  const changedBeforeLines = new Set<number>();
  const changedAfterLines = new Set<number>();
  const regions: DiffChangeRegion[] = [];

  for (const hunk of hunks) {
    let current: DiffChangeRegion | null = null;

    for (const line of hunk.lines) {
      if (line.kind === "context") {
        if (current) {
          regions.push(current);
          current = null;
        }
        continue;
      }

      current ??= { before: null, after: null };

      if (line.oldLineNumber != null) {
        changedBeforeLines.add(line.oldLineNumber);
        current.before = expandRange(current.before, line.oldLineNumber);
      }
      if (line.newLineNumber != null) {
        changedAfterLines.add(line.newLineNumber);
        current.after = expandRange(current.after, line.newLineNumber);
      }
    }

    if (current) {
      regions.push(current);
    }
  }

  return { changedBeforeLines, changedAfterLines, regions };
}

function indexTokenLineRanges(
  tokens: Token[],
  startLine: number,
  ranges: WeakMap<object, LineRange>,
): void {
  let line = startLine;

  for (const token of tokens) {
    const raw = token.raw ?? "";
    const totalNewlines = countNewlines(raw);
    const leadingNewlines = countLeadingNewlines(raw);
    const trimmed = raw.replace(/\n+$/, "");
    const minLine = line + leadingNewlines;
    const maxLine = Math.max(minLine, line + countNewlines(trimmed));

    ranges.set(token, { minLine, maxLine });

    if (token.type === "list") {
      indexTokenLineRanges((token as Tokens.List).items, line, ranges);
    } else if (token.type === "list_item") {
      const item = token as Tokens.ListItem;
      if (item.tokens?.length) {
        indexTokenLineRanges(item.tokens, line, ranges);
      }
    } else if (token.type === "blockquote") {
      const quote = token as Tokens.Blockquote;
      if (quote.tokens?.length) {
        indexTokenLineRanges(quote.tokens, line, ranges);
      }
    }

    line += totalNewlines;
  }
}

function injectClassIntoOpeningTag(html: string, className: string): string {
  return html.replace(
    /^<([a-z0-9]+)([^>]*)>/i,
    (_match, tag: string, attrs: string) => {
      if (/\bclass="/i.test(attrs)) {
        return `<${tag}${attrs.replace(/\bclass="/i, `class="${className} `)}>`;
      }
      return `<${tag} class="${className}"${attrs}>`;
    },
  );
}

function createTrackingRenderer(
  tokenRanges: WeakMap<object, LineRange>,
  noncePrefix: string,
  registeredBlocks: RegisteredBlock[],
): Renderer {
  const register = (
    range: LineRange | undefined,
    extra?: Pick<RegisteredBlock, "isListLead" | "isBlockquote" | "rangeOnly">,
  ): string | null => {
    if (!range) return null;
    const id = registeredBlocks.length;
    registeredBlocks.push({
      minLine: range.minLine,
      maxLine: range.maxLine,
      ...extra,
    });
    return `${noncePrefix}${id}`;
  };

  class TrackingRenderer extends marked.Renderer {
    override heading(token: Tokens.Heading): string {
      const html = super.heading(token);
      const cls = register(tokenRanges.get(token));
      return cls ? injectClassIntoOpeningTag(html, cls) : html;
    }

    override paragraph(token: Tokens.Paragraph): string {
      const html = super.paragraph(token);
      const cls = register(tokenRanges.get(token));
      return cls ? injectClassIntoOpeningTag(html, cls) : html;
    }

    override code(token: Tokens.Code): string {
      const html = super.code(token);
      const cls = register(tokenRanges.get(token));
      return cls ? injectClassIntoOpeningTag(html, cls) : html;
    }

    override blockquote(token: Tokens.Blockquote): string {
      const html = super.blockquote(token);
      const cls = register(tokenRanges.get(token), { isBlockquote: true });
      return cls ? injectClassIntoOpeningTag(html, cls) : html;
    }

    override hr(token: Tokens.Hr): string {
      const html = super.hr(token);
      const cls = register(tokenRanges.get(token));
      return cls ? injectClassIntoOpeningTag(html, cls) : html;
    }

    override list(token: Tokens.List): string {
      const html = super.list(token);
      const cls = register(tokenRanges.get(token), { rangeOnly: true });
      return cls ? injectClassIntoOpeningTag(html, cls) : html;
    }

    override listitem(item: Tokens.ListItem): string {
      const hasNestedBlock = item.tokens.some((child) =>
        BLOCK_TOKEN_TYPES.has(child.type),
      );
      if (!hasNestedBlock) {
        const html = super.listitem(item);
        const cls = register(tokenRanges.get(item));
        return cls ? injectClassIntoOpeningTag(html, cls) : html;
      }

      let body = "";
      for (let i = 0; i < item.tokens.length; i++) {
        const child = item.tokens[i];
        const next = item.tokens[i + 1];

        if (child.type === "checkbox" && next?.type === "text") {
          const leadCls = register(tokenRanges.get(next), { isListLead: true });
          const checkboxHtml = this.checkbox(child as Tokens.Checkbox);
          const textHtml = this.text(next as Tokens.Text);
          body += leadCls
            ? `<p class="${leadCls}">${checkboxHtml}${textHtml}</p>\n`
            : `<p>${checkboxHtml}${textHtml}</p>\n`;
          i++;
          continue;
        }

        if (child.type === "text") {
          const leadCls = register(tokenRanges.get(child), {
            isListLead: true,
          });
          body += leadCls
            ? `<p class="${leadCls}">${this.text(child as Tokens.Text)}</p>\n`
            : `<p>${this.text(child as Tokens.Text)}</p>\n`;
          continue;
        }

        body += this.parser.parse([child]);
      }

      const liCls = register(tokenRanges.get(item), { rangeOnly: true });
      return liCls ? `<li class="${liCls}">${body}</li>\n` : `<li>${body}</li>\n`;
    }

    override table(token: Tokens.Table): string {
      const range = tokenRanges.get(token);
      let headerCells = "";
      for (const cell of token.header) {
        headerCells += this.tablecell(cell);
      }

      const headerCls = range
        ? register({
            minLine: range.minLine,
            maxLine: Math.min(range.minLine + 1, range.maxLine),
          })
        : null;
      const headerRow = headerCls
        ? `<tr class="${headerCls}">\n${headerCells}</tr>\n`
        : this.tablerow({ text: headerCells });

      let bodyRows = "";
      for (let rowIdx = 0; rowIdx < token.rows.length; rowIdx++) {
        let rowCells = "";
        for (const cell of token.rows[rowIdx]) {
          rowCells += this.tablecell(cell);
        }
        const rowLine = range ? range.minLine + 2 + rowIdx : null;
        const rowCls =
          rowLine != null
            ? register({ minLine: rowLine, maxLine: rowLine })
            : null;
        bodyRows += rowCls
          ? `<tr class="${rowCls}">\n${rowCells}</tr>\n`
          : this.tablerow({ text: rowCells });
      }

      const bodyHtml = bodyRows ? `<tbody>${bodyRows}</tbody>` : "";
      const tableCls = register(range, { rangeOnly: true });
      const tableOpen = tableCls ? `<table class="${tableCls}">` : "<table>";
      return `${tableOpen}\n<thead>\n${headerRow}</thead>\n${bodyHtml}</table>\n`;
    }
  }

  return new TrackingRenderer();
}

async function renderTrackedMarkdown(
  markdown: string,
  mode: MarkdownRenderMode,
  isCancelled?: () => boolean,
): Promise<RenderedTrackedDocument | null> {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const totalLines = countNewlines(normalized) + 1;
  const tokens = marked.lexer(normalized, { gfm: true, breaks: false });
  const tokenRanges = new WeakMap<object, LineRange>();
  indexTokenLineRanges(tokens, 1, tokenRanges);

  const headings: DocumentHeading[] = [];
  for (const token of tokens) {
    if (token.type === "heading") {
      const heading = token as Tokens.Heading;
      const range = tokenRanges.get(token);
      if (range) {
        headings.push({
          line: range.minLine,
          text: `${"#".repeat(heading.depth)} ${heading.text.trim()}`,
        });
      }
    }
  }

  const noncePrefix = `md-blk-${++renderNonceCounter}-${Math.random().toString(36).slice(2, 8)}-`;
  const registeredBlocks: RegisteredBlock[] = [];
  const renderer = createTrackingRenderer(
    tokenRanges,
    noncePrefix,
    registeredBlocks,
  );

  const rawHtml = marked.parser(tokens, {
    renderer,
    gfm: true,
    breaks: false,
  });

  const container = await sanitizeMarkdownHtml(rawHtml, isCancelled, {
    mode,
    preserveClassPrefix: noncePrefix,
  });
  if (!container || isCancelled?.()) return null;

  const blocksById = new Map<number, TrackedBlock>();
  const elementRanges = new WeakMap<HTMLElement, LineRange>();

  for (const el of container.querySelectorAll<HTMLElement>("[class]")) {
    let matchedId: number | null = null;
    for (const cls of Array.from(el.classList)) {
      if (cls.startsWith(noncePrefix)) {
        const parsed = Number.parseInt(cls.slice(noncePrefix.length), 10);
        if (Number.isInteger(parsed)) {
          matchedId = parsed;
        }
        el.classList.remove(cls);
      }
    }

    if (matchedId != null && matchedId < registeredBlocks.length) {
      const meta = registeredBlocks[matchedId];
      elementRanges.set(el, { minLine: meta.minLine, maxLine: meta.maxLine });

      if (meta.rangeOnly) {
        // Structural container range only; not a highlightable leaf block.
      } else if (meta.isBlockquote) {
        if (el.classList.contains("md-alert")) {
          const titleEl = el.querySelector<HTMLElement>(":scope > .md-alert-title");
          if (titleEl) {
            blocksById.set(matchedId, {
              el: titleEl,
              minLine: meta.minLine,
              maxLine: meta.minLine,
              isPre: false,
            });
          }
        }
      } else {
        if (meta.isListLead) {
          el.classList.add("md-list-lead");
        }
        blocksById.set(matchedId, {
          el,
          minLine: meta.minLine,
          maxLine: meta.maxLine,
          isPre: el.tagName === "PRE",
        });
      }
    }

    if (el.classList.length === 0) {
      el.removeAttribute("class");
    }
  }

  for (const wrapper of container.querySelectorAll<HTMLElement>(".md-code-block")) {
    const pre = Array.from(wrapper.children).find(
      (node): node is HTMLElement => node.tagName === "PRE",
    );
    const range = pre ? elementRanges.get(pre) : undefined;
    if (range) {
      elementRanges.set(wrapper, range);
    }
  }

  for (const wrapper of container.querySelectorAll<HTMLElement>(".md-table-wrapper")) {
    const table = Array.from(wrapper.children).find(
      (node): node is HTMLElement => node.tagName === "TABLE",
    );
    const range = table ? elementRanges.get(table) : undefined;
    if (range) {
      elementRanges.set(wrapper, range);
    }
  }

  const blocks: TrackedBlock[] = [];
  for (let id = 0; id < registeredBlocks.length; id++) {
    const block = blocksById.get(id);
    if (block) blocks.push(block);
  }

  return { container, blocks, elementRanges, headings, totalLines };
}

function collectElementText(el: HTMLElement): {
  text: string;
  segments: TextSegment[];
} {
  const segments: TextSegment[] = [];
  let text = "";
  let prevCell: Element | null = null;

  const walker = document.createTreeWalker(
    el,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );
  let node = walker.nextNode();

  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if ((node as Element).tagName === "BR") {
        const sepStart = text.length;
        text += "\n";
        segments.push({ node: null, start: sepStart, end: text.length });
      }
      node = walker.nextNode();
      continue;
    }

    const textNode = node as Text;
    const parent = textNode.parentElement;
    const isWrappable = !parent || !NON_WRAPPABLE_PARENTS.has(parent.tagName);

    if (isWrappable) {
      const cell = parent?.closest("td, th") ?? null;
      if (prevCell && cell && cell !== prevCell) {
        const sepStart = text.length;
        text += "\n";
        segments.push({ node: null, start: sepStart, end: text.length });
      }
      if (cell) prevCell = cell;

      const value = textNode.nodeValue ?? "";
      if (value.length > 0) {
        const start = text.length;
        text += value;
        segments.push({ node: textNode, start, end: text.length });
      }
    }

    node = walker.nextNode();
  }

  return { text, segments };
}

function tokenizeWords(text: string, preserveWhitespace: boolean): WordToken[] {
  const tokens: WordToken[] = [];
  for (const match of text.matchAll(WORD_TOKEN_RE)) {
    const value = match[0];
    const start = match.index ?? 0;
    const isWhitespace = /^\s+$/.test(value);
    tokens.push({
      key: isWhitespace && !preserveWhitespace ? " " : value,
      start,
      end: start + value.length,
      isWhitespace,
      isWord: !isWhitespace && WORD_CHAR_RE.test(value),
    });
  }
  return tokens;
}

function computeTokenSimilarity(a: WordToken[], b: WordToken[]): number {
  const hasWords =
    a.some((tok) => tok.isWord) && b.some((tok) => tok.isWord);
  const countsA = new Map<string, number>();
  let totalA = 0;

  for (const tok of a) {
    if (tok.isWhitespace || (hasWords && !tok.isWord)) continue;
    totalA++;
    countsA.set(tok.key, (countsA.get(tok.key) ?? 0) + 1);
  }

  let totalB = 0;
  let shared = 0;
  for (const tok of b) {
    if (tok.isWhitespace || (hasWords && !tok.isWord)) continue;
    totalB++;
    const remaining = countsA.get(tok.key) ?? 0;
    if (remaining > 0) {
      shared++;
      countsA.set(tok.key, remaining - 1);
    }
  }

  if (totalA === 0 || totalB === 0) return 0;
  return (2 * shared) / (totalA + totalB);
}

function computeChangedTokenIndices(
  beforeTokens: WordToken[],
  afterTokens: WordToken[],
): { deletedIndices: number[]; insertedIndices: number[] } | null {
  let prefix = 0;
  const minLen = Math.min(beforeTokens.length, afterTokens.length);
  while (
    prefix < minLen &&
    beforeTokens[prefix].key === afterTokens[prefix].key
  ) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    beforeTokens[beforeTokens.length - 1 - suffix].key ===
      afterTokens[afterTokens.length - 1 - suffix].key
  ) {
    suffix++;
  }

  const beforeMidStart = prefix;
  const beforeMidEnd = beforeTokens.length - suffix;
  const afterMidStart = prefix;
  const afterMidEnd = afterTokens.length - suffix;

  const n = beforeMidEnd - beforeMidStart;
  const m = afterMidEnd - afterMidStart;

  if (n === 0 && m === 0) {
    return { deletedIndices: [], insertedIndices: [] };
  }

  if (n === 0) {
    const insertedIndices: number[] = [];
    for (let j = afterMidStart; j < afterMidEnd; j++) insertedIndices.push(j);
    return { deletedIndices: [], insertedIndices };
  }

  if (m === 0) {
    const deletedIndices: number[] = [];
    for (let i = beforeMidStart; i < beforeMidEnd; i++) deletedIndices.push(i);
    return { deletedIndices, insertedIndices: [] };
  }

  if (n * m > MAX_LCS_CELLS) {
    return null;
  }

  const cols = m + 1;
  const dp = new Int32Array((n + 1) * cols);

  for (let i = n - 1; i >= 0; i--) {
    const rowOffset = i * cols;
    const nextRowOffset = (i + 1) * cols;
    const beforeKey = beforeTokens[beforeMidStart + i].key;

    for (let j = m - 1; j >= 0; j--) {
      if (beforeKey === afterTokens[afterMidStart + j].key) {
        dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
      } else {
        const down = dp[nextRowOffset + j];
        const right = dp[rowOffset + j + 1];
        dp[rowOffset + j] = down >= right ? down : right;
      }
    }
  }

  const deletedIndices: number[] = [];
  const insertedIndices: number[] = [];
  let i = 0;
  let j = 0;

  while (i < n && j < m) {
    if (
      beforeTokens[beforeMidStart + i].key ===
      afterTokens[afterMidStart + j].key
    ) {
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      deletedIndices.push(beforeMidStart + i);
      i++;
    } else {
      insertedIndices.push(afterMidStart + j);
      j++;
    }
  }

  while (i < n) {
    deletedIndices.push(beforeMidStart + i);
    i++;
  }
  while (j < m) {
    insertedIndices.push(afterMidStart + j);
    j++;
  }

  return { deletedIndices, insertedIndices };
}

function buildHighlightRanges(
  tokens: WordToken[],
  changedIndices: number[],
  text: string,
  preserveWhitespace: boolean,
): CharRange[] {
  if (changedIndices.length === 0) return [];

  const merged: CharRange[] = [];
  let prevIdx = changedIndices[0];
  let curStart = tokens[prevIdx].start;
  let curEnd = tokens[prevIdx].end;

  for (let k = 1; k < changedIndices.length; k++) {
    const idx = changedIndices[k];
    const tok = tokens[idx];
    const gapToken = idx === prevIdx + 2 ? tokens[prevIdx + 1] : undefined;
    const bridgedByInlineSpace =
      gapToken != null &&
      gapToken.isWhitespace &&
      (!preserveWhitespace || !gapToken.key.includes("\n"));

    if (idx === prevIdx + 1 || bridgedByInlineSpace) {
      curEnd = tok.end;
    } else {
      merged.push({ start: curStart, end: curEnd });
      curStart = tok.start;
      curEnd = tok.end;
    }
    prevIdx = idx;
  }
  merged.push({ start: curStart, end: curEnd });

  const normalized: CharRange[] = [];
  for (const range of merged) {
    let start = range.start;
    let end = range.end;
    if (!preserveWhitespace) {
      while (start < end && /\s/.test(text[start])) start++;
      while (end > start && /\s/.test(text[end - 1])) end--;
    }
    if (
      start < end &&
      (preserveWhitespace || /\S/.test(text.slice(start, end)))
    ) {
      normalized.push({ start, end });
    }
  }

  return normalized;
}

function wrapTextRangesInElement(
  segments: TextSegment[],
  ranges: CharRange[],
  markClass: string,
): void {
  if (ranges.length === 0) return;

  let rangeIdx = 0;

  for (const seg of segments) {
    if (!seg.node) continue;
    const value = seg.node.nodeValue ?? "";
    if (!value) continue;

    while (rangeIdx < ranges.length && ranges[rangeIdx].end <= seg.start) {
      rangeIdx++;
    }
    if (rangeIdx >= ranges.length || ranges[rangeIdx].start >= seg.end) {
      continue;
    }

    const fragment = document.createDocumentFragment();
    let cursor = seg.start;
    let localRangeIdx = rangeIdx;

    while (
      localRangeIdx < ranges.length &&
      ranges[localRangeIdx].start < seg.end
    ) {
      const r = ranges[localRangeIdx];
      const hitStart = Math.max(r.start, seg.start);
      const hitEnd = Math.min(r.end, seg.end);

      if (hitStart > cursor) {
        fragment.append(
          document.createTextNode(
            value.slice(cursor - seg.start, hitStart - seg.start),
          ),
        );
      }

      if (hitEnd > hitStart) {
        const mark = document.createElement("mark");
        mark.className = markClass;
        mark.textContent = value.slice(
          hitStart - seg.start,
          hitEnd - seg.start,
        );
        fragment.append(mark);
        cursor = hitEnd;
      }

      if (r.end <= seg.end) {
        localRangeIdx++;
      } else {
        break;
      }
    }

    if (cursor < seg.end) {
      fragment.append(document.createTextNode(value.slice(cursor - seg.start)));
    }

    seg.node.replaceWith(fragment);
  }
}

function getCachedBlockText(
  blocks: TrackedBlock[],
  cache: Map<number, ExtractedBlockText>,
  idx: number,
): ExtractedBlockText {
  let cached = cache.get(idx);
  if (!cached) {
    const block = blocks[idx];
    const extracted = collectElementText(block.el);
    cached = {
      ...extracted,
      tokens: tokenizeWords(extracted.text, block.isPre),
    };
    cache.set(idx, cached);
  }
  return cached;
}

function pairChangedBlocks(
  beforeBlocks: TrackedBlock[],
  afterBlocks: TrackedBlock[],
  changedBeforeIndices: Set<number>,
  changedAfterIndices: Set<number>,
  regions: DiffChangeRegion[],
  beforeTexts: Map<number, ExtractedBlockText>,
  afterTexts: Map<number, ExtractedBlockText>,
): Array<{ beforeIdx: number; afterIdx: number }> {
  const candidateKeys = new Set<string>();
  const candidates: Array<{
    beforeIdx: number;
    afterIdx: number;
    similarity: number;
    relativeDistance: number;
  }> = [];

  for (const region of regions) {
    if (!region.before || !region.after) continue;

    const overlappingBefore: number[] = [];
    for (const bIdx of changedBeforeIndices) {
      if (rangesOverlap(beforeBlocks[bIdx], region.before)) {
        overlappingBefore.push(bIdx);
      }
    }
    if (overlappingBefore.length === 0) continue;

    const overlappingAfter: number[] = [];
    for (const aIdx of changedAfterIndices) {
      if (rangesOverlap(afterBlocks[aIdx], region.after)) {
        overlappingAfter.push(aIdx);
      }
    }
    if (overlappingAfter.length === 0) continue;

    for (let bPos = 0; bPos < overlappingBefore.length; bPos++) {
      const bIdx = overlappingBefore[bPos];
      for (let aPos = 0; aPos < overlappingAfter.length; aPos++) {
        const aIdx = overlappingAfter[aPos];
        if (beforeBlocks[bIdx].isPre !== afterBlocks[aIdx].isPre) continue;
        const key = `${bIdx}:${aIdx}`;
        if (candidateKeys.has(key)) continue;
        candidateKeys.add(key);

        const similarity = computeTokenSimilarity(
          getCachedBlockText(beforeBlocks, beforeTexts, bIdx).tokens,
          getCachedBlockText(afterBlocks, afterTexts, aIdx).tokens,
        );
        if (similarity >= MIN_PAIR_SIMILARITY) {
          candidates.push({
            beforeIdx: bIdx,
            afterIdx: aIdx,
            similarity,
            relativeDistance: Math.abs(bPos - aPos),
          });
        }
      }
    }
  }

  candidates.sort((x, y) => {
    if (y.similarity !== x.similarity) return y.similarity - x.similarity;
    if (x.relativeDistance !== y.relativeDistance) {
      return x.relativeDistance - y.relativeDistance;
    }
    return x.afterIdx - y.afterIdx || x.beforeIdx - y.beforeIdx;
  });

  const usedBefore = new Set<number>();
  const usedAfter = new Set<number>();
  const pairs: Array<{ beforeIdx: number; afterIdx: number }> = [];

  for (const candidate of candidates) {
    if (
      usedBefore.has(candidate.beforeIdx) ||
      usedAfter.has(candidate.afterIdx)
    ) {
      continue;
    }
    usedBefore.add(candidate.beforeIdx);
    usedAfter.add(candidate.afterIdx);
    pairs.push({ beforeIdx: candidate.beforeIdx, afterIdx: candidate.afterIdx });
  }

  return pairs;
}

function markChangedBlocks(
  doc: RenderedTrackedDocument | null,
  changedLines: Set<number>,
  shouldDecorate: boolean,
  blockClass: string,
): Set<number> {
  const changedIndices = new Set<number>();
  if (!doc) return changedIndices;

  for (let i = 0; i < doc.blocks.length; i++) {
    const block = doc.blocks[i];
    if (!hasChangedLineInRange(block, changedLines)) continue;
    changedIndices.add(i);
    if (!shouldDecorate) continue;

    const target =
      block.isPre && block.el.parentElement?.classList.contains("md-code-block")
        ? block.el.parentElement
        : block.el;
    target.classList.add(blockClass);
  }

  return changedIndices;
}

function applyBlockWordMarks(
  block: TrackedBlock,
  data: ExtractedBlockText,
  changedIndices: number[],
  preserveWhitespace: boolean,
  markClass: string,
  codeMarksOut: Array<{ el: HTMLElement; ranges: CharRange[] }>,
): void {
  if (changedIndices.length === 0) return;
  const ranges = buildHighlightRanges(
    data.tokens,
    changedIndices,
    data.text,
    preserveWhitespace,
  );
  wrapTextRangesInElement(data.segments, ranges, markClass);
  if (block.isPre && ranges.length > 0) {
    codeMarksOut.push({ el: block.el, ranges });
  }
}

const EXPAND_ICON_PATH = "m6 9 6-6 6 6M6 15l6 6 6-6";
const MIN_INLINE_COLLAPSE_RUN = 2;

function createExpandIconSvg(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.875");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", EXPAND_ICON_PATH);
  svg.append(path);
  return svg;
}

function hasDiffMarkerClass(el: HTMLElement): boolean {
  return (
    el.classList.contains("md-diff-added") ||
    el.classList.contains("md-diff-deleted") ||
    el.querySelector(".md-diff-added, .md-diff-deleted") != null
  );
}

function resolveDescendantRange(
  el: HTMLElement,
  elementRanges: WeakMap<HTMLElement, LineRange>,
): LineRange | null {
  const direct = elementRanges.get(el);
  if (direct) return direct;
  let minLine = Number.POSITIVE_INFINITY;
  let maxLine = -1;
  for (const child of el.querySelectorAll<HTMLElement>("*")) {
    const range = elementRanges.get(child);
    if (!range) continue;
    if (range.minLine < minLine) minLine = range.minLine;
    if (range.maxLine > maxLine) maxLine = range.maxLine;
  }
  return maxLine >= minLine ? { minLine, maxLine } : null;
}

function parseOrderedListStart(el: HTMLElement): number {
  const raw = el.getAttribute("start");
  if (raw == null) return 1;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) ? parsed : 1;
}

function extractDocumentUnits(
  doc: RenderedTrackedDocument | null,
  changedLines: Set<number>,
): MarkdownDiffBlockUnit[] {
  if (!doc) return [];

  interface PendingUnit {
    el: HTMLElement;
    range: LineRange | null;
    listGroup?: MarkdownListGroup;
    headingText?: string;
  }

  const pending: PendingUnit[] = [];
  let nextListId = 1;

  for (const child of Array.from(doc.container.children)) {
    const el = child as HTMLElement;
    if (el.tagName === "UL" || el.tagName === "OL") {
      const listRange = resolveDescendantRange(el, doc.elementRanges);
      const listStart = el.tagName === "OL" ? parseOrderedListStart(el) : 1;
      const listId = nextListId++;
      const tag: "ul" | "ol" = el.tagName === "OL" ? "ol" : "ul";
      const items = Array.from(el.children).filter(
        (node): node is HTMLElement => node.tagName === "LI",
      );
      items.forEach((li, idx) => {
        const range = resolveDescendantRange(li, doc.elementRanges) ?? listRange;
        pending.push({
          el: li,
          range,
          listGroup: { listId, tag, itemNumber: listStart + idx },
        });
      });
      continue;
    }

    const headingMatch = /^H([1-6])$/.exec(el.tagName);
    const headingText = headingMatch
      ? `${"#".repeat(Number.parseInt(headingMatch[1], 10))} ${(el.textContent ?? "").trim()}`
      : undefined;
    pending.push({
      el,
      range: resolveDescendantRange(el, doc.elementRanges),
      headingText,
    });
  }

  const units: MarkdownDiffBlockUnit[] = [];
  for (let i = 0; i < pending.length; i++) {
    const item = pending[i];
    let range = item.range;
    if (!range) {
      let prevMax = 0;
      for (let p = i - 1; p >= 0; p--) {
        if (pending[p].range) {
          prevMax = pending[p].range!.maxLine;
          break;
        }
      }
      let nextMin = doc.totalLines + 1;
      for (let n = i + 1; n < pending.length; n++) {
        if (pending[n].range) {
          nextMin = pending[n].range!.minLine;
          break;
        }
      }
      const minLine = Math.min(doc.totalLines, Math.max(1, prevMax + 1));
      const maxLine = Math.max(minLine, Math.min(doc.totalLines, nextMin - 1));
      range = { minLine, maxLine };
    }

    units.push({
      minLine: range.minLine,
      maxLine: range.maxLine,
      el: item.el,
      listGroup: item.listGroup,
      headingText: item.headingText,
      isChanged:
        hasChangedLineInRange(range, changedLines) || hasDiffMarkerClass(item.el),
    });
  }

  return units;
}

function getHunkSideRange(
  hunk: DiffHunk,
  side: "old" | "new",
): LineRange | null {
  let minLine = Number.POSITIVE_INFINITY;
  let maxLine = -1;
  for (const line of hunk.lines) {
    const num = side === "old" ? line.oldLineNumber : line.newLineNumber;
    if (num != null) {
      if (num < minLine) minLine = num;
      if (num > maxLine) maxLine = num;
    }
  }
  if (maxLine >= minLine) {
    return { minLine, maxLine };
  }
  const start = side === "old" ? hunk.oldStart : hunk.newStart;
  const count = side === "old" ? hunk.oldCount : hunk.newCount;
  if (count > 0 && start > 0) {
    return { minLine: start, maxLine: start + count - 1 };
  }
  return null;
}

function findUnitSliceForRange(
  units: MarkdownDiffBlockUnit[],
  range: LineRange | null,
  anchorLine: number,
): { start: number; end: number } {
  if (units.length === 0) return { start: 0, end: -1 };
  if (range) {
    let first = -1;
    let last = -1;
    for (let i = 0; i < units.length; i++) {
      if (rangesOverlap(units[i], range)) {
        if (first === -1) first = i;
        last = i;
      }
    }
    if (first !== -1) {
      return { start: first, end: last };
    }
  }
  let pos = units.length;
  for (let i = 0; i < units.length; i++) {
    if (units[i].minLine > anchorLine) {
      pos = i;
      break;
    }
  }
  return { start: pos, end: pos - 1 };
}

function normalizeHeadingForCompare(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function findPrecedingHeading(
  headings: DocumentHeading[],
  beforeLine: number,
): string | null {
  let best: string | null = null;
  for (const h of headings) {
    if (h.line < beforeLine) {
      best = h.text;
    } else {
      break;
    }
  }
  return best;
}

function unitsMatchContext(
  b: MarkdownDiffBlockUnit,
  a: MarkdownDiffBlockUnit,
  contextLineMap: Map<number, number>,
): boolean {
  if (b.isChanged || a.isChanged) return false;
  for (let line = b.minLine; line <= b.maxLine; line++) {
    const mapped = contextLineMap.get(line);
    if (mapped != null && mapped >= a.minLine && mapped <= a.maxLine) {
      return true;
    }
  }
  return false;
}

function buildBandRows(
  bandBefore: MarkdownDiffBlockUnit[],
  bandAfter: MarkdownDiffBlockUnit[],
  contextLineMap: Map<number, number>,
  bandId: string,
): MarkdownDiffRow[] {
  const rows: MarkdownDiffRow[] = [];
  let rowIndex = 0;

  if (bandBefore.length === 0) {
    let i = 0;
    while (i < bandAfter.length) {
      const changed = bandAfter[i].isChanged;
      const start = i;
      while (i < bandAfter.length && bandAfter[i].isChanged === changed) {
        i++;
      }
      rows.push({
        id: `${bandId}:r:${rowIndex++}`,
        kind: changed ? "change" : "context",
        beforeUnits: [],
        afterUnits: bandAfter.slice(start, i),
      });
    }
    return rows;
  }

  if (bandAfter.length === 0) {
    rows.push({
      id: `${bandId}:r:${rowIndex++}`,
      kind: "change",
      beforeUnits: bandBefore,
      afterUnits: [],
    });
    return rows;
  }

  const anchors: Array<{ bi: number; ai: number }> = [];
  let minAi = 0;
  for (let bi = 0; bi < bandBefore.length; bi++) {
    if (bandBefore[bi].isChanged) continue;
    for (let ai = minAi; ai < bandAfter.length; ai++) {
      if (unitsMatchContext(bandBefore[bi], bandAfter[ai], contextLineMap)) {
        anchors.push({ bi, ai });
        minAi = ai + 1;
        break;
      }
    }
  }

  let bPos = 0;
  let aPos = 0;
  let anchorIdx = 0;

  while (anchorIdx < anchors.length) {
    const anchor = anchors[anchorIdx];
    if (anchor.bi > bPos || anchor.ai > aPos) {
      rows.push({
        id: `${bandId}:r:${rowIndex++}`,
        kind: "change",
        beforeUnits: bandBefore.slice(bPos, anchor.bi),
        afterUnits: bandAfter.slice(aPos, anchor.ai),
      });
    }

    const runStartB = anchor.bi;
    const runStartA = anchor.ai;
    let runEndB = anchor.bi;
    let runEndA = anchor.ai;
    anchorIdx++;

    while (
      anchorIdx < anchors.length &&
      anchors[anchorIdx].bi === runEndB + 1 &&
      anchors[anchorIdx].ai === runEndA + 1
    ) {
      runEndB = anchors[anchorIdx].bi;
      runEndA = anchors[anchorIdx].ai;
      anchorIdx++;
    }

    rows.push({
      id: `${bandId}:r:${rowIndex++}`,
      kind: "context",
      beforeUnits: bandBefore.slice(runStartB, runEndB + 1),
      afterUnits: bandAfter.slice(runStartA, runEndA + 1),
    });

    bPos = runEndB + 1;
    aPos = runEndA + 1;
  }

  if (bPos < bandBefore.length || aPos < bandAfter.length) {
    rows.push({
      id: `${bandId}:r:${rowIndex++}`,
      kind: "change",
      beforeUnits: bandBefore.slice(bPos),
      afterUnits: bandAfter.slice(aPos),
    });
  }

  return rows;
}

function computeHiddenLineCount(
  gapBefore: MarkdownDiffBlockUnit[],
  gapAfter: MarkdownDiffBlockUnit[],
): number {
  const units = gapAfter.length > 0 ? gapAfter : gapBefore;
  if (units.length === 0) return 0;
  return Math.max(1, units[units.length - 1].maxLine - units[0].minLine + 1);
}

function partitionIntoSections(
  beforeUnits: MarkdownDiffBlockUnit[],
  afterUnits: MarkdownDiffBlockUnit[],
  hunks: DiffHunk[],
  headings: DocumentHeading[],
): MarkdownDiffSection[] {
  const contextLineMap = new Map<number, number>();
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (
        line.kind === "context" &&
        line.oldLineNumber != null &&
        line.newLineNumber != null
      ) {
        contextLineMap.set(line.oldLineNumber, line.newLineNumber);
      }
    }
  }

  interface HunkSlice {
    bStart: number;
    bEnd: number;
    aStart: number;
    aEnd: number;
    contextHeader: string | null;
  }

  const slices: HunkSlice[] = [];

  for (const hunk of hunks) {
    const oldRange = getHunkSideRange(hunk, "old");
    const newRange = getHunkSideRange(hunk, "new");
    const bSlice = findUnitSliceForRange(beforeUnits, oldRange, hunk.oldStart);
    const aSlice = findUnitSliceForRange(afterUnits, newRange, hunk.newStart);

    let bStart = bSlice.start;
    let bEnd = bSlice.end;
    let aStart = aSlice.start;
    let aEnd = aSlice.end;

    if (beforeUnits.length > 0 && afterUnits.length > 0) {
      const deltaBefore = hunk.newStart - hunk.oldStart;
      const deltaAfter =
        hunk.newStart + hunk.newCount - (hunk.oldStart + hunk.oldCount);

      if (bStart <= bEnd && !beforeUnits[bStart].isChanged) {
        const mappedStart = beforeUnits[bStart].minLine + deltaBefore;
        for (let j = aStart - 1; j >= 0; j--) {
          if (
            !afterUnits[j].isChanged &&
            afterUnits[j].maxLine >= mappedStart
          ) {
            aStart = j;
            if (aEnd < aStart) aEnd = aStart;
          } else {
            break;
          }
        }
      }
      if (aStart <= aEnd && !afterUnits[aStart].isChanged) {
        const mappedStart = afterUnits[aStart].minLine - deltaBefore;
        for (let i = bStart - 1; i >= 0; i--) {
          if (
            !beforeUnits[i].isChanged &&
            beforeUnits[i].maxLine >= mappedStart
          ) {
            bStart = i;
            if (bEnd < bStart) bEnd = bStart;
          } else {
            break;
          }
        }
      }
      if (bStart <= bEnd && !beforeUnits[bEnd].isChanged) {
        const mappedEnd = beforeUnits[bEnd].maxLine + deltaAfter;
        for (let j = Math.max(aStart, aEnd + 1); j < afterUnits.length; j++) {
          if (
            !afterUnits[j].isChanged &&
            afterUnits[j].minLine <= mappedEnd
          ) {
            aEnd = j;
          } else {
            break;
          }
        }
      }
      if (aStart <= aEnd && !afterUnits[aEnd].isChanged) {
        const mappedEnd = afterUnits[aEnd].maxLine - deltaAfter;
        for (let i = Math.max(bStart, bEnd + 1); i < beforeUnits.length; i++) {
          if (
            !beforeUnits[i].isChanged &&
            beforeUnits[i].minLine <= mappedEnd
          ) {
            bEnd = i;
          } else {
            break;
          }
        }
      }
    }

    slices.push({
      bStart,
      bEnd,
      aStart,
      aEnd,
      contextHeader: hunk.contextHeader ?? null,
    });
  }

  const merged: HunkSlice[] = [];
  for (const slice of slices) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      ((beforeUnits.length > 0 && slice.bStart <= prev.bEnd + 1) ||
        (afterUnits.length > 0 && slice.aStart <= prev.aEnd + 1))
    ) {
      prev.bStart = Math.min(prev.bStart, slice.bStart);
      prev.bEnd = Math.max(prev.bEnd, slice.bEnd);
      prev.aStart = Math.min(prev.aStart, slice.aStart);
      prev.aEnd = Math.max(prev.aEnd, slice.aEnd);
    } else {
      merged.push({ ...slice });
    }
  }

  const sections: MarkdownDiffSection[] = [];
  let bCursor = 0;
  let aCursor = 0;
  let gapIndex = 0;

  for (let k = 0; k < merged.length; k++) {
    const slice = merged[k];
    const bStart = Math.max(slice.bStart, bCursor);
    const aStart = Math.max(slice.aStart, aCursor);

    const bandBefore =
      bStart <= slice.bEnd ? beforeUnits.slice(bStart, slice.bEnd + 1) : [];
    const bandAfter =
      aStart <= slice.aEnd ? afterUnits.slice(aStart, slice.aEnd + 1) : [];

    // Skip slices that overlap no block units on either side (e.g. blank-line-only hunks)
    if (bandBefore.length === 0 && bandAfter.length === 0) {
      continue;
    }

    const gapBefore = beforeUnits.slice(bCursor, bStart);
    const gapAfter = afterUnits.slice(aCursor, aStart);

    if (gapBefore.length > 0 || gapAfter.length > 0) {
      const firstVisibleUnit = bandAfter[0] ?? bandBefore[0];
      const firstVisibleLine = firstVisibleUnit?.minLine ?? Number.POSITIVE_INFINITY;
      let contextHeader =
        slice.contextHeader?.trim() ||
        findPrecedingHeading(headings, firstVisibleLine);
      if (
        contextHeader &&
        firstVisibleUnit?.headingText &&
        normalizeHeadingForCompare(firstVisibleUnit.headingText) ===
          normalizeHeadingForCompare(contextHeader)
      ) {
        contextHeader = null;
      }

      sections.push({
        kind: "gap",
        id: `gap:${gapIndex++}`,
        beforeUnits: gapBefore,
        afterUnits: gapAfter,
        hiddenLineCount: computeHiddenLineCount(gapBefore, gapAfter),
        contextHeader,
        allowDown: sections.some((s) => s.kind === "band"),
        allowUp: true,
        isHunkAnchor: true,
      });
    }

    const bandId = `band:${k}`;
    const rows = buildBandRows(bandBefore, bandAfter, contextLineMap, bandId);
    if (rows.length > 0) {
      sections.push({
        kind: "band",
        id: bandId,
        rows,
      });
    }

    bCursor = Math.max(bCursor, slice.bEnd + 1);
    aCursor = Math.max(aCursor, slice.aEnd + 1);
  }

  const trailBefore = beforeUnits.slice(bCursor);
  const trailAfter = afterUnits.slice(aCursor);
  if (trailBefore.length > 0 || trailAfter.length > 0) {
    sections.push({
      kind: "gap",
      id: "gap:trailing",
      beforeUnits: trailBefore,
      afterUnits: trailAfter,
      hiddenLineCount: computeHiddenLineCount(trailBefore, trailAfter),
      contextHeader: null,
      allowDown: true,
      allowUp: false,
      isHunkAnchor: false,
    });
  }

  return sections;
}

function registerInlineGapSync(
  syncMap: Map<string, Array<() => void>>,
  key: string,
  expandFn: () => void,
  button: HTMLButtonElement,
) {
  let handlers = syncMap.get(key);
  if (!handlers) {
    handlers = [];
    syncMap.set(key, handlers);
  }
  handlers.push(expandFn);
  button.addEventListener("click", () => {
    const list = syncMap.get(key);
    if (!list) return;
    syncMap.delete(key);
    for (const fn of list) {
      fn();
    }
  });
}

function rangeOverlapsAny(range: LineRange | null, ranges: LineRange[]): boolean {
  if (!range) return false;
  for (const r of ranges) {
    if (rangesOverlap(range, r)) return true;
  }
  return false;
}

function collapseInlineStructuresInUnits(
  units: MarkdownDiffBlockUnit[],
  elementRanges: WeakMap<HTMLElement, LineRange>,
  hunkRanges: LineRange[],
  keyPrefix: string,
  syncMap: Map<string, Array<() => void>>,
) {
  const md = getMessages().markdownDiff;
  let tableOrdinal = 0;
  let listOrdinal = 0;

  for (const unit of units) {
    // 1. Collapse unchanged tbody rows in long tables
    const tables = unit.el.classList.contains("md-table-wrapper")
      ? Array.from(unit.el.children).filter(
          (node): node is HTMLTableElement => node.tagName === "TABLE",
        )
      : Array.from(unit.el.querySelectorAll<HTMLTableElement>("table"));

    for (const table of tables) {
      const myTableIdx = tableOrdinal++;
      const tbody = table.querySelector("tbody");
      if (!tbody) continue;
      const trs = Array.from(tbody.children).filter(
        (node): node is HTMLTableRowElement => node.tagName === "TR",
      );
      if (trs.length < MIN_INLINE_COLLAPSE_RUN + 1) continue;

      const changedMask = trs.map((tr) => hasDiffMarkerClass(tr));
      const visibleMask = trs.map((tr, idx) => {
        if (changedMask[idx]) return true;
        if (changedMask[idx - 1] || changedMask[idx + 1]) return true;
        return rangeOverlapsAny(elementRanges.get(tr) ?? null, hunkRanges);
      });

      const colSpan = Math.max(
        1,
        table.querySelector("thead tr")?.children.length ??
          trs[0]?.children.length ??
          1,
      );

      let runIdx = 0;
      let i = 0;
      while (i < trs.length) {
        if (visibleMask[i]) {
          i++;
          continue;
        }
        const start = i;
        while (i < trs.length && !visibleMask[i]) i++;
        const run = trs.slice(start, i);
        if (run.length < MIN_INLINE_COLLAPSE_RUN) continue;

        for (const tr of run) {
          tr.classList.add("md-collapsed-item");
        }

        const gapTr = document.createElement("tr");
        gapTr.className = "md-inline-gap-row";
        const td = document.createElement("td");
        td.colSpan = colSpan;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "md-inline-gap-btn";
        btn.setAttribute("aria-label", md.expandTableRows(run.length));
        btn.title = md.expandTableRows(run.length);
        const label = document.createElement("span");
        label.textContent = md.hiddenTableRows(run.length);
        btn.append(createExpandIconSvg(), label);

        td.append(btn);
        gapTr.append(td);
        tbody.insertBefore(gapTr, run[0]);

        const syncKey = `table:${keyPrefix}:${myTableIdx}:${runIdx++}`;
        registerInlineGapSync(
          syncMap,
          syncKey,
          () => {
            for (const tr of run) {
              tr.classList.remove("md-collapsed-item");
            }
            gapTr.remove();
          },
          btn,
        );
      }
    }

    // 2. Collapse unchanged nested list items inside visible <li> units
    if (unit.el.tagName === "LI") {
      const nestedLists = Array.from(
        unit.el.querySelectorAll<HTMLElement>("ul, ol"),
      );
      for (const list of nestedLists) {
        const myListIdx = listOrdinal++;
        const items = Array.from(list.children).filter(
          (node): node is HTMLLIElement => node.tagName === "LI",
        );
        if (items.length < MIN_INLINE_COLLAPSE_RUN + 1) continue;

        const changedMask = items.map((li) => hasDiffMarkerClass(li));
        const visibleMask = items.map((li, idx) => {
          if (changedMask[idx]) return true;
          if (changedMask[idx - 1] || changedMask[idx + 1]) return true;
          return rangeOverlapsAny(elementRanges.get(li) ?? null, hunkRanges);
        });

        let hasAnyCollapsibleRun = false;
        let checkIdx = 0;
        while (checkIdx < items.length) {
          if (visibleMask[checkIdx]) {
            checkIdx++;
            continue;
          }
          const start = checkIdx;
          while (checkIdx < items.length && !visibleMask[checkIdx]) checkIdx++;
          if (checkIdx - start >= MIN_INLINE_COLLAPSE_RUN) {
            hasAnyCollapsibleRun = true;
            break;
          }
        }
        if (!hasAnyCollapsibleRun) continue;

        if (list.tagName === "OL") {
          const olStart = parseOrderedListStart(list);
          items.forEach((li, idx) => {
            li.value = olStart + idx;
          });
        }

        let runIdx = 0;
        let i = 0;
        while (i < items.length) {
          if (visibleMask[i]) {
            i++;
            continue;
          }
          const start = i;
          while (i < items.length && !visibleMask[i]) i++;
          const run = items.slice(start, i);
          if (run.length < MIN_INLINE_COLLAPSE_RUN) continue;

          for (const li of run) {
            li.classList.add("md-collapsed-item");
          }

          const gapLi = document.createElement("li");
          gapLi.className = "md-inline-gap-item";
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "md-inline-gap-btn";
          btn.setAttribute("aria-label", md.expandListItems(run.length));
          btn.title = md.expandListItems(run.length);
          const label = document.createElement("span");
          label.textContent = md.hiddenListItems(run.length);
          btn.append(createExpandIconSvg(), label);

          gapLi.append(btn);
          list.insertBefore(gapLi, run[0]);

          const syncKey = `list:${keyPrefix}:${myListIdx}:${runIdx++}`;
          registerInlineGapSync(
            syncMap,
            syncKey,
            () => {
              for (const li of run) {
                li.classList.remove("md-collapsed-item");
              }
              gapLi.remove();
            },
            btn,
          );
        }
      }
    }
  }
}

export function mountMarkdownUnits(
  container: HTMLElement,
  units: MarkdownDiffBlockUnit[],
): void {
  const fragment = document.createDocumentFragment();
  let currentList: HTMLElement | null = null;
  let currentListId: number | null = null;

  for (const unit of units) {
    if (unit.listGroup) {
      if (!currentList || currentListId !== unit.listGroup.listId) {
        currentList = document.createElement(unit.listGroup.tag);
        if (unit.listGroup.tag === "ol" && unit.listGroup.itemNumber !== 1) {
          (currentList as HTMLOListElement).start = unit.listGroup.itemNumber;
        }
        currentListId = unit.listGroup.listId;
        fragment.append(currentList);
      }
      currentList.append(unit.el);
    } else {
      currentList = null;
      currentListId = null;
      fragment.append(unit.el);
    }
  }

  container.replaceChildren(fragment);
}

export async function buildMarkdownDiffSections({
  beforeMarkdown,
  afterMarkdown,
  hunks,
  includeBefore,
  includeAfter,
  isCancelled,
}: BuildMarkdownDiffOptions): Promise<MarkdownDiffBuildResult> {
  const noop = () => {};
  const { changedBeforeLines, changedAfterLines, regions } =
    extractDiffChangeData(hunks);
  const hasReplaceRegions = regions.some(
    (region) => region.before != null && region.after != null,
  );
  const hasPureDeletionRegions = regions.some(
    (region) => region.before != null && region.after == null,
  );

  const needBeforeDoc =
    includeBefore ||
    (includeAfter && (hasReplaceRegions || hasPureDeletionRegions));
  const needAfterDoc = includeAfter || (includeBefore && hasReplaceRegions);

  const [beforeDoc, afterDoc] = await Promise.all([
    needBeforeDoc
      ? renderTrackedMarkdown(
          beforeMarkdown,
          includeBefore || hasPureDeletionRegions ? "full" : "compact",
          isCancelled,
        )
      : Promise.resolve(null),
    needAfterDoc
      ? renderTrackedMarkdown(
          afterMarkdown,
          includeAfter ? "full" : "compact",
          isCancelled,
        )
      : Promise.resolve(null),
  ]);

  if (isCancelled?.()) {
    return { sections: [], reapplyBefore: noop, reapplyAfter: noop };
  }

  // Namespace code-block IDs by side so purely deleted before-side code blocks
  // mounted in Preview ("after") mode never collide with after-side Shiki cache keys.
  if (beforeDoc) {
    for (const codeEl of beforeDoc.container.querySelectorAll<HTMLElement>("pre > code[data-code-block-id]")) {
      codeEl.dataset.codeBlockId = `before:${codeEl.dataset.codeBlockId}`;
    }
  }
  if (afterDoc) {
    for (const codeEl of afterDoc.container.querySelectorAll<HTMLElement>("pre > code[data-code-block-id]")) {
      codeEl.dataset.codeBlockId = `after:${codeEl.dataset.codeBlockId}`;
    }
  }

  const changedBeforeIndices = markChangedBlocks(
    beforeDoc,
    changedBeforeLines,
    includeBefore || hasPureDeletionRegions,
    "md-diff-deleted",
  );
  const changedAfterIndices = markChangedBlocks(
    afterDoc,
    changedAfterLines,
    includeAfter,
    "md-diff-added",
  );

  const beforeCodeMarks: Array<{ el: HTMLElement; ranges: CharRange[] }> = [];
  const afterCodeMarks: Array<{ el: HTMLElement; ranges: CharRange[] }> = [];

  if (
    beforeDoc &&
    afterDoc &&
    changedBeforeIndices.size > 0 &&
    changedAfterIndices.size > 0
  ) {
    const beforeTexts = new Map<number, ExtractedBlockText>();
    const afterTexts = new Map<number, ExtractedBlockText>();

    const pairs = pairChangedBlocks(
      beforeDoc.blocks,
      afterDoc.blocks,
      changedBeforeIndices,
      changedAfterIndices,
      regions,
      beforeTexts,
      afterTexts,
    );

    for (const { beforeIdx, afterIdx } of pairs) {
      const beforeBlock = beforeDoc.blocks[beforeIdx];
      const afterBlock = afterDoc.blocks[afterIdx];
      const beforeData = beforeTexts.get(beforeIdx);
      const afterData = afterTexts.get(afterIdx);
      if (!beforeData || !afterData) continue;

      const preserveWhitespace = beforeBlock.isPre && afterBlock.isPre;
      const diff = computeChangedTokenIndices(
        beforeData.tokens,
        afterData.tokens,
      );
      if (!diff) continue;

      if (includeBefore) {
        applyBlockWordMarks(
          beforeBlock,
          beforeData,
          diff.deletedIndices,
          preserveWhitespace,
          "md-diff-span-del",
          beforeCodeMarks,
        );
      }

      if (includeAfter) {
        applyBlockWordMarks(
          afterBlock,
          afterData,
          diff.insertedIndices,
          preserveWhitespace,
          "md-diff-span-add",
          afterCodeMarks,
        );
      }
    }
  }

  const beforeUnits =
    includeBefore || hasPureDeletionRegions
      ? extractDocumentUnits(beforeDoc, changedBeforeLines)
      : [];
  const afterUnits = includeAfter
    ? extractDocumentUnits(afterDoc, changedAfterLines)
    : [];

  const headings = (afterDoc ?? beforeDoc)?.headings ?? [];
  const sections = partitionIntoSections(
    beforeUnits,
    afterUnits,
    hunks,
    headings,
  );

  const oldHunkRanges = hunks
    .map((h) => getHunkSideRange(h, "old"))
    .filter((r): r is LineRange => r != null);
  const newHunkRanges = hunks
    .map((h) => getHunkSideRange(h, "new"))
    .filter((r): r is LineRange => r != null);
  const inlineGapSync = new Map<string, Array<() => void>>();

  for (const section of sections) {
    if (section.kind !== "band") continue;
    for (const row of section.rows) {
      if (beforeDoc && row.beforeUnits.length > 0) {
        collapseInlineStructuresInUnits(
          row.beforeUnits,
          beforeDoc.elementRanges,
          oldHunkRanges,
          `${section.id}:${row.id}`,
          inlineGapSync,
        );
      }
      if (afterDoc && row.afterUnits.length > 0) {
        collapseInlineStructuresInUnits(
          row.afterUnits,
          afterDoc.elementRanges,
          newHunkRanges,
          `${section.id}:${row.id}`,
          inlineGapSync,
        );
      }
    }
  }

  const reapplyMarks = (
    entries: Array<{ el: HTMLElement; ranges: CharRange[] }>,
    markClass: string,
  ) => {
    for (const entry of entries) {
      if (!entry.el.isConnected) continue;
      if (entry.el.querySelector(`mark.${markClass}`)) continue;
      const { segments } = collectElementText(entry.el);
      wrapTextRangesInElement(segments, entry.ranges, markClass);
    }
  };

  return {
    sections,
    reapplyBefore: () => reapplyMarks(beforeCodeMarks, "md-diff-span-del"),
    reapplyAfter: () => reapplyMarks(afterCodeMarks, "md-diff-span-add"),
  };
}
