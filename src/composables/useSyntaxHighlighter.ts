import type { ThemedToken } from "shiki";

import type { DiffLine, DiffSpan, DiffSpanOperation } from "../types/ipc";

interface HighlightRequest {
  id: number;
  lines: string[];
  language: string;
  shikiTheme: string;
}

interface HighlightResponse {
  id: number;
  tokens?: ThemedToken[][];
  error?: string;
}

export interface RenderedSegment {
  text: string;
  color: string | null;
  operation: DiffSpanOperation | null;
  searchMatch?: boolean;
}

const SUPPORTED_SHIKI_LANGS = new Set([
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "vue",
  "svelte",
  "astro",
  "rust",
  "python",
  "go",
  "java",
  "kotlin",
  "swift",
  "lua",
  "dart",
  "scala",
  "elixir",
  "zig",
  "haskell",
  "clojure",
  "erlang",
  "fsharp",
  "groovy",
  "r",
  "julia",
  "perl",
  "objective-c",
  "objective-cpp",
  "solidity",
  "gdscript",
  "glsl",
  "wgsl",
  "c",
  "cpp",
  "csharp",
  "ruby",
  "php",
  "html",
  "liquid",
  "pug",
  "twig",
  "handlebars",
  "jinja",
  "haml",
  "erb",
  "razor",
  "blade",
  "css",
  "scss",
  "less",
  "sass",
  "stylus",
  "postcss",
  "json",
  "jsonc",
  "json5",
  "jsonl",
  "csv",
  "tsv",
  "ini",
  "hcl",
  "nix",
  "bicep",
  "hjson",
  "jsonnet",
  "cmake",
  "http",
  "log",
  "nginx",
  "just",
  "codeowners",
  "dotenv",
  "yaml",
  "toml",
  "markdown",
  "mdx",
  "mermaid",
  "asciidoc",
  "rst",
  "latex",
  "typst",
  "po",
  "bash",
  "fish",
  "powershell",
  "bat",
  "nushell",
  "awk",
  "sql",
  "graphql",
  "prisma",
  "proto",
  "terraform",
  "diff",
  "docker",
  "make",
  "xml",
]);

export const MAX_FULL_FILE_HIGHLIGHT_LINES = 5000;

const MAX_TOKEN_CACHE_ENTRIES = 500;
const MAX_TOKEN_CACHE_LINES = 60_000;
const tokenCache = new Map<string, ThemedToken[][]>();
let totalCachedLines = 0;

export function isSupportedSyntaxLanguage(language: string): boolean {
  return SUPPORTED_SHIKI_LANGS.has(language);
}

export function getCachedHighlightLines(
  cacheKey: string,
  language: string,
  shikiTheme: string,
): ThemedToken[][] | null {
  const fullKey = `${cacheKey}:${language}:${shikiTheme}`;
  const cached = tokenCache.get(fullKey);
  if (!cached) return null;
  tokenCache.delete(fullKey);
  tokenCache.set(fullKey, cached);
  return cached;
}

export function resolveLineTokens(
  line: Pick<DiffLine, "oldLineNumber" | "newLineNumber">,
  beforeTokens: ThemedToken[][] | null,
  afterTokens: ThemedToken[][] | null,
  fallbackTokens?: ThemedToken[],
): ThemedToken[] | undefined {
  if (line.newLineNumber != null && afterTokens) {
    return afterTokens[line.newLineNumber - 1];
  }
  if (line.oldLineNumber != null && beforeTokens) {
    return beforeTokens[line.oldLineNumber - 1];
  }
  return fallbackTokens;
}

export interface HighlightOptions {
  signal?: AbortSignal;
  priority?: "high" | "normal";
}

const MAX_CONCURRENT_WORKER_REQUESTS = 2;

interface QueuedHighlightJob {
  lines: string[];
  language: string;
  shikiTheme: string;
  signal?: AbortSignal;
  onAbort?: () => void;
  resolve: (tokens: ThemedToken[][] | null) => void;
  reject: (err: unknown) => void;
}

let workerInstance: Worker | null = null;
let workerDisabled = false;
let nextWorkerRequestId = 1;
let inFlightWorkerRequests = 0;
const highPriorityQueue: QueuedHighlightJob[] = [];
const normalPriorityQueue: QueuedHighlightJob[] = [];
const pendingWorkerRequests = new Map<
  number,
  { resolve: (tokens: ThemedToken[][]) => void; reject: (err: unknown) => void }
>();

function getWorker(): Worker | null {
  if (workerDisabled || typeof Worker === "undefined") {
    return null;
  }
  if (!workerInstance) {
    try {
      const worker = new Worker(
        new URL("../workers/shikiWorker.ts", import.meta.url),
        { type: "module" },
      );
      worker.onmessage = (event: MessageEvent<HighlightResponse>) => {
        const { id, tokens, error } = event.data;
        const pending = pendingWorkerRequests.get(id);
        if (!pending) return;
        pendingWorkerRequests.delete(id);
        if (error || !tokens) {
          pending.reject(new Error(error ?? "Worker highlight failed"));
        } else {
          pending.resolve(tokens);
        }
      };
      worker.onerror = (err) => {
        workerDisabled = true;
        worker.terminate();
        workerInstance = null;
        const pending = Array.from(pendingWorkerRequests.values());
        pendingWorkerRequests.clear();
        inFlightWorkerRequests = 0;
        for (const entry of pending) {
          entry.reject(err);
        }
        drainWorkerQueue();
      };
      workerInstance = worker;
    } catch {
      workerDisabled = true;
      return null;
    }
  }
  return workerInstance;
}

function drainWorkerQueue() {
  while (inFlightWorkerRequests < MAX_CONCURRENT_WORKER_REQUESTS) {
    const job = highPriorityQueue.shift() ?? normalPriorityQueue.shift();
    if (!job) return;

    if (job.onAbort && job.signal) {
      job.signal.removeEventListener("abort", job.onAbort);
      job.onAbort = undefined;
    }
    if (job.signal?.aborted) {
      job.resolve(null);
      continue;
    }

    const worker = getWorker();
    if (!worker) {
      job.resolve(null);
      continue;
    }

    const id = nextWorkerRequestId++;
    const request: HighlightRequest = {
      id,
      lines: job.lines,
      language: job.language,
      shikiTheme: job.shikiTheme,
    };
    inFlightWorkerRequests++;
    pendingWorkerRequests.set(id, {
      resolve: (tokens) => {
        inFlightWorkerRequests = Math.max(0, inFlightWorkerRequests - 1);
        job.resolve(tokens);
        drainWorkerQueue();
      },
      reject: (err) => {
        inFlightWorkerRequests = Math.max(0, inFlightWorkerRequests - 1);
        job.reject(err);
        drainWorkerQueue();
      },
    });
    worker.postMessage(request);
  }
}

function enqueueWorkerHighlight(
  lines: string[],
  language: string,
  shikiTheme: string,
  options?: HighlightOptions,
): Promise<ThemedToken[][] | null> {
  const signal = options?.signal;
  if (signal?.aborted) {
    return Promise.resolve(null);
  }
  const queue =
    options?.priority === "high" ? highPriorityQueue : normalPriorityQueue;

  return new Promise<ThemedToken[][] | null>((resolve, reject) => {
    const job: QueuedHighlightJob = {
      lines,
      language,
      shikiTheme,
      signal,
      resolve,
      reject,
    };

    if (signal) {
      const onAbort = () => {
        signal.removeEventListener("abort", onAbort);
        job.onAbort = undefined;
        const idx = queue.indexOf(job);
        if (idx !== -1) {
          queue.splice(idx, 1);
          resolve(null);
        }
      };
      job.onAbort = onAbort;
      signal.addEventListener("abort", onAbort, { once: true });
    }

    queue.push(job);
    drainWorkerQueue();
  });
}

function setCachedTokens(key: string, tokens: ThemedToken[][]) {
  const existing = tokenCache.get(key);
  if (existing) {
    totalCachedLines -= existing.length;
    tokenCache.delete(key);
  }
  tokenCache.set(key, tokens);
  totalCachedLines += tokens.length;

  while (
    tokenCache.size > MAX_TOKEN_CACHE_ENTRIES ||
    (totalCachedLines > MAX_TOKEN_CACHE_LINES && tokenCache.size > 1)
  ) {
    const oldestKey = tokenCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = tokenCache.get(oldestKey);
    if (evicted) {
      totalCachedLines -= evicted.length;
    }
    tokenCache.delete(oldestKey);
  }
}

export async function highlightLines(
  cacheKey: string,
  lines: string[],
  language: string,
  shikiTheme: string,
  options?: HighlightOptions,
): Promise<ThemedToken[][]> {
  if (lines.length === 0 || !SUPPORTED_SHIKI_LANGS.has(language)) {
    return lines.map((text) => [{ content: text, offset: 0 }]);
  }

  const fullKey = `${cacheKey}:${language}:${shikiTheme}`;
  const cached = tokenCache.get(fullKey);
  if (cached) {
    tokenCache.delete(fullKey);
    tokenCache.set(fullKey, cached);
    return cached;
  }

  if (options?.signal?.aborted) {
    return lines.map((text) => [{ content: text, offset: 0 }]);
  }

  try {
    const worker = getWorker();
    if (!worker) {
      return lines.map((text) => [{ content: text, offset: 0 }]);
    }
    const tokens = await enqueueWorkerHighlight(lines, language, shikiTheme, options);
    if (!tokens) {
      return lines.map((text) => [{ content: text, offset: 0 }]);
    }
    setCachedTokens(fullKey, tokens);
    return tokens;
  } catch {
    return lines.map((text) => [{ content: text, offset: 0 }]);
  }
}

/**
 * Drops whole-line insert/delete spans on purely added/deleted lines where the
 * line background already indicates the change, while keeping partial word-diff
 * spans on replaced lines and all update/move spans.
 */
export function filterRedundantWholeLineSpans(
  line: Pick<DiffLine, "kind" | "text" | "spans">,
): DiffSpan[] {
  const expectedOp: DiffSpanOperation | null =
    line.kind === "added"
      ? "insert"
      : line.kind === "deleted"
        ? "delete"
        : null;
  if (!expectedOp || line.spans.length === 0) {
    return line.spans;
  }
  if (!line.spans.every((span) => span.operation === expectedOp)) {
    return line.spans;
  }

  const text = line.text;
  let firstNonWs = 0;
  while (firstNonWs < text.length && /\s/.test(text[firstNonWs])) {
    firstNonWs++;
  }
  let lastNonWs = text.length;
  while (lastNonWs > firstNonWs && /\s/.test(text[lastNonWs - 1])) {
    lastNonWs--;
  }
  if (firstNonWs >= lastNonWs) {
    return [];
  }

  const sorted = [...line.spans].sort(
    (a, b) => a.startCol - b.startCol || a.endCol - b.endCol,
  );
  let spanIdx = 0;
  let coveredEnd = -1;
  for (let i = firstNonWs; i < lastNonWs; i++) {
    if (/\s/.test(text[i])) continue;
    while (spanIdx < sorted.length && sorted[spanIdx].startCol <= i) {
      if (sorted[spanIdx].endCol > coveredEnd) {
        coveredEnd = sorted[spanIdx].endCol;
      }
      spanIdx++;
    }
    if (i >= coveredEnd) {
      return line.spans;
    }
  }

  return [];
}

/**
 * Splits syntax-highlighted tokens across OmniDiff/word-diff spans so both syntax color
 * and diff highlight render cleanly as plain text nodes (never v-html).
 */
export function mergeSyntaxAndDiffSpans(
  text: string,
  syntaxTokens: ThemedToken[] | undefined,
  diffSpans: DiffSpan[],
  searchMatch?: { startCol: number; endCol: number } | null,
): RenderedSegment[] {
  if (text.length === 0) {
    return [{ text: "", color: null, operation: null }];
  }

  const baseTokens: Array<{ start: number; end: number; color: string | null }> = [];
  if (syntaxTokens && syntaxTokens.length > 0) {
    let cursor = 0;
    for (const tok of syntaxTokens) {
      const len = tok.content.length;
      if (len > 0) {
        baseTokens.push({
          start: cursor,
          end: Math.min(cursor + len, text.length),
          color: tok.color ?? null,
        });
        cursor += len;
      }
    }
    if (cursor < text.length) {
      baseTokens.push({ start: cursor, end: text.length, color: null });
    }
  } else {
    baseTokens.push({ start: 0, end: text.length, color: null });
  }

  const matchStart = searchMatch
    ? Math.max(0, Math.min(searchMatch.startCol, text.length))
    : 0;
  const matchEnd = searchMatch
    ? Math.max(matchStart, Math.min(searchMatch.endCol, text.length))
    : 0;
  const hasSearchMatch = matchEnd > matchStart;

  if (diffSpans.length === 0 && !hasSearchMatch) {
    return baseTokens.map((t) => ({
      text: text.slice(t.start, t.end),
      color: t.color,
      operation: null,
    }));
  }

  const normalizedSpans = diffSpans
    .map((span) => ({
      start: Math.max(0, Math.min(span.startCol, text.length)),
      end: Math.max(0, Math.min(span.endCol, text.length)),
      operation: span.operation,
    }))
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  if (normalizedSpans.length === 0 && !hasSearchMatch) {
    return baseTokens.map((t) => ({
      text: text.slice(t.start, t.end),
      color: t.color,
      operation: null,
    }));
  }

  const points = new Set<number>([0, text.length]);
  for (const tok of baseTokens) {
    points.add(tok.start);
    points.add(tok.end);
  }
  for (const span of normalizedSpans) {
    points.add(span.start);
    points.add(span.end);
  }
  if (hasSearchMatch) {
    points.add(matchStart);
    points.add(matchEnd);
  }

  const sorted = Array.from(points).sort((a, b) => a - b);
  const segments: RenderedSegment[] = [];
  let tokIdx = 0;
  let spanIdx = 0;

  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (end <= start) continue;

    while (tokIdx < baseTokens.length && baseTokens[tokIdx].end <= start) {
      tokIdx++;
    }
    while (
      spanIdx < normalizedSpans.length &&
      normalizedSpans[spanIdx].end <= start
    ) {
      spanIdx++;
    }

    const tok =
      tokIdx < baseTokens.length &&
      baseTokens[tokIdx].start <= start &&
      end <= baseTokens[tokIdx].end
        ? baseTokens[tokIdx]
        : undefined;
    const span =
      spanIdx < normalizedSpans.length &&
      normalizedSpans[spanIdx].start <= start &&
      end <= normalizedSpans[spanIdx].end
        ? normalizedSpans[spanIdx]
        : undefined;
    const isMatch = hasSearchMatch && start >= matchStart && end <= matchEnd;

    segments.push({
      text: text.slice(start, end),
      color: tok?.color ?? null,
      operation: span?.operation ?? null,
      ...(isMatch ? { searchMatch: true } : {}),
    });
  }

  return segments;
}
