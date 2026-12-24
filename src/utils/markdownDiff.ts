import { marked, type Renderer, type Token, type Tokens } from "marked";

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
}

interface TrackedBlock {
  el: HTMLElement;
  minLine: number;
  maxLine: number;
  isPre: boolean;
}

interface RenderedTrackedDocument {
  container: HTMLDivElement;
  blocks: TrackedBlock[];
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

export interface MarkdownDiffRenderOptions {
  beforeEl: HTMLElement | null;
  afterEl: HTMLElement | null;
  beforeMarkdown: string;
  afterMarkdown: string;
  hunks: DiffHunk[];
  isCancelled?: () => boolean;
}

export interface MarkdownDiffRenderResult {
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
    extra?: Pick<RegisteredBlock, "isListLead" | "isBlockquote">,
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

      return `<li>${body}</li>\n`;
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
      return `<table>\n<thead>\n${headerRow}</thead>\n${bodyHtml}</table>\n`;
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
  const tokens = marked.lexer(normalized, { gfm: true, breaks: false });
  const tokenRanges = new WeakMap<object, LineRange>();
  indexTokenLineRanges(tokens, 1, tokenRanges);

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
      if (meta.isBlockquote) {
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

  const blocks: TrackedBlock[] = [];
  for (let id = 0; id < registeredBlocks.length; id++) {
    const block = blocksById.get(id);
    if (block) blocks.push(block);
  }

  return { container, blocks };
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

export async function safeRenderMarkdownDiff({
  beforeEl,
  afterEl,
  beforeMarkdown,
  afterMarkdown,
  hunks,
  isCancelled,
}: MarkdownDiffRenderOptions): Promise<MarkdownDiffRenderResult> {
  const noop = () => {};
  const { changedBeforeLines, changedAfterLines, regions } =
    extractDiffChangeData(hunks);
  const hasReplaceRegions = regions.some(
    (region) => region.before != null && region.after != null,
  );

  const needBeforeDoc =
    beforeEl != null || (afterEl != null && hasReplaceRegions);
  const needAfterDoc =
    afterEl != null || (beforeEl != null && hasReplaceRegions);

  const [beforeDoc, afterDoc] = await Promise.all([
    needBeforeDoc
      ? renderTrackedMarkdown(
          beforeMarkdown,
          beforeEl ? "full" : "compact",
          isCancelled,
        )
      : Promise.resolve(null),
    needAfterDoc
      ? renderTrackedMarkdown(
          afterMarkdown,
          afterEl ? "full" : "compact",
          isCancelled,
        )
      : Promise.resolve(null),
  ]);

  if (isCancelled?.()) {
    return { reapplyBefore: noop, reapplyAfter: noop };
  }

  const changedBeforeIndices = markChangedBlocks(
    beforeDoc,
    changedBeforeLines,
    beforeEl != null,
    "md-diff-deleted",
  );
  const changedAfterIndices = markChangedBlocks(
    afterDoc,
    changedAfterLines,
    afterEl != null,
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

      if (beforeEl) {
        applyBlockWordMarks(
          beforeBlock,
          beforeData,
          diff.deletedIndices,
          preserveWhitespace,
          "md-diff-span-del",
          beforeCodeMarks,
        );
      }

      if (afterEl) {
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

  if (beforeEl && beforeDoc) {
    beforeEl.replaceChildren(...beforeDoc.container.childNodes);
  }
  if (afterEl && afterDoc) {
    afterEl.replaceChildren(...afterDoc.container.childNodes);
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
    reapplyBefore: () => reapplyMarks(beforeCodeMarks, "md-diff-span-del"),
    reapplyAfter: () => reapplyMarks(afterCodeMarks, "md-diff-span-add"),
  };
}
