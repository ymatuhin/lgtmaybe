pub mod ai_grouping;
pub mod auto_accept;
mod change_badge;
mod cli;
pub mod classifier;
pub mod diff_engine;
pub mod git;
pub mod images;
pub mod models;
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

use crate::ai_grouping::{
    build_explain_prompt, build_grouping_prompt, run_ai_cli_explain, run_ai_cli_grouping,
    split_command_line,
};
use crate::auto_accept::{
    compile_auto_accept_rules, match_compiled_auto_accept_rule, resolve_file_review_state,
    rules_need_mechanical_classification,
};
use crate::diff_engine::{
    DiffCache, compute_file_diff, load_cached_file_lines, load_context_lines, search_diff_entries,
};
use crate::git::{
    RawChangedFile, get_repo_context, list_changed_files, list_commits, list_refs, parse_cli_ref,
    read_file_after, read_file_after_batch, read_file_sides, read_file_sides_batch,
    resolve_ai_scope_key, resolve_git_dir, resolve_repo_root, switch_branch as git_switch_branch,
};
use crate::images::build_image_diff;
use crate::models::{
    AiExplainResult, AiGroupingResult, AiLanguagePreference, AppSettings, CliInstallResult,
    CommentStatus, CommitEntry, CompareSource, ContextExpansion, DiffEngineMode,
    DiffEntriesResponse, DiffFileEntry, DiffSearchResponse, DiffSummariesEnrichedPayload,
    EditorPreset, EditorSettings, EntryAstSummaryUpdate, FileDiffDetail, GitRefEntry,
    ImageDiffDetail, LanguagePreference, LaunchTarget, RecentRepo, RepoContext, ReviewComment,
    ReviewSession, ReviewedFileRecord, UiLocale, clamp_ui_zoom_percent,
};
use crate::storage::{Storage, now_unix_secs, repo_exists, sha256_hex};
use crate::watcher::RepoWatcherManager;

const INLINE_AST_FILE_LIMIT: usize = 25;
const AST_ENRICHMENT_BATCH_SIZE: usize = 25;
const MAX_PENDING_AST_BYTES: usize = 64 * 1024 * 1024;

struct AnalyzedFileEntry {
    entry: DiffFileEntry,
    pending_ast: Option<(RawChangedFile, Vec<u8>, Vec<u8>)>,
}

struct PendingAstFile {
    raw: RawChangedFile,
    sides: Option<(Vec<u8>, Vec<u8>)>,
}

pub struct AppState {
    pub storage: Arc<Storage>,
    pub diff_cache: Arc<DiffCache>,
    pub watcher: RepoWatcherManager,
    pub launch_target: LaunchTarget,
    pub window_counter: AtomicUsize,
    pub enrichment_generations: Arc<Mutex<HashMap<String, u64>>>,
    pub session_reset_epochs: Mutex<HashMap<(String, String), u64>>,
}

fn parse_launch_args(args: &[String], cwd: Option<&Path>) -> LaunchTarget {
    let user_args: Vec<&String> = args
        .iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .collect();

    let raw_path = user_args.first().map(|s| PathBuf::from(s.as_str()));
    let candidate_path = match (raw_path, cwd) {
        (Some(p), Some(base)) if p.is_relative() => Some(base.join(p)),
        (Some(p), _) => Some(p),
        (None, Some(base)) => Some(base.to_path_buf()),
        (None, None) => std::env::current_dir().ok(),
    };

    let repo_root = candidate_path
        .as_deref()
        .and_then(|p| resolve_repo_root(p).ok());

    let initial_ref_arg = user_args.get(1).map(|s| (*s).clone());

    LaunchTarget {
        repo_path: repo_root.map(|p| p.to_string_lossy().to_string()),
        initial_ref_arg,
    }
}

fn resolve_single_changed_file(
    diff_cache: &DiffCache,
    repo_path: &str,
    repo_root: &Path,
    source: &CompareSource,
    path: &str,
) -> Result<RawChangedFile, String> {
    let target_key = source.target_key();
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

fn resolve_before_for_review(
    storage: &Storage,
    session: &ReviewSession,
    path: &str,
    git_before: Vec<u8>,
    after: &[u8],
    since_last_review: bool,
) -> (Vec<u8>, bool, bool) {
    let after_hash = sha256_hex(after);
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

fn sanitize_ai_grouping_for_entries(
    grouping: &mut AiGroupingResult,
    entry_paths: &HashSet<String>,
) -> bool {
    for stage in &mut grouping.stages {
        let mut seen = HashSet::new();
        stage.files.retain_mut(|file| {
            let normalized = file.path.trim_start_matches("./").to_string();
            if normalized != file.path {
                file.path = normalized;
            }
            entry_paths.contains(&file.path) && seen.insert(file.path.clone())
        });
    }
    grouping.stages.retain(|stage| !stage.files.is_empty());
    !grouping.stages.is_empty()
}

fn is_ai_grouping_valid_for_entries(
    grouping: &AiGroupingResult,
    expected_scope_key: &str,
    entries: &[DiffFileEntry],
) -> bool {
    if let Some(saved_scope) = grouping.scope_key.as_deref()
        && saved_scope != expected_scope_key
    {
        return false;
    }
    if entries.is_empty() {
        return false;
    }
    let entry_paths: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();
    grouping
        .stages
        .iter()
        .flat_map(|s| s.files.iter())
        .any(|f| entry_paths.contains(f.path.as_str()))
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

fn resolve_ai_locale(
    ai_pref: AiLanguagePreference,
    fallback_locale: Option<UiLocale>,
    app_pref: LanguagePreference,
) -> UiLocale {
    match ai_pref {
        AiLanguagePreference::Ru => UiLocale::Ru,
        AiLanguagePreference::En => UiLocale::En,
        AiLanguagePreference::App => {
            fallback_locale.unwrap_or_else(|| resolve_backend_locale(app_pref))
        }
    }
}

fn settings_menu_label(locale: UiLocale) -> &'static str {
    match locale {
        UiLocale::Ru => "Настройки…",
        UiLocale::En => "Settings…",
    }
}

#[cfg(target_os = "macos")]
fn update_about_menu_item(
    app: &AppHandle,
    submenu: &tauri::menu::Submenu<tauri::Wry>,
    locale: UiLocale,
) -> tauri::Result<()> {
    let description = match locale {
        UiLocale::Ru => "Проверяйте правки ИИ-агента в Git и собирайте замечания в один промпт.",
        UiLocale::En => {
            "Review Git changes made by AI agents and turn your comments into a single prompt."
        }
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
        if let MenuItemKind::Submenu(submenu) = kind
            && let Some(MenuItemKind::MenuItem(item)) = submenu.get(MENU_OPEN_SETTINGS_ID)
        {
            let _ = item.set_text(settings_menu_label(locale));
            #[cfg(target_os = "macos")]
            let _ = update_about_menu_item(app, &submenu, locale);
            break;
        }
    }
}

#[tauri::command]
fn sync_app_locale(app: AppHandle, locale: UiLocale) {
    update_menu_locale(&app, locale);
}

#[tauri::command]
fn get_launch_target(state: State<'_, AppState>) -> LaunchTarget {
    state.launch_target.clone()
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
) -> Result<(RepoContext, Option<CompareSource>), String> {
    let storage = state.storage.clone();
    let (root, ctx, parsed_source, git_dir) = tokio::task::spawn_blocking(move || {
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
        let git_dir = resolve_git_dir(&root);
        Ok::<_, String>((root, ctx, parsed_source, git_dir))
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))??;

    let _ = state
        .watcher
        .watch_repo(app, window.label().to_string(), root, git_dir);

    Ok((ctx, parsed_source))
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
async fn switch_branch(
    state: State<'_, AppState>,
    repo_path: String,
    branch: String,
    is_remote: bool,
) -> Result<RepoContext, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&repo_path);
        git_switch_branch(root, &branch, is_remote)?;
        let settings = storage.prune_missing_recent_repos();
        get_repo_context(root, &settings.recent_repos)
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

    let (response, mut pending_ast, line_limit, byte_limit) = tokio::task::spawn_blocking(move || {
        let settings = storage.load_settings();
        let target_key = source.target_key();
        let session = storage.load_session(&repo_path, &target_key);
        let root = PathBuf::from(&repo_path);
        let raw_files = list_changed_files(&root, &source)?;
        diff_cache.store_changed_files(&repo_path, &target_key, &raw_files);

        let line_limit = settings.large_file_line_limit;
        let byte_limit = settings.large_file_byte_limit;
        let compiled_rules = compile_auto_accept_rules(&settings.auto_accept_rules);
        let should_compute_ast_inline =
            rules_need_mechanical_classification(&settings.auto_accept_rules)
                || raw_files.len() <= INLINE_AST_FILE_LIMIT;

        let sides = read_file_sides_batch(&root, &source, &raw_files);

        let analyzed: Vec<AnalyzedFileEntry> = raw_files
            .into_par_iter()
            .zip(sides.into_par_iter())
            .map(|(raw, (before, after))| {
                let (_before_hash, after_hash, summary) = if should_compute_ast_inline {
                    diff_cache.get_or_compute_summary(
                        raw.status,
                        raw.old_path.as_deref(),
                        &raw.path,
                        &before,
                        &after,
                        line_limit,
                        byte_limit,
                    )
                } else {
                    diff_cache.get_or_compute_summary_fast(
                        raw.status,
                        raw.old_path.as_deref(),
                        &raw.path,
                        &before,
                        &after,
                        line_limit,
                        byte_limit,
                    )
                };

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
                let before_len = before.len();
                let after_len = after.len();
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
                    content_hash: after_hash,
                    change_badge: summary.change_badge,
                    mechanical: summary.mechanical.clone(),
                    auto_accepted: resolved.auto_accepted,
                    auto_accept_rule_id: accepted_rule.map(|rule| rule.id.clone()),
                    auto_accept_rule_name: accepted_rule.map(|rule| rule.name.clone()),
                    review_status: resolved.review_status,
                    changed_definitions: summary.changed_definitions.clone(),
                };
                AnalyzedFileEntry {
                    entry,
                    pending_ast: needs_bg_ast.then_some((raw, before, after)),
                }
            })
            .collect();

        let mut entries = Vec::with_capacity(analyzed.len());
        let mut pending_ast: Vec<PendingAstFile> = Vec::new();
        let mut retained_bytes = 0usize;
        let mut total_additions = 0usize;
        let mut total_deletions = 0usize;

        for item in analyzed {
            total_additions += item.entry.additions;
            total_deletions += item.entry.deletions;
            if let Some((raw, before, after)) = item.pending_ast {
                let pair_bytes = before.len() + after.len();
                if retained_bytes + pair_bytes <= MAX_PENDING_AST_BYTES {
                    retained_bytes += pair_bytes;
                    pending_ast.push(PendingAstFile {
                        raw,
                        sides: Some((before, after)),
                    });
                } else {
                    pending_ast.push(PendingAstFile { raw, sides: None });
                }
            }
            entries.push(item.entry);
        }

        let mut updated_session = session;

        if let Some(ref grouping) = updated_session.ai_grouping {
            let expected_scope = resolve_ai_scope_key(&root, &source);
            if !is_ai_grouping_valid_for_entries(grouping, &expected_scope, &entries) {
                let scope_mismatch = grouping
                    .scope_key
                    .as_deref()
                    .is_some_and(|saved| saved != expected_scope);
                let should_clear_persisted = scope_mismatch || !entries.is_empty();
                updated_session.ai_grouping = None;
                if should_clear_persisted {
                    let _ = storage.update_session(&repo_path, &target_key, |s| {
                        if s.ai_grouping.is_some() {
                            s.ai_grouping = None;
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
            line_limit,
            byte_limit,
        ))
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))??;

    if !pending_ast.is_empty() {
        let diff_cache_bg = state.diff_cache.clone();
        let target_key = source_for_bg.target_key();
        let root_bg = PathBuf::from(&repo_path_for_bg);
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
                let mut fetched_map: HashMap<String, (Vec<u8>, Vec<u8>)> = if missing_raws.is_empty()
                {
                    HashMap::new()
                } else {
                    let fetched = read_file_sides_batch(&root_bg, &source_for_bg, &missing_raws);
                    missing_raws
                        .into_iter()
                        .zip(fetched)
                        .map(|(r, pair)| (r.path, pair))
                        .collect()
                };

                let work_items: Vec<(RawChangedFile, Vec<u8>, Vec<u8>)> = chunk
                    .into_iter()
                    .filter_map(|item| match item.sides {
                        Some((b, a)) => Some((item.raw, b, a)),
                        None => fetched_map
                            .remove(&item.raw.path)
                            .map(|(b, a)| (item.raw, b, a)),
                    })
                    .collect();

                let updates: Vec<EntryAstSummaryUpdate> = work_items
                    .par_iter()
                    .filter_map(|(raw, before, after)| {
                        if !is_window_enrichment_current(
                            &enrichment_generations,
                            &window_label,
                            my_generation,
                        ) {
                            return None;
                        }
                        let (_, after_hash, summary) = diff_cache_bg.get_or_compute_summary(
                            raw.status,
                            raw.old_path.as_deref(),
                            &raw.path,
                            before,
                            after,
                            line_limit,
                            byte_limit,
                        );
                        if summary.change_badge.is_some()
                            || summary.mechanical.is_some()
                            || !summary.changed_definitions.is_empty()
                        {
                            Some(EntryAstSummaryUpdate {
                                path: raw.path.clone(),
                                content_hash: after_hash,
                                change_badge: summary.change_badge,
                                mechanical: summary.mechanical.clone(),
                                changed_definitions: summary.changed_definitions.clone(),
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
        let target_key = source.target_key();
        let session = storage.load_session(&repo_path, &target_key);
        let root = PathBuf::from(&repo_path);

        let (raw, git_before, after) =
            read_single_diff_file(&diff_cache, &repo_path, &root, &source, &path)?;
        let (effective_before, can_show_since_last_review, use_snapshot) =
            resolve_before_for_review(&storage, &session, &path, git_before, &after, since_last_review);

        Ok(compute_file_diff(
            &diff_cache,
            raw.status,
            raw.old_path.as_deref(),
            &raw.path,
            &effective_before,
            &after,
            engine,
            ignore_whitespace,
            force_full_view,
            can_show_since_last_review,
            use_snapshot,
            settings.large_file_line_limit,
            settings.large_file_byte_limit,
        ))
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
        let target_key = source.target_key();
        let session = storage.load_session(&repo_path, &target_key);
        let root = PathBuf::from(&repo_path);

        let (_raw, git_before, after) =
            read_single_diff_file(&diff_cache, &repo_path, &root, &source, &path)?;
        let (effective_before, can_show_since_last_review, use_snapshot) =
            resolve_before_for_review(&storage, &session, &path, git_before, &after, since_last_review);

        Ok(build_image_diff(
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
        let target_key = source.target_key();
        let root = PathBuf::from(&repo_path);
        let raw = resolve_single_changed_file(&diff_cache, &repo_path, &root, &source, &path)?;
        let after = read_file_after(&root, &source, &raw);
        let after_hash = sha256_hex(&after);

        if reviewed {
            storage.save_snapshot(&after_hash, &after)?;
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
        let target_key = source.target_key();
        let target_set: HashSet<String> = paths.into_iter().collect();
        if target_set.is_empty() {
            return Ok(storage.load_session(&repo_path, &target_key));
        }

        let root = PathBuf::from(&repo_path);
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

        let after_blobs = read_file_after_batch(&root, &source, &matched);
        let prepared: Vec<(String, String)> = matched
            .par_iter()
            .zip(after_blobs.par_iter())
            .map(|(raw, after)| {
                let after_hash = sha256_hex(after);
                if reviewed {
                    let _ = storage.save_snapshot(&after_hash, after);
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
fn upsert_comment(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    comment: ReviewComment,
) -> Result<ReviewSession, String> {
    let target_key = source.target_key();
    state.storage.update_session(&repo_path, &target_key, |session| {
        if let Some(existing) = session.comments.iter_mut().find(|c| c.id == comment.id) {
            *existing = comment;
        } else {
            session.comments.push(comment);
        }
        true
    })
}

#[tauri::command]
fn delete_comment(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    comment_id: String,
) -> Result<ReviewSession, String> {
    let target_key = source.target_key();
    state.storage.update_session(&repo_path, &target_key, |session| {
        session.comments.retain(|c| c.id != comment_id);
        true
    })
}

#[tauri::command]
fn update_comments_status(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    comment_ids: Vec<String>,
    status: CommentStatus,
) -> Result<ReviewSession, String> {
    let target_key = source.target_key();
    state.storage.update_session(&repo_path, &target_key, |session| {
        let now = now_unix_secs();
        for comment in &mut session.comments {
            if comment_ids.contains(&comment.id) {
                comment.status = status;
                comment.updated_at = now;
            }
        }
        true
    })
}

#[tauri::command]
fn clear_comments(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
) -> Result<ReviewSession, String> {
    let target_key = source.target_key();
    state.storage.clear_comments(&repo_path, &target_key)
}

#[tauri::command]
fn reset_review_session(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
) -> Result<ReviewSession, String> {
    let target_key = source.target_key();
    {
        let mut epochs = state.session_reset_epochs.lock().unwrap();
        let entry = epochs
            .entry((repo_path.clone(), target_key.clone()))
            .or_insert(0);
        *entry += 1;
    }
    state.storage.reset_session(&repo_path, &target_key)
}

#[tauri::command]
async fn run_ai_grouping(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    mut entries: Vec<DiffFileEntry>,
    include_full_diff: bool,
    locale: Option<UiLocale>,
) -> Result<AiGroupingResult, String> {
    let target_key = source.target_key();
    let reset_epoch = state
        .session_reset_epochs
        .lock()
        .unwrap()
        .get(&(repo_path.clone(), target_key.clone()))
        .copied()
        .unwrap_or(0);
    if entries.is_empty() {
        return Err("No files to group into stages".to_string());
    }
    let entry_paths: HashSet<String> = entries.iter().map(|e| e.path.clone()).collect();
    let entry_paths_for_prompt = entry_paths.clone();
    let settings = state.storage.load_settings();
    let effective_locale = resolve_ai_locale(settings.ai_cli.language, locale, settings.language);
    let diff_cache = state.diff_cache.clone();
    let root = PathBuf::from(&repo_path);
    let source_clone = source.clone();
    let root_for_prompt = root.clone();
    let line_limit = settings.large_file_line_limit;
    let byte_limit = settings.large_file_byte_limit;

    let (prompt, scope_key) = tokio::task::spawn_blocking(move || {
        let raw_files: Vec<RawChangedFile> = list_changed_files(&root_for_prompt, &source_clone)?
            .into_iter()
            .filter(|raw| entry_paths_for_prompt.contains(&raw.path))
            .collect();
        let scope_key = resolve_ai_scope_key(&root_for_prompt, &source_clone);
        let raw_by_path: HashMap<&str, &RawChangedFile> =
            raw_files.iter().map(|r| (r.path.as_str(), r)).collect();

        let missing_indices: Vec<usize> = entries
            .iter()
            .enumerate()
            .filter(|(_, e)| {
                e.changed_definitions.is_empty()
                    && e.mechanical.is_none()
                    && !e.is_binary
                    && !e.is_large
                    && !e.is_minified
                    && !e.is_image
            })
            .map(|(i, _)| i)
            .collect();

        if !missing_indices.is_empty() {
            let missing_raws: Vec<RawChangedFile> = missing_indices
                .iter()
                .filter_map(|&idx| raw_by_path.get(entries[idx].path.as_str()).copied().cloned())
                .collect();
            let sides = read_file_sides_batch(&root_for_prompt, &source_clone, &missing_raws);
            let enriched: HashMap<String, _> = missing_raws
                .par_iter()
                .zip(sides.par_iter())
                .map(|(raw, (before, after))| {
                    let (_, _, summary) = diff_cache.get_or_compute_summary(
                        raw.status,
                        raw.old_path.as_deref(),
                        &raw.path,
                        before,
                        after,
                        line_limit,
                        byte_limit,
                    );
                    (raw.path.clone(), summary)
                })
                .collect();

            for idx in missing_indices {
                if let Some(summary) = enriched.get(&entries[idx].path) {
                    entries[idx].mechanical = summary.mechanical.clone();
                    entries[idx].changed_definitions = summary.changed_definitions.clone();
                }
            }
        }

        let prompt = build_grouping_prompt(
            &entries,
            &root_for_prompt,
            &source_clone,
            &raw_files,
            include_full_diff,
            effective_locale,
        );
        Ok::<_, String>((prompt, scope_key))
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))??;

    let mut result = run_ai_cli_grouping(&settings.ai_cli, &prompt, &root).await?;
    if !sanitize_ai_grouping_for_entries(&mut result, &entry_paths) {
        return Err(
            "Model did not return any files from the current diff. Please try again."
                .to_string(),
        );
    }
    result.scope_key = Some(scope_key);

    let current_epoch = state
        .session_reset_epochs
        .lock()
        .unwrap()
        .get(&(repo_path.clone(), target_key.clone()))
        .copied()
        .unwrap_or(0);
    if current_epoch == reset_epoch {
        let result_clone = result.clone();
        state.storage.update_session(&repo_path, &target_key, |session| {
            session.ai_grouping = Some(result_clone);
            true
        })?;
    }

    Ok(result)
}

#[tauri::command]
async fn run_ai_explain(
    state: State<'_, AppState>,
    repo_path: String,
    source: CompareSource,
    path: String,
    start_line: Option<usize>,
    end_line: Option<usize>,
    snippet: Option<String>,
    question: Option<String>,
    locale: Option<UiLocale>,
) -> Result<AiExplainResult, String> {
    let settings = state.storage.load_settings();
    let effective_locale = resolve_ai_locale(settings.ai_cli.language, locale, settings.language);
    let diff_cache = state.diff_cache.clone();
    let root = PathBuf::from(&repo_path);
    let root_for_read = root.clone();

    let prompt = tokio::task::spawn_blocking(move || {
        let (raw, before, after) =
            read_single_diff_file(&diff_cache, &repo_path, &root_for_read, &source, &path)?;
        let before_text = std::str::from_utf8(&before).unwrap_or("");
        let after_text = std::str::from_utf8(&after).unwrap_or("");
        let unified = similar::TextDiff::from_lines(before_text, after_text)
            .unified_diff()
            .header(raw.old_path.as_deref().unwrap_or(&raw.path), &raw.path)
            .to_string();
        let excerpt = match snippet.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(sel) => match effective_locale {
                UiLocale::Ru => format!("Выделенный фрагмент:\n{sel}\n\nКонтекст диффа файла:\n{unified}"),
                UiLocale::En => format!("Selected excerpt:\n{sel}\n\nFile diff context:\n{unified}"),
            },
            None => unified,
        };
        Ok::<_, String>(build_explain_prompt(
            &path,
            &excerpt,
            start_line,
            end_line,
            question.as_deref(),
            effective_locale,
        ))
    })
    .await
    .map_err(|e| format!("Background task failed: {e}"))??;

    run_ai_cli_explain(&settings.ai_cli, &prompt, &root).await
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
    tokio::task::spawn_blocking(move || {
        if query.trim().is_empty() {
            return Ok(DiffSearchResponse {
                matches: Vec::new(),
                total_matches: 0,
                truncated: false,
            });
        }
        let settings = storage.load_settings();
        let root = PathBuf::from(&repo_path);
        let mut raw_files = list_changed_files(&root, &source)?;
        if let Some(paths) = scope_paths {
            let allowed: HashSet<String> = paths.into_iter().collect();
            raw_files.retain(|f| allowed.contains(&f.path));
        }
        let sides = read_file_sides_batch(&root, &source, &raw_files);
        Ok(search_diff_entries(
            &raw_files,
            &sides,
            &query,
            300,
            settings.large_file_line_limit,
            settings.large_file_byte_limit,
        ))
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
                if arg.contains("{path}") {
                    *arg = arg.replace("{path}", abs_path);
                    has_path = true;
                }
                if arg.contains("{line}") {
                    *arg = arg.replace("{line}", &line_str);
                }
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
    let exe_str = current_exe.to_string_lossy();
    let script = format!(
        "#!/usr/bin/env bash\nset -euo pipefail\nTARGET_PATH=\"${{1:-$(pwd)}}\"\nTARGET_REF=\"${{2:-}}\"\nif [ -d \"$TARGET_PATH\" ]; then\n  TARGET_PATH=\"$(cd \"$TARGET_PATH\" && pwd)\"\nfi\nif [ -n \"$TARGET_REF\" ]; then\n  exec \"{exe_str}\" \"$TARGET_PATH\" \"$TARGET_REF\"\nelse\n  exec \"{exe_str}\" \"$TARGET_PATH\"\nfi\n"
    );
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

fn build_app_menu<R: tauri::Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let menu = Menu::default(app)?;
    let settings_item = MenuItem::with_id(
        app,
        MENU_OPEN_SETTINGS_ID,
        settings_menu_label(detect_env_locale()),
        true,
        Some("CmdOrCtrl+,"),
    )?;

    #[cfg(target_os = "macos")]
    {
        if let Some(MenuItemKind::Submenu(app_submenu)) = menu.items()?.into_iter().next() {
            let separator = PredefinedMenuItem::separator(app)?;
            let insert_pos = app_submenu.items()?.len().min(2);
            app_submenu.insert_items(&[&settings_item, &separator], insert_pos)?;
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        if let Some(MenuItemKind::Submenu(first_submenu)) = menu.items()?.into_iter().next() {
            let separator = PredefinedMenuItem::separator(app)?;
            #[cfg(target_os = "windows")]
            first_submenu.insert_items(&[&settings_item, &separator], 0)?;
            #[cfg(not(target_os = "windows"))]
            first_submenu.append_items(&[&separator, &settings_item])?;
        }
    }

    Ok(menu)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cli_args: Vec<String> = std::env::args().collect();
    let initial_target = parse_launch_args(&cli_args, std::env::current_dir().ok().as_deref());

    tauri::Builder::default()
        .menu(build_app_menu)
        .on_menu_event(|app, event| {
            if event.id() == MENU_OPEN_SETTINGS_ID {
                let windows = app.webview_windows();
                let target = windows
                    .values()
                    .find(|w| w.is_focused().unwrap_or(false))
                    .or_else(|| windows.get("main"))
                    .or_else(|| windows.values().next())
                    .cloned();
                if let Some(window) = target {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                    let _ = app.emit_to(window.label(), MENU_OPEN_SETTINGS_ID, ());
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let target = parse_launch_args(&args, Some(Path::new(&cwd)));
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
            }
        }))
        .setup(move |app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("lgtmaybe"));
            let storage = Arc::new(Storage::new(data_dir).map_err(std::io::Error::other)?);
            let initial_settings = storage.load_settings();
            apply_zoom_to_all_windows(app.handle(), initial_settings.ui_zoom_percent);
            update_menu_locale(
                app.handle(),
                resolve_backend_locale(initial_settings.language),
            );
            app.manage(AppState {
                storage,
                diff_cache: Arc::new(DiffCache::default()),
                watcher: RepoWatcherManager::default(),
                launch_target: initial_target,
                window_counter: AtomicUsize::new(1),
                enrichment_generations: Arc::new(Mutex::new(HashMap::new())),
                session_reset_epochs: Mutex::new(HashMap::new()),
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
            switch_branch,
            load_commits,
            load_refs,
            load_diff_entries,
            load_file_diff,
            expand_context_lines,
            load_file_lines,
            load_image_diff,
            set_file_reviewed,
            set_files_reviewed,
            upsert_comment,
            delete_comment,
            update_comments_status,
            clear_comments,
            reset_review_session,
            run_ai_grouping,
            run_ai_explain,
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
    use crate::models::{AiStage, AiStageFile, FileStatus, ReviewStatus};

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

    fn make_grouping(scope_key: Option<&str>, paths: &[&str]) -> AiGroupingResult {
        AiGroupingResult {
            generated_at: 1,
            preset_name: "Test".to_string(),
            scope_key: scope_key.map(str::to_string),
            stages: vec![AiStage {
                id: "stage-1".to_string(),
                title: "Stage 1".to_string(),
                description: String::new(),
                order: 1,
                files: paths
                    .iter()
                    .map(|p| AiStageFile {
                        path: (*p).to_string(),
                        note: None,
                        symbol: None,
                    })
                    .collect(),
            }],
        }
    }

    #[test]
    fn validates_ai_grouping_against_scope_key_and_entries() {
        let entries = vec![make_entry("src/a.ts")];

        let valid = make_grouping(Some("uncommitted:sha1"), &["src/a.ts"]);
        assert!(is_ai_grouping_valid_for_entries(&valid, "uncommitted:sha1", &entries));

        let wrong_scope = make_grouping(Some("uncommitted:sha2"), &["src/a.ts"]);
        assert!(!is_ai_grouping_valid_for_entries(&wrong_scope, "uncommitted:sha1", &entries));

        let legacy_matching = make_grouping(None, &["src/a.ts", "src/removed.ts"]);
        assert!(is_ai_grouping_valid_for_entries(&legacy_matching, "uncommitted:sha1", &entries));

        let legacy_unrelated = make_grouping(None, &["other-project/index.ts"]);
        assert!(!is_ai_grouping_valid_for_entries(&legacy_unrelated, "uncommitted:sha1", &entries));

        assert!(!is_ai_grouping_valid_for_entries(&valid, "uncommitted:sha1", &[]));
    }

    #[test]
    fn sanitizes_ai_grouping_paths_and_drops_unknown_entries() {
        let entry_paths: HashSet<String> = ["src/a.ts".to_string()].into_iter().collect();
        let mut grouping = make_grouping(None, &["./src/a.ts", "src/a.ts", "hallucinated.ts"]);
        assert!(sanitize_ai_grouping_for_entries(&mut grouping, &entry_paths));
        assert_eq!(grouping.stages.len(), 1);
        assert_eq!(grouping.stages[0].files.len(), 1);
        assert_eq!(grouping.stages[0].files[0].path, "src/a.ts");

        let mut unrelated = make_grouping(None, &["other.ts"]);
        assert!(!sanitize_ai_grouping_for_entries(&mut unrelated, &entry_paths));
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

        let (auto_before, auto_can_show, auto_used) = resolve_before_for_review(
            &storage,
            &session,
            "a.spec.ts",
            b"git base\n".to_vec(),
            b"new content\n",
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
            b"new content\n",
            true,
        );
        assert_eq!(manual_before, prev_bytes);
        assert!(manual_can_show);
        assert!(manual_used);
    }

    #[test]
    fn resolves_ai_locale_with_app_fallback_and_explicit_override() {
        assert_eq!(
            resolve_ai_locale(AiLanguagePreference::App, Some(UiLocale::Ru), LanguagePreference::En),
            UiLocale::Ru
        );
        assert_eq!(
            resolve_ai_locale(AiLanguagePreference::App, None, LanguagePreference::Ru),
            UiLocale::Ru
        );
        assert_eq!(
            resolve_ai_locale(AiLanguagePreference::App, None, LanguagePreference::En),
            UiLocale::En
        );
        assert_eq!(
            resolve_ai_locale(AiLanguagePreference::En, Some(UiLocale::Ru), LanguagePreference::Ru),
            UiLocale::En
        );
        assert_eq!(
            resolve_ai_locale(AiLanguagePreference::Ru, Some(UiLocale::En), LanguagePreference::En),
            UiLocale::Ru
        );
    }
}
