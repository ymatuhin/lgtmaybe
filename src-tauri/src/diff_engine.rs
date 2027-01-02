use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use omnidiff::{Diff, Operation, Preset, Side};
use rayon::prelude::*;
use similar::{ChangeTag, TextDiff};

use crate::classifier::{
    classify_mechanical_with_code, compute_import_line_mask_for_path, extract_changed_definitions,
};
use crate::git::{FileSideData, RawChangedFile};
use crate::images::is_image_path;
use crate::models::{
    BinaryFileInfo, ChangedDefinitionSummary, CollapsedGap, DiffSide, ContextExpansion,
    DiffEngineMode, DiffHunk, DiffLine, DiffLineKind, DiffSearchMatch, DiffSearchResponse,
    DiffSpan, DiffSpanOperation, FileDiffDetail, FileStatus, MechanicalSummary, MoveArrow,
    MoveDirection,
};
use crate::storage::sha256_hex;

const CONTEXT_LINES: usize = 3;
const MAX_SUMMARY_CACHE_ENTRIES: usize = 10_000;
const MAX_DETAIL_CACHE_ENTRIES: usize = 200;
const MAX_TEXT_CACHE_ENTRIES: usize = 400;
const MAX_CHANGED_FILES_CACHE_ENTRIES: usize = 32;
const MAX_INCREMENTAL_ENTRY_CACHE_ENTRIES: usize = 10_000;
const MAX_SEARCH_LINES_CACHE_ENTRIES: usize = 500;
const MAX_CROSS_FILE_MOVES_CACHE_ENTRIES: usize = 32;

type RepoTargetKey = (String, String);

/// omnidiff can panic on some inputs (e.g. integer underflow in 0.8.0);
/// returns `None` so the caller falls back to the line diff for this file only.
fn catch_omnidiff_panic<T>(compute: impl FnOnce() -> T) -> Option<T> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(compute)).ok()
}
type ChangedFilesByPath = HashMap<String, RawChangedFile>;

struct BoundedCache<K, V> {
    entries: Mutex<HashMap<K, (u64, V)>>,
    max_entries: usize,
    seq: AtomicU64,
}

impl<K: Eq + Hash + Clone, V: Clone> BoundedCache<K, V> {
    fn new(max_entries: usize) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            max_entries,
            seq: AtomicU64::new(0),
        }
    }

    fn next_seq(&self) -> u64 {
        self.seq.fetch_add(1, Ordering::Relaxed)
    }

    fn get(&self, key: &K) -> Option<V> {
        let mut map = self.entries.lock().unwrap();
        if let Some((seq, val)) = map.get_mut(key) {
            *seq = self.next_seq();
            return Some(val.clone());
        }
        None
    }

    fn insert(&self, key: K, value: V) {
        let mut map = self.entries.lock().unwrap();
        if map.len() >= self.max_entries && !map.contains_key(&key) {
            let mut order: Vec<(u64, K)> =
                map.iter().map(|(k, (seq, _))| (*seq, k.clone())).collect();
            order.sort_unstable_by_key(|(seq, _)| *seq);
            let drop_count = (order.len() / 2).max(1);
            for (_, old_key) in order.into_iter().take(drop_count) {
                map.remove(&old_key);
            }
        }
        map.insert(key, (self.next_seq(), value));
    }

    fn insert_if(&self, key: K, value: V, should_replace: impl FnOnce(&V) -> bool) -> V {
        let mut map = self.entries.lock().unwrap();
        if let Some((seq, existing)) = map.get_mut(&key) {
            *seq = self.next_seq();
            if !should_replace(existing) {
                return existing.clone();
            }
            *existing = value.clone();
            return value;
        }
        if map.len() >= self.max_entries {
            let mut order: Vec<(u64, K)> =
                map.iter().map(|(k, (seq, _))| (*seq, k.clone())).collect();
            order.sort_unstable_by_key(|(seq, _)| *seq);
            let drop_count = (order.len() / 2).max(1);
            for (_, old_key) in order.into_iter().take(drop_count) {
                map.remove(&old_key);
            }
        }
        map.insert(key, (self.next_seq(), value.clone()));
        value
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SummaryCacheKey {
    before_hash: String,
    after_hash: String,
    path: String,
    old_path: Option<String>,
    status_code: u8,
    line_limit: usize,
    byte_limit: usize,
}

impl SummaryCacheKey {
    fn new(
        before_hash: &str,
        after_hash: &str,
        status: FileStatus,
        old_path: Option<&str>,
        path: &str,
        line_limit: usize,
        byte_limit: usize,
    ) -> Self {
        Self {
            before_hash: before_hash.to_string(),
            after_hash: after_hash.to_string(),
            path: path.to_string(),
            old_path: old_path.map(str::to_string),
            status_code: status as u8,
            line_limit,
            byte_limit,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct DetailCacheKey {
    before_hash: String,
    after_hash: String,
    path: String,
    old_path: Option<String>,
    status_code: u8,
    old_mode: Option<String>,
    new_mode: Option<String>,
    engine: DiffEngineMode,
    ignore_whitespace: bool,
    force_full_view: bool,
    line_limit: usize,
    byte_limit: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct IncrementalEntryKey {
    pub repo_path: String,
    pub path: String,
    pub old_path: Option<String>,
    pub status_code: u8,
    pub old_mode: Option<String>,
    pub new_mode: Option<String>,
    pub old_oid: Option<String>,
    pub after_stamp: String,
    pub line_limit: usize,
    pub byte_limit: usize,
}

#[derive(Debug, Clone)]
pub struct CachedIncrementalEntry {
    pub before_hash: String,
    pub after_hash: String,
    pub before_size_bytes: usize,
    pub after_size_bytes: usize,
    pub summary: Arc<CachedSummary>,
}

#[derive(Debug, Clone)]
pub struct CachedSummary {
    pub additions: usize,
    pub deletions: usize,
    pub is_binary: bool,
    pub is_image: bool,
    pub is_large: bool,
    pub is_minified: bool,
    pub before_line_count: usize,
    pub after_line_count: usize,
    pub change_badge: Option<crate::models::ChangeBadge>,
    pub mechanical: Option<MechanicalSummary>,
    pub changed_definitions: Vec<ChangedDefinitionSummary>,
    pub is_ast_settled: bool,
}

#[derive(Debug, Clone)]
pub struct SearchableDiffLine {
    pub line_number: usize,
    pub side: DiffSide,
    pub line_kind: DiffLineKind,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SearchLinesCacheKey {
    before_hash: String,
    after_hash: String,
    path: String,
    line_limit: usize,
    byte_limit: usize,
}

pub struct DiffCache {
    summaries: BoundedCache<SummaryCacheKey, Arc<CachedSummary>>,
    details: BoundedCache<DetailCacheKey, Arc<FileDiffDetail>>,
    texts: BoundedCache<String, Arc<Vec<String>>>,
    changed_files: BoundedCache<RepoTargetKey, Arc<ChangedFilesByPath>>,
    changed_files_order: BoundedCache<RepoTargetKey, Arc<Vec<RawChangedFile>>>,
    incremental_entries: BoundedCache<IncrementalEntryKey, CachedIncrementalEntry>,
    search_lines: BoundedCache<SearchLinesCacheKey, Arc<Vec<SearchableDiffLine>>>,
    cross_file_moves: BoundedCache<
        crate::cross_file_moves::CrossFileMoveKey,
        Arc<crate::cross_file_moves::CrossFileMoveIndex>,
    >,
    cross_file_moves_lock: Mutex<()>,
}

impl Default for DiffCache {
    fn default() -> Self {
        Self {
            summaries: BoundedCache::new(MAX_SUMMARY_CACHE_ENTRIES),
            details: BoundedCache::new(MAX_DETAIL_CACHE_ENTRIES),
            texts: BoundedCache::new(MAX_TEXT_CACHE_ENTRIES),
            changed_files: BoundedCache::new(MAX_CHANGED_FILES_CACHE_ENTRIES),
            changed_files_order: BoundedCache::new(MAX_CHANGED_FILES_CACHE_ENTRIES),
            incremental_entries: BoundedCache::new(MAX_INCREMENTAL_ENTRY_CACHE_ENTRIES),
            search_lines: BoundedCache::new(MAX_SEARCH_LINES_CACHE_ENTRIES),
            cross_file_moves: BoundedCache::new(MAX_CROSS_FILE_MOVES_CACHE_ENTRIES),
            cross_file_moves_lock: Mutex::new(()),
        }
    }
}

impl DiffCache {
    pub fn get_incremental_entry(
        &self,
        key: &IncrementalEntryKey,
    ) -> Option<CachedIncrementalEntry> {
        self.incremental_entries.get(key)
    }

    pub fn store_incremental_entry(
        &self,
        key: IncrementalEntryKey,
        entry: CachedIncrementalEntry,
    ) {
        let incoming_settled = entry.summary.is_ast_settled;
        self.incremental_entries.insert_if(key, entry, |existing| {
            !existing.summary.is_ast_settled || incoming_settled
        });
    }

    pub fn store_changed_files(&self, repo_path: &str, target_key: &str, files: &[RawChangedFile]) {
        let lookup: ChangedFilesByPath = files
            .iter()
            .cloned()
            .map(|f| (f.path.clone(), f))
            .collect();
        let key = (repo_path.to_string(), target_key.to_string());
        self.changed_files.insert(key.clone(), Arc::new(lookup));
        self.changed_files_order
            .insert(key, Arc::new(files.to_vec()));
    }

    pub fn get_all_changed_files(
        &self,
        repo_path: &str,
        target_key: &str,
    ) -> Option<Arc<Vec<RawChangedFile>>> {
        let key = (repo_path.to_string(), target_key.to_string());
        self.changed_files_order.get(&key)
    }

    pub fn get_changed_file(
        &self,
        repo_path: &str,
        target_key: &str,
        path: &str,
    ) -> Option<RawChangedFile> {
        let key = (repo_path.to_string(), target_key.to_string());
        self.changed_files
            .get(&key)
            .and_then(|files| files.get(path).cloned())
    }

    pub fn get_or_compute_cross_file_moves(
        &self,
        key: crate::cross_file_moves::CrossFileMoveKey,
        compute: impl FnOnce() -> crate::cross_file_moves::CrossFileMoveIndex,
    ) -> Arc<crate::cross_file_moves::CrossFileMoveIndex> {
        let _guard = self.cross_file_moves_lock.lock().unwrap();
        if let Some(hit) = self.cross_file_moves.get(&key) {
            return hit;
        }
        let computed = Arc::new(compute());
        self.cross_file_moves.insert(key, computed.clone());
        computed
    }

    pub fn store_text_lines(&self, hash: &str, text: &str) {
        if self.texts.get(&hash.to_string()).is_some() {
            return;
        }
        let lines: Vec<String> = text.lines().map(|l| l.to_string()).collect();
        self.texts.insert(hash.to_string(), Arc::new(lines));
    }

    pub fn get_text_lines(&self, hash: &str) -> Option<Arc<Vec<String>>> {
        self.texts.get(&hash.to_string())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn get_or_compute_summary_fast_from_sides(
        &self,
        status: FileStatus,
        old_path: Option<&str>,
        path: &str,
        before: &FileSideData,
        after: &FileSideData,
        line_limit: usize,
        byte_limit: usize,
    ) -> (String, String, Arc<CachedSummary>) {
        match (before, after) {
            (FileSideData::Loaded(b), FileSideData::Loaded(a)) => {
                self.get_or_compute_summary_fast(status, old_path, path, b, a, line_limit, byte_limit)
            }
            _ => {
                let before_hash = before.content_hash();
                let after_hash = after.content_hash();
                let summary = Arc::new(oversized_summary(path, before, after));
                (before_hash, after_hash, summary)
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn get_or_compute_summary_from_sides(
        &self,
        status: FileStatus,
        old_path: Option<&str>,
        path: &str,
        before: &FileSideData,
        after: &FileSideData,
        line_limit: usize,
        byte_limit: usize,
    ) -> (String, String, Arc<CachedSummary>) {
        match (before, after) {
            (FileSideData::Loaded(b), FileSideData::Loaded(a)) => {
                self.get_or_compute_summary(status, old_path, path, b, a, line_limit, byte_limit)
            }
            _ => {
                let before_hash = before.content_hash();
                let after_hash = after.content_hash();
                let summary = Arc::new(oversized_summary(path, before, after));
                (before_hash, after_hash, summary)
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn get_or_compute_summary_fast(
        &self,
        status: FileStatus,
        old_path: Option<&str>,
        path: &str,
        before: &[u8],
        after: &[u8],
        line_limit: usize,
        byte_limit: usize,
    ) -> (String, String, Arc<CachedSummary>) {
        let before_hash = sha256_hex(before);
        let after_hash = sha256_hex(after);
        let summary = self.get_or_compute_summary_fast_with_hashes(
            &before_hash,
            &after_hash,
            status,
            old_path,
            path,
            before,
            after,
            line_limit,
            byte_limit,
        );
        (before_hash, after_hash, summary)
    }

    #[allow(clippy::too_many_arguments)]
    fn get_or_compute_summary_fast_with_hashes(
        &self,
        before_hash: &str,
        after_hash: &str,
        status: FileStatus,
        old_path: Option<&str>,
        path: &str,
        before: &[u8],
        after: &[u8],
        line_limit: usize,
        byte_limit: usize,
    ) -> Arc<CachedSummary> {
        let key = SummaryCacheKey::new(
            before_hash,
            after_hash,
            status,
            old_path,
            path,
            line_limit,
            byte_limit,
        );
        if let Some(hit) = self.summaries.get(&key) {
            return hit;
        }
        let summary = Arc::new(analyze_file_summary_fast(
            status, old_path, path, before, after, line_limit, byte_limit,
        ));
        // Never downgrade a concurrently populated AST-settled entry
        self.summaries
            .insert_if(key, summary, |existing| !existing.is_ast_settled)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn get_or_compute_summary(
        &self,
        status: FileStatus,
        old_path: Option<&str>,
        path: &str,
        before: &[u8],
        after: &[u8],
        line_limit: usize,
        byte_limit: usize,
    ) -> (String, String, Arc<CachedSummary>) {
        let before_hash = sha256_hex(before);
        let after_hash = sha256_hex(after);
        let key = SummaryCacheKey::new(
            &before_hash,
            &after_hash,
            status,
            old_path,
            path,
            line_limit,
            byte_limit,
        );

        let existing = self.summaries.get(&key);
        if let Some(ref hit) = existing
            && hit.is_ast_settled
        {
            return (before_hash, after_hash, hit.clone());
        }

        let base = existing.unwrap_or_else(|| {
            Arc::new(analyze_file_summary_fast(
                status, old_path, path, before, after, line_limit, byte_limit,
            ))
        });

        let summary = if base.is_ast_settled {
            base
        } else {
            let before_text = std::str::from_utf8(before).unwrap_or("");
            let after_text = std::str::from_utf8(after).unwrap_or("");
            let enriched = catch_omnidiff_panic(|| {
                let diff = Diff::from_texts(
                    before_text,
                    after_text,
                    Path::new(old_path.unwrap_or(path)),
                    Path::new(path),
                );
                enrich_summary_with_omnidiff(
                    &base,
                    status,
                    old_path,
                    path,
                    before_text,
                    after_text,
                    &diff,
                )
            });
            // On panic keep the line-based summary and settle it so it isn't retried
            Arc::new(enriched.unwrap_or_else(|| CachedSummary {
                is_ast_settled: true,
                ..(*base).clone()
            }))
        };

        self.summaries.insert(key, summary.clone());
        (before_hash, after_hash, summary)
    }

    #[allow(clippy::too_many_arguments)]
    fn upgrade_summary_with_omnidiff(
        &self,
        before_hash: &str,
        after_hash: &str,
        status: FileStatus,
        old_path: Option<&str>,
        path: &str,
        line_limit: usize,
        byte_limit: usize,
        base: &CachedSummary,
        before_text: &str,
        after_text: &str,
        diff: &Diff,
    ) -> Arc<CachedSummary> {
        let upgraded = Arc::new(enrich_summary_with_omnidiff(
            base,
            status,
            old_path,
            path,
            before_text,
            after_text,
            diff,
        ));
        let key = SummaryCacheKey::new(
            before_hash,
            after_hash,
            status,
            old_path,
            path,
            line_limit,
            byte_limit,
        );
        self.summaries.insert(key, upgraded.clone());
        upgraded
    }

    fn get_detail(&self, key: &DetailCacheKey) -> Option<Arc<FileDiffDetail>> {
        self.details.get(key)
    }

    fn store_detail(&self, key: DetailCacheKey, detail: FileDiffDetail) {
        self.details.insert(key, Arc::new(detail));
    }

    pub fn get_cached_detail_for_search(
        &self,
        before_hash: &str,
        after_hash: &str,
        raw: &RawChangedFile,
        line_limit: usize,
        byte_limit: usize,
    ) -> Option<Arc<FileDiffDetail>> {
        for engine in [DiffEngineMode::Structural, DiffEngineMode::Line] {
            let key = DetailCacheKey {
                before_hash: before_hash.to_string(),
                after_hash: after_hash.to_string(),
                path: raw.path.clone(),
                old_path: raw.old_path.clone(),
                status_code: raw.status as u8,
                old_mode: raw.old_mode.clone(),
                new_mode: raw.new_mode.clone(),
                engine,
                ignore_whitespace: false,
                force_full_view: false,
                line_limit,
                byte_limit,
            };
            if let Some(detail) = self.details.get(&key) {
                return Some(detail);
            }
        }
        None
    }

    pub fn get_search_lines(
        &self,
        before_hash: &str,
        after_hash: &str,
        path: &str,
        line_limit: usize,
        byte_limit: usize,
    ) -> Option<Arc<Vec<SearchableDiffLine>>> {
        let key = SearchLinesCacheKey {
            before_hash: before_hash.to_string(),
            after_hash: after_hash.to_string(),
            path: path.to_string(),
            line_limit,
            byte_limit,
        };
        self.search_lines.get(&key)
    }

    pub fn store_search_lines(
        &self,
        before_hash: &str,
        after_hash: &str,
        path: &str,
        line_limit: usize,
        byte_limit: usize,
        lines: Vec<SearchableDiffLine>,
    ) -> Arc<Vec<SearchableDiffLine>> {
        let key = SearchLinesCacheKey {
            before_hash: before_hash.to_string(),
            after_hash: after_hash.to_string(),
            path: path.to_string(),
            line_limit,
            byte_limit,
        };
        let arc = Arc::new(lines);
        self.search_lines.insert(key, arc.clone());
        arc
    }
}

pub fn is_binary_bytes(bytes: &[u8]) -> bool {
    if bytes.is_empty() {
        return false;
    }
    let sample_len = bytes.len().min(8192);
    if bytes[..sample_len].contains(&0) {
        return true;
    }
    std::str::from_utf8(bytes).is_err()
}

pub fn is_minified(path: &str, text: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".min.js") || lower.ends_with(".min.css") || lower.ends_with(".bundle.js") {
        return true;
    }
    if lower.ends_with(".md") || lower.ends_with(".txt") || lower.ends_with(".svg") {
        return false;
    }
    if text.len() < 4_000 {
        return false;
    }
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return false;
    }
    let max_line = lines.iter().map(|l| l.len()).max().unwrap_or(0);
    let avg_line = text.len() / lines.len();
    max_line > 2_000 || avg_line > 300
}

pub fn byte_col_to_utf16(line: &str, byte_col: usize) -> usize {
    let mut clamped = byte_col.min(line.len());
    while clamped > 0 && !line.is_char_boundary(clamped) {
        clamped -= 1;
    }
    line[..clamped].encode_utf16().count()
}

pub fn detect_language_slug(path: &str) -> String {
    let name = Path::new(path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match name.as_str() {
        "dockerfile" => return "docker".into(),
        name if name.starts_with("dockerfile.") => return "docker".into(),
        "makefile" => return "make".into(),
        "cmakelists.txt" => return "cmake".into(),
        "justfile" | ".justfile" => return "just".into(),
        "codeowners" => return "codeowners".into(),
        "nginx.conf" => return "nginx".into(),
        ".envrc" | ".bashrc" | ".zshrc" => return "bash".into(),
        ".env" => return "dotenv".into(),
        name if name.starts_with(".env.") => return "dotenv".into(),
        name if name.ends_with(".blade.php") => return "blade".into(),
        _ => {}
    }

    let ext = Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default();
    match ext {
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "tsx",
        "js" | "mjs" | "cjs" => "javascript",
        "jsx" => "jsx",
        "vue" => "vue",
        "svelte" => "svelte",
        "astro" => "astro",
        "rs" => "rust",
        "py" => "python",
        "go" => "go",
        "java" => "java",
        "kt" | "kts" => "kotlin",
        "swift" => "swift",
        "lua" => "lua",
        "dart" => "dart",
        "scala" => "scala",
        "ex" | "exs" => "elixir",
        "zig" => "zig",
        "hs" => "haskell",
        "clj" | "cljs" | "cljc" => "clojure",
        "erl" | "hrl" => "erlang",
        "fs" | "fsx" | "fsi" => "fsharp",
        "groovy" => "groovy",
        "r" => "r",
        "jl" => "julia",
        "pl" | "pm" => "perl",
        "m" => "objective-c",
        "mm" => "objective-cpp",
        "sol" => "solidity",
        "gd" => "gdscript",
        "glsl" => "glsl",
        "wgsl" => "wgsl",
        "c" | "h" => "c",
        "cc" | "cpp" | "cxx" | "hpp" => "cpp",
        "cs" => "csharp",
        "rb" | "gemspec" | "rake" => "ruby",
        "php" => "php",
        "html" | "htm" => "html",
        "liquid" => "liquid",
        "pug" => "pug",
        "twig" => "twig",
        "hbs" => "handlebars",
        "jinja" | "j2" => "jinja",
        "haml" => "haml",
        "erb" => "erb",
        "razor" | "cshtml" => "razor",
        "css" => "css",
        "scss" => "scss",
        "less" => "less",
        "sass" => "sass",
        "styl" => "stylus",
        "pcss" => "postcss",
        "json" => "json",
        "jsonc" => "jsonc",
        "json5" => "json5",
        "jsonl" => "jsonl",
        "csv" => "csv",
        "tsv" => "tsv",
        "ini" => "ini",
        "hcl" => "hcl",
        "nix" => "nix",
        "bicep" => "bicep",
        "hjson" => "hjson",
        "jsonnet" => "jsonnet",
        "cmake" => "cmake",
        "http" | "rest" => "http",
        "log" => "log",
        "env" => "dotenv",
        "yaml" | "yml" => "yaml",
        "toml" => "toml",
        "md" | "markdown" => "markdown",
        "mdx" => "mdx",
        "mermaid" | "mmd" => "mermaid",
        "adoc" | "asciidoc" => "asciidoc",
        "rst" => "rst",
        "tex" => "latex",
        "typ" => "typst",
        "po" | "pot" => "po",
        "sh" | "bash" | "zsh" => "bash",
        "fish" => "fish",
        "ps1" | "psm1" | "psd1" => "powershell",
        "bat" | "cmd" => "bat",
        "nu" => "nushell",
        "awk" => "awk",
        "sql" => "sql",
        "graphql" | "gql" => "graphql",
        "prisma" => "prisma",
        "proto" => "proto",
        "tf" | "tfvars" => "terraform",
        "diff" | "patch" => "diff",
        "xml" | "svg" => "xml",
        _ => "text",
    }
    .to_string()
}

fn format_label_for_binary(path: &str) -> String {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_uppercase())
        .unwrap_or_else(|| "BIN".to_string())
}

fn analyze_file_summary_fast(
    status: FileStatus,
    old_path: Option<&str>,
    path: &str,
    before: &[u8],
    after: &[u8],
    line_limit: usize,
    byte_limit: usize,
) -> CachedSummary {
    let is_image = is_image_path(path);
    let is_binary = is_binary_bytes(before) || is_binary_bytes(after);

    if is_binary {
        return CachedSummary {
            additions: 0,
            deletions: 0,
            is_binary: true,
            is_image,
            is_large: before.len() > byte_limit || after.len() > byte_limit,
            is_minified: false,
            before_line_count: 0,
            after_line_count: 0,
            change_badge: None,
            mechanical: if status == FileStatus::Renamed && before == after {
                Some(MechanicalSummary::pure_file_rename(old_path.unwrap_or(path), path))
            } else {
                None
            },
            changed_definitions: Vec::new(),
            is_ast_settled: true,
        };
    }

    let before_text = std::str::from_utf8(before).unwrap_or("");
    let after_text = std::str::from_utf8(after).unwrap_or("");
    let before_line_count = before_text.lines().count();
    let after_line_count = after_text.lines().count();
    let is_large = before_line_count > line_limit
        || after_line_count > line_limit
        || before.len() > byte_limit
        || after.len() > byte_limit;
    let minified = is_minified(path, after_text) || is_minified(path, before_text);

    let is_pure_rename = status == FileStatus::Renamed && before_text == after_text;

    let (additions, deletions) = if is_large || minified || is_pure_rename {
        (0, 0)
    } else if matches!(status, FileStatus::Added | FileStatus::Untracked) {
        (after_line_count, 0)
    } else if status == FileStatus::Deleted {
        (0, before_line_count)
    } else {
        let mut adds = 0usize;
        let mut dels = 0usize;
        for change in TextDiff::from_lines(before_text, after_text).iter_all_changes() {
            match change.tag() {
                ChangeTag::Insert => adds += 1,
                ChangeTag::Delete => dels += 1,
                ChangeTag::Equal => {}
            }
        }
        (adds, dels)
    };

    let mechanical = if is_pure_rename {
        Some(MechanicalSummary::pure_file_rename(old_path.unwrap_or(path), path))
    } else {
        None
    };

    let is_ast_settled = is_pure_rename || is_large || minified || is_image;

    CachedSummary {
        additions,
        deletions,
        is_binary: false,
        is_image,
        is_large,
        is_minified: minified,
        before_line_count,
        after_line_count,
        change_badge: None,
        mechanical,
        changed_definitions: Vec::new(),
        is_ast_settled,
    }
}

fn oversized_summary(path: &str, before: &FileSideData, after: &FileSideData) -> CachedSummary {
    let is_image = is_image_path(path);
    let is_binary = before.as_loaded().is_some_and(is_binary_bytes)
        || after.as_loaded().is_some_and(is_binary_bytes);
    CachedSummary {
        additions: 0,
        deletions: 0,
        is_binary,
        is_image,
        is_large: true,
        is_minified: false,
        before_line_count: 0,
        after_line_count: 0,
        change_badge: None,
        mechanical: None,
        changed_definitions: Vec::new(),
        is_ast_settled: true,
    }
}

fn enrich_summary_with_omnidiff(
    base: &CachedSummary,
    status: FileStatus,
    old_path: Option<&str>,
    path: &str,
    before_text: &str,
    after_text: &str,
    diff: &Diff,
) -> CachedSummary {
    let shared_codes = if path.ends_with(".vue") || path.ends_with(".svelte") {
        let lang = if path.ends_with(".vue") {
            omnidiff::Language::Vue
        } else {
            omnidiff::Language::HTML
        };
        Some((
            omnidiff::code::Code::parse_only(before_text, &lang),
            omnidiff::code::Code::parse_only(after_text, &lang),
        ))
    } else {
        None
    };
    let parsed_ref = shared_codes.as_ref().map(|(b, a)| (b, a));
    let mech = classify_mechanical_with_code(
        status,
        old_path,
        path,
        before_text,
        after_text,
        diff,
        parsed_ref,
    );
    let defs = extract_changed_definitions(diff);
    CachedSummary {
        change_badge: crate::change_badge::classify_change_with_code(
            path,
            before_text,
            after_text,
            diff,
            parsed_ref,
        ),
        mechanical: mech,
        changed_definitions: defs,
        is_ast_settled: true,
        ..base.clone()
    }
}

fn map_op(op: Operation) -> DiffSpanOperation {
    match op {
        Operation::Insert => DiffSpanOperation::Insert,
        Operation::Delete => DiffSpanOperation::Delete,
        Operation::Update => DiffSpanOperation::Update,
        Operation::Move => DiffSpanOperation::Move,
        _ => DiffSpanOperation::Update,
    }
}

const MIN_INTRA_MOVE_MATCHED_CHARS: usize = 8;
const MIN_INTRA_MOVE_SIMILARITY_PERCENT: usize = 65;

fn extract_meaningful_tokens(text: &str) -> Vec<&str> {
    let mut tokens = Vec::new();
    let mut start: Option<usize> = None;
    for (idx, ch) in text.char_indices() {
        let is_token_char = ch.is_alphanumeric() || ch == '_';
        match (start, is_token_char) {
            (None, true) => start = Some(idx),
            (Some(s), false) => {
                tokens.push(&text[s..idx]);
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        tokens.push(&text[s..]);
    }
    tokens
}

fn is_plausible_intra_file_move(src_text: &str, other_text: &str) -> bool {
    let src_tokens = extract_meaningful_tokens(src_text);
    let other_tokens = extract_meaningful_tokens(other_text);
    let src_chars: usize = src_tokens.iter().map(|t| t.chars().count()).sum();
    let other_chars: usize = other_tokens.iter().map(|t| t.chars().count()).sum();
    if src_chars == 0 || other_chars == 0 {
        return false;
    }

    let (first, second) = if src_tokens <= other_tokens {
        (&src_tokens, &other_tokens)
    } else {
        (&other_tokens, &src_tokens)
    };
    let diff = TextDiff::from_slices(first, second);
    let matched_chars: usize = diff
        .iter_all_changes()
        .filter(|c| c.tag() == ChangeTag::Equal)
        .map(|c| c.value().chars().count())
        .sum();
    let total_chars = src_chars + other_chars;

    matched_chars >= MIN_INTRA_MOVE_MATCHED_CHARS
        && matched_chars.saturating_mul(200)
            >= total_chars.saturating_mul(MIN_INTRA_MOVE_SIMILARITY_PERCENT)
}

fn effective_end_row(span: &omnidiff::Span) -> usize {
    if span.end.column == 0 && span.end.row > span.start.row {
        span.end.row - 1
    } else {
        span.end.row
    }
}

fn join_span_rows(lines: &[&str], span: &omnidiff::Span) -> String {
    let start = span.start.row;
    if start >= lines.len() {
        return String::new();
    }
    let clamped_end = effective_end_row(span).min(lines.len() - 1);
    lines
        .get(start..=clamped_end)
        .map(|slice| slice.join("\n"))
        .unwrap_or_default()
}

fn build_omnidiff_line_maps(
    diff: &Diff,
    side: Side,
    preset: Preset,
    lines: &[&str],
    other_lines: &[&str],
) -> (HashMap<usize, Vec<DiffSpan>>, HashMap<usize, MoveArrow>) {
    let mut spans_by_row: HashMap<usize, Vec<DiffSpan>> = HashMap::new();
    let mut arrows_by_row: HashMap<usize, MoveArrow> = HashMap::new();
    let mut next_move_id = 1usize;

    for change in diff.ranges(side, preset) {
        let op = if change.operation == Operation::Move {
            let plausible = change.other.as_ref().is_some_and(|other| {
                is_plausible_intra_file_move(
                    &join_span_rows(lines, &change.span),
                    &join_span_rows(other_lines, other),
                )
            });
            if plausible {
                DiffSpanOperation::Move
            } else {
                match side {
                    Side::Before => DiffSpanOperation::Delete,
                    Side::After => DiffSpanOperation::Insert,
                }
            }
        } else {
            map_op(change.operation)
        };

        let move_target_line = change.other.as_ref().map(|o| o.start.row + 1);
        let move_id = if op == DiffSpanOperation::Move {
            let id = next_move_id;
            next_move_id += 1;
            Some(id)
        } else {
            None
        };

        if let (Some(target_line), Some(id)) = (move_target_line, move_id) {
            let direction = match side {
                Side::Before => MoveDirection::To,
                Side::After => MoveDirection::From,
            };
            arrows_by_row.entry(change.span.start.row).or_insert(MoveArrow {
                direction,
                target_line,
                target_path: None,
                move_id: id,
            });
        }

        let start_row = change.span.start.row;
        let end_row = change.span.end.row;

        for row in start_row..=end_row {
            let Some(&line_text) = lines.get(row) else {
                break;
            };
            let start_byte = if row == start_row {
                change.span.start.column
            } else {
                0
            };
            let end_byte = if row == end_row {
                change.span.end.column
            } else {
                line_text.len()
            };
            if row == end_row && end_byte == 0 && start_row < end_row {
                continue;
            }
            let start_col = byte_col_to_utf16(line_text, start_byte);
            let end_col = byte_col_to_utf16(line_text, end_byte);
            if end_col > start_col {
                spans_by_row.entry(row).or_default().push(DiffSpan {
                    operation: op,
                    start_col,
                    end_col,
                });
            }
        }
    }

    for spans in spans_by_row.values_mut() {
        spans.sort_by_key(|s| (s.start_col, s.end_col));
    }

    (spans_by_row, arrows_by_row)
}

pub(crate) fn word_diff_spans(old_line: &str, new_line: &str) -> (Vec<DiffSpan>, Vec<DiffSpan>) {
    let td = TextDiff::from_words(old_line, new_line);
    let mut old_spans = Vec::new();
    let mut new_spans = Vec::new();
    let mut old_col = 0usize;
    let mut new_col = 0usize;

    for change in td.iter_all_changes() {
        let len_u16 = change.value().encode_utf16().count();
        match change.tag() {
            ChangeTag::Equal => {
                old_col += len_u16;
                new_col += len_u16;
            }
            ChangeTag::Delete => {
                if len_u16 > 0 {
                    old_spans.push(DiffSpan {
                        operation: DiffSpanOperation::Delete,
                        start_col: old_col,
                        end_col: old_col + len_u16,
                    });
                }
                old_col += len_u16;
            }
            ChangeTag::Insert => {
                if len_u16 > 0 {
                    new_spans.push(DiffSpan {
                        operation: DiffSpanOperation::Insert,
                        start_col: new_col,
                        end_col: new_col + len_u16,
                    });
                }
                new_col += len_u16;
            }
        }
    }

    (old_spans, new_spans)
}

#[allow(clippy::too_many_arguments)]
pub fn compute_file_diff_from_sides(
    cache: &DiffCache,
    status: FileStatus,
    old_path: Option<&str>,
    path: &str,
    old_mode: Option<&str>,
    new_mode: Option<&str>,
    before: &FileSideData,
    after: &FileSideData,
    requested_engine: DiffEngineMode,
    ignore_whitespace: bool,
    force_full_view: bool,
    can_show_since_last_review: bool,
    is_showing_since_last_review: bool,
    line_limit: usize,
    byte_limit: usize,
) -> FileDiffDetail {
    match (before, after) {
        (FileSideData::Loaded(b), FileSideData::Loaded(a)) => compute_file_diff(
            cache,
            status,
            old_path,
            path,
            old_mode,
            new_mode,
            b,
            a,
            requested_engine,
            ignore_whitespace,
            force_full_view,
            can_show_since_last_review,
            is_showing_since_last_review,
            line_limit,
            byte_limit,
        ),
        _ => {
            let summary = oversized_summary(path, before, after);
            FileDiffDetail {
                path: path.to_string(),
                old_path: old_path.map(str::to_string),
                language: detect_language_slug(path),
                engine_used: requested_engine,
                is_structural_available: false,
                is_large: true,
                is_minified: false,
                is_binary: summary.is_binary,
                is_image: summary.is_image,
                is_forced_full_view: false,
                binary_info: summary.is_binary.then(|| BinaryFileInfo {
                    format: format_label_for_binary(path),
                    before_size_bytes: before.size_bytes(),
                    after_size_bytes: after.size_bytes(),
                }),
                hunks: Vec::new(),
                trailing_gap: None,
                before_line_count: 0,
                after_line_count: 0,
                mechanical: None,
                can_show_since_last_review,
                is_showing_since_last_review,
                before_hash: before.content_hash(),
                after_hash: after.content_hash(),
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn compute_file_diff(
    cache: &DiffCache,
    status: FileStatus,
    old_path: Option<&str>,
    path: &str,
    old_mode: Option<&str>,
    new_mode: Option<&str>,
    before_bytes: &[u8],
    after_bytes: &[u8],
    requested_engine: DiffEngineMode,
    ignore_whitespace: bool,
    force_full_view: bool,
    can_show_since_last_review: bool,
    is_showing_since_last_review: bool,
    line_limit: usize,
    byte_limit: usize,
) -> FileDiffDetail {
    let before_hash = sha256_hex(before_bytes);
    let after_hash = sha256_hex(after_bytes);
    let detail_key = DetailCacheKey {
        before_hash: before_hash.clone(),
        after_hash: after_hash.clone(),
        path: path.to_string(),
        old_path: old_path.map(|s| s.to_string()),
        status_code: status as u8,
        old_mode: old_mode.map(str::to_string),
        new_mode: new_mode.map(str::to_string),
        engine: requested_engine,
        ignore_whitespace,
        force_full_view,
        line_limit,
        byte_limit,
    };

    if let Some(hit) = cache.get_detail(&detail_key) {
        if !hit.is_binary {
            if let Ok(before_text) = std::str::from_utf8(before_bytes) {
                cache.store_text_lines(&before_hash, before_text);
            }
            if let Ok(after_text) = std::str::from_utf8(after_bytes) {
                cache.store_text_lines(&after_hash, after_text);
            }
        }
        let mut detail = (*hit).clone();
        detail.can_show_since_last_review = can_show_since_last_review;
        detail.is_showing_since_last_review = is_showing_since_last_review;
        return detail;
    }

    let mut summary = cache.get_or_compute_summary_fast_with_hashes(
        &before_hash,
        &after_hash,
        status,
        old_path,
        path,
        before_bytes,
        after_bytes,
        line_limit,
        byte_limit,
    );
    let language = detect_language_slug(path);

    if summary.is_binary {
        let detail = FileDiffDetail {
            path: path.to_string(),
            old_path: old_path.map(|s| s.to_string()),
            language,
            engine_used: DiffEngineMode::Line,
            is_structural_available: false,
            is_large: summary.is_large,
            is_minified: false,
            is_binary: true,
            is_image: summary.is_image,
            is_forced_full_view: force_full_view,
            binary_info: Some(BinaryFileInfo {
                format: format_label_for_binary(path),
                before_size_bytes: before_bytes.len(),
                after_size_bytes: after_bytes.len(),
            }),
            hunks: Vec::new(),
            trailing_gap: None,
            before_line_count: 0,
            after_line_count: 0,
            mechanical: summary.mechanical.clone(),
            can_show_since_last_review,
            is_showing_since_last_review,
            before_hash,
            after_hash,
        };
        cache.store_detail(detail_key, detail.clone());
        return detail;
    }

    let before_text = std::str::from_utf8(before_bytes).unwrap_or("");
    let after_text = std::str::from_utf8(after_bytes).unwrap_or("");
    cache.store_text_lines(&before_hash, before_text);
    cache.store_text_lines(&after_hash, after_text);

    if (summary.is_large || summary.is_minified) && !force_full_view {
        let detail = FileDiffDetail {
            path: path.to_string(),
            old_path: old_path.map(|s| s.to_string()),
            language,
            engine_used: requested_engine,
            is_structural_available: false,
            is_large: summary.is_large,
            is_minified: summary.is_minified,
            is_binary: false,
            is_image: summary.is_image,
            is_forced_full_view: false,
            binary_info: None,
            hunks: Vec::new(),
            trailing_gap: None,
            before_line_count: summary.before_line_count,
            after_line_count: summary.after_line_count,
            mechanical: summary.mechanical.clone(),
            can_show_since_last_review,
            is_showing_since_last_review,
            before_hash,
            after_hash,
        };
        cache.store_detail(detail_key, detail.clone());
        return detail;
    }

    let before_lines: Vec<&str> = before_text.lines().collect();
    let after_lines: Vec<&str> = after_text.lines().collect();
    let before_import_mask = compute_import_line_mask_for_path(path, before_text);
    let after_import_mask = compute_import_line_mask_for_path(path, after_text);

    let omnidiff_result = if requested_engine == DiffEngineMode::Structural {
        catch_omnidiff_panic(|| {
            let od = Diff::from_texts(
                before_text,
                after_text,
                Path::new(old_path.unwrap_or(path)),
                Path::new(path),
            );
            let upgraded = if summary.is_ast_settled {
                summary.clone()
            } else {
                cache.upgrade_summary_with_omnidiff(
                    &before_hash,
                    &after_hash,
                    status,
                    old_path,
                    path,
                    line_limit,
                    byte_limit,
                    &summary,
                    before_text,
                    after_text,
                    &od,
                )
            };
            (od, upgraded)
        })
        .map(|(od, upgraded)| {
            summary = upgraded;
            od
        })
    } else {
        None
    };

    let is_structural_available = omnidiff_result
        .as_ref()
        .is_some_and(|d| d.is_structural());
    let engine_used = if is_structural_available && requested_engine == DiffEngineMode::Structural {
        DiffEngineMode::Structural
    } else {
        DiffEngineMode::Line
    };

    let preset = if ignore_whitespace {
        Preset::Minimal
    } else {
        Preset::Extended
    };

    let is_whole_file_change = before_lines.is_empty() || after_lines.is_empty();

    let (before_spans, before_arrows, after_spans, after_arrows) =
        if let (Some(od), DiffEngineMode::Structural) = (&omnidiff_result, engine_used)
            && !is_whole_file_change
        {
            let (bs, ba) =
                build_omnidiff_line_maps(od, Side::Before, preset, &before_lines, &after_lines);
            let (as_, aa) =
                build_omnidiff_line_maps(od, Side::After, preset, &after_lines, &before_lines);
            (bs, ba, as_, aa)
        } else {
            (HashMap::new(), HashMap::new(), HashMap::new(), HashMap::new())
        };

    // Align lines with similar (comparing normalized lines when ignore_whitespace in Line mode)
    let before_norm: Vec<String>;
    let after_norm: Vec<String>;
    let ops = if ignore_whitespace && engine_used == DiffEngineMode::Line {
        before_norm = before_lines
            .iter()
            .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
            .collect();
        after_norm = after_lines
            .iter()
            .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
            .collect();
        let b_refs: Vec<&str> = before_norm.iter().map(|s| s.as_str()).collect();
        let a_refs: Vec<&str> = after_norm.iter().map(|s| s.as_str()).collect();
        TextDiff::from_slices(&b_refs, &a_refs).grouped_ops(CONTEXT_LINES)
    } else {
        TextDiff::from_slices(&before_lines, &after_lines).grouped_ops(CONTEXT_LINES)
    };

    let mut hunks = Vec::new();
    let mut prev_old_end = 0usize;
    let mut prev_new_end = 0usize;
    let mut seen_moves = HashSet::new();

    for (hunk_idx, group) in ops.iter().enumerate() {
        let first = group.first().unwrap();
        let last = group.last().unwrap();
        let old_start = first.old_range().start;
        let old_end = last.old_range().end;
        let new_start = first.new_range().start;
        let new_end = last.new_range().end;

        let mut hunk_lines = Vec::new();
        let mut any_real_change = false;
        let mut all_changed_are_imports = true;

        for op in group {
            match op.tag() {
                similar::DiffTag::Equal => {
                    for (old_i, new_i) in op.old_range().zip(op.new_range()) {
                        hunk_lines.push(DiffLine {
                            kind: DiffLineKind::Context,
                            old_line_number: Some(old_i + 1),
                            new_line_number: Some(new_i + 1),
                            text: after_lines.get(new_i).copied().unwrap_or("").to_string(),
                            spans: Vec::new(),
                            move_arrow: None,
                        });
                    }
                }
                similar::DiffTag::Delete => {
                    for old_i in op.old_range() {
                        let text = before_lines.get(old_i).copied().unwrap_or("");
                        let spans = before_spans.get(&old_i).cloned().unwrap_or_default();
                        let arrow = before_arrows.get(&old_i).cloned();
                        if !is_whole_file_change
                            && engine_used == DiffEngineMode::Structural
                            && ignore_whitespace
                            && spans.is_empty()
                            && arrow.is_none()
                        {
                            // Pure whitespace line filtered by Minimal preset
                            continue;
                        }
                        any_real_change = true;
                        if !text.trim().is_empty()
                            && !before_import_mask.get(old_i).copied().unwrap_or(false)
                        {
                            all_changed_are_imports = false;
                        }
                        let kind = if arrow.is_some()
                            || spans.iter().any(|s| s.operation == DiffSpanOperation::Move)
                        {
                            DiffLineKind::Moved
                        } else {
                            DiffLineKind::Deleted
                        };
                        let spans = if kind == DiffLineKind::Moved {
                            spans
                        } else {
                            Vec::new()
                        };
                        hunk_lines.push(DiffLine {
                            kind,
                            old_line_number: Some(old_i + 1),
                            new_line_number: None,
                            text: text.to_string(),
                            spans,
                            move_arrow: arrow,
                        });
                    }
                }
                similar::DiffTag::Insert => {
                    for new_i in op.new_range() {
                        let text = after_lines.get(new_i).copied().unwrap_or("");
                        let spans = after_spans.get(&new_i).cloned().unwrap_or_default();
                        let arrow = after_arrows.get(&new_i).cloned();
                        if !is_whole_file_change
                            && engine_used == DiffEngineMode::Structural
                            && ignore_whitespace
                            && spans.is_empty()
                            && arrow.is_none()
                        {
                            hunk_lines.push(DiffLine {
                                kind: DiffLineKind::Context,
                                old_line_number: None,
                                new_line_number: Some(new_i + 1),
                                text: text.to_string(),
                                spans: Vec::new(),
                                move_arrow: None,
                            });
                            continue;
                        }
                        any_real_change = true;
                        if !text.trim().is_empty()
                            && !after_import_mask.get(new_i).copied().unwrap_or(false)
                        {
                            all_changed_are_imports = false;
                        }
                        let kind = if arrow.is_some()
                            || spans.iter().any(|s| s.operation == DiffSpanOperation::Move)
                        {
                            DiffLineKind::Moved
                        } else {
                            DiffLineKind::Added
                        };
                        let spans = if kind == DiffLineKind::Moved {
                            spans
                        } else {
                            Vec::new()
                        };
                        hunk_lines.push(DiffLine {
                            kind,
                            old_line_number: None,
                            new_line_number: Some(new_i + 1),
                            text: text.to_string(),
                            spans,
                            move_arrow: arrow,
                        });
                    }
                }
                similar::DiffTag::Replace => {
                    let old_indices: Vec<usize> = op.old_range().collect();
                    let new_indices: Vec<usize> = op.new_range().collect();

                    // In Structural + ignore_whitespace mode, if neither side has any Minimal spans,
                    // render as context lines (formatting-only change hidden).
                    if engine_used == DiffEngineMode::Structural && ignore_whitespace {
                        let has_any_span = old_indices
                            .iter()
                            .any(|i| before_spans.contains_key(i) || before_arrows.contains_key(i))
                            || new_indices
                                .iter()
                                .any(|i| after_spans.contains_key(i) || after_arrows.contains_key(i));
                        if !has_any_span {
                            for (idx, new_i) in new_indices.iter().enumerate() {
                                hunk_lines.push(DiffLine {
                                    kind: DiffLineKind::Context,
                                    old_line_number: old_indices.get(idx).map(|i| i + 1),
                                    new_line_number: Some(new_i + 1),
                                    text: after_lines.get(*new_i).copied().unwrap_or("").to_string(),
                                    spans: Vec::new(),
                                    move_arrow: None,
                                });
                            }
                            continue;
                        }
                    }

                    // Compute word-level fallback spans for paired lines in Line mode
                    let mut fallback_old_spans: HashMap<usize, Vec<DiffSpan>> = HashMap::new();
                    let mut fallback_new_spans: HashMap<usize, Vec<DiffSpan>> = HashMap::new();
                    if engine_used == DiffEngineMode::Line {
                        let pair_count = old_indices.len().min(new_indices.len());
                        for p in 0..pair_count {
                            let oi = old_indices[p];
                            let ni = new_indices[p];
                            let (os, ns) = word_diff_spans(
                                before_lines.get(oi).copied().unwrap_or(""),
                                after_lines.get(ni).copied().unwrap_or(""),
                            );
                            fallback_old_spans.insert(oi, os);
                            fallback_new_spans.insert(ni, ns);
                        }
                    }

                    for &old_i in &old_indices {
                        let text = before_lines.get(old_i).copied().unwrap_or("");
                        any_real_change = true;
                        if !text.trim().is_empty()
                            && !before_import_mask.get(old_i).copied().unwrap_or(false)
                        {
                            all_changed_are_imports = false;
                        }
                        let spans = if engine_used == DiffEngineMode::Structural {
                            before_spans.get(&old_i).cloned().unwrap_or_default()
                        } else {
                            fallback_old_spans.remove(&old_i).unwrap_or_default()
                        };
                        let arrow = before_arrows.get(&old_i).cloned();
                        let kind = if arrow.is_some()
                            || spans.iter().any(|s| s.operation == DiffSpanOperation::Move)
                        {
                            DiffLineKind::Moved
                        } else if spans.iter().any(|s| s.operation == DiffSpanOperation::Update) {
                            DiffLineKind::Modified
                        } else {
                            DiffLineKind::Deleted
                        };
                        hunk_lines.push(DiffLine {
                            kind,
                            old_line_number: Some(old_i + 1),
                            new_line_number: None,
                            text: text.to_string(),
                            spans,
                            move_arrow: arrow,
                        });
                    }

                    for &new_i in &new_indices {
                        let text = after_lines.get(new_i).copied().unwrap_or("");
                        any_real_change = true;
                        if !text.trim().is_empty()
                            && !after_import_mask.get(new_i).copied().unwrap_or(false)
                        {
                            all_changed_are_imports = false;
                        }
                        let spans = if engine_used == DiffEngineMode::Structural {
                            after_spans.get(&new_i).cloned().unwrap_or_default()
                        } else {
                            fallback_new_spans.remove(&new_i).unwrap_or_default()
                        };
                        let arrow = after_arrows.get(&new_i).cloned();
                        let kind = if arrow.is_some()
                            || spans.iter().any(|s| s.operation == DiffSpanOperation::Move)
                        {
                            DiffLineKind::Moved
                        } else if spans.iter().any(|s| s.operation == DiffSpanOperation::Update) {
                            DiffLineKind::Modified
                        } else {
                            DiffLineKind::Added
                        };
                        hunk_lines.push(DiffLine {
                            kind,
                            old_line_number: None,
                            new_line_number: Some(new_i + 1),
                            text: text.to_string(),
                            spans,
                            move_arrow: arrow,
                        });
                    }
                }
            }
        }

        if !any_real_change {
            continue;
        }

        let gap_before = if old_start > prev_old_end || new_start > prev_new_end {
            let line_count = new_start.saturating_sub(prev_new_end);
            if line_count > 0 {
                Some(CollapsedGap {
                    id: format!("gap-before-{hunk_idx}"),
                    old_start: prev_old_end + 1,
                    old_end: old_start,
                    new_start: prev_new_end + 1,
                    new_end: new_start,
                    line_count,
                })
            } else {
                None
            }
        } else {
            None
        };

        prev_old_end = old_end;
        prev_new_end = new_end;

        for line in &mut hunk_lines {
            if let Some(arrow) = &line.move_arrow
                && !seen_moves.insert((arrow.move_id, arrow.direction as u8))
            {
                line.move_arrow = None;
            }
        }

        let header = format!(
            "@@ -{},{} +{},{} @@",
            old_start + 1,
            old_end.saturating_sub(old_start),
            new_start + 1,
            new_end.saturating_sub(new_start)
        );
        let target_row = hunk_lines
            .iter()
            .find(|l| l.kind != DiffLineKind::Context && l.new_line_number.is_some())
            .and_then(|l| l.new_line_number)
            .map(|n| n.saturating_sub(1))
            .unwrap_or(new_start);
        let context_header = find_enclosing_definition(
            omnidiff_result.as_ref(),
            &after_lines,
            &after_import_mask,
            target_row,
        );

        hunks.push(DiffHunk {
            id: format!("hunk-{hunk_idx}"),
            header,
            context_header,
            old_start: old_start + 1,
            old_count: old_end.saturating_sub(old_start),
            new_start: new_start + 1,
            new_count: new_end.saturating_sub(new_start),
            lines: hunk_lines,
            is_import_block: all_changed_are_imports,
            gap_before,
        });
    }

    let trailing_gap = if !hunks.is_empty() && prev_new_end < after_lines.len() {
        let line_count = after_lines.len().saturating_sub(prev_new_end);
        if line_count > 0 {
            Some(CollapsedGap {
                id: "gap-trailing".to_string(),
                old_start: prev_old_end + 1,
                old_end: before_lines.len(),
                new_start: prev_new_end + 1,
                new_end: after_lines.len(),
                line_count,
            })
        } else {
            None
        }
    } else {
        None
    };

    if hunks.is_empty()
        && before_bytes == after_bytes
        && let (Some(om), Some(nm)) = (old_mode, new_mode)
        && om != nm
        && om != "000000"
        && nm != "000000"
    {
        hunks.push(DiffHunk {
            id: "hunk-mode".to_string(),
            header: "@@ mode change @@".to_string(),
            context_header: None,
            old_start: 0,
            old_count: 0,
            new_start: 0,
            new_count: 0,
            lines: vec![
                DiffLine {
                    kind: DiffLineKind::Deleted,
                    old_line_number: None,
                    new_line_number: None,
                    text: format!("old mode {om}"),
                    spans: Vec::new(),
                    move_arrow: None,
                },
                DiffLine {
                    kind: DiffLineKind::Added,
                    old_line_number: None,
                    new_line_number: None,
                    text: format!("new mode {nm}"),
                    spans: Vec::new(),
                    move_arrow: None,
                },
            ],
            is_import_block: false,
            gap_before: None,
        });
    } else if !ignore_whitespace && hunks.is_empty() && before_text != after_text {
        let format_line_endings = |text: &str| -> String {
            let crlf = text.matches("\r\n").count();
            let total_lf = text.matches('\n').count();
            let lf_only = total_lf.saturating_sub(crlf);
            if crlf == 0 {
                "Line endings: LF".to_string()
            } else if lf_only == 0 {
                "Line endings: CRLF".to_string()
            } else {
                format!("Line endings: Mixed ({crlf} CRLF, {lf_only} LF)")
            }
        };
        let before_eol = format_line_endings(before_text);
        let after_eol = format_line_endings(after_text);
        let before_trailing_nl = before_text.ends_with('\n');
        let after_trailing_nl = after_text.ends_with('\n');
        let mut eol_lines = Vec::new();
        if before_eol != after_eol {
            eol_lines.push(DiffLine {
                kind: DiffLineKind::Deleted,
                old_line_number: None,
                new_line_number: None,
                text: before_eol,
                spans: Vec::new(),
                move_arrow: None,
            });
            eol_lines.push(DiffLine {
                kind: DiffLineKind::Added,
                old_line_number: None,
                new_line_number: None,
                text: after_eol,
                spans: Vec::new(),
                move_arrow: None,
            });
        }
        if before_trailing_nl != after_trailing_nl {
            eol_lines.push(DiffLine {
                kind: DiffLineKind::Deleted,
                old_line_number: None,
                new_line_number: None,
                text: if before_trailing_nl {
                    "Trailing newline at end of file".to_string()
                } else {
                    "No newline at end of file".to_string()
                },
                spans: Vec::new(),
                move_arrow: None,
            });
            eol_lines.push(DiffLine {
                kind: DiffLineKind::Added,
                old_line_number: None,
                new_line_number: None,
                text: if after_trailing_nl {
                    "Trailing newline at end of file".to_string()
                } else {
                    "No newline at end of file".to_string()
                },
                spans: Vec::new(),
                move_arrow: None,
            });
        }
        if !eol_lines.is_empty() {
            hunks.push(DiffHunk {
                id: "hunk-eol".to_string(),
                header: "@@ line endings @@".to_string(),
                context_header: None,
                old_start: 0,
                old_count: 0,
                new_start: 0,
                new_count: 0,
                lines: eol_lines,
                is_import_block: false,
                gap_before: None,
            });
        }
    }

    let detail = FileDiffDetail {
        path: path.to_string(),
        old_path: old_path.map(|s| s.to_string()),
        language,
        engine_used,
        is_structural_available,
        is_large: summary.is_large,
        is_minified: summary.is_minified,
        is_binary: false,
        is_image: summary.is_image,
        is_forced_full_view: force_full_view,
        binary_info: None,
        hunks,
        trailing_gap,
        before_line_count: before_lines.len(),
        after_line_count: after_lines.len(),
        mechanical: summary.mechanical.clone(),
        can_show_since_last_review,
        is_showing_since_last_review,
        before_hash,
        after_hash,
    };
    cache.store_detail(detail_key, detail.clone());
    detail
}

pub fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{collected}…")
    } else {
        collected
    }
}

const HEADING_PREFIXES: &[&str] = &[
    "# ",
    "## ",
    "### ",
    "fn ",
    "pub fn ",
    "pub(crate) fn ",
    "async fn ",
    "pub async fn ",
    "function ",
    "export function ",
    "export default function ",
    "async function ",
    "export async function ",
    "class ",
    "export class ",
    "def ",
    "async def ",
    "func ",
    "interface ",
    "export interface ",
    "type ",
    "export type ",
    "struct ",
    "pub struct ",
    "impl ",
    "impl<",
    "<template",
    "<script",
    "<style",
];

fn find_enclosing_definition(
    omnidiff: Option<&Diff>,
    after_lines: &[&str],
    after_import_mask: &[bool],
    target_row: usize,
) -> Option<String> {
    if let Some(od) = omnidiff
        && od.is_structural()
        && let Some(best) = od
            .definitions_of(Side::After)
            .iter()
            .filter(|def| {
                def.span().start.row <= target_row && target_row <= def.span().end.row
            })
            .max_by_key(|def| (def.depth(), std::cmp::Reverse(def.span().end.row.saturating_sub(def.span().start.row))))
    {
        let label = if best.qualified_name().chars().count() <= 60 {
            best.qualified_name()
        } else {
            best.name()
        };
        return Some(format!("{} {}", best.kind().as_str(), label));
    }

    if after_lines.is_empty() {
        return None;
    }
    let start_idx = target_row.min(after_lines.len() - 1);
    for idx in (0..=start_idx).rev() {
        if after_import_mask.get(idx).copied().unwrap_or(false) {
            continue;
        }
        let trimmed = after_lines[idx].trim();
        if !trimmed.is_empty() && HEADING_PREFIXES.iter().any(|p| trimmed.starts_with(p)) {
            return Some(truncate_chars(trimmed, 72));
        }
    }
    None
}

fn find_case_insensitive_utf16(
    line: &str,
    query_lower: &str,
    query_chars: &[char],
) -> Option<(usize, usize)> {
    if query_chars.is_empty() {
        return None;
    }
    if line.is_ascii() && query_lower.is_ascii() {
        let q = query_lower.as_bytes();
        let hay = line.as_bytes();
        if q.len() > hay.len() {
            return None;
        }
        return hay
            .windows(q.len())
            .position(|w| w.eq_ignore_ascii_case(q))
            .map(|start| (start, start + q.len()));
    }
    let mut lower_chars: Vec<(char, usize, usize)> = Vec::with_capacity(line.len());
    let mut u16_pos = 0usize;
    for ch in line.chars() {
        let u16_len = ch.len_utf16();
        for lc in ch.to_lowercase() {
            lower_chars.push((lc, u16_pos, u16_pos + u16_len));
        }
        u16_pos += u16_len;
    }

    if query_chars.len() > lower_chars.len() {
        return None;
    }

    for i in 0..=(lower_chars.len() - query_chars.len()) {
        if lower_chars[i..i + query_chars.len()]
            .iter()
            .zip(query_chars.iter())
            .all(|((c, _, _), q)| c == q)
        {
            let start_col = lower_chars[i].1;
            let end_col = lower_chars[i + query_chars.len() - 1].2;
            return Some((start_col, end_col));
        }
    }
    None
}

pub fn finalize_diff_search_matches(
    mut all_matches: Vec<DiffSearchMatch>,
    max_matches: usize,
) -> DiffSearchResponse {
    all_matches.sort_by(|a, b| {
        a.path
            .cmp(&b.path)
            .then_with(|| a.line_number.cmp(&b.line_number))
            .then_with(|| (a.side as u8).cmp(&(b.side as u8)))
    });

    let total_matches = all_matches.len();
    let truncated = total_matches > max_matches;
    if truncated {
        all_matches.truncate(max_matches);
    }

    DiffSearchResponse {
        matches: all_matches,
        total_matches,
        truncated,
    }
}

pub fn extract_searchable_lines(
    path: &str,
    before: &[u8],
    after: &[u8],
    line_limit: usize,
    byte_limit: usize,
) -> Vec<SearchableDiffLine> {
    if is_binary_bytes(before)
        || is_binary_bytes(after)
        || before.len() > byte_limit
        || after.len() > byte_limit
    {
        return Vec::new();
    }
    let before_text = std::str::from_utf8(before).unwrap_or("");
    let after_text = std::str::from_utf8(after).unwrap_or("");
    if is_minified(path, before_text) || is_minified(path, after_text) {
        return Vec::new();
    }
    let before_lines: Vec<&str> = before_text.lines().collect();
    let after_lines: Vec<&str> = after_text.lines().collect();
    if before_lines.len() > line_limit || after_lines.len() > line_limit {
        return Vec::new();
    }

    let mut searchable = Vec::new();
    let mut push_range = |range: std::ops::Range<usize>,
                          lines: &[&str],
                          side: DiffSide,
                          line_kind: DiffLineKind| {
        for idx in range {
            let text = lines.get(idx).copied().unwrap_or("");
            searchable.push(SearchableDiffLine {
                line_number: idx + 1,
                side,
                line_kind,
                text: text.to_string(),
            });
        }
    };

    let ops = TextDiff::from_slices(&before_lines, &after_lines).grouped_ops(CONTEXT_LINES);
    for group in ops {
        for op in group {
            match op.tag() {
                similar::DiffTag::Equal => push_range(
                    op.new_range(),
                    &after_lines,
                    DiffSide::After,
                    DiffLineKind::Context,
                ),
                similar::DiffTag::Delete => push_range(
                    op.old_range(),
                    &before_lines,
                    DiffSide::Before,
                    DiffLineKind::Deleted,
                ),
                similar::DiffTag::Insert => push_range(
                    op.new_range(),
                    &after_lines,
                    DiffSide::After,
                    DiffLineKind::Added,
                ),
                similar::DiffTag::Replace => {
                    push_range(
                        op.old_range(),
                        &before_lines,
                        DiffSide::Before,
                        DiffLineKind::Deleted,
                    );
                    push_range(
                        op.new_range(),
                        &after_lines,
                        DiffSide::After,
                        DiffLineKind::Added,
                    );
                }
            }
        }
    }
    searchable
}

pub fn scan_searchable_lines_matches(
    path: &str,
    lines: &[SearchableDiffLine],
    query_lower: &str,
    query_chars: &[char],
) -> Vec<DiffSearchMatch> {
    let mut file_matches = Vec::new();
    for line in lines {
        if let Some((start_col, end_col)) =
            find_case_insensitive_utf16(&line.text, query_lower, query_chars)
        {
            file_matches.push(DiffSearchMatch {
                path: path.to_string(),
                line_number: line.line_number,
                side: line.side,
                line_kind: line.line_kind,
                text: line.text.clone(),
                match_start_col: start_col,
                match_end_col: end_col,
            });
        }
    }
    file_matches
}

pub fn scan_file_diff_detail_matches(
    path: &str,
    detail: &FileDiffDetail,
    query_lower: &str,
    query_chars: &[char],
) -> Vec<DiffSearchMatch> {
    if detail.is_binary || detail.is_large || detail.is_minified {
        return Vec::new();
    }
    let mut file_matches = Vec::new();
    for hunk in &detail.hunks {
        for line in &hunk.lines {
            let (side, line_number, line_kind) = match (line.old_line_number, line.new_line_number)
            {
                (Some(_), Some(new_line)) => (DiffSide::After, new_line, DiffLineKind::Context),
                (Some(old_line), None) => (DiffSide::Before, old_line, DiffLineKind::Deleted),
                (None, Some(new_line)) => (DiffSide::After, new_line, DiffLineKind::Added),
                (None, None) => continue,
            };
            if let Some((start_col, end_col)) =
                find_case_insensitive_utf16(&line.text, query_lower, query_chars)
            {
                file_matches.push(DiffSearchMatch {
                    path: path.to_string(),
                    line_number,
                    side,
                    line_kind,
                    text: line.text.clone(),
                    match_start_col: start_col,
                    match_end_col: end_col,
                });
            }
        }
    }
    file_matches
}

pub fn search_diff_entries(
    raw_files: &[RawChangedFile],
    sides: &[(Vec<u8>, Vec<u8>)],
    query: &str,
    max_matches: usize,
    line_limit: usize,
    byte_limit: usize,
) -> DiffSearchResponse {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return DiffSearchResponse {
            matches: Vec::new(),
            total_matches: 0,
            truncated: false,
        };
    }
    let query_lower = trimmed.to_lowercase();
    let query_chars: Vec<char> = query_lower.chars().collect();

    let all_matches: Vec<DiffSearchMatch> = raw_files
        .par_iter()
        .zip(sides.par_iter())
        .flat_map_iter(|(raw, (before, after))| {
            let lines = extract_searchable_lines(&raw.path, before, after, line_limit, byte_limit);
            scan_searchable_lines_matches(&raw.path, &lines, &query_lower, &query_chars)
        })
        .collect();

    finalize_diff_search_matches(all_matches, max_matches)
}

pub fn load_cached_file_lines(cache: &DiffCache, hash: &str) -> Option<Vec<String>> {
    cache.get_text_lines(hash).map(|lines| (*lines).clone())
}

pub fn load_context_lines(
    cache: &DiffCache,
    after_hash: &str,
    old_start: usize,
    new_start: usize,
    new_end: usize,
) -> Result<ContextExpansion, String> {
    let lines_arc = cache
        .get_text_lines(after_hash)
        .ok_or_else(|| "File context is no longer cached — refresh the file".to_string())?;

    let start_idx = new_start.saturating_sub(1).min(lines_arc.len());
    let end_idx = new_end.min(lines_arc.len());

    let mut lines = Vec::new();
    for (offset, idx) in (start_idx..end_idx).enumerate() {
        let text = lines_arc[idx].clone();
        lines.push(DiffLine {
            kind: DiffLineKind::Context,
            old_line_number: Some(old_start + offset),
            new_line_number: Some(new_start + offset),
            text,
            spans: Vec::new(),
            move_arrow: None,
        });
    }
    Ok(ContextExpansion { lines })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_syntax_by_filename_and_extension() {
        for (path, expected) in [
            ("deploy/Dockerfile", "docker"),
            ("deploy/Dockerfile.dev", "docker"),
            ("DockerfileBackup", "text"),
            ("src/CMakeLists.txt", "cmake"),
            (".github/CODEOWNERS", "codeowners"),
            ("Justfile", "just"),
            ("etc/nginx.conf", "nginx"),
            ("views/page.blade.php", "blade"),
            ("blade.php", "php"),
            (".envrc", "bash"),
            (".bashrc", "bash"),
            (".zshrc", "bash"),
            ("dev.tfvars", "terraform"),
            ("app.gemspec", "ruby"),
            ("tasks/build.rake", "ruby"),
            ("analysis.R", "r"),
            ("Makefile", "make"),
            ("app/.env", "dotenv"),
            (".env.local", "dotenv"),
            ("config.env", "dotenv"),
            (".environment", "text"),
            ("query.GQL", "graphql"),
            ("template.j2", "jinja"),
            ("fix.patch", "diff"),
            ("script.exs", "elixir"),
        ] {
            assert_eq!(detect_language_slug(path), expected, "{path}");
        }
    }

    #[test]
    fn catch_omnidiff_panic_turns_panic_into_none() {
        assert_eq!(catch_omnidiff_panic(|| 1), Some(1));
        let panicked: Option<()> = catch_omnidiff_panic(|| panic!("omnidiff bug"));
        assert!(panicked.is_none());
    }

    #[test]
    fn converts_utf8_byte_col_to_utf16_on_cyrillic_and_emoji() {
        let line = "const msg = 'Привет 🚀 мир';";
        // 'Привет ' starts at byte 13, '🚀' is 4 UTF-8 bytes and 2 UTF-16 units
        let rocket_byte = line.find('🚀').unwrap();
        let after_rocket_byte = rocket_byte + '🚀'.len_utf8();
        let col_before = byte_col_to_utf16(line, rocket_byte);
        let col_after = byte_col_to_utf16(line, after_rocket_byte);
        assert_eq!(col_after - col_before, 2);
    }

    #[test]
    fn structural_diff_detects_type_annotation_and_fallback_works() {
        let cache = DiffCache::default();
        let before = b"function greet(name) {\n  return 'hi ' + name;\n}\n";
        let after = b"function greet(name: string) {\n  return 'hi ' + name;\n}\n";

        let detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "greet.ts",
            None,
            None,
            before,
            after,
            DiffEngineMode::Structural,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(detail.engine_used, DiffEngineMode::Structural);
        assert!(detail.is_structural_available);
        assert_eq!(detail.hunks.len(), 1);

        // Unknown extension falls back to Line engine with word spans
        let fallback = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "notes.unknownext",
            None,
            None,
            b"hello world\n",
            b"hello rust\n",
            DiffEngineMode::Structural,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(fallback.engine_used, DiffEngineMode::Line);
        assert!(!fallback.is_structural_available);
        assert!(!fallback.hunks.is_empty());
    }

    #[test]
    fn detects_large_binary_and_import_blocks() {
        assert!(is_binary_bytes(&[0x00, 0x01, 0x02]));
        assert!(!is_binary_bytes(b"hello utf8"));

        let cache = DiffCache::default();
        let detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "src/index.ts",
            None,
            None,
            b"import { a } from './a';\n\nconst x = 1;\n",
            b"import { a } from './a';\nimport { b } from './b';\n\nconst x = 1;\n",
            DiffEngineMode::Structural,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(detail.hunks.len(), 1);
        assert!(detail.hunks[0].is_import_block);
    }

    #[test]
    fn fast_summary_upgrades_to_ast_and_caches_details() {
        let cache = DiffCache::default();
        let before = b"import { a } from './a';\n\nconst x = 1;\n";
        let after = b"import { a } from './a';\nimport { b } from './b';\n\nconst x = 1;\n";

        let (_, _, fast) = cache.get_or_compute_summary_fast(
            FileStatus::Modified,
            None,
            "src/index.ts",
            before,
            after,
            5_000,
            1_048_576,
        );
        assert!(!fast.is_ast_settled);
        assert_eq!(fast.additions, 1);
        assert_eq!(fast.deletions, 0);
        assert!(fast.mechanical.is_none());

        let (_, _, full) = cache.get_or_compute_summary(
            FileStatus::Modified,
            None,
            "src/index.ts",
            before,
            after,
            5_000,
            1_048_576,
        );
        assert!(full.is_ast_settled);
        assert!(full.mechanical.is_some());

        let d1 = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "src/index.ts",
            None,
            None,
            before,
            after,
            DiffEngineMode::Structural,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        let d2 = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "src/index.ts",
            None,
            None,
            before,
            after,
            DiffEngineMode::Structural,
            false,
            false,
            true,
            false,
            5_000,
            1_048_576,
        );
        assert!(!d1.can_show_since_last_review);
        assert!(d2.can_show_since_last_review);
        assert_eq!(d1.hunks.len(), d2.hunks.len());
    }

    #[test]
    fn caches_before_and_after_file_lines_for_highlighting() {
        let cache = DiffCache::default();
        let before = b"<script setup lang=\"ts\">\nconst a = 1;\n</script>\n";
        let after = b"<script setup lang=\"ts\">\nconst a = 2;\n</script>\n";

        let detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "src/App.vue",
            None,
            None,
            before,
            after,
            DiffEngineMode::Line,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );

        let before_lines = load_cached_file_lines(&cache, &detail.before_hash).unwrap();
        let after_lines = load_cached_file_lines(&cache, &detail.after_hash).unwrap();
        assert_eq!(
            before_lines,
            vec!["<script setup lang=\"ts\">", "const a = 1;", "</script>"]
        );
        assert_eq!(
            after_lines,
            vec!["<script setup lang=\"ts\">", "const a = 2;", "</script>"]
        );
        assert!(load_cached_file_lines(&cache, "missing-hash").is_none());
    }

    #[test]
    fn populates_hunk_context_header_from_ast_and_fallback() {
        let cache = DiffCache::default();
        let before = b"function outer() {\n  const a = 1;\n  const b = 2;\n  const c = 3;\n  const d = 4;\n  return a + b + c + d;\n}\n";
        let after = b"function outer() {\n  const a = 1;\n  const b = 2;\n  const c = 3;\n  const d = 40;\n  return a + b + c + d;\n}\n";
        let detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "src/calc.ts",
            None,
            None,
            before,
            after,
            DiffEngineMode::Structural,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(detail.hunks.len(), 1);
        let ctx = detail.hunks[0].context_header.as_deref().unwrap_or("");
        assert!(ctx.contains("outer"), "expected outer in context header, got {ctx}");

        // Fallback on Markdown heading
        let md_before = b"# Intro\nline1\nline2\nline3\nline4\nold\n";
        let md_after = b"# Intro\nline1\nline2\nline3\nline4\nnew\n";
        let md_detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "README.md",
            None,
            None,
            md_before,
            md_after,
            DiffEngineMode::Line,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(md_detail.hunks[0].context_header.as_deref(), Some("# Intro"));

        // Fallback on Vue skips `type ...` lines inside multiline imports
        let vue_before = b"<script setup lang=\"ts\">\nimport {\n  foo,\n  type RenderedSegment,\n} from './mod';\nconst a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst emit = old();\n</script>\n";
        let vue_after = b"<script setup lang=\"ts\">\nimport {\n  foo,\n  type RenderedSegment,\n} from './mod';\nconst a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nconst emit = next();\n</script>\n";
        let vue_detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "src/Example.vue",
            None,
            None,
            vue_before,
            vue_after,
            DiffEngineMode::Line,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(
            vue_detail.hunks[0].context_header.as_deref(),
            Some("<script setup lang=\"ts\">")
        );
    }

    #[test]
    fn searches_diff_entries_case_insensitively_with_cyrillic_and_truncation() {
        let raw = vec![RawChangedFile {
            path: "src/app.ts".to_string(),
            old_path: None,
            status: FileStatus::Modified,
            old_oid: None,
            new_oid: None,
            old_mode: None,
            new_mode: None,
        }];
        let sides = vec![(
            "const msg = 'Привет мир';\nconst old = 1;\n".as_bytes().to_vec(),
            "const msg = 'ПРИВЕТ lgtmaybe';\nconst old = 2;\n".as_bytes().to_vec(),
        )];
        let res = search_diff_entries(&raw, &sides, "привет", 10, 5_000, 1_048_576);
        assert_eq!(res.total_matches, 2);
        assert!(!res.truncated);
        assert_eq!(res.matches[0].side, DiffSide::Before);
        assert_eq!(res.matches[1].side, DiffSide::After);
        assert!(res.matches[0].match_end_col > res.matches[0].match_start_col);

        let truncated = search_diff_entries(&raw, &sides, "привет", 1, 5_000, 1_048_576);
        assert_eq!(truncated.matches.len(), 1);
        assert_eq!(truncated.total_matches, 2);
        assert!(truncated.truncated);
    }

    #[test]
    fn omits_inline_spans_for_whole_file_additions_and_deletions() {
        let cache = DiffCache::default();
        let content = b"import { a } from './a';\n\nexport const x = 1;\n";

        for ignore_whitespace in [false, true] {
            let added = compute_file_diff(
                &cache,
                FileStatus::Added,
                None,
                "src/new.ts",
                None,
                None,
                b"",
                content,
                DiffEngineMode::Structural,
                ignore_whitespace,
                false,
                false,
                false,
                5_000,
                1_048_576,
            );
            assert_eq!(added.hunks.len(), 1);
            assert_eq!(added.hunks[0].lines.len(), 3);
            assert!(added.hunks[0]
                .lines
                .iter()
                .all(|l| l.kind == DiffLineKind::Added && l.spans.is_empty()));

            let deleted = compute_file_diff(
                &cache,
                FileStatus::Deleted,
                None,
                "src/old.ts",
                None,
                None,
                content,
                b"",
                DiffEngineMode::Structural,
                ignore_whitespace,
                false,
                false,
                false,
                5_000,
                1_048_576,
            );
            assert_eq!(deleted.hunks.len(), 1);
            assert_eq!(deleted.hunks[0].lines.len(), 3);
            assert!(deleted.hunks[0]
                .lines
                .iter()
                .all(|l| l.kind == DiffLineKind::Deleted && l.spans.is_empty()));
        }

        // An added file diffed against a previous review snapshot still keeps inline spans
        let since_review = compute_file_diff(
            &cache,
            FileStatus::Added,
            None,
            "src/new.ts",
            None,
            None,
            b"export const x = 1;\n",
            b"export const x = 2;\n",
            DiffEngineMode::Structural,
            false,
            false,
            true,
            true,
            5_000,
            1_048_576,
        );
        assert!(since_review.hunks[0]
            .lines
            .iter()
            .any(|l| !l.spans.is_empty()));
    }

    #[test]
    fn omits_inline_spans_for_pure_insertions_and_deletions_in_vue_script() {
        let cache = DiffCache::default();
        let before = concat!(
            "<script setup lang=\"ts\">\n",
            "const a = 1;\n",
            "const removed = 2;\n",
            "const b = 3;\n",
            "</script>\n",
        );
        let after = concat!(
            "<script setup lang=\"ts\">\n",
            "const a = 1;\n",
            "const b = 3;\n",
            "const addedOne = computed(() =>\n",
            "  a + b,\n",
            ");\n",
            "</script>\n",
        );

        let detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "src/Component.vue",
            None,
            None,
            before.as_bytes(),
            after.as_bytes(),
            DiffEngineMode::Structural,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        let lines: Vec<&DiffLine> = detail.hunks.iter().flat_map(|h| h.lines.iter()).collect();
        let added: Vec<&DiffLine> = lines
            .iter()
            .copied()
            .filter(|l| l.kind == DiffLineKind::Added)
            .collect();
        let deleted: Vec<&DiffLine> = lines
            .iter()
            .copied()
            .filter(|l| l.kind == DiffLineKind::Deleted)
            .collect();

        assert_eq!(added.len(), 3);
        assert!(added.iter().all(|l| l.spans.is_empty()));
        assert_eq!(deleted.len(), 1);
        assert!(deleted.iter().all(|l| l.spans.is_empty()));
    }

    #[test]
    fn structural_ignore_whitespace_preserves_gaps_and_inserted_context_lines() {
        let cache = DiffCache::default();

        // 1. Skipped formatting-only hunk before a real hunk must not corrupt gap_before
        let before = concat!(
            "const a = 1;\n",
            "const b = 2;\n",
            "const c = 3;\n",
            "const d = 4;\n",
            "const e = 5;\n",
            "const f = 6;\n",
            "const g = 7;\n",
            "const h = 8;\n",
            "const i = 9;\n",
            "const j = 10;\n",
        );
        let after = concat!(
            "const a   =   1;\n",
            "const b = 2;\n",
            "const c = 3;\n",
            "const d = 4;\n",
            "const e = 5;\n",
            "const f = 6;\n",
            "const g = 7;\n",
            "const h = 8;\n",
            "const i = 9;\n",
            "const j = 999;\n",
        );
        let detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "gaps.ts",
            None,
            None,
            before.as_bytes(),
            after.as_bytes(),
            DiffEngineMode::Structural,
            true,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(detail.hunks.len(), 1);
        let gap = detail.hunks[0].gap_before.as_ref().expect("gap_before must cover skipped formatting hunk");
        assert_eq!(gap.new_start, 1);
        assert_eq!(gap.old_start, 1);
        assert_eq!(gap.new_end, detail.hunks[0].new_start - 1);

        // 2. Inserted whitespace-only line inside a real hunk is kept as Context rather than dropped
        let before2 = "function f() {\n  const x = 1;\n  const y = 2;\n  return x + y;\n}\n";
        let after2 = "function f() {\n  const x = 2;\n  const y = 2;\n\n  return x + y;\n}\n";
        let detail2 = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "ins.ts",
            None,
            None,
            before2.as_bytes(),
            after2.as_bytes(),
            DiffEngineMode::Structural,
            true,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(detail2.hunks.len(), 1);
        assert!(
            detail2.hunks[0]
                .lines
                .iter()
                .any(|l| l.kind == DiffLineKind::Context && l.new_line_number == Some(4) && l.text.is_empty()),
            "expected blank inserted line 4 to be preserved as Context"
        );
    }

    #[test]
    fn emits_synthetic_hunks_for_mode_change_crlf_and_trailing_newline() {
        let cache = DiffCache::default();

        // Mode-only change (100644 -> 100755)
        let mode_detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "script.sh",
            Some("100644"),
            Some("100755"),
            b"#!/bin/sh\necho hi\n",
            b"#!/bin/sh\necho hi\n",
            DiffEngineMode::Line,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(mode_detail.hunks.len(), 1);
        assert_eq!(mode_detail.hunks[0].id, "hunk-mode");
        assert_eq!(mode_detail.hunks[0].lines.len(), 2);
        assert_eq!(mode_detail.hunks[0].lines[0].text, "old mode 100644");
        assert_eq!(mode_detail.hunks[0].lines[1].text, "new mode 100755");

        // CRLF -> LF only change
        let eol_detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "data.txt",
            None,
            None,
            b"a\r\nb\r\n",
            b"a\nb\n",
            DiffEngineMode::Line,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(eol_detail.hunks.len(), 1);
        assert_eq!(eol_detail.hunks[0].id, "hunk-eol");
        assert_eq!(eol_detail.hunks[0].lines[0].text, "Line endings: CRLF");
        assert_eq!(eol_detail.hunks[0].lines[1].text, "Line endings: LF");

        // Trailing newline added
        let nl_detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "data2.txt",
            None,
            None,
            b"hello",
            b"hello\n",
            DiffEngineMode::Line,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(nl_detail.hunks.len(), 1);
        assert_eq!(nl_detail.hunks[0].id, "hunk-eol");
        assert_eq!(nl_detail.hunks[0].lines[0].text, "No newline at end of file");
        assert_eq!(
            nl_detail.hunks[0].lines[1].text,
            "Trailing newline at end of file"
        );
    }

    #[test]
    fn cached_detail_search_matches_uncached_and_skips_synthetic_hunks() {
        let cache = DiffCache::default();
        let before = b"const msg = '\xd0\x9f\xd1\x80\xd0\xb8\xd0\xb2\xd0\xb5\xd1\x82 \xd0\xbc\xd0\xb8\xd1\x80';\nconst old = 1;\n";
        let after = b"const msg = '\xd0\x9f\xd0\xa0\xd0\x98\xd0\x92\xd0\x95\xd0\xa2 lgtmaybe';\nconst old = 2;\n";
        let raw = RawChangedFile {
            path: "src/app.ts".to_string(),
            old_path: None,
            status: FileStatus::Modified,
            old_oid: None,
            new_oid: None,
            old_mode: Some("100644".to_string()),
            new_mode: Some("100755".to_string()),
        };

        let detail = compute_file_diff(
            &cache,
            raw.status,
            raw.old_path.as_deref(),
            &raw.path,
            raw.old_mode.as_deref(),
            raw.new_mode.as_deref(),
            before,
            after,
            DiffEngineMode::Structural,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        let cached = cache
            .get_cached_detail_for_search(
                &detail.before_hash,
                &detail.after_hash,
                &raw,
                5_000,
                1_048_576,
            )
            .expect("expected Structural detail hit");

        let query_lower = "привет";
        let query_chars: Vec<char> = query_lower.chars().collect();
        let from_detail = finalize_diff_search_matches(
            scan_file_diff_detail_matches(&raw.path, &cached, query_lower, &query_chars),
            10,
        );
        let uncached = search_diff_entries(
            std::slice::from_ref(&raw),
            &[(before.to_vec(), after.to_vec())],
            query_lower,
            10,
            5_000,
            1_048_576,
        );
        assert_eq!(from_detail.total_matches, uncached.total_matches);
        assert_eq!(from_detail.matches.len(), uncached.matches.len());
        for (a, b) in from_detail.matches.iter().zip(uncached.matches.iter()) {
            assert_eq!(a.path, b.path);
            assert_eq!(a.line_number, b.line_number);
            assert_eq!(a.side, b.side);
            assert_eq!(a.line_kind, b.line_kind);
            assert_eq!(a.text, b.text);
            assert_eq!(a.match_start_col, b.match_start_col);
            assert_eq!(a.match_end_col, b.match_end_col);
        }

        // Synthetic mode-only hunk lines have no line numbers and must be skipped
        let mode_raw = RawChangedFile {
            path: "scripts/run.sh".to_string(),
            old_path: None,
            status: FileStatus::Modified,
            old_oid: None,
            new_oid: None,
            old_mode: Some("100644".to_string()),
            new_mode: Some("100755".to_string()),
        };
        let mode_detail = compute_file_diff(
            &cache,
            mode_raw.status,
            None,
            &mode_raw.path,
            mode_raw.old_mode.as_deref(),
            mode_raw.new_mode.as_deref(),
            b"#!/bin/sh\necho hi\n",
            b"#!/bin/sh\necho hi\n",
            DiffEngineMode::Line,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        let mode_q = "100755";
        let mode_chars: Vec<char> = mode_q.chars().collect();
        assert!(
            scan_file_diff_detail_matches(&mode_raw.path, &mode_detail, mode_q, &mode_chars)
                .is_empty()
        );
    }

    #[test]
    fn search_cache_ignores_whitespace_filtered_details_and_reuses_search_lines() {
        let cache = DiffCache::default();
        let before = b"let x = 1;\n";
        let after = b"let   x   =   1;\n";
        let raw = RawChangedFile {
            path: "src/ws.rs".to_string(),
            old_path: None,
            status: FileStatus::Modified,
            old_oid: None,
            new_oid: None,
            old_mode: None,
            new_mode: None,
        };

        let detail = compute_file_diff(
            &cache,
            raw.status,
            None,
            &raw.path,
            None,
            None,
            before,
            after,
            DiffEngineMode::Structural,
            true,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert!(
            cache
                .get_cached_detail_for_search(
                    &detail.before_hash,
                    &detail.after_hash,
                    &raw,
                    5_000,
                    1_048_576,
                )
                .is_none()
        );

        let extracted = extract_searchable_lines(&raw.path, before, after, 5_000, 1_048_576);
        let stored = cache.store_search_lines(
            &detail.before_hash,
            &detail.after_hash,
            &raw.path,
            5_000,
            1_048_576,
            extracted,
        );
        let hit = cache
            .get_search_lines(
                &detail.before_hash,
                &detail.after_hash,
                &raw.path,
                5_000,
                1_048_576,
            )
            .expect("expected search_lines cache hit");
        assert_eq!(hit.len(), stored.len());

        let q = "let";
        let chars: Vec<char> = q.chars().collect();
        let cached_matches = scan_searchable_lines_matches(&raw.path, &hit, q, &chars);
        let uncached = search_diff_entries(
            &[raw],
            &[(before.to_vec(), after.to_vec())],
            q,
            10,
            5_000,
            1_048_576,
        );
        assert_eq!(cached_matches.len(), uncached.matches.len());
    }

    #[test]
    fn mixed_line_endings_report_distinct_labels_and_incremental_preserves_ast_settled() {
        let cache = DiffCache::default();
        let before = b"a\r\nb\r\nc\nd\n";
        let after = b"a\r\nb\nc\nd\n";
        let detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "mixed.txt",
            None,
            None,
            before,
            after,
            DiffEngineMode::Line,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        let eol_hunk = detail
            .hunks
            .iter()
            .find(|h| h.id == "hunk-eol")
            .expect("expected hunk-eol");
        assert_eq!(eol_hunk.lines[0].text, "Line endings: Mixed (2 CRLF, 2 LF)");
        assert_eq!(eol_hunk.lines[1].text, "Line endings: Mixed (1 CRLF, 3 LF)");

        let key = IncrementalEntryKey {
            repo_path: "/repo".into(),
            path: "a.ts".into(),
            old_path: None,
            status_code: FileStatus::Modified as u8,
            old_mode: None,
            new_mode: None,
            old_oid: None,
            after_stamp: "s1".into(),
            line_limit: 5_000,
            byte_limit: 1_048_576,
        };
        let make_cached = |is_ast_settled: bool| CachedIncrementalEntry {
            before_hash: "bh".into(),
            after_hash: "ah".into(),
            before_size_bytes: 10,
            after_size_bytes: 10,
            summary: Arc::new(CachedSummary {
                additions: 1,
                deletions: 1,
                is_binary: false,
                is_image: false,
                is_large: false,
                is_minified: false,
                before_line_count: 1,
                after_line_count: 1,
                change_badge: None,
                mechanical: None,
                changed_definitions: Vec::new(),
                is_ast_settled,
            }),
        };

        cache.store_incremental_entry(key.clone(), make_cached(true));
        cache.store_incremental_entry(key.clone(), make_cached(false));
        assert!(cache.get_incremental_entry(&key).unwrap().summary.is_ast_settled);
    }

    #[test]
    fn filters_false_positive_intra_file_moves_for_unrelated_properties() {
        let before = r#"export const ruMessages = {
  header: {
    searchProjects: "Поиск проектов…",
    searchTrees: "Поиск по дереву или ветке…",
    searchCommits: "Поиск коммитов…",
    searchBranches: "Поиск веток…",
    searchRefs: "Поиск веток и тегов…",
    noMatches: "Ничего не найдено",
    recentReposGroup: "Недавние проекты",
    localBranchesGroup: "Локальные ветки",
    tagsGroup: "Теги",
    remoteBranchesGroup: "Удалённые ветки",
    worktreeBranchLabel: (branch: string, folder: string) =>
      `${branch} (дерево: ${folder})`,
    openRepo: "Открыть репозиторий…",
    compareModeAria: "Режим сравнения",
    uncommitted: "Незакоммиченное",
    uncommittedWorktree: "Рабочая копия",
    prevCommit: "Предыдущий коммит",
    nextCommit: "Следующий коммит",
    commitBodyAria: "Описание коммита",
    refreshRepo: "Обновить репозиторий",
    settings: "Настройки",
  },
};
"#;
        let after = r#"export const ruMessages = {
  header: {
    searchProjects: "Поиск проектов…",
    searchTrees: "Поиск по дереву или ветке…",
    searchCommits: "Поиск коммитов…",
    searchRefs: "Поиск веток и тегов…",
    noMatches: "Ничего не найдено",
    recentReposGroup: "Недавние проекты",
    localBranchesGroup: "Локальные ветки",
    tagsGroup: "Теги",
    remoteBranchesGroup: "Удалённые ветки",
    openRepo: "Открыть репозиторий…",
    compareModeAria: "Режим сравнения",
    uncommitted: "Незакоммиченное",
    uncommittedWorktree: "Рабочая копия",
    prevCommit: "Предыдущий коммит",
    nextCommit: "Следующий коммит",
    rangeCommitsAria: "Коммиты в диапазоне",
    rangeCommitsCount: (count: number) =>
      `${count} коммитов`,
    rangeCommitsLoading: "Коммиты…",
    backToRange: (label: string) => `К ${label}`,
    backToRangeTitle: (label: string) => `Вернуться к сравнению ${label}`,
    commitBodyAria: "Описание коммита",
    refreshRepo: "Обновить репозиторий",
    settings: "Настройки",
  },
};
"#;

        let raw_od = Diff::from_texts(
            before,
            after,
            Path::new("src/i18n/ru.ts"),
            Path::new("src/i18n/ru.ts"),
        );
        assert!(
            raw_od
                .ranges(Side::Before, Preset::Extended)
                .iter()
                .any(|r| r.operation == Operation::Move),
            "regression fixture must trigger raw omnidiff Move ranges before filtering"
        );

        for ignore_whitespace in [false, true] {
            let cache = DiffCache::default();
            let detail = compute_file_diff(
                &cache,
                FileStatus::Modified,
                None,
                "src/i18n/ru.ts",
                None,
                None,
                before.as_bytes(),
                after.as_bytes(),
                DiffEngineMode::Structural,
                ignore_whitespace,
                false,
                false,
                false,
                5_000,
                1_048_576,
            );
            assert_eq!(detail.engine_used, DiffEngineMode::Structural);

            let all_lines: Vec<_> = detail.hunks.iter().flat_map(|h| &h.lines).collect();
            assert!(
                all_lines.iter().all(|l| l.kind != DiffLineKind::Moved),
                "unexpected Moved line with ignore_whitespace={ignore_whitespace}: {all_lines:#?}"
            );
            assert!(
                all_lines.iter().all(|l| l.move_arrow.is_none()),
                "unexpected move_arrow with ignore_whitespace={ignore_whitespace}"
            );
            assert!(
                all_lines.iter().any(|l| {
                    l.kind == DiffLineKind::Deleted && l.text.contains("searchBranches:")
                }),
                "searchBranches should stay Deleted with ignore_whitespace={ignore_whitespace}"
            );
            assert!(
                all_lines.iter().any(|l| {
                    l.kind == DiffLineKind::Deleted && l.text.contains("worktreeBranchLabel:")
                }),
                "worktreeBranchLabel should stay Deleted with ignore_whitespace={ignore_whitespace}"
            );
            assert!(
                all_lines.iter().any(|l| {
                    l.kind == DiffLineKind::Added && l.text.contains("rangeCommitsAria:")
                }),
                "rangeCommitsAria should stay Added with ignore_whitespace={ignore_whitespace}"
            );
            assert!(
                all_lines.iter().any(|l| {
                    l.kind == DiffLineKind::Added && l.text.contains("backToRange:")
                }),
                "backToRange should stay Added with ignore_whitespace={ignore_whitespace}"
            );
        }
    }

    #[test]
    fn keeps_genuine_intra_file_move_with_arrows() {
        let before = r#"export function formatByteLimit(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export function clampLimit(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

export function describeLimit(bytes: number): string {
  const formatted = formatByteLimit(bytes);
  return `Limit: ${formatted}`;
}

export function normalizeRatio(part: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.min(1, Math.max(0, part / total));
}
"#;
        let after = r#"export function clampLimit(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

export function describeLimit(bytes: number): string {
  const formatted = formatByteLimit(bytes);
  return `Limit: ${formatted}`;
}

export function normalizeRatio(part: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.min(1, Math.max(0, part / total));
}

export function formatByteLimit(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}
"#;

        let cache = DiffCache::default();
        let detail = compute_file_diff(
            &cache,
            FileStatus::Modified,
            None,
            "src/utils/format.ts",
            None,
            None,
            before.as_bytes(),
            after.as_bytes(),
            DiffEngineMode::Structural,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        );
        assert_eq!(detail.engine_used, DiffEngineMode::Structural);

        let all_lines: Vec<_> = detail.hunks.iter().flat_map(|h| &h.lines).collect();
        assert!(
            all_lines.iter().any(|l| {
                l.kind == DiffLineKind::Moved
                    && l.old_line_number.is_some()
                    && l.move_arrow.as_ref().is_some_and(|a| {
                        a.direction == MoveDirection::To && a.target_path.is_none()
                    })
            }),
            "expected outgoing intra-file MoveArrow: {all_lines:#?}"
        );
        assert!(
            all_lines.iter().any(|l| {
                l.kind == DiffLineKind::Moved
                    && l.new_line_number.is_some()
                    && l.move_arrow.as_ref().is_some_and(|a| {
                        a.direction == MoveDirection::From && a.target_path.is_none()
                    })
            }),
            "expected incoming intra-file MoveArrow: {all_lines:#?}"
        );
    }

    #[test]
    fn intra_file_move_similarity_is_symmetric_and_rejects_short_or_unrelated_pairs() {
        let cases = [
            (
                r#"searchBranches: "Поиск веток…""#,
                r#"rangeCommitsAria: "Коммиты в диапазоне""#,
                false,
            ),
            (
                r#"worktreeBranchLabel: (branch: string, folder: string) => `${branch} (дерево: ${folder})`"#,
                r#"backToRange: (label: string) => `К ${label}`"#,
                false,
            ),
            ("const a = getUser(id);", "const b = getPost(id);", false),
            ("foo: readonly UserConfig;", "bar: readonly PostFilter;", false),
            ("string", "string", false),
            ("x longword", "longword x", true),
            (
                "  return `${mb.toFixed(1)} MB`;",
                "  return `${mb.toFixed(2)} MB`;",
                true,
            ),
            (
                r#"searchRefs: "Поиск веток и тегов…""#,
                r#"searchRefs: "Поиск веток и тегов…""#,
                true,
            ),
            (
                r#"searchRefs: "Поиск веток…""#,
                r#"searchRefs: "Поиск веток и тегов…""#,
                true,
            ),
        ];

        for (a, b, expected) in cases {
            let ab = is_plausible_intra_file_move(a, b);
            let ba = is_plausible_intra_file_move(b, a);
            assert_eq!(ab, ba, "asymmetric similarity for ({a:?}, {b:?})");
            assert_eq!(ab, expected, "unexpected result for ({a:?}, {b:?})");
        }
    }
}
