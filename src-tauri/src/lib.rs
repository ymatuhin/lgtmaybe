pub mod auto_accept;
mod change_badge;
mod cli;
pub mod classifier;
pub mod cross_file_moves;
pub mod diff_engine;
pub mod git;
pub mod images;
pub mod models;
pub mod review_context;
pub mod storage;
pub mod watcher;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use rayon::prelude::*;
use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window,
};

use crate::auto_accept::{
    compile_auto_accept_rules, match_compiled_auto_accept_rule, resolve_file_review_state,
};
use crate::cli::split_command_line;
use crate::cross_file_moves::{
    CrossFileInput, CrossFileMoveKey, MAX_CROSS_FILE_MOVE_FILES, MAX_CROSS_FILE_MOVE_TOTAL_BYTES,
    apply_cross_file_moves, detect_cross_file_moves,
};
use crate::diff_engine::{
    CachedIncrementalEntry, DiffCache, IncrementalEntryKey, compute_file_diff,
    compute_file_diff_from_sides, extract_searchable_lines, finalize_diff_search_matches,
    is_binary_bytes, is_minified, load_cached_file_lines, load_context_lines,
    scan_file_diff_detail_matches, scan_searchable_lines_matches,
};
use crate::git::{
    FileSideData, RawChangedFile, canonical_after_hash, get_repo_context, list_changed_files,
    list_commits, list_range_commits, list_refs, parse_cli_ref, read_file_after_batch_bounded,
    read_file_after_bounded, read_file_sides, read_file_sides_batch_bounded,
    read_file_sides_bounded, resolve_git_common_dir, resolve_git_dir, resolve_repo_root,
    resolve_review_scope_key, resolve_session_target_key, worktree_file_stamp,
};
use crate::images::{MAX_INLINE_IMAGE_BYTES, build_image_diff_from_sides, is_image_path};
use crate::models::{
    AppSettings, CliInstallResult, CommitEntry, CompareSource, ContextExpansion, DiffEngineMode,
    DiffEntriesResponse, DiffFileEntry, DiffSearchResponse, DiffSummariesEnrichedPayload,
    EditorPreset, EditorSettings, EntryAstSummaryUpdate, FileDiffDetail, GitRefEntry,
    ImageDiffDetail, LanguagePreference, LaunchTarget, OpenRepoResponse, OpenTabPayload,
    RecentRepo, RepoContext, ReviewContext, ReviewSession, ReviewedFileRecord, UiLocale,
    clamp_ui_zoom_percent,
};
use crate::review_context::load_review_context_file;
use crate::storage::{Storage, now_unix_secs, repo_exists, sha256_hex};
use crate::watcher::RepoWatcherManager;

const INLINE_AST_FILE_LIMIT: usize = 25;
const AST_ENRICHMENT_BATCH_SIZE: usize = 25;
const MAX_PENDING_AST_BYTES: usize = 64 * 1024 * 1024;

type PendingAstEntry = (RawChangedFile, IncrementalEntryKey, Option<(Vec<u8>, Vec<u8>)>);
type SearchMissEntry = (RawChangedFile, IncrementalEntryKey, Option<(String, String)>);

struct AnalyzedFileEntry {
    entry: DiffFileEntry,
    pending_ast: Option<PendingAstEntry>,
}

struct PendingAstFile {
    raw: RawChangedFile,
    inc_key: IncrementalEntryKey,
    sides: Option<(Vec<u8>, Vec<u8>)>,
}

pub struct AppState {
    pub storage: Arc<Storage>,
    pub diff_cache: Arc<DiffCache>,
    pub watcher: Arc<RepoWatcherManager>,
    pub launch_target: LaunchTarget,
    pub window_counter: AtomicUsize,
    pub enrichment_generations: Arc<Mutex<HashMap<String, u64>>>,
    pub watch_generations: Arc<Mutex<HashMap<String, u64>>>,
}

fn resolve_relative_arg_path(raw: PathBuf, cwd: Option<&Path>) -> PathBuf {
    if raw.is_relative() {
        if let Some(base) = cwd {
            return base.join(raw);
        }
        if let Ok(current) = std::env::current_dir() {
            return current.join(raw);
        }
    }
    raw
}

fn parse_launch_args(args: &[String], cwd: Option<&Path>) -> LaunchTarget {
    let mut positional: Vec<String> = Vec::new();
    let mut raw_context: Option<PathBuf> = None;

    let mut idx = 1;
    while idx < args.len() {
        let arg = &args[idx];
        if arg == "--context" {
            if let Some(value) = args.get(idx + 1)
                && !value.trim().is_empty()
            {
                raw_context = Some(PathBuf::from(value));
                idx += 2;
                continue;
            }
            idx += 1;
            continue;
        }
        if let Some(value) = arg.strip_prefix("--context=") {
            if !value.trim().is_empty() {
                raw_context = Some(PathBuf::from(value));
            }
            idx += 1;
            continue;
        }
        if !arg.starts_with('-') {
            positional.push(arg.clone());
        }
        idx += 1;
    }

    let candidate_path = match positional.first() {
        Some(raw) => Some(resolve_relative_arg_path(PathBuf::from(raw), cwd)),
        None => cwd
            .map(Path::to_path_buf)
            .or_else(|| std::env::current_dir().ok()),
    };

    let repo_root = candidate_path
        .as_deref()
        .and_then(|p| resolve_repo_root(p).ok());

    let initial_ref_arg = positional.get(1).cloned();
    let context_path = raw_context
        .map(|p| resolve_relative_arg_path(p, cwd))
        .map(|p| p.to_string_lossy().to_string());

    LaunchTarget {
        repo_path: repo_root.map(|p| p.to_string_lossy().to_string()),
        initial_ref_arg,
        context_path,
    }
}

fn resolve_single_changed_file(
    diff_cache: &DiffCache,
    repo_path: &str,
    repo_root: &Path,
    source: &CompareSource,
    path: &str,
) -> Result<RawChangedFile, String> {
    let target_key = resolve_session_target_key(repo_root, source);
    if let Some(cached) = diff_cache.get_changed_file(repo_path, &target_key, path) {
        return Ok(cached);
    }
    let all = list_changed_files(repo_root, source)?;
    diff_cache.store_changed_files(repo_path, &target_key, &all);
    all.into_iter()
        .find(|f| f.path == path)
        .ok_or_else(|| format!("File `{path}` was not found in the current diff"))
}

fn read_single_diff_file(
    diff_cache: &DiffCache,
    repo_path: &str,
    repo_root: &Path,
    source: &CompareSource,
    path: &str,
) -> Result<(RawChangedFile, Vec<u8>, Vec<u8>), String> {
    let raw = resolve_single_changed_file(diff_cache, repo_path, repo_root, source, path)?;
    let (before, after) = read_file_sides(repo_root, source, &raw);
    Ok((raw, before, after))
}

fn read_single_diff_file_bounded(
    diff_cache: &DiffCache,
    repo_path: &str,
    repo_root: &Path,
    source: &CompareSource,
    path: &str,
    max_bytes: usize,
) -> Result<(RawChangedFile, FileSideData, FileSideData), String> {
    let raw = resolve_single_changed_file(diff_cache, repo_path, repo_root, source, path)?;
    let (before, after) = read_file_sides_bounded(repo_root, source, &raw, max_bytes);
    Ok((raw, before, after))
}

fn resolve_before_for_review(
    storage: &Storage,
    session: &ReviewSession,
    path: &str,
    git_before: Vec<u8>,
    after_hash: &str,
    since_last_review: bool,
) -> (Vec<u8>, bool, bool) {
    let reviewed_snapshot = session
        .reviewed_files
        .get(path)
        .filter(|rec| !rec.auto_accepted && rec.content_hash != after_hash)
        .and_then(|rec| storage.load_snapshot(&rec.content_hash));

    let can_show_since_last_review = reviewed_snapshot.is_some();

    let use_snapshot = since_last_review && can_show_since_last_review;
    let effective_before = if use_snapshot {
        reviewed_snapshot.unwrap_or(git_before)
    } else {
        git_before
    };
    (effective_before, can_show_since_last_review, use_snapshot)
}

fn resolve_before_for_review_sides(
    storage: &Storage,
    session: &ReviewSession,
    path: &str,
    git_before: FileSideData,
    after_hash: &str,
    since_last_review: bool,
) -> (FileSideData, bool, bool) {
    let reviewed_snapshot = session
        .reviewed_files
        .get(path)
        .filter(|rec| !rec.auto_accepted && rec.content_hash != after_hash)
        .and_then(|rec| storage.load_snapshot(&rec.content_hash));

    let can_show_since_last_review = reviewed_snapshot.is_some();
    let use_snapshot = since_last_review && can_show_since_last_review;
    let effective_before = if use_snapshot {
        reviewed_snapshot
            .map(FileSideData::Loaded)
            .unwrap_or(git_before)
    } else {
        git_before
    };
    (effective_before, can_show_since_last_review, use_snapshot)
}

fn bump_window_enrichment_generation(
    generations: &Mutex<HashMap<String, u64>>,
    window_label: &str,
) -> u64 {
    let mut map = generations.lock().unwrap();
    let next = map.get(window_label).copied().unwrap_or(0) + 1;
    map.insert(window_label.to_string(), next);
    next
}

fn is_window_enrichment_current(
    generations: &Mutex<HashMap<String, u64>>,
    window_label: &str,
    expected: u64,
) -> bool {
    generations
        .lock()
        .unwrap()
        .get(window_label)
        .copied()
        == Some(expected)
}

fn has_non_empty_summary(ctx: &ReviewContext) -> bool {
    ctx.summary
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
}

fn validate_and_sanitize_review_context_for_paths(
    ctx: &mut ReviewContext,
    expected_scope_key: &str,
    changed_paths: &HashSet<&str>,
) -> bool {
    if let Some(saved_scope) = ctx.scope_key.as_deref()
        && saved_scope != expected_scope_key
    {
        return false;
    }
    if changed_paths.is_empty() {
        return false;
    }
    for stage in &mut ctx.stages {
        let mut seen = HashSet::new();
        stage.files.retain_mut(|file| {
            let normalized = file.path.trim_start_matches("./").to_string();
            if normalized != file.path {
                file.path = normalized;
            }
            changed_paths.contains(file.path.as_str()) && seen.insert(file.path.clone())
        });
    }
    ctx.stages.retain(|stage| !stage.files.is_empty());
    has_non_empty_summary(ctx) || !ctx.stages.is_empty()
}

fn validate_and_sanitize_review_context(
    ctx: &mut ReviewContext,
    expected_scope_key: &str,
    entries: &[DiffFileEntry],
) -> bool {
    let entry_paths: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    validate_and_sanitize_review_context_for_paths(ctx, expected_scope_key, &entry_paths)
}

fn import_review_context_file(
    storage: &Storage,
    root: &Path,
    root_str: &str,
    source: &CompareSource,
    ctx_file: &Path,
) -> Result<(), String> {
    let mut review_ctx = load_review_context_file(ctx_file)?;
    let scope_key = resolve_review_scope_key(root, source);
    review_ctx.scope_key = Some(scope_key.clone());

    let raw_files = list_changed_files(root, source)?;
    let changed_paths: HashSet<&str> = raw_files.iter().map(|f| f.path.as_str()).collect();
    if changed_paths.is_empty() {
        return Err("Current diff has no changed files for the review context".to_string());
    }
    if !validate_and_sanitize_review_context_for_paths(&mut review_ctx, &scope_key, &changed_paths)
    {
        return Err("Review context does not match any file in the current diff".to_string());
    }

    let target_key = resolve_session_target_key(root, source);
    storage
        .update_session(root_str, &target_key, |session| {
            session.review_context = Some(review_ctx);
            true
        })
        .map(|_| ())
}

fn apply_zoom_to_all_windows(app: &AppHandle, zoom_percent: u16) {
    let scale = f64::from(clamp_ui_zoom_percent(zoom_percent)) / 100.0;
    for window in app.webview_windows().values() {
        let _ = window.set_zoom(scale);
    }
}

fn detect_env_locale() -> UiLocale {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        let Ok(raw) = std::env::var(key) else {
            continue;
        };
        let tag = raw.split('.').next().unwrap_or("").trim();
        if tag.is_empty() || tag.eq_ignore_ascii_case("c") || tag.eq_ignore_ascii_case("posix") {
            continue;
        }
        let normalized = tag.replace('_', "-").to_ascii_lowercase();
        let parts: Vec<&str> = normalized.split('-').filter(|s| !s.is_empty()).collect();
        let Some(&primary) = parts.first() else {
            continue;
        };
        let has_cyrl = parts.iter().skip(1).any(|&p| p == "cyrl");
        let is_ro_md = primary == "ro" && parts.iter().skip(1).any(|&p| p == "md");
        let is_russian_like = matches!(
            primary,
            "ru" | "be"
                | "uk"
                | "kk"
                | "ky"
                | "bg"
                | "sr"
                | "mk"
                | "mn"
                | "tg"
                | "tt"
                | "ba"
                | "cv"
                | "ce"
                | "os"
                | "sah"
                | "kv"
                | "udm"
                | "mhr"
                | "myv"
                | "ab"
                | "uz"
                | "az"
                | "hy"
                | "ka"
                | "tk"
                | "mo"
        );
        return if has_cyrl || is_russian_like || is_ro_md {
            UiLocale::Ru
        } else {
            UiLocale::En
        };
    }
    UiLocale::En
}

fn resolve_backend_locale(pref: LanguagePreference) -> UiLocale {
    match pref {
        LanguagePreference::Ru => UiLocale::Ru,
        LanguagePreference::En => UiLocale::En,
        LanguagePreference::System => detect_env_locale(),
    }
}

fn settings_menu_label(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::Ru => "Настройки…",
        UiLocale::En => "Settings…",
    }
}

fn new_tab_menu_label(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::Ru => "Новая вкладка",
        UiLocale::En => "New Tab",
    }
}

fn close_tab_menu_label(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::Ru => "Закрыть вкладку",
        UiLocale::En => "Close Tab",
    }
}

#[cfg(target_os = "macos")]
fn update_about_menu_item(
    app: &AppHandle,
    submenu: &tauri::menu::Submenu<tauri::Wry>,
    locale: UiLocale,
) -> tauri::Result<()> {
    let description = match locale {
        UiLocale::Ru => "Проверяйте правки ИИ-агента в Git без визуального шума.",
        UiLocale::En => "Review Git changes made by AI agents without visual noise.",
    };
    let package = app.package_info();
    let metadata = tauri::menu::AboutMetadata {
        name: Some(package.name.clone()),
        version: Some(package.version.to_string()),
        credits: Some(description.into()),
        ..Default::default()
    };
    let about = PredefinedMenuItem::about(app, None, Some(metadata))?;
    // Tauri places About first in the macOS application menu.
    submenu.insert(&about, 0)?;
    submenu.remove_at(1)?;
    Ok(())
}

fn update_menu_locale(app: &AppHandle, locale: UiLocale) {
    let Some(menu) = app.menu() else {
        return;
    };
    let Ok(items) = menu.items() else {
        return;
    };
    for kind in items {
        if let MenuItemKind::Submenu(submenu) = kind {
            if let Some(MenuItemKind::MenuItem(item)) = submenu.get(MENU_OPEN_SETTINGS_ID) {
                let _ = item.set_text(settings_menu_label(locale));
                #[cfg(target_os = "macos")]
                let _ = update_about_menu_item(app, &submenu, locale);
            }
            if let Some(MenuItemKind::MenuItem(item)) = submenu.get(MENU_NEW_TAB_ID) {
                let _ = item.set_text(new_tab_menu_label(locale));
            }
            if let Some(MenuItemKind::MenuItem(item)) = submenu.get(MENU_CLOSE_TAB_ID) {
                let _ = item.set_text(close_tab_menu_label(locale));
            }
        }
    }
}

#[tauri::command]
fn sync_app_locale(app: AppHandle, locale: UiLocale) {
    update_menu_locale(&app, locale);
}

#[tauri::command]
fn get_launch_target(state: State<'_, AppState>, window: Window) -> LaunchTarget {
    if window.label() == "main" {
        state.launch_target.clone()
    } else {
        LaunchTarget::default()
    }
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>, window: WebviewWindow) -> AppSettings {
    let mut settings = state.storage.prune_missing_recent_repos();
    settings.clamp_values();
    let _ = window.set_zoom(f64::from(settings.ui_zoom_percent) / 100.0);
    settings
}

#[tauri::command]
fn prune_recent_repos(state: State<'_, AppState>) -> Vec<RecentRepo> {
    state.storage.prune_missing_recent_repos().recent_repos
}

#[tauri::command]
fn save_settings(
    state: State<'_, AppState>,
    app: AppHandle,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    settings.clamp_values();
    settings.auto_accept_rules_initialized = true;
    settings.recent_repos.retain(|r| repo_exists(&r.path));
    state.storage.save_settings(&settings)?;
    apply_zoom_to_all_windows(&app, settings.ui_zoom_percent);
    if settings.language != LanguagePreference::System {
        update_menu_locale(&app, resolve_backend_locale(settings.language));
    }
    Ok(settings)
}

#[tauri::command]
async fn open_repo(
    state: State<'_, AppState>,
    app: AppHandle,
    window: Window,
    path: String,
    ref_arg: Option<String>,
    context_path: Option<String>,
) -> Result<OpenRepoResponse, String> {
    let storage = state.storage.clone();
    let watcher = state.watcher.clone();
    let watch_generations = state.watch_generations.clone();
    let window_label = window.label().to_string();
    let my_watch_gen = bump_window_enrichment_generation(&watch_generations, &window_label);
    let (ctx, parsed_source, context_applied, context_error) =
        tokio::task::spawn_blocking(move || {
            let root = resolve_repo_root(Path::new(&path))?;
            let root_str = root.to_string_lossy().to_string();
            let name = root
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| root_str.clone());

            let settings = storage.record_recent_repo(&root_str, &name);
            let ctx = get_repo_context(&root, &settings.recent_repos)?;
            let parsed_source = match ref_arg.as_deref().filter(|s| !s.trim().is_empty()) {
                Some(r) => Some(parse_cli_ref(&root, r)?),
                None => None,
            };

            let mut context_applied = false;
            let mut context_error = None;
            if let Some(ctx_file) = context_path.as_deref().filter(|s| !s.trim().is_empty()) {
                let effective_source = parsed_source
                    .clone()
                    .unwrap_or_else(CompareSource::uncommitted_all);
                match import_review_context_file(
                    &storage,
                    &root,
                    &root_str,
                    &effective_source,
                    Path::new(ctx_file),
                ) {
                    Ok(()) => context_applied = true,
                    Err(err) => context_error = Some(err),
                }
            }

            let git_dir = resolve_git_dir(&root);
            let git_common_dir = resolve_git_common_dir(&root);
            if is_window_enrichment_current(&watch_generations, &window_label, my_watch_gen) {
                let _ = watcher.watch_repo(app, window_label, root, git_dir, git_common_dir);
            }
            Ok::<_, String>((ctx, parsed_source, context_applied, context_error))
        })
        .await
        .map_err(|e| format!("Background task failed: {e}"))??;

    Ok(OpenRepoResponse {
        repo_context: ctx,
        compare_source: parsed_source,
        context_applied,
        context_error,
    })
}

#[tauri::command]
async fn load_repo_context(
    state: State<'_, AppState>,
    repo_path: String,
) -> Result<RepoContext, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || {
        let settings = storage.prune_missing_recent_repos();
        get_repo_context(Path::new(&repo_path), &settings.recent_repos)
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))?
}

#[tauri::command]
async fn load_commits(
    repo_path: String,
    limit: Option<usize>,
    offset: Option<usize>,
) -> Result<Vec<CommitEntry>, String> {
    let root = PathBuf::from(repo_path);
    let lim = limit.unwrap_or(60);
    let off = offset.unwrap_or(0);
    tokio::task::spawn_blocking(move || list_commits(&root, lim, off))
        .await
        .map_err(|e| format!("Background task failed: {e}"))?
}

#[tauri::command]
async fn load_range_commits(
    repo_path: String,
    base: String,
    head: String,
    merge_base: bool,
    limit: Option<usize>,
) -> Result<Vec<CommitEntry>, String> {
    let root = PathBuf::from(repo_path);
    let lim = limit.unwrap_or(200);
    tokio::task::spawn_blocking(move || list_range_commits(&root, &base, &head, merge_base, lim))
        .await
        .map_err(|e| format!("Background task failed: {e}"))?
}

#[tauri::command]
async fn load_refs(repo_path: String) -> Result<Vec<GitRefEntry>, String> {
    let root = PathBuf::from(repo_path);
    tokio::task::spawn_blocking(move || list_refs(&root))
        .await
        .map_err(|e| format!("Background task failed: {e}"))?
}

#[tauri::command]
async fn load_diff_entries(
    state: State<'_, AppState>,
    app: AppHandle,
    window: Window,
    repo_path: String,
    source: CompareSource,
) -> Result<DiffEntriesResponse, String> {
    let storage = state.storage.clone();
    let diff_cache = state.diff_cache.clone();
    let enrichment_generations = state.enrichment_generations.clone();
    let window_label = window.label().to_string();
    let my_generation = bump_window_enrichment_generation(&enrichment_generations, &window_label);
    let repo_path_for_bg = repo_path.clone();
    let source_for_bg = source.clone();

    let (response, mut pending_ast, target_key_for_bg, bg_rules, line_limit, byte_limit) =
        tokio::task::spawn_blocking(move || {
            let settings = storage.load_settings();
            let root = PathBuf::from(&repo_path);
            let target_key = resolve_session_target_key(&root, &source);
            let session = storage.load_session(&repo_path, &target_key);
            let raw_files = list_changed_files(&root, &source)?;
            diff_cache.store_changed_files(&repo_path, &target_key, &raw_files);

            let line_limit = settings.large_file_line_limit;
            let byte_limit = settings.large_file_byte_limit;
            let compiled_rules = compile_auto_accept_rules(&settings.auto_accept_rules);
            let should_compute_ast_inline = raw_files.len() <= INLINE_AST_FILE_LIMIT;

            let uses_worktree = source.reads_worktree_after();
            let keyed_files: Vec<(RawChangedFile, IncrementalEntryKey)> = raw_files
                .into_par_iter()
                .map(|raw| {
                    let after_stamp = if uses_worktree {
                        worktree_file_stamp(&root, &raw)
                    } else {
                        raw.new_oid.clone().unwrap_or_default()
                    };
                    let inc_key = IncrementalEntryKey {
                        repo_path: repo_path.clone(),
                        path: raw.path.clone(),
                        old_path: raw.old_path.clone(),
                        status_code: raw.status as u8,
                        old_mode: raw.old_mode.clone(),
                        new_mode: raw.new_mode.clone(),
                        old_oid: raw.old_oid.clone(),
                        after_stamp,
                        line_limit,
                        byte_limit,
                    };
                    (raw, inc_key)
                })
                .collect();

            let mut ordered: Vec<Option<AnalyzedFileEntry>> =
                (0..keyed_files.len()).map(|_| None).collect();
            let mut misses: Vec<(usize, RawChangedFile, IncrementalEntryKey)> = Vec::new();

            for (idx, (raw, inc_key)) in keyed_files.into_iter().enumerate() {
                if let Some(hit) = diff_cache.get_incremental_entry(&inc_key)
                    && (!should_compute_ast_inline || hit.summary.is_ast_settled)
                {
                    let changed_lines = hit.summary.additions + hit.summary.deletions;
                    let matched_rule = match_compiled_auto_accept_rule(
                        &compiled_rules,
                        &raw.path,
                        hit.summary.mechanical.as_ref().map(|m| m.category),
                        changed_lines,
                    );
                    let manually_unreviewed = session
                        .manually_unreviewed_hashes
                        .get(&raw.path)
                        .is_some_and(|h| h == &hit.after_hash);
                    let resolved = resolve_file_review_state(
                        session.reviewed_files.get(&raw.path),
                        &hit.after_hash,
                        matched_rule.is_some(),
                        manually_unreviewed,
                    );
                    let needs_bg_ast = !should_compute_ast_inline && !hit.summary.is_ast_settled;
                    let accepted_rule = matched_rule.filter(|_| resolved.auto_accepted);
                    let entry = DiffFileEntry {
                        path: raw.path.clone(),
                        old_path: raw.old_path.clone(),
                        status: raw.status,
                        additions: hit.summary.additions,
                        deletions: hit.summary.deletions,
                        is_binary: hit.summary.is_binary,
                        is_image: hit.summary.is_image,
                        is_large: hit.summary.is_large,
                        is_minified: hit.summary.is_minified,
                        before_size_bytes: hit.before_size_bytes,
                        after_size_bytes: hit.after_size_bytes,
                        before_line_count: hit.summary.before_line_count,
                        after_line_count: hit.summary.after_line_count,
                        before_hash: hit.before_hash,
                        content_hash: hit.after_hash,
                        change_badge: hit.summary.change_badge,
                        mechanical: hit.summary.mechanical.clone(),
                        auto_accepted: resolved.auto_accepted,
                        auto_accept_rule_id: accepted_rule.map(|rule| rule.id.clone()),
                        auto_accept_rule_name: accepted_rule.map(|rule| rule.name.clone()),
                        review_status: resolved.review_status,
                        changed_definitions: hit.summary.changed_definitions.clone(),
                    };
                    ordered[idx] = Some(AnalyzedFileEntry {
                        entry,
                        pending_ast: needs_bg_ast.then_some((raw, inc_key, None)),
                    });
                } else {
                    misses.push((idx, raw, inc_key));
                }
            }

            if !misses.is_empty() {
                let miss_raws: Vec<RawChangedFile> =
                    misses.iter().map(|(_, raw, _)| raw.clone()).collect();
                let sides = read_file_sides_batch_bounded(&root, &source, &miss_raws, byte_limit);

                let analyzed_misses: Vec<(usize, AnalyzedFileEntry)> = misses
                    .into_par_iter()
                    .zip(sides.into_par_iter())
                    .map(|((idx, raw, inc_key), (before, after))| {
                        let (before_hash, after_hash, summary) = if should_compute_ast_inline {
                            diff_cache.get_or_compute_summary_from_sides(
                                raw.status,
                                raw.old_path.as_deref(),
                                &raw.path,
                                &before,
                                &after,
                                line_limit,
                                byte_limit,
                            )
                        } else {
                            diff_cache.get_or_compute_summary_fast_from_sides(
                                raw.status,
                                raw.old_path.as_deref(),
                                &raw.path,
                                &before,
                                &after,
                                line_limit,
                                byte_limit,
                            )
                        };

                        let before_len = before.size_bytes();
                        let after_len = after.size_bytes();

                        diff_cache.store_incremental_entry(
                            inc_key.clone(),
                            CachedIncrementalEntry {
                                before_hash: before_hash.clone(),
                                after_hash: after_hash.clone(),
                                before_size_bytes: before_len,
                                after_size_bytes: after_len,
                                summary: summary.clone(),
                            },
                        );

                        let changed_lines = summary.additions + summary.deletions;
                        let matched_rule = match_compiled_auto_accept_rule(
                            &compiled_rules,
                            &raw.path,
                            summary.mechanical.as_ref().map(|m| m.category),
                            changed_lines,
                        );

                        let manually_unreviewed = session
                            .manually_unreviewed_hashes
                            .get(&raw.path)
                            .is_some_and(|h| h == &after_hash);

                        let resolved = resolve_file_review_state(
                            session.reviewed_files.get(&raw.path),
                            &after_hash,
                            matched_rule.is_some(),
                            manually_unreviewed,
                        );
                        let needs_bg_ast = !should_compute_ast_inline && !summary.is_ast_settled;
                        let accepted_rule = matched_rule.filter(|_| resolved.auto_accepted);

                        let entry = DiffFileEntry {
                            path: raw.path.clone(),
                            old_path: raw.old_path.clone(),
                            status: raw.status,
                            additions: summary.additions,
                            deletions: summary.deletions,
                            is_binary: summary.is_binary,
                            is_image: summary.is_image,
                            is_large: summary.is_large,
                            is_minified: summary.is_minified,
                            before_size_bytes: before_len,
                            after_size_bytes: after_len,
                            before_line_count: summary.before_line_count,
                            after_line_count: summary.after_line_count,
                            before_hash,
                            content_hash: after_hash,
                            change_badge: summary.change_badge,
                            mechanical: summary.mechanical.clone(),
                            auto_accepted: resolved.auto_accepted,
                            auto_accept_rule_id: accepted_rule.map(|rule| rule.id.clone()),
                            auto_accept_rule_name: accepted_rule.map(|rule| rule.name.clone()),
                            review_status: resolved.review_status,
                            changed_definitions: summary.changed_definitions.clone(),
                        };
                        let pending_sides = match (before, after) {
                            (FileSideData::Loaded(b), FileSideData::Loaded(a)) => Some((b, a)),
                            _ => None,
                        };
                        (
                            idx,
                            AnalyzedFileEntry {
                                entry,
                                pending_ast: needs_bg_ast.then_some((raw, inc_key, pending_sides)),
                            },
                        )
                    })
                    .collect();

                for (idx, item) in analyzed_misses {
                    ordered[idx] = Some(item);
                }
            }

            let mut entries = Vec::with_capacity(ordered.len());
            let mut pending_ast: Vec<PendingAstFile> = Vec::new();
            let mut retained_bytes = 0usize;
            let mut total_additions = 0usize;
            let mut total_deletions = 0usize;

            for item in ordered.into_iter().flatten() {
                total_additions += item.entry.additions;
                total_deletions += item.entry.deletions;
                if let Some((raw, inc_key, sides)) = item.pending_ast {
                    if let Some((before, after)) = sides {
                        let pair_bytes = before.len() + after.len();
                        if retained_bytes + pair_bytes <= MAX_PENDING_AST_BYTES {
                            retained_bytes += pair_bytes;
                            pending_ast.push(PendingAstFile {
                                raw,
                                inc_key,
                                sides: Some((before, after)),
                            });
                        } else {
                            pending_ast.push(PendingAstFile {
                                raw,
                                inc_key,
                                sides: None,
                            });
                        }
                    } else {
                        pending_ast.push(PendingAstFile {
                            raw,
                            inc_key,
                            sides: None,
                        });
                    }
                }
                entries.push(item.entry);
            }

            let mut updated_session = session;

            if let Some(ref mut review_ctx) = updated_session.review_context {
                let expected_scope = resolve_review_scope_key(&root, &source);
                let valid =
                    validate_and_sanitize_review_context(review_ctx, &expected_scope, &entries);
                if !valid {
                    let scope_mismatch = review_ctx
                        .scope_key
                        .as_deref()
                        .is_some_and(|saved| saved != expected_scope);
                    let should_clear_persisted = scope_mismatch || !entries.is_empty();
                    let stale_generated_at = review_ctx.generated_at;
                    let stale_scope_key = review_ctx.scope_key.clone();
                    updated_session.review_context = None;
                    if should_clear_persisted {
                        let _ = storage.update_session(&repo_path, &target_key, |s| {
                            let is_same_stale = s.review_context.as_ref().is_some_and(|c| {
                                c.generated_at == stale_generated_at
                                    && c.scope_key == stale_scope_key
                            });
                            if is_same_stale {
                                s.review_context = None;
                                true
                            } else {
                                false
                            }
                        });
                    }
                }
            }

            Ok::<_, String>((
                DiffEntriesResponse {
                    entries,
                    session: updated_session,
                    total_additions,
                    total_deletions,
                },
                pending_ast,
                target_key,
                compiled_rules,
                line_limit,
                byte_limit,
            ))
        })
        .await
        .map_err(|e| format!("Background task failed: {e}"))??;

    if !pending_ast.is_empty() {
        let diff_cache_bg = state.diff_cache.clone();
        let target_key = target_key_for_bg;
        let root_bg = PathBuf::from(&repo_path_for_bg);
        let reviewed_files = response.session.reviewed_files.clone();
        let manually_unreviewed_hashes = response.session.manually_unreviewed_hashes.clone();
        tokio::task::spawn_blocking(move || {
            while !pending_ast.is_empty() {
                if !is_window_enrichment_current(
                    &enrichment_generations,
                    &window_label,
                    my_generation,
                ) {
                    return;
                }

                let drain_end = pending_ast.len().min(AST_ENRICHMENT_BATCH_SIZE);
                let chunk: Vec<PendingAstFile> = pending_ast.drain(..drain_end).collect();

                let missing_raws: Vec<RawChangedFile> = chunk
                    .iter()
                    .filter(|item| item.sides.is_none())
                    .map(|item| item.raw.clone())
                    .collect();
                let mut fetched_map: HashMap<String, (FileSideData, FileSideData)> =
                    if missing_raws.is_empty() {
                        HashMap::new()
                    } else {
                        let fetched = read_file_sides_batch_bounded(
                            &root_bg,
                            &source_for_bg,
                            &missing_raws,
                            byte_limit,
                        );
                        missing_raws
                            .into_iter()
                            .zip(fetched)
                            .map(|(r, pair)| (r.path, pair))
                            .collect()
                    };

                let work_items: Vec<(
                    RawChangedFile,
                    IncrementalEntryKey,
                    FileSideData,
                    FileSideData,
                    bool,
                )> = chunk
                    .into_iter()
                    .filter_map(|item| match item.sides {
                        Some((b, a)) => Some((
                            item.raw,
                            item.inc_key,
                            FileSideData::Loaded(b),
                            FileSideData::Loaded(a),
                            false,
                        )),
                        None => fetched_map
                            .remove(&item.raw.path)
                            .map(|(b, a)| (item.raw, item.inc_key, b, a, true)),
                    })
                    .collect();

                let updates: Vec<EntryAstSummaryUpdate> = work_items
                    .par_iter()
                    .filter_map(|(raw, inc_key, before, after, was_reloaded)| {
                        if !is_window_enrichment_current(
                            &enrichment_generations,
                            &window_label,
                            my_generation,
                        ) {
                            return None;
                        }
                        let (before_hash, after_hash, summary) = diff_cache_bg
                            .get_or_compute_summary_from_sides(
                                raw.status,
                                raw.old_path.as_deref(),
                                &raw.path,
                                before,
                                after,
                                line_limit,
                                byte_limit,
                            );
                        let stamp_still_current = !*was_reloaded
                            || !source_for_bg.reads_worktree_after()
                            || worktree_file_stamp(&root_bg, raw) == inc_key.after_stamp;
                        if stamp_still_current {
                            diff_cache_bg.store_incremental_entry(
                                inc_key.clone(),
                                CachedIncrementalEntry {
                                    before_hash: before_hash.clone(),
                                    after_hash: after_hash.clone(),
                                    before_size_bytes: before.size_bytes(),
                                    after_size_bytes: after.size_bytes(),
                                    summary: summary.clone(),
                                },
                            );
                        }

                        let changed_lines = summary.additions + summary.deletions;
                        let matched_rule = match_compiled_auto_accept_rule(
                            &bg_rules,
                            &raw.path,
                            summary.mechanical.as_ref().map(|m| m.category),
                            changed_lines,
                        );
                        let manually_unreviewed = manually_unreviewed_hashes
                            .get(&raw.path)
                            .is_some_and(|h| h == &after_hash);
                        let resolved = resolve_file_review_state(
                            reviewed_files.get(&raw.path),
                            &after_hash,
                            matched_rule.is_some(),
                            manually_unreviewed,
                        );
                        let accepted_rule = matched_rule.filter(|_| resolved.auto_accepted);

                        if summary.change_badge.is_some()
                            || summary.mechanical.is_some()
                            || !summary.changed_definitions.is_empty()
                            || resolved.auto_accepted
                        {
                            Some(EntryAstSummaryUpdate {
                                path: raw.path.clone(),
                                before_hash,
                                content_hash: after_hash,
                                change_badge: summary.change_badge,
                                mechanical: summary.mechanical.clone(),
                                changed_definitions: summary.changed_definitions.clone(),
                                auto_accepted: resolved.auto_accepted,
                                auto_accept_rule_id: accepted_rule.map(|r| r.id.clone()),
                                auto_accept_rule_name: accepted_rule.map(|r| r.name.clone()),
                            })
                        } else {
                            None
                        }
                    })
                    .collect();

                if !is_window_enrichment_current(
                    &enrichment_generations,
                    &window_label,
                    my_generation,
                ) {
                    return;
                }
                if !updates.is_empty() {
                    let _ = app.emit_to(
                        &window_label,
                        "diff-summaries-enriched",
                        DiffSummariesEnrichedPayload {
                            repo_path: repo_path_for_bg.clone(),
                            target_key: target_key.clone(),
                            updates,
                        },
                    );
                }
            }
        });
    }

    Ok(response)
}

#[allow(clippy::too_many_arguments)]
fn overlay_cross_file_moves(
    diff_cache: &DiffCache,
    repo_path: &str,
    root: &Path,
    source: &CompareSource,
    target_key: &str,
    ignore_whitespace: bool,
    byte_limit: usize,
    detail: &mut FileDiffDetail,
) {
    if detail.is_binary || detail.is_image || detail.hunks.is_empty() {
        return;
    }
    let all_files = match diff_cache.get_all_changed_files(repo_path, target_key) {
        Some(cached) => cached,
        None => {
            let Ok(listed) = list_changed_files(root, source) else {
                return;
            };
            diff_cache.store_changed_files(repo_path, target_key, &listed);
            Arc::new(listed)
        }
    };
    if all_files.len() < 2 {
        return;
    }

    let uses_worktree = source.reads_worktree_after();
    let mut stamp_input = String::with_capacity(all_files.len() * 64);
    for raw in all_files.iter() {
        let after_stamp = if uses_worktree {
            worktree_file_stamp(root, raw)
        } else {
            raw.new_oid.clone().unwrap_or_default()
        };
        stamp_input.push_str(&raw.path);
        stamp_input.push('\0');
        if let Some(old) = &raw.old_path {
            stamp_input.push_str(old);
        }
        stamp_input.push('\0');
        stamp_input.push((raw.status as u8 + b'0') as char);
        stamp_input.push('\0');
        if let Some(old_oid) = &raw.old_oid {
            stamp_input.push_str(old_oid);
        }
        stamp_input.push('\0');
        stamp_input.push_str(&after_stamp);
        stamp_input.push('\n');
    }
    let files_stamp = sha256_hex(stamp_input.as_bytes());
    let key = CrossFileMoveKey {
        repo_path: repo_path.to_string(),
        target_key: target_key.to_string(),
        ignore_whitespace,
        byte_limit,
        files_stamp,
    };

    let index = diff_cache.get_or_compute_cross_file_moves(key, || {
        let eligible: Vec<RawChangedFile> = all_files
            .iter()
            .filter(|raw| !is_image_path(&raw.path))
            .filter(|raw| {
                uses_worktree || raw.old_oid.is_none() || raw.old_oid != raw.new_oid
            })
            .take(MAX_CROSS_FILE_MOVE_FILES)
            .cloned()
            .collect();
        if eligible.len() < 2 {
            return Default::default();
        }
        let sides = read_file_sides_batch_bounded(root, source, &eligible, byte_limit);
        let mut loaded_texts: Vec<(&str, &str, &str)> = Vec::new();
        let mut total_bytes = 0usize;
        for (raw, (before, after)) in eligible.iter().zip(sides.iter()) {
            let (FileSideData::Loaded(b_bytes), FileSideData::Loaded(a_bytes)) = (before, after)
            else {
                continue;
            };
            if b_bytes == a_bytes || is_binary_bytes(b_bytes) || is_binary_bytes(a_bytes) {
                continue;
            }
            let (Ok(b_text), Ok(a_text)) = (std::str::from_utf8(b_bytes), std::str::from_utf8(a_bytes)) else {
                continue;
            };
            if is_minified(&raw.path, b_text) || is_minified(&raw.path, a_text) {
                continue;
            }
            let pair_bytes = b_text.len() + a_text.len();
            if total_bytes + pair_bytes > MAX_CROSS_FILE_MOVE_TOTAL_BYTES {
                continue;
            }
            total_bytes += pair_bytes;
            loaded_texts.push((raw.path.as_str(), b_text, a_text));
        }
        if loaded_texts.len() < 2 {
            return Default::default();
        }
        let inputs: Vec<CrossFileInput<'_>> = loaded_texts
            .into_iter()
            .map(|(path, before, after)| CrossFileInput {
                path,
                before,
                after,
            })
            .collect();
        detect_cross_file_moves(&inputs, ignore_whitespace)
    });

    apply_cross_file_moves(detail, &index);
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn load_file_diff(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    path: String,
    engine: DiffEngineMode,
    ignore_whitespace: bool,
    force_full_view: bool,
    since_last_review: bool,
) -> Result<FileDiffDetail, String> {
    let storage = state.storage.clone();
    let diff_cache = state.diff_cache.clone();

    tokio::task::spawn_blocking(move || {
        let settings = storage.load_settings();
        let root = PathBuf::from(&repo_path);
        let target_key = resolve_session_target_key(&root, &source);
        let session = storage.load_session(&repo_path, &target_key);

        let (mut detail, use_snapshot) = if force_full_view {
            let (raw, git_before, after) =
                read_single_diff_file(&diff_cache, &repo_path, &root, &source, &path)?;
            let after_hash = if after.len() > settings.large_file_byte_limit {
                read_file_after_bounded(&root, &source, &raw, settings.large_file_byte_limit)
                    .content_hash()
            } else {
                sha256_hex(&after)
            };
            let (effective_before, can_show_since_last_review, use_snapshot) =
                resolve_before_for_review(
                    &storage,
                    &session,
                    &path,
                    git_before,
                    &after_hash,
                    since_last_review,
                );

            let detail = compute_file_diff(
                &diff_cache,
                raw.status,
                raw.old_path.as_deref(),
                &raw.path,
                raw.old_mode.as_deref(),
                raw.new_mode.as_deref(),
                &effective_before,
                &after,
                engine,
                ignore_whitespace,
                true,
                can_show_since_last_review,
                use_snapshot,
                settings.large_file_line_limit,
                settings.large_file_byte_limit,
            );
            (detail, use_snapshot)
        } else {
            let (raw, git_before, after) = read_single_diff_file_bounded(
                &diff_cache,
                &repo_path,
                &root,
                &source,
                &path,
                settings.large_file_byte_limit,
            )?;
            let after_hash = after.content_hash();
            let (effective_before, can_show_since_last_review, use_snapshot) =
                resolve_before_for_review_sides(
                    &storage,
                    &session,
                    &path,
                    git_before,
                    &after_hash,
                    since_last_review,
                );

            let detail = compute_file_diff_from_sides(
                &diff_cache,
                raw.status,
                raw.old_path.as_deref(),
                &raw.path,
                raw.old_mode.as_deref(),
                raw.new_mode.as_deref(),
                &effective_before,
                &after,
                engine,
                ignore_whitespace,
                false,
                can_show_since_last_review,
                use_snapshot,
                settings.large_file_line_limit,
                settings.large_file_byte_limit,
            );
            (detail, use_snapshot)
        };

        if !use_snapshot {
            overlay_cross_file_moves(
                &diff_cache,
                &repo_path,
                &root,
                &source,
                &target_key,
                ignore_whitespace,
                settings.large_file_byte_limit,
                &mut detail,
            );
        }

        Ok(detail)
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))?
}

#[tauri::command]
fn expand_context_lines(
    state: State<'_, AppState>,
    after_hash: String,
    old_start: usize,
    new_start: usize,
    new_end: usize,
) -> Result<ContextExpansion, String> {
    load_context_lines(&state.diff_cache, &after_hash, old_start, new_start, new_end)
}

#[tauri::command]
fn load_file_lines(state: State<'_, AppState>, hash: String) -> Option<Vec<String>> {
    load_cached_file_lines(&state.diff_cache, &hash)
}

#[tauri::command]
async fn load_image_diff(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    path: String,
    since_last_review: bool,
) -> Result<ImageDiffDetail, String> {
    let storage = state.storage.clone();
    let diff_cache = state.diff_cache.clone();
    tokio::task::spawn_blocking(move || {
        let settings = storage.load_settings();
        let root = PathBuf::from(&repo_path);
        let target_key = resolve_session_target_key(&root, &source);
        let session = storage.load_session(&repo_path, &target_key);

        let (raw, git_before, after) = read_single_diff_file_bounded(
            &diff_cache,
            &repo_path,
            &root,
            &source,
            &path,
            MAX_INLINE_IMAGE_BYTES,
        )?;
        let after_hash =
            canonical_after_hash(&root, &source, &raw, &after, settings.large_file_byte_limit);
        let (effective_before, can_show_since_last_review, use_snapshot) =
            resolve_before_for_review_sides(
                &storage,
                &session,
                &path,
                git_before,
                &after_hash,
                since_last_review,
            );

        Ok(build_image_diff_from_sides(
            &path,
            &effective_before,
            &after,
            can_show_since_last_review,
            use_snapshot,
        ))
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))?
}

#[tauri::command]
async fn set_file_reviewed(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    path: String,
    reviewed: bool,
) -> Result<ReviewSession, String> {
    let storage = state.storage.clone();
    let diff_cache = state.diff_cache.clone();
    tokio::task::spawn_blocking(move || {
        let settings = storage.load_settings();
        let root = PathBuf::from(&repo_path);
        let target_key = resolve_session_target_key(&root, &source);
        let raw = resolve_single_changed_file(&diff_cache, &repo_path, &root, &source, &path)?;
        let after = read_file_after_bounded(&root, &source, &raw, settings.large_file_byte_limit);
        let after_hash = after.content_hash();

        if reviewed
            && let FileSideData::Loaded(bytes) = &after
        {
            storage.save_snapshot(&after_hash, bytes)?;
        }

        storage.update_session(&repo_path, &target_key, |session| {
            if reviewed {
                session.manually_unreviewed_hashes.remove(&path);
                session.reviewed_files.insert(
                    path.clone(),
                    ReviewedFileRecord {
                        content_hash: after_hash.clone(),
                        reviewed_at: now_unix_secs(),
                        auto_accepted: false,
                    },
                );
            } else {
                session.reviewed_files.remove(&path);
                session
                    .manually_unreviewed_hashes
                    .insert(path.clone(), after_hash.clone());
            }
            true
        })
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))?
}

#[tauri::command]
async fn set_files_reviewed(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    paths: Vec<String>,
    reviewed: bool,
) -> Result<ReviewSession, String> {
    let storage = state.storage.clone();
    let diff_cache = state.diff_cache.clone();
    tokio::task::spawn_blocking(move || {
        let settings = storage.load_settings();
        let root = PathBuf::from(&repo_path);
        let target_key = resolve_session_target_key(&root, &source);
        let target_set: HashSet<String> = paths.into_iter().collect();
        if target_set.is_empty() {
            return Ok(storage.load_session(&repo_path, &target_key));
        }

        let mut matched = Vec::with_capacity(target_set.len());
        let mut missing_from_cache = false;
        for p in &target_set {
            if let Some(raw) = diff_cache.get_changed_file(&repo_path, &target_key, p) {
                matched.push(raw);
            } else {
                missing_from_cache = true;
                break;
            }
        }
        if missing_from_cache {
            let raw_files = list_changed_files(&root, &source)?;
            diff_cache.store_changed_files(&repo_path, &target_key, &raw_files);
            matched = raw_files
                .into_iter()
                .filter(|raw| target_set.contains(&raw.path))
                .collect();
        }

        let after_sides = read_file_after_batch_bounded(
            &root,
            &source,
            &matched,
            settings.large_file_byte_limit,
        );
        let prepared: Vec<(String, String)> = matched
            .par_iter()
            .zip(after_sides.par_iter())
            .map(|(raw, after)| {
                let after_hash = after.content_hash();
                if reviewed
                    && let FileSideData::Loaded(bytes) = after
                {
                    let _ = storage.save_snapshot(&after_hash, bytes);
                }
                (raw.path.clone(), after_hash)
            })
            .collect();

        if prepared.is_empty() {
            return Ok(storage.load_session(&repo_path, &target_key));
        }

        storage.update_session(&repo_path, &target_key, |session| {
            let now = now_unix_secs();
            for (path, after_hash) in prepared {
                if reviewed {
                    session.manually_unreviewed_hashes.remove(&path);
                    session.reviewed_files.insert(
                        path,
                        ReviewedFileRecord {
                            content_hash: after_hash,
                            reviewed_at: now,
                            auto_accepted: false,
                        },
                    );
                } else {
                    session.reviewed_files.remove(&path);
                    session.manually_unreviewed_hashes.insert(path, after_hash);
                }
            }
            true
        })
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))?
}

#[tauri::command]
async fn reset_review_session(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
) -> Result<ReviewSession, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || {
        let target_key = resolve_session_target_key(Path::new(&repo_path), &source);
        storage.reset_session(&repo_path, &target_key)
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))?
}

#[tauri::command]
async fn search_diff_text(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    query: String,
    scope_paths: Option<Vec<String>>,
) -> Result<DiffSearchResponse, String> {
    let storage = state.storage.clone();
    let diff_cache = state.diff_cache.clone();
    tokio::task::spawn_blocking(move || {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(DiffSearchResponse {
                matches: Vec::new(),
                total_matches: 0,
                truncated: false,
            });
        }
        let query_lower = trimmed.to_lowercase();
        let query_chars: Vec<char> = query_lower.chars().collect();

        let settings = storage.load_settings();
        let line_limit = settings.large_file_line_limit;
        let byte_limit = settings.large_file_byte_limit;
        let root = PathBuf::from(&repo_path);
        let mut raw_files = list_changed_files(&root, &source)?;
        if let Some(paths) = scope_paths {
            let allowed: HashSet<String> = paths.into_iter().collect();
            raw_files.retain(|f| allowed.contains(&f.path));
        }

        let uses_worktree = source.reads_worktree_after();
        let keyed_files: Vec<(RawChangedFile, IncrementalEntryKey)> = raw_files
            .into_par_iter()
            .map(|raw| {
                let after_stamp = if uses_worktree {
                    worktree_file_stamp(&root, &raw)
                } else {
                    raw.new_oid.clone().unwrap_or_default()
                };
                let inc_key = IncrementalEntryKey {
                    repo_path: repo_path.clone(),
                    path: raw.path.clone(),
                    old_path: raw.old_path.clone(),
                    status_code: raw.status as u8,
                    old_mode: raw.old_mode.clone(),
                    new_mode: raw.new_mode.clone(),
                    old_oid: raw.old_oid.clone(),
                    after_stamp,
                    line_limit,
                    byte_limit,
                };
                (raw, inc_key)
            })
            .collect();

        enum SearchPass1 {
            Matches(Vec<crate::models::DiffSearchMatch>),
            Miss(Box<SearchMissEntry>),
        }

        let pass1: Vec<SearchPass1> = keyed_files
            .into_par_iter()
            .map(|(raw, inc_key)| {
                if let Some(hit) = diff_cache.get_incremental_entry(&inc_key) {
                    if hit.summary.is_binary || hit.summary.is_large || hit.summary.is_minified {
                        return SearchPass1::Matches(Vec::new());
                    }
                    if let Some(detail) = diff_cache.get_cached_detail_for_search(
                        &hit.before_hash,
                        &hit.after_hash,
                        &raw,
                        line_limit,
                        byte_limit,
                    ) {
                        return SearchPass1::Matches(scan_file_diff_detail_matches(
                            &raw.path,
                            &detail,
                            &query_lower,
                            &query_chars,
                        ));
                    }
                    if let Some(lines) = diff_cache.get_search_lines(
                        &hit.before_hash,
                        &hit.after_hash,
                        &raw.path,
                        line_limit,
                        byte_limit,
                    ) {
                        return SearchPass1::Matches(scan_searchable_lines_matches(
                            &raw.path,
                            &lines,
                            &query_lower,
                            &query_chars,
                        ));
                    }
                    return SearchPass1::Miss(Box::new((
                        raw,
                        inc_key,
                        Some((hit.before_hash, hit.after_hash)),
                    )));
                }
                SearchPass1::Miss(Box::new((raw, inc_key, None)))
            })
            .collect();

        let mut all_matches = Vec::new();
        let mut misses: Vec<SearchMissEntry> = Vec::new();
        for item in pass1 {
            match item {
                SearchPass1::Matches(mut m) => all_matches.append(&mut m),
                SearchPass1::Miss(entry) => misses.push(*entry),
            }
        }

        if !misses.is_empty() {
            let miss_raws: Vec<RawChangedFile> =
                misses.iter().map(|(raw, _, _)| raw.clone()).collect();
            let sides = read_file_sides_batch_bounded(&root, &source, &miss_raws, byte_limit);

            let miss_matches: Vec<crate::models::DiffSearchMatch> = misses
                .into_par_iter()
                .zip(sides.into_par_iter())
                .flat_map_iter(|((raw, inc_key, _known_hashes), (before_data, after_data))| {
                    let before_hash = before_data.content_hash();
                    let after_hash = after_data.content_hash();
                    let (before_hash, after_hash) = {
                        let (bh, ah, summary) = diff_cache.get_or_compute_summary_fast_from_sides(
                            raw.status,
                            raw.old_path.as_deref(),
                            &raw.path,
                            &before_data,
                            &after_data,
                            line_limit,
                            byte_limit,
                        );
                        let stamp_still_current = !uses_worktree
                            || worktree_file_stamp(&root, &raw) == inc_key.after_stamp;
                        if stamp_still_current {
                            diff_cache.store_incremental_entry(
                                inc_key,
                                CachedIncrementalEntry {
                                    before_hash: bh.clone(),
                                    after_hash: ah.clone(),
                                    before_size_bytes: before_data.size_bytes(),
                                    after_size_bytes: after_data.size_bytes(),
                                    summary: summary.clone(),
                                },
                            );
                        }
                        if summary.is_binary || summary.is_large || summary.is_minified {
                            return Vec::new();
                        }
                        (before_hash, after_hash)
                    };

                    let (Some(before), Some(after)) =
                        (before_data.as_loaded(), after_data.as_loaded())
                    else {
                        return Vec::new();
                    };

                    if let Some(detail) = diff_cache.get_cached_detail_for_search(
                        &before_hash,
                        &after_hash,
                        &raw,
                        line_limit,
                        byte_limit,
                    ) {
                        return scan_file_diff_detail_matches(
                            &raw.path,
                            &detail,
                            &query_lower,
                            &query_chars,
                        );
                    }
                    if let Some(lines) = diff_cache.get_search_lines(
                        &before_hash,
                        &after_hash,
                        &raw.path,
                        line_limit,
                        byte_limit,
                    ) {
                        return scan_searchable_lines_matches(
                            &raw.path,
                            &lines,
                            &query_lower,
                            &query_chars,
                        );
                    }

                    let extracted = extract_searchable_lines(
                        &raw.path,
                        before,
                        after,
                        line_limit,
                        byte_limit,
                    );
                    let cached = diff_cache.store_search_lines(
                        &before_hash,
                        &after_hash,
                        &raw.path,
                        line_limit,
                        byte_limit,
                        extracted,
                    );
                    scan_searchable_lines_matches(&raw.path, &cached, &query_lower, &query_chars)
                })
                .collect();

            all_matches.extend(miss_matches);
        }

        Ok(finalize_diff_search_matches(all_matches, 300))
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))?
}

fn resolve_editor_invocation(
    editor: &EditorSettings,
    abs_path: &str,
    line: Option<usize>,
) -> Result<(String, Vec<String>), String> {
    let target_with_line = match line {
        Some(n) => format!("{abs_path}:{n}"),
        None => abs_path.to_string(),
    };
    match editor.preset {
        EditorPreset::Cursor => Ok((
            "cursor".to_string(),
            if line.is_some() {
                vec!["-g".to_string(), target_with_line]
            } else {
                vec![abs_path.to_string()]
            },
        )),
        EditorPreset::VsCode => Ok((
            "code".to_string(),
            if line.is_some() {
                vec!["-g".to_string(), target_with_line]
            } else {
                vec![abs_path.to_string()]
            },
        )),
        EditorPreset::Zed => Ok(("zed".to_string(), vec![target_with_line])),
        EditorPreset::WebStorm => Ok((
            "webstorm".to_string(),
            match line {
                Some(n) => vec!["--line".to_string(), n.to_string(), abs_path.to_string()],
                None => vec![abs_path.to_string()],
            },
        )),
        EditorPreset::Custom => {
            let mut parts = split_command_line(&editor.custom_command);
            if parts.is_empty() {
                return Err("Editor command is not configured in Settings".to_string());
            }
            let program = parts.remove(0);
            let line_str = line.unwrap_or(1).to_string();
            let mut has_path = false;
            for arg in &mut parts {
                if !arg.contains("{path}") && !arg.contains("{line}") {
                    continue;
                }
                let mut replaced = String::with_capacity(arg.len());
                let mut rest = arg.as_str();
                while !rest.is_empty() {
                    if let Some(after) = rest.strip_prefix("{path}") {
                        replaced.push_str(abs_path);
                        has_path = true;
                        rest = after;
                    } else if let Some(after) = rest.strip_prefix("{line}") {
                        replaced.push_str(&line_str);
                        rest = after;
                    } else {
                        let ch = rest.chars().next().unwrap();
                        replaced.push(ch);
                        rest = &rest[ch.len_utf8()..];
                    }
                }
                *arg = replaced;
            }
            if !has_path {
                parts.push(abs_path.to_string());
            }
            Ok((program, parts))
        }
    }
}

fn resolve_repo_file_path(repo_path: &str, file_path: &str) -> Result<PathBuf, String> {
    let repo_trimmed = repo_path.trim();
    if repo_trimmed.is_empty() {
        return Err("Repository path is empty".to_string());
    }
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err("File path is empty".to_string());
    }
    let rel = Path::new(trimmed);
    if rel.is_absolute()
        || rel.components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir
                    | std::path::Component::RootDir
                    | std::path::Component::Prefix(_)
            )
        })
    {
        return Err("Invalid relative file path".to_string());
    }
    Ok(PathBuf::from(repo_trimmed).join(rel))
}

#[tauri::command]
fn open_in_editor(
    state: State<'_, AppState>,
    repo_path: String,
    file_path: String,
    line: Option<usize>,
) -> Result<(), String> {
    let abs = resolve_repo_file_path(&repo_path, &file_path)?;
    let abs_str = abs.to_string_lossy().to_string();
    let settings = state.storage.load_settings();
    let (program, args) = resolve_editor_invocation(&settings.editor, &abs_str, line)?;

    cli::command(&program)
        .args(&args)
        .current_dir(&repo_path)
        .spawn()
        .map_err(|e| {
            format!(
                "Failed to launch `{program}`: {e}. Check that the editor CLI is in PATH or choose another editor in Settings."
            )
        })?;
    Ok(())
}

fn cli_wrapper_script(exe_path: &Path) -> String {
    let exe_str = exe_path.to_string_lossy();
    let escaped = exe_str.replace('\'', "'\\''");
    format!("#!/usr/bin/env bash\nset -euo pipefail\nexec '{escaped}' \"$@\"\n")
}

fn upgrade_legacy_cli_wrapper_at(script_path: &Path, current_exe: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(script_path) else {
        return false;
    };
    if !meta.file_type().is_file() {
        return false;
    }
    let Ok(existing) = std::fs::read_to_string(script_path) else {
        return false;
    };
    let exe_exec = format!("exec \"{}\"", current_exe.to_string_lossy());
    if !existing.contains("TARGET_REF=\"${2:-}\"")
        || !existing.contains(&exe_exec)
        || existing.contains("\"$@\"")
    {
        return false;
    }
    if std::fs::write(script_path, cli_wrapper_script(current_exe)).is_err() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(script_path, std::fs::Permissions::from_mode(0o755));
    }
    true
}

fn upgrade_legacy_cli_wrapper() {
    let Ok(current_exe) = std::env::current_exe() else {
        return;
    };
    let Ok(home) = std::env::var("HOME") else {
        return;
    };
    let script_path = PathBuf::from(home).join(".local").join("bin").join("lgtmaybe");
    let _ = upgrade_legacy_cli_wrapper_at(&script_path, &current_exe);
}

#[tauri::command]
fn install_cli_command() -> Result<CliInstallResult, String> {
    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Failed to resolve executable path: {e}"))?;
    let home = std::env::var("HOME")
        .map_err(|_| "HOME environment variable is not set".to_string())?;
    let bin_dir = PathBuf::from(&home).join(".local").join("bin");
    std::fs::create_dir_all(&bin_dir)
        .map_err(|e| format!("Failed to create {}: {e}", bin_dir.display()))?;

    let script_path = bin_dir.join("lgtmaybe");
    let script = cli_wrapper_script(&current_exe);
    std::fs::write(&script_path, script)
        .map_err(|e| format!("Failed to write {}: {e}", script_path.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("Failed to set executable permissions: {e}"))?;
    }

    let path_env = std::env::var("PATH").unwrap_or_default();
    let in_path = std::env::split_paths(&path_env).any(|path| path == bin_dir);

    Ok(CliInstallResult {
        installed_path: script_path.to_string_lossy().into_owned(),
        bin_dir: bin_dir.to_string_lossy().into_owned(),
        in_path,
    })
}

const MENU_OPEN_SETTINGS_ID: &str = "open-settings";
const MENU_NEW_TAB_ID: &str = "new-tab";
const MENU_CLOSE_TAB_ID: &str = "close-tab";

fn build_app_menu<R: tauri::Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    let locale = detect_env_locale();
    let settings_item = MenuItem::with_id(
        app,
        MENU_OPEN_SETTINGS_ID,
        settings_menu_label(locale),
        true,
        Some("CmdOrCtrl+,"),
    )?;
    let new_tab_item = MenuItem::with_id(
        app,
        MENU_NEW_TAB_ID,
        new_tab_menu_label(locale),
        true,
        Some("CmdOrCtrl+T"),
    )?;
    let close_tab_item = MenuItem::with_id(
        app,
        MENU_CLOSE_TAB_ID,
        close_tab_menu_label(locale),
        true,
        Some("CmdOrCtrl+W"),
    )?;

    #[cfg(target_os = "macos")]
    {
        let top_items = menu.items()?;
        if let Some(MenuItemKind::Submenu(app_submenu)) = top_items.first() {
            let separator = PredefinedMenuItem::separator(app)?;
            let insert_pos = app_submenu.items()?.len().min(2);
            app_submenu.insert_items(&[&settings_item, &separator], insert_pos)?;
        }
        // Replace default Close Window (Cmd+W) in File submenu with New Tab / Close Tab
        if let Some(MenuItemKind::Submenu(file_submenu)) = top_items.get(1) {
            if let Ok(file_items) = file_submenu.items() {
                for (idx, item) in file_items.iter().enumerate() {
                    if let MenuItemKind::Predefined(pre) = item
                        && pre.text().ok().as_deref() == Some("Close Window")
                    {
                        let _ = file_submenu.remove_at(idx);
                        break;
                    }
                }
            }
            let _ = file_submenu.insert_items(&[&new_tab_item, &close_tab_item], 0);
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        if let Some(MenuItemKind::Submenu(first_submenu)) = menu.items()?.into_iter().next() {
            let separator = PredefinedMenuItem::separator(app)?;
            #[cfg(target_os = "windows")]
            first_submenu.insert_items(
                &[&new_tab_item, &close_tab_item, &settings_item, &separator],
                0,
            )?;
            #[cfg(not(target_os = "windows"))]
            first_submenu.append_items(
                &[&separator, &new_tab_item, &close_tab_item, &settings_item],
            )?;
        }
    }

    Ok(menu)
}

fn find_target_window(app: &AppHandle) -> Option<WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| windows.get("main"))
        .or_else(|| windows.values().next())
        .cloned()
}

fn prepare_open_tab_payload(storage: &Storage, target: LaunchTarget) -> OpenTabPayload {
    let Some(raw_path) = target.repo_path else {
        return OpenTabPayload {
            repo_path: None,
            display_name: None,
            current_branch: None,
            compare_source: None,
            initial_ref_arg: target.initial_ref_arg,
            context_applied: false,
            context_error: None,
        };
    };

    let Ok(root) = resolve_repo_root(Path::new(&raw_path)) else {
        return OpenTabPayload {
            repo_path: Some(raw_path),
            display_name: None,
            current_branch: None,
            compare_source: None,
            initial_ref_arg: target.initial_ref_arg,
            context_applied: false,
            context_error: None,
        };
    };

    let root_str = root.to_string_lossy().to_string();
    let name = root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| root_str.clone());
    let settings = storage.record_recent_repo(&root_str, &name);
    let repo_ctx = get_repo_context(&root, &settings.recent_repos).ok();
    let mut context_applied = false;
    let mut context_error = None;
    let parsed_source = match target
        .initial_ref_arg
        .as_deref()
        .filter(|s| !s.trim().is_empty())
    {
        Some(r) => match parse_cli_ref(&root, r) {
            Ok(src) => Some(src),
            Err(err) => {
                context_error = Some(err);
                None
            }
        },
        None => None,
    };

    if context_error.is_none()
        && let Some(ctx_file) = target
            .context_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
    {
        let effective_source = parsed_source
            .clone()
            .unwrap_or_else(CompareSource::uncommitted_all);
        match import_review_context_file(
            storage,
            &root,
            &root_str,
            &effective_source,
            Path::new(ctx_file),
        ) {
            Ok(()) => context_applied = true,
            Err(err) => context_error = Some(err),
        }
    }

    OpenTabPayload {
        repo_path: Some(root_str),
        display_name: repo_ctx
            .as_ref()
            .map(|c| c.display_name.clone())
            .or(Some(name)),
        current_branch: repo_ctx.map(|c| c.current_branch),
        compare_source: parsed_source,
        initial_ref_arg: target.initial_ref_arg,
        context_applied,
        context_error,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    upgrade_legacy_cli_wrapper();
    let cli_args: Vec<String> = std::env::args().collect();
    let initial_target = parse_launch_args(&cli_args, std::env::current_dir().ok().as_deref());

    tauri::Builder::default()
        .menu(build_app_menu)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if (id == MENU_OPEN_SETTINGS_ID || id == MENU_NEW_TAB_ID || id == MENU_CLOSE_TAB_ID)
                && let Some(window) = find_target_window(app)
            {
                if id == MENU_OPEN_SETTINGS_ID {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
                let _ = app.emit_to(window.label(), id, ());
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let target = parse_launch_args(&args, Some(Path::new(&cwd)));
            if let Some(window) = find_target_window(app) {
                if target.repo_path.is_none() {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                    return;
                }
                let app_handle = app.clone();
                let window_label = window.label().to_string();
                let storage = app.state::<AppState>().storage.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let payload = prepare_open_tab_payload(&storage, target);
                    let _ = app_handle.emit_to(&window_label, "open-tab", payload);
                });
                return;
            }

            let state = app.state::<AppState>();
            let id = state.window_counter.fetch_add(1, Ordering::SeqCst);
            let label = format!("repo-{id}");

            let mut query_parts = Vec::new();
            if let Some(repo) = &target.repo_path {
                query_parts.push(format!("repo={}", urlencoding::encode(repo)));
            }
            if let Some(r) = &target.initial_ref_arg {
                query_parts.push(format!("ref={}", urlencoding::encode(r)));
            }
            if let Some(ctx) = &target.context_path {
                query_parts.push(format!("context={}", urlencoding::encode(ctx)));
            }
            let url_path = if query_parts.is_empty() {
                "index.html".to_string()
            } else {
                format!("index.html?{}", query_parts.join("&"))
            };

            let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url_path.into()))
                .title("lgtmaybe")
                .inner_size(1400.0, 900.0)
                .min_inner_size(960.0, 600.0);
            #[cfg(target_os = "macos")]
            {
                builder = builder
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true)
                    .traffic_light_position(tauri::LogicalPosition::new(16.0, 23.5));
            }
            if let Ok(win) = builder.build() {
                let zoom = clamp_ui_zoom_percent(state.storage.load_settings().ui_zoom_percent);
                let _ = win.set_zoom(f64::from(zoom) / 100.0);
                let _ = win.set_focus();
            }
        }))
        .setup(move |app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("lgtmaybe"));
            let storage = Arc::new(Storage::new(data_dir).map_err(std::io::Error::other)?);
            let storage_gc = storage.clone();
            std::thread::spawn(move || {
                storage_gc.gc_snapshots();
            });
            let initial_settings = storage.load_settings();
            apply_zoom_to_all_windows(app.handle(), initial_settings.ui_zoom_percent);
            update_menu_locale(
                app.handle(),
                resolve_backend_locale(initial_settings.language),
            );
            app.manage(AppState {
                storage,
                diff_cache: Arc::new(DiffCache::default()),
                watcher: Arc::new(RepoWatcherManager::default()),
                launch_target: initial_target,
                window_counter: AtomicUsize::new(1),
                enrichment_generations: Arc::new(Mutex::new(HashMap::new())),
                watch_generations: Arc::new(Mutex::new(HashMap::new())),
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event
                && let Some(state) = window.try_state::<AppState>()
            {
                state.watcher.stop_watching(window.label());
                state
                    .enrichment_generations
                    .lock()
                    .unwrap()
                    .remove(window.label());
                state
                    .watch_generations
                    .lock()
                    .unwrap()
                    .remove(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_launch_target,
            get_settings,
            prune_recent_repos,
            save_settings,
            sync_app_locale,
            open_repo,
            load_repo_context,
            load_commits,
            load_range_commits,
            load_refs,
            load_diff_entries,
            load_file_diff,
            expand_context_lines,
            load_file_lines,
            load_image_diff,
            set_file_reviewed,
            set_files_reviewed,
            reset_review_session,
            search_diff_text,
            open_in_editor,
            install_cli_command,
        ])
        .run(tauri::generate_context!())
        .expect("error while running lgtmaybe");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{FileStatus, ReviewStage, ReviewStageFile, ReviewStatus};

    fn make_entry(path: &str) -> DiffFileEntry {
        DiffFileEntry {
            path: path.to_string(),
            old_path: None,
            status: FileStatus::Modified,
            additions: 1,
            deletions: 0,
            is_binary: false,
            is_image: false,
            is_large: false,
            is_minified: false,
            before_size_bytes: 10,
            after_size_bytes: 12,
            before_line_count: 1,
            after_line_count: 2,
            before_hash: "bh".to_string(),
            content_hash: "h".to_string(),
            change_badge: None,
            mechanical: None,
            auto_accepted: false,
            auto_accept_rule_name: None,
            auto_accept_rule_id: None,
            review_status: ReviewStatus::Unreviewed,
            changed_definitions: Vec::new(),
        }
    }

    fn make_context(
        scope_key: Option<&str>,
        summary: Option<&str>,
        paths: &[&str],
    ) -> ReviewContext {
        ReviewContext {
            generated_at: 1,
            summary: summary.map(str::to_string),
            scope_key: scope_key.map(str::to_string),
            stages: if paths.is_empty() {
                Vec::new()
            } else {
                vec![ReviewStage {
                    id: "stage-1".to_string(),
                    title: "Stage 1".to_string(),
                    description: String::new(),
                    order: 1,
                    files: paths
                        .iter()
                        .map(|p| ReviewStageFile {
                            path: (*p).to_string(),
                            note: None,
                            symbol: None,
                        })
                        .collect(),
                }]
            },
        }
    }

    #[test]
    fn validates_and_sanitizes_review_context_against_scope_key_and_entries() {
        let entries = vec![make_entry("src/a.ts")];

        let mut valid = make_context(Some("uncommitted:sha1"), None, &["./src/a.ts", "src/a.ts", "hallucinated.ts"]);
        assert!(validate_and_sanitize_review_context(&mut valid, "uncommitted:sha1", &entries));
        assert_eq!(valid.stages.len(), 1);
        assert_eq!(valid.stages[0].files.len(), 1);
        assert_eq!(valid.stages[0].files[0].path, "src/a.ts");

        let mut wrong_scope = make_context(Some("uncommitted:sha2"), None, &["src/a.ts"]);
        assert!(!validate_and_sanitize_review_context(&mut wrong_scope, "uncommitted:sha1", &entries));

        let mut summary_only = make_context(Some("uncommitted:sha1"), Some("Summary text"), &["other.ts"]);
        assert!(validate_and_sanitize_review_context(&mut summary_only, "uncommitted:sha1", &entries));
        assert!(summary_only.stages.is_empty());

        let mut legacy_matching = make_context(None, None, &["./src/a.ts", "src/removed.ts"]);
        assert!(validate_and_sanitize_review_context(&mut legacy_matching, "uncommitted:sha1", &entries));
        assert_eq!(legacy_matching.stages[0].files[0].path, "src/a.ts");

        let mut legacy_unrelated = make_context(None, None, &["other-project/index.ts"]);
        assert!(!validate_and_sanitize_review_context(&mut legacy_unrelated, "uncommitted:sha1", &entries));

        assert!(!validate_and_sanitize_review_context(&mut valid, "uncommitted:sha1", &[]));
    }

    #[test]
    fn import_review_context_preserves_existing_context_when_stages_do_not_match_diff() {
        let tmp = tempfile::TempDir::new().unwrap();
        let repo = tmp.path().join("repo");
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&repo).unwrap();
        let storage = Storage::new(data).unwrap();

        let git = |args: &[&str]| {
            let out = std::process::Command::new("git")
                .args(args)
                .current_dir(&repo)
                .output()
                .unwrap();
            assert!(out.status.success(), "git {:?} failed", args);
        };
        git(&["init", "-b", "main"]);
        git(&["config", "user.email", "test@example.com"]);
        git(&["config", "user.name", "Test"]);
        std::fs::write(repo.join("real.ts"), "export const a = 1;\n").unwrap();
        git(&["add", "real.ts"]);
        git(&["commit", "-m", "init"]);
        std::fs::write(repo.join("real.ts"), "export const a = 2;\n").unwrap();

        let root_str = repo.to_string_lossy().to_string();
        let target_key = resolve_session_target_key(&repo, &CompareSource::uncommitted_all());
        let existing_ctx = make_context(
            Some(&resolve_review_scope_key(&repo, &CompareSource::uncommitted_all())),
            Some("Previous overview"),
            &["real.ts"],
        );
        storage
            .update_session(&root_str, &target_key, |s| {
                s.review_context = Some(existing_ctx.clone());
                true
            })
            .unwrap();

        let bad_ctx_file = tmp.path().join("bad.json");
        std::fs::write(
            &bad_ctx_file,
            r#"{"stages":[{"title":"Wrong","files":["nonexistent.ts"]}]}"#,
        )
        .unwrap();

        let err = import_review_context_file(
            &storage,
            &repo,
            &root_str,
            &CompareSource::uncommitted_all(),
            &bad_ctx_file,
        )
        .unwrap_err();
        assert!(err.contains("does not match any file"));

        let saved = storage.load_session(&root_str, &target_key);
        assert_eq!(
            saved.review_context.as_ref().and_then(|c| c.summary.as_deref()),
            Some("Previous overview")
        );

        let good_ctx_file = tmp.path().join("good.json");
        std::fs::write(
            &good_ctx_file,
            r#"{"stages":[{"title":"Real","files":["./real.ts","missing.ts"]}]}"#,
        )
        .unwrap();
        import_review_context_file(
            &storage,
            &repo,
            &root_str,
            &CompareSource::uncommitted_all(),
            &good_ctx_file,
        )
        .unwrap();

        let updated = storage.load_session(&root_str, &target_key);
        let ctx = updated.review_context.unwrap();
        assert_eq!(ctx.stages.len(), 1);
        assert_eq!(ctx.stages[0].files.len(), 1);
        assert_eq!(ctx.stages[0].files[0].path, "real.ts");
    }

    #[test]
    fn upgrades_only_legacy_generated_cli_wrapper() {
        let tmp = tempfile::TempDir::new().unwrap();
        let exe = PathBuf::from("/Applications/lgtmaybe.app/Contents/MacOS/lgtmaybe");
        let script = tmp.path().join("lgtmaybe");

        let legacy = format!(
            "#!/usr/bin/env bash\nset -euo pipefail\nTARGET_PATH=\"${{1:-$(pwd)}}\"\nTARGET_REF=\"${{2:-}}\"\nexec \"{}\" \"$TARGET_PATH\" \"$TARGET_REF\"\n",
            exe.display()
        );
        std::fs::write(&script, legacy).unwrap();
        assert!(upgrade_legacy_cli_wrapper_at(&script, &exe));
        let upgraded = std::fs::read_to_string(&script).unwrap();
        assert!(upgraded.contains("\"$@\""));
        assert!(!upgrade_legacy_cli_wrapper_at(&script, &exe));

        let custom = tmp.path().join("custom");
        std::fs::write(&custom, "#!/usr/bin/env bash\necho custom\n").unwrap();
        assert!(!upgrade_legacy_cli_wrapper_at(&custom, &exe));
    }

    #[test]
    fn parses_launch_args_with_context_flag_in_any_position() {
        let tmp = tempfile::TempDir::new().unwrap();
        let repo = tmp.path();
        std::process::Command::new("git")
            .args(["init", "-b", "main"])
            .current_dir(repo)
            .output()
            .unwrap();
        let canonical = resolve_repo_root(repo).unwrap();

        let args = vec![
            "lgtmaybe".to_string(),
            "--context".to_string(),
            "review.json".to_string(),
            ".".to_string(),
            "main..HEAD".to_string(),
        ];
        let parsed = parse_launch_args(&args, Some(repo));
        assert_eq!(parsed.repo_path.as_deref(), Some(canonical.to_string_lossy().as_ref()));
        assert_eq!(parsed.initial_ref_arg.as_deref(), Some("main..HEAD"));
        assert_eq!(
            parsed.context_path.as_deref(),
            Some(repo.join("review.json").to_string_lossy().as_ref())
        );

        let args_eq = vec![
            "lgtmaybe".to_string(),
            "-psn_0_123".to_string(),
            "--context=/tmp/ctx.json".to_string(),
        ];
        let parsed_eq = parse_launch_args(&args_eq, Some(repo));
        assert_eq!(parsed_eq.repo_path.as_deref(), Some(canonical.to_string_lossy().as_ref()));
        assert_eq!(parsed_eq.initial_ref_arg, None);
        assert_eq!(parsed_eq.context_path.as_deref(), Some("/tmp/ctx.json"));
    }

    #[test]
    fn resolves_editor_presets_and_custom_command() {
        let cursor = EditorSettings {
            preset: EditorPreset::Cursor,
            custom_command: String::new(),
        };
        let (prog, args) = resolve_editor_invocation(&cursor, "/repo/a.ts", Some(42)).unwrap();
        assert_eq!(prog, "cursor");
        assert_eq!(args, vec!["-g", "/repo/a.ts:42"]);

        let zed = EditorSettings {
            preset: EditorPreset::Zed,
            custom_command: String::new(),
        };
        let (prog, args) = resolve_editor_invocation(&zed, "/repo/a.ts", Some(7)).unwrap();
        assert_eq!(prog, "zed");
        assert_eq!(args, vec!["/repo/a.ts:7"]);

        let webstorm = EditorSettings {
            preset: EditorPreset::WebStorm,
            custom_command: String::new(),
        };
        let (prog, args) = resolve_editor_invocation(&webstorm, "/repo/a.ts", Some(12)).unwrap();
        assert_eq!(prog, "webstorm");
        assert_eq!(args, vec!["--line", "12", "/repo/a.ts"]);

        let custom = EditorSettings {
            preset: EditorPreset::Custom,
            custom_command: "subl \"{path}:{line}\"".to_string(),
        };
        let (prog, args) = resolve_editor_invocation(&custom, "/repo/a.ts", Some(5)).unwrap();
        assert_eq!(prog, "subl");
        assert_eq!(args, vec!["/repo/a.ts:5"]);

        let (prog, args) =
            resolve_editor_invocation(&custom, "/repo/routes/{line}/page.ts", Some(9)).unwrap();
        assert_eq!(prog, "subl");
        assert_eq!(args, vec!["/repo/routes/{line}/page.ts:9"]);
    }

    #[test]
    fn resolve_before_for_review_ignores_auto_accepted_records() {
        let tmp = tempfile::TempDir::new().unwrap();
        let storage = Storage::new(tmp.path().to_path_buf()).unwrap();
        let prev_bytes = b"old content\n";
        let prev_hash = sha256_hex(prev_bytes);
        storage.save_snapshot(&prev_hash, prev_bytes).unwrap();

        let mut session = ReviewSession::default();
        session.reviewed_files.insert(
            "a.spec.ts".into(),
            ReviewedFileRecord {
                content_hash: prev_hash.clone(),
                reviewed_at: 10,
                auto_accepted: true,
            },
        );
        session.reviewed_files.insert(
            "manual.ts".into(),
            ReviewedFileRecord {
                content_hash: prev_hash,
                reviewed_at: 10,
                auto_accepted: false,
            },
        );

        let new_hash = sha256_hex(b"new content\n");
        let (auto_before, auto_can_show, auto_used) = resolve_before_for_review(
            &storage,
            &session,
            "a.spec.ts",
            b"git base\n".to_vec(),
            &new_hash,
            true,
        );
        assert_eq!(auto_before, b"git base\n");
        assert!(!auto_can_show);
        assert!(!auto_used);

        let (manual_before, manual_can_show, manual_used) = resolve_before_for_review(
            &storage,
            &session,
            "manual.ts",
            b"git base\n".to_vec(),
            &new_hash,
            true,
        );
        assert_eq!(manual_before, prev_bytes);
        assert!(manual_can_show);
        assert!(manual_used);
    }

    #[test]
    fn oversized_file_review_hash_matches_across_bounded_and_canonical_paths() {
        let tmp = tempfile::TempDir::new().unwrap();
        let root = tmp.path();
        std::fs::create_dir_all(root).unwrap();
        let status = std::process::Command::new("git")
            .args(["-C", root.to_str().unwrap(), "init", "-b", "main"])
            .status()
            .unwrap();
        assert!(status.success());

        let data = vec![b'z'; 2048];
        std::fs::write(root.join("big.bin"), &data).unwrap();
        let raw = RawChangedFile {
            path: "big.bin".into(),
            old_path: None,
            status: FileStatus::Added,
            old_oid: None,
            new_oid: None,
            old_mode: None,
            new_mode: Some("100644".into()),
        };

        let byte_limit = 512;
        let source = CompareSource::uncommitted_all();
        let bounded = read_file_after_bounded(root, &source, &raw, byte_limit);
        assert!(bounded.is_oversized());
        let bounded_hash = bounded.content_hash();

        let loaded = FileSideData::Loaded(data);
        let canonical_hash = canonical_after_hash(root, &source, &raw, &loaded, byte_limit);
        assert_eq!(bounded_hash, canonical_hash);

        let storage = Storage::new(tmp.path().join("storage")).unwrap();
        let mut session = ReviewSession::default();
        session.reviewed_files.insert(
            "big.bin".into(),
            ReviewedFileRecord {
                content_hash: bounded_hash,
                reviewed_at: 10,
                auto_accepted: false,
            },
        );
        let (_, can_show, used) = resolve_before_for_review_sides(
            &storage,
            &session,
            "big.bin",
            FileSideData::Loaded(Vec::new()),
            &canonical_hash,
            true,
        );
        assert!(!can_show);
        assert!(!used);
    }
}
