use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

use crate::models::{AppSettings, RecentRepo, ReviewSession};

const MAX_SNAPSHOT_FILE_BYTES: usize = 5 * 1024 * 1024;
const MAX_SNAPSHOTS_TOTAL_BYTES: u64 = 100 * 1024 * 1024;
const MAX_SNAPSHOT_AGE_SECS: u64 = 30 * 24 * 3600;
const SNAPSHOT_GC_GRACE_SECS: u64 = 60;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

pub fn repo_exists(path: &str) -> bool {
    let dir = Path::new(path);
    dir.is_dir() && dir.join(".git").exists()
}

type SettingsCacheStamp = Option<(Option<SystemTime>, u64)>;

pub struct Storage {
    base_dir: PathBuf,
    io_lock: Mutex<()>,
    settings_cache: Mutex<Option<(SettingsCacheStamp, AppSettings)>>,
}

impl Storage {
    pub fn new(base_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&base_dir)
            .map_err(|e| format!("Failed to create data directory {}: {e}", base_dir.display()))?;
        Ok(Self {
            base_dir,
            io_lock: Mutex::new(()),
            settings_cache: Mutex::new(None),
        })
    }

    fn settings_file_stamp(path: &Path) -> SettingsCacheStamp {
        fs::metadata(path)
            .ok()
            .map(|meta| (meta.modified().ok(), meta.len()))
    }

    fn backup_corrupt_file(path: &Path) {
        if !path.exists() {
            return;
        }
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "corrupt".to_string());
        let backup = path.with_file_name(format!("{file_name}.corrupt.{}.bak", now_unix_secs()));
        let _ = fs::copy(path, &backup);
    }

    fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
        }
        let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "file".to_string());
        let tmp = path.with_file_name(format!(".{file_name}.{}.{seq}.tmp", std::process::id()));
        fs::write(&tmp, bytes)
            .map_err(|e| format!("Failed to write temporary file {}: {e}", tmp.display()))?;
        if let Err(e) = fs::rename(&tmp, path) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Failed to save file {}: {e}", path.display()));
        }
        Ok(())
    }

    pub fn load_settings(&self) -> AppSettings {
        let path = self.base_dir.join("settings.json");
        let stamp = Self::settings_file_stamp(&path);
        if let Some((cached_stamp, cached)) = self.settings_cache.lock().unwrap().as_ref()
            && *cached_stamp == stamp
        {
            return cached.clone();
        }
        let _guard = self.io_lock.lock().unwrap();
        self.load_settings_unlocked()
    }

    fn load_settings_unlocked(&self) -> AppSettings {
        let path = self.base_dir.join("settings.json");
        let stamp = Self::settings_file_stamp(&path);
        let mut settings = match fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<AppSettings>(&raw) {
                Ok(parsed) => parsed,
                Err(_) => {
                    Self::backup_corrupt_file(&path);
                    AppSettings::default()
                }
            },
            Err(_) => AppSettings::default(),
        };
        if !settings.auto_accept_rules_initialized {
            if settings.auto_accept_rules.is_empty() {
                settings.auto_accept_rules = crate::auto_accept::default_auto_accept_rules();
            }
            settings.auto_accept_rules_initialized = true;
        }
        *self.settings_cache.lock().unwrap() = Some((stamp, settings.clone()));
        settings
    }

    fn save_settings_unlocked(&self, settings: &AppSettings) -> Result<(), String> {
        let path = self.base_dir.join("settings.json");
        let json = serde_json::to_vec_pretty(settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        Self::write_atomic(&path, &json)?;
        let stamp = Self::settings_file_stamp(&path);
        *self.settings_cache.lock().unwrap() = Some((stamp, settings.clone()));
        Ok(())
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let _guard = self.io_lock.lock().unwrap();
        let existing = self.load_settings_unlocked();
        let mut merged = settings.clone();
        if !existing.recent_repos.is_empty() {
            merged.recent_repos = existing.recent_repos;
        }
        self.save_settings_unlocked(&merged)
    }

    pub fn prune_missing_recent_repos(&self) -> AppSettings {
        let _guard = self.io_lock.lock().unwrap();
        let mut settings = self.load_settings_unlocked();
        let before = settings.recent_repos.len();
        settings.recent_repos.retain(|r| repo_exists(&r.path));
        if settings.recent_repos.len() != before {
            let _ = self.save_settings_unlocked(&settings);
        }
        settings
    }

    pub fn record_recent_repo(&self, repo_path: &str, name: &str) -> AppSettings {
        let _guard = self.io_lock.lock().unwrap();
        let mut settings = self.load_settings_unlocked();
        settings
            .recent_repos
            .retain(|r| r.path != repo_path && repo_exists(&r.path));
        settings.recent_repos.insert(
            0,
            RecentRepo {
                path: repo_path.to_string(),
                name: name.to_string(),
                last_opened_at: now_unix_secs(),
            },
        );
        settings.recent_repos.truncate(15);
        let _ = self.save_settings_unlocked(&settings);
        settings
    }

    fn session_path(&self, repo_root: &str, target_key: &str) -> (String, PathBuf) {
        let repo_hash = sha256_hex(repo_root.as_bytes())[..16].to_string();
        let target_hash = sha256_hex(target_key.as_bytes())[..16].to_string();
        let path = self
            .base_dir
            .join("sessions")
            .join(&repo_hash)
            .join(format!("{target_hash}.json"));
        (repo_hash, path)
    }

    fn load_session_unlocked(&self, repo_root: &str, target_key: &str) -> ReviewSession {
        let (repo_hash, path) = self.session_path(repo_root, target_key);
        match fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<ReviewSession>(&raw) {
                Ok(parsed) => parsed,
                Err(_) => {
                    Self::backup_corrupt_file(&path);
                    ReviewSession {
                        repo_hash,
                        target_key: target_key.to_string(),
                        ..Default::default()
                    }
                }
            },
            Err(_) => ReviewSession {
                repo_hash,
                target_key: target_key.to_string(),
                ..Default::default()
            },
        }
    }

    pub fn load_session(&self, repo_root: &str, target_key: &str) -> ReviewSession {
        let _guard = self.io_lock.lock().unwrap();
        self.load_session_unlocked(repo_root, target_key)
    }

    pub fn update_session<F>(&self, repo_root: &str, target_key: &str, mutate: F) -> Result<ReviewSession, String>
    where
        F: FnOnce(&mut ReviewSession) -> bool,
    {
        let _guard = self.io_lock.lock().unwrap();
        let mut session = self.load_session_unlocked(repo_root, target_key);
        if mutate(&mut session) {
            let (_, path) = self.session_path(repo_root, target_key);
            let json = serde_json::to_vec_pretty(&session)
                .map_err(|e| format!("Failed to serialize session: {e}"))?;
            Self::write_atomic(&path, &json)?;
        }
        Ok(session)
    }

    pub fn save_session(
        &self,
        repo_root: &str,
        target_key: &str,
        session: &ReviewSession,
    ) -> Result<(), String> {
        let _guard = self.io_lock.lock().unwrap();
        let (_, path) = self.session_path(repo_root, target_key);
        let json = serde_json::to_vec_pretty(session)
            .map_err(|e| format!("Failed to serialize session: {e}"))?;
        Self::write_atomic(&path, &json)
    }

    pub fn reset_session(&self, repo_root: &str, target_key: &str) -> Result<ReviewSession, String> {
        let _guard = self.io_lock.lock().unwrap();
        let (repo_hash, path) = self.session_path(repo_root, target_key);
        if path.exists() {
            fs::remove_file(&path)
                .map_err(|e| format!("Failed to delete session file: {e}"))?;
        }
        Ok(ReviewSession {
            repo_hash,
            target_key: target_key.to_string(),
            ..Default::default()
        })
    }

    fn is_valid_snapshot_hash(content_hash: &str) -> bool {
        !content_hash.is_empty() && content_hash.bytes().all(|b| b.is_ascii_hexdigit())
    }

    fn snapshot_path(&self, content_hash: &str) -> PathBuf {
        self.base_dir
            .join("snapshots")
            .join(format!("{content_hash}.blob"))
    }

    pub fn save_snapshot(&self, content_hash: &str, bytes: &[u8]) -> Result<(), String> {
        if !Self::is_valid_snapshot_hash(content_hash) {
            return Err("Invalid snapshot hash".to_string());
        }
        if bytes.len() > MAX_SNAPSHOT_FILE_BYTES {
            return Ok(());
        }
        let path = self.snapshot_path(content_hash);
        if path.exists() {
            return Ok(());
        }
        Self::write_atomic(&path, bytes)
    }

    pub fn load_snapshot(&self, content_hash: &str) -> Option<Vec<u8>> {
        if !Self::is_valid_snapshot_hash(content_hash) {
            return None;
        }
        fs::read(self.snapshot_path(content_hash)).ok()
    }

    pub fn gc_snapshots(&self) {
        self.gc_snapshots_with_limits(
            MAX_SNAPSHOTS_TOTAL_BYTES,
            MAX_SNAPSHOT_AGE_SECS,
            SNAPSHOT_GC_GRACE_SECS,
            now_unix_secs(),
        );
    }

    fn gc_snapshots_with_limits(
        &self,
        max_total_bytes: u64,
        max_age_secs: u64,
        grace_secs: u64,
        now_secs: u64,
    ) {
        let snapshots_dir = self.base_dir.join("snapshots");
        let Ok(entries) = fs::read_dir(&snapshots_dir) else {
            return;
        };

        let mut referenced = HashSet::new();
        let sessions_dir = self.base_dir.join("sessions");
        if let Ok(repo_dirs) = fs::read_dir(&sessions_dir) {
            for repo_entry in repo_dirs.flatten() {
                let Ok(session_files) = fs::read_dir(repo_entry.path()) else {
                    continue;
                };
                for session_entry in session_files.flatten() {
                    let path = session_entry.path();
                    if path.extension().and_then(|e| e.to_str()) != Some("json") {
                        continue;
                    }
                    if let Ok(raw) = fs::read_to_string(&path)
                        && let Ok(session) = serde_json::from_str::<ReviewSession>(&raw)
                    {
                        for rec in session.reviewed_files.values() {
                            referenced.insert(rec.content_hash.clone());
                        }
                    }
                }
            }
        }

        struct SnapshotMeta {
            path: PathBuf,
            size: u64,
            mtime_secs: u64,
            is_referenced: bool,
        }

        let mut remaining: Vec<SnapshotMeta> = Vec::new();
        let mut protected_bytes: u64 = 0;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("blob") {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let hash = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            let is_referenced = referenced.contains(hash);
            let mtime_secs = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let age_secs = now_secs.saturating_sub(mtime_secs);

            if age_secs < grace_secs {
                protected_bytes = protected_bytes.saturating_add(meta.len());
                continue;
            }

            if !is_referenced && age_secs > max_age_secs {
                let _ = fs::remove_file(&path);
                continue;
            }

            remaining.push(SnapshotMeta {
                path,
                size: meta.len(),
                mtime_secs,
                is_referenced,
            });
        }

        let mut total_bytes: u64 = protected_bytes
            .saturating_add(remaining.iter().map(|s| s.size).sum::<u64>());
        if total_bytes <= max_total_bytes {
            return;
        }

        // Evict unreferenced oldest first, then referenced oldest if still over budget.
        remaining.sort_by_key(|s| (s.is_referenced, s.mtime_secs));
        for item in remaining {
            if total_bytes <= max_total_bytes {
                break;
            }
            if fs::remove_file(&item.path).is_ok() {
                total_bytes = total_bytes.saturating_sub(item.size);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ReviewedFileRecord;
    use tempfile::TempDir;

    #[test]
    fn persists_settings_sessions_and_snapshots() {
        let tmp = TempDir::new().unwrap();
        let storage = Storage::new(tmp.path().to_path_buf()).unwrap();

        let mut settings = storage.load_settings();
        settings.language = crate::models::LanguagePreference::En;
        settings.font_size_px = 15;
        settings.ui_zoom_percent = 125;
        settings.ignore_whitespace = true;
        settings.collapse_imports = true;
        settings.range_merge_base = true;
        settings.compact_split = true;
        settings.left_panel_open = false;
        settings.left_panel_width_px = 360;
        settings.right_panel_width_px = 420;
        settings
            .preview_by_file_type
            .insert("markdown".into(), true);
        settings.preview_by_file_type.insert("svg".into(), false);
        settings.markdown_preview_mode = Some(crate::models::MarkdownPreviewMode::Split);
        storage.save_settings(&settings).unwrap();
        let reloaded = storage.load_settings();
        assert_eq!(reloaded.language, crate::models::LanguagePreference::En);
        assert_eq!(reloaded.font_size_px, 15);
        assert_eq!(reloaded.ui_zoom_percent, 125);
        assert!(reloaded.ignore_whitespace);
        assert!(reloaded.collapse_imports);
        assert!(reloaded.range_merge_base);
        assert!(reloaded.compact_split);
        assert!(!reloaded.left_panel_open);
        assert_eq!(reloaded.left_panel_width_px, 360);
        assert_eq!(reloaded.right_panel_width_px, 420);
        assert_eq!(reloaded.preview_by_file_type.get("markdown"), Some(&true));
        assert_eq!(reloaded.preview_by_file_type.get("svg"), Some(&false));
        assert_eq!(
            reloaded.markdown_preview_mode,
            Some(crate::models::MarkdownPreviewMode::Split)
        );

        let mut session = storage.load_session("/repo/a", "uncommitted");
        let hash = sha256_hex(b"const x = 1;\n");
        storage.save_snapshot(&hash, b"const x = 1;\n").unwrap();
        session.reviewed_files.insert(
            "src/a.ts".into(),
            ReviewedFileRecord {
                content_hash: hash.clone(),
                reviewed_at: 100,
                auto_accepted: false,
            },
        );
        storage.save_session("/repo/a", "uncommitted", &session).unwrap();

        let loaded = storage.load_session("/repo/a", "uncommitted");
        assert_eq!(loaded.reviewed_files["src/a.ts"].content_hash, hash);
        assert_eq!(storage.load_snapshot(&hash).unwrap(), b"const x = 1;\n");

        let reset = storage.reset_session("/repo/a", "uncommitted").unwrap();
        assert!(reset.reviewed_files.is_empty());
    }

    #[test]
    fn loads_legacy_settings_without_ui_zoom_percent() {
        let tmp = TempDir::new().unwrap();
        let storage = Storage::new(tmp.path().to_path_buf()).unwrap();
        let legacy_json = r#"{
            "themeMode": "dark",
            "darkScheme": "zed-one-dark",
            "lightScheme": "zed-one-light",
            "fontFamily": "Menlo",
            "fontSizePx": 15,
            "lineHeight": 1.5,
            "tabSize": 2,
            "diffEngine": "structural",
            "viewMode": "unified",
            "largeFileLineLimit": 5000,
            "largeFileByteLimit": 1048576,
            "rightPanelOpen": true,
            "aiCli": {
                "preset": "claude",
                "customCommand": "claude -p",
                "delivery": "stdin",
                "autoRunOnLoad": true
            }
        }"#;
        fs::write(tmp.path().join("settings.json"), legacy_json).unwrap();

        let loaded = storage.load_settings();
        assert_eq!(loaded.language, crate::models::LanguagePreference::System);
        assert_eq!(loaded.font_size_px, 15);
        assert_eq!(loaded.ui_zoom_percent, 100);
        assert!(!loaded.ignore_whitespace);
        assert!(!loaded.collapse_imports);
        assert!(!loaded.range_merge_base);
        assert!(loaded.word_wrap);
        assert!(!loaded.compact_split);
        assert!(loaded.left_panel_open);
        assert_eq!(
            loaded.left_panel_width_px,
            crate::models::DEFAULT_LEFT_PANEL_WIDTH_PX
        );
        assert_eq!(
            loaded.right_panel_width_px,
            crate::models::DEFAULT_RIGHT_PANEL_WIDTH_PX
        );
        assert!(loaded.preview_by_file_type.is_empty());
        assert_eq!(loaded.markdown_preview_mode, None);
        assert_eq!(loaded.editor.preset, crate::models::EditorPreset::Cursor);
        assert_eq!(
            loaded.auto_accept_rules.len(),
            crate::auto_accept::default_auto_accept_rules().len()
        );
        assert!(loaded.auto_accept_rules_initialized);
    }

    #[test]
    fn migrates_legacy_empty_auto_accept_rules_and_respects_explicit_clear() {
        let tmp = TempDir::new().unwrap();
        let storage = Storage::new(tmp.path().to_path_buf()).unwrap();

        let fresh = storage.load_settings();
        assert_eq!(
            fresh.auto_accept_rules.len(),
            crate::auto_accept::default_auto_accept_rules().len()
        );
        assert!(fresh.auto_accept_rules_initialized);

        let legacy_empty = r#"{
            "themeMode": "dark",
            "darkScheme": "zed-one-dark",
            "lightScheme": "zed-one-light",
            "fontFamily": "Menlo",
            "fontSizePx": 13,
            "lineHeight": 1.5,
            "tabSize": 4,
            "diffEngine": "structural",
            "viewMode": "unified",
            "largeFileLineLimit": 5000,
            "largeFileByteLimit": 1048576,
            "autoAcceptRules": []
        }"#;
        fs::write(tmp.path().join("settings.json"), legacy_empty).unwrap();
        let migrated = storage.load_settings();
        assert_eq!(
            migrated.auto_accept_rules.len(),
            crate::auto_accept::default_auto_accept_rules().len()
        );
        assert!(migrated.auto_accept_rules_initialized);

        let legacy_custom = r#"{
            "themeMode": "dark",
            "darkScheme": "zed-one-dark",
            "lightScheme": "zed-one-light",
            "fontFamily": "Menlo",
            "fontSizePx": 13,
            "lineHeight": 1.5,
            "tabSize": 4,
            "diffEngine": "structural",
            "viewMode": "unified",
            "largeFileLineLimit": 5000,
            "largeFileByteLimit": 1048576,
            "autoAcceptRules": [{
                "id": "custom-1",
                "name": "Docs",
                "enabled": true,
                "globPattern": "docs/**",
                "mechanicalCategories": [],
                "maxChangedLines": null
            }]
        }"#;
        fs::write(tmp.path().join("settings.json"), legacy_custom).unwrap();
        let custom = storage.load_settings();
        assert_eq!(custom.auto_accept_rules.len(), 1);
        assert_eq!(custom.auto_accept_rules[0].id, "custom-1");
        assert!(custom.auto_accept_rules_initialized);

        let mut cleared = custom;
        cleared.auto_accept_rules.clear();
        storage.save_settings(&cleared).unwrap();
        let reloaded = storage.load_settings();
        assert!(reloaded.auto_accept_rules.is_empty());
        assert!(reloaded.auto_accept_rules_initialized);
    }

    #[test]
    fn prunes_missing_and_non_git_recent_repos() {
        let tmp = TempDir::new().unwrap();
        let storage = Storage::new(tmp.path().join("data")).unwrap();

        let normal_repo = tmp.path().join("normal-repo");
        fs::create_dir_all(normal_repo.join(".git")).unwrap();

        let worktree_repo = tmp.path().join("worktree-repo");
        fs::create_dir_all(&worktree_repo).unwrap();
        fs::write(worktree_repo.join(".git"), "gitdir: /tmp/fake\n").unwrap();

        let plain_dir = tmp.path().join("plain-dir");
        fs::create_dir_all(&plain_dir).unwrap();

        let deleted_repo = tmp.path().join("deleted-repo");

        let mut settings = storage.load_settings();
        settings.recent_repos = vec![
            RecentRepo {
                path: normal_repo.to_string_lossy().to_string(),
                name: "normal-repo".into(),
                last_opened_at: 10,
            },
            RecentRepo {
                path: deleted_repo.to_string_lossy().to_string(),
                name: "deleted-repo".into(),
                last_opened_at: 9,
            },
            RecentRepo {
                path: worktree_repo.to_string_lossy().to_string(),
                name: "worktree-repo".into(),
                last_opened_at: 8,
            },
            RecentRepo {
                path: plain_dir.to_string_lossy().to_string(),
                name: "plain-dir".into(),
                last_opened_at: 7,
            },
        ];
        storage.save_settings(&settings).unwrap();

        let pruned = storage.prune_missing_recent_repos();
        let paths: Vec<&str> = pruned
            .recent_repos
            .iter()
            .map(|r| r.path.as_str())
            .collect();
        assert_eq!(
            paths,
            vec![
                normal_repo.to_string_lossy().as_ref(),
                worktree_repo.to_string_lossy().as_ref(),
            ]
        );

        let reloaded = storage.load_settings();
        assert_eq!(reloaded.recent_repos.len(), 2);

        fs::remove_dir_all(&worktree_repo).unwrap();
        let after_record = storage.record_recent_repo(
            normal_repo.to_string_lossy().as_ref(),
            "normal-repo",
        );
        assert_eq!(after_record.recent_repos.len(), 1);
        assert_eq!(
            after_record.recent_repos[0].path,
            normal_repo.to_string_lossy().as_ref()
        );
    }

    #[test]
    fn loads_legacy_session_with_comments_and_ai_grouping() {
        let tmp = TempDir::new().unwrap();
        let storage = Storage::new(tmp.path().to_path_buf()).unwrap();
        let (_, session_file) = storage.session_path("/repo/a", "uncommitted");
        let legacy_json = r#"{
            "repoHash": "abc",
            "targetKey": "uncommitted",
            "reviewedFiles": {},
            "comments": [
                { "id": "c1", "filePath": "src/a.ts", "body": "old", "status": "draft", "createdAt": 1, "updatedAt": 1 }
            ],
            "aiGrouping": {
                "generatedAt": 200,
                "presetName": "Claude",
                "scopeKey": "uncommitted:1",
                "stages": [
                    {
                        "id": "stage-1",
                        "title": "Stage 1",
                        "description": "Desc",
                        "order": 1,
                        "files": [{ "path": "src/a.ts", "note": null, "symbol": null }]
                    }
                ]
            }
        }"#;
        fs::create_dir_all(session_file.parent().unwrap()).unwrap();
        fs::write(&session_file, legacy_json).unwrap();

        let loaded = storage.load_session("/repo/a", "uncommitted");
        let ctx = loaded.review_context.expect("legacy aiGrouping migrates");
        assert_eq!(ctx.stages.len(), 1);
        assert_eq!(ctx.stages[0].title, "Stage 1");
        assert!(ctx.summary.is_none());
        assert!(loaded.legacy_comments.is_some());

        storage
            .update_session("/repo/a", "uncommitted", |s| {
                s.reviewed_files.insert(
                    "src/a.ts".into(),
                    ReviewedFileRecord {
                        content_hash: "h1".into(),
                        reviewed_at: 201,
                        auto_accepted: false,
                    },
                );
                true
            })
            .unwrap();
        let saved_raw = fs::read_to_string(&session_file).unwrap();
        let saved_json: serde_json::Value = serde_json::from_str(&saved_raw).unwrap();
        assert_eq!(saved_json["comments"][0]["id"], "c1");
        assert_eq!(saved_json["comments"][0]["body"], "old");

        // Fresh sessions without legacy comments do not serialize a comments field
        storage
            .update_session("/repo/fresh", "uncommitted", |s| {
                s.reviewed_files.insert(
                    "src/b.ts".into(),
                    ReviewedFileRecord {
                        content_hash: "h2".into(),
                        reviewed_at: 202,
                        auto_accepted: false,
                    },
                );
                true
            })
            .unwrap();
        let (_, fresh_file) = storage.session_path("/repo/fresh", "uncommitted");
        let fresh_raw = fs::read_to_string(&fresh_file).unwrap();
        assert!(!fresh_raw.contains("\"comments\""));
    }

    #[test]
    fn save_settings_preserves_recent_repos_recorded_on_disk() {
        let tmp = TempDir::new().unwrap();
        let storage = Storage::new(tmp.path().join("data")).unwrap();

        let repo_a = tmp.path().join("repo-a");
        fs::create_dir_all(repo_a.join(".git")).unwrap();
        let repo_b = tmp.path().join("repo-b");
        fs::create_dir_all(repo_b.join(".git")).unwrap();

        let initial = storage.record_recent_repo(&repo_a.to_string_lossy(), "repo-a");
        storage.record_recent_repo(&repo_b.to_string_lossy(), "repo-b");

        // Stale client snapshot only knows about repo-a, updates font size
        let mut stale_client = initial;
        stale_client.font_size_px = 16;
        storage.save_settings(&stale_client).unwrap();

        let reloaded = storage.load_settings();
        assert_eq!(reloaded.font_size_px, 16);
        assert_eq!(reloaded.recent_repos.len(), 2);
        assert_eq!(reloaded.recent_repos[0].name, "repo-b");
    }

    #[test]
    fn skips_oversized_snapshots_and_gc_evicts_expired_and_over_cap() {
        let tmp = TempDir::new().unwrap();
        let storage = Storage::new(tmp.path().to_path_buf()).unwrap();

        // Oversized snapshot (> MAX_SNAPSHOT_FILE_BYTES) is skipped silently
        let oversized = vec![b'x'; MAX_SNAPSHOT_FILE_BYTES + 1];
        let oversized_hash = sha256_hex(&oversized);
        storage.save_snapshot(&oversized_hash, &oversized).unwrap();
        assert!(storage.load_snapshot(&oversized_hash).is_none());

        // Create 3 snapshots: one referenced, two unreferenced
        let h_ref = sha256_hex(b"referenced-blob-data");
        let h_unref_1 = sha256_hex(b"unreferenced-blob-one");
        let h_unref_2 = sha256_hex(b"unreferenced-blob-two");
        storage.save_snapshot(&h_ref, &[b'a'; 100]).unwrap();
        storage.save_snapshot(&h_unref_1, &[b'b'; 100]).unwrap();
        storage.save_snapshot(&h_unref_2, &[b'c'; 100]).unwrap();

        let mut session = storage.load_session("/repo/gc", "uncommitted:abc");
        session.reviewed_files.insert(
            "src/a.ts".into(),
            ReviewedFileRecord {
                content_hash: h_ref.clone(),
                reviewed_at: 100,
                auto_accepted: false,
            },
        );
        storage
            .save_session("/repo/gc", "uncommitted:abc", &session)
            .unwrap();

        // Cap at 150 bytes with large max_age and grace=0: should evict unreferenced first and keep referenced
        let now = now_unix_secs();
        storage.gc_snapshots_with_limits(150, 3600, 0, now);
        assert!(storage.load_snapshot(&h_ref).is_some());
        let unref_remaining = usize::from(storage.load_snapshot(&h_unref_1).is_some())
            + usize::from(storage.load_snapshot(&h_unref_2).is_some());
        assert_eq!(unref_remaining, 0);

        // Age expiry deletes unreferenced expired snapshots, preserves referenced ones
        storage.save_snapshot(&h_unref_1, &[b'b'; 50]).unwrap();
        storage.gc_snapshots_with_limits(10_000, 10, 0, now + 100);
        assert!(storage.load_snapshot(&h_ref).is_some());
        assert!(storage.load_snapshot(&h_unref_1).is_none());

        // Grace window protects freshly written unreferenced snapshots from immediate over-cap eviction
        storage.save_snapshot(&h_unref_2, &[b'c'; 100]).unwrap();
        storage.gc_snapshots_with_limits(50, 0, SNAPSHOT_GC_GRACE_SECS, now);
        assert!(storage.load_snapshot(&h_unref_2).is_some());

        // Invalid hashes are rejected
        assert!(storage.save_snapshot("../escape", b"data").is_err());
        assert!(storage.load_snapshot("../escape").is_none());
    }
}
