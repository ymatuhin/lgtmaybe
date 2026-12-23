use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

use crate::models::{AppSettings, RecentRepo, ReviewSession};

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

pub struct Storage {
    base_dir: PathBuf,
    io_lock: Mutex<()>,
}

impl Storage {
    pub fn new(base_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&base_dir)
            .map_err(|e| format!("Failed to create data directory {}: {e}", base_dir.display()))?;
        Ok(Self {
            base_dir,
            io_lock: Mutex::new(()),
        })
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
        fs::rename(&tmp, path)
            .map_err(|e| format!("Failed to save file {}: {e}", path.display()))?;
        Ok(())
    }

    pub fn load_settings(&self) -> AppSettings {
        let _guard = self.io_lock.lock().unwrap();
        self.load_settings_unlocked()
    }

    fn load_settings_unlocked(&self) -> AppSettings {
        let path = self.base_dir.join("settings.json");
        let mut settings = fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<AppSettings>(&s).ok())
            .unwrap_or_default();
        if !settings.auto_accept_rules_initialized {
            if settings.auto_accept_rules.is_empty() {
                settings.auto_accept_rules = crate::auto_accept::default_auto_accept_rules();
            }
            settings.auto_accept_rules_initialized = true;
        }
        settings
    }

    fn save_settings_unlocked(&self, settings: &AppSettings) -> Result<(), String> {
        let path = self.base_dir.join("settings.json");
        let json = serde_json::to_vec_pretty(settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        Self::write_atomic(&path, &json)
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let _guard = self.io_lock.lock().unwrap();
        self.save_settings_unlocked(settings)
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
        fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<ReviewSession>(&s).ok())
            .unwrap_or_else(|| ReviewSession {
                repo_hash,
                target_key: target_key.to_string(),
                ..Default::default()
            })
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

    pub fn clear_comments(&self, repo_root: &str, target_key: &str) -> Result<ReviewSession, String> {
        self.update_session(repo_root, target_key, |session| {
            if session.comments.is_empty() {
                return false;
            }
            session.comments.clear();
            true
        })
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

    fn snapshot_path(&self, content_hash: &str) -> PathBuf {
        self.base_dir
            .join("snapshots")
            .join(format!("{content_hash}.blob"))
    }

    pub fn save_snapshot(&self, content_hash: &str, bytes: &[u8]) -> Result<(), String> {
        let path = self.snapshot_path(content_hash);
        if path.exists() {
            return Ok(());
        }
        Self::write_atomic(&path, bytes)
    }

    pub fn load_snapshot(&self, content_hash: &str) -> Option<Vec<u8>> {
        fs::read(self.snapshot_path(content_hash)).ok()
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
        settings.left_panel_open = false;
        settings.right_panel_open = true;
        settings.left_panel_width_px = 360;
        settings.right_panel_width_px = 420;
        settings
            .preview_by_file_type
            .insert("markdown".into(), true);
        settings.preview_by_file_type.insert("svg".into(), false);
        settings.ai_cli.language = crate::models::AiLanguagePreference::Ru;
        settings.ai_cli.model = Some("gemini-helium".into());
        settings.ai_cli.effort = Some("low".into());
        settings.ai_cli.explain_model = Some("gemini-4-neon".into());
        settings.ai_cli.explain_effort = Some("high".into());
        settings.ai_cli.codex_explain_model = Some("gpt-6-luna".into());
        settings.ai_cli.codex_explain_effort = Some("medium".into());
        settings.ai_cli.include_full_diff = true;
        settings.ai_cli.auto_run_on_load = true;
        storage.save_settings(&settings).unwrap();
        let reloaded = storage.load_settings();
        assert_eq!(reloaded.language, crate::models::LanguagePreference::En);
        assert_eq!(reloaded.font_size_px, 15);
        assert_eq!(reloaded.ui_zoom_percent, 125);
        assert!(reloaded.ignore_whitespace);
        assert!(reloaded.collapse_imports);
        assert!(!reloaded.left_panel_open);
        assert!(reloaded.right_panel_open);
        assert_eq!(reloaded.left_panel_width_px, 360);
        assert_eq!(reloaded.right_panel_width_px, 420);
        assert_eq!(reloaded.preview_by_file_type.get("markdown"), Some(&true));
        assert_eq!(reloaded.preview_by_file_type.get("svg"), Some(&false));
        assert_eq!(
            reloaded.ai_cli.language,
            crate::models::AiLanguagePreference::Ru
        );
        assert_eq!(reloaded.ai_cli.model.as_deref(), Some("gemini-helium"));
        assert_eq!(reloaded.ai_cli.effort.as_deref(), Some("low"));
        assert_eq!(reloaded.ai_cli.explain_model.as_deref(), Some("gemini-4-neon"));
        assert_eq!(reloaded.ai_cli.explain_effort.as_deref(), Some("high"));
        assert_eq!(reloaded.ai_cli.codex_explain_model.as_deref(), Some("gpt-6-luna"));
        assert_eq!(reloaded.ai_cli.codex_explain_effort.as_deref(), Some("medium"));
        assert!(reloaded.ai_cli.include_full_diff);
        assert!(reloaded.ai_cli.auto_run_on_load);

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
            "largeFileByteLimit": 1048576
        }"#;
        fs::write(tmp.path().join("settings.json"), legacy_json).unwrap();

        let loaded = storage.load_settings();
        assert_eq!(loaded.language, crate::models::LanguagePreference::System);
        assert_eq!(loaded.font_size_px, 15);
        assert_eq!(loaded.ui_zoom_percent, 100);
        assert!(!loaded.ignore_whitespace);
        assert!(!loaded.collapse_imports);
        assert!(loaded.word_wrap);
        assert!(loaded.left_panel_open);
        assert!(!loaded.right_panel_open);
        assert_eq!(
            loaded.left_panel_width_px,
            crate::models::DEFAULT_LEFT_PANEL_WIDTH_PX
        );
        assert_eq!(
            loaded.right_panel_width_px,
            crate::models::DEFAULT_RIGHT_PANEL_WIDTH_PX
        );
        assert!(loaded.preview_by_file_type.is_empty());
        assert_eq!(loaded.editor.preset, crate::models::EditorPreset::Cursor);
        assert_eq!(
            loaded.ai_cli.language,
            crate::models::AiLanguagePreference::App
        );
        assert!(loaded.ai_cli.model.is_none());
        assert!(loaded.ai_cli.effort.is_none());
        assert!(loaded.ai_cli.explain_model.is_none());
        assert!(loaded.ai_cli.explain_effort.is_none());
        assert!(loaded.ai_cli.codex_explain_model.is_none());
        assert!(loaded.ai_cli.codex_explain_effort.is_none());
        assert!(!loaded.ai_cli.include_full_diff);
        assert!(!loaded.ai_cli.auto_run_on_load);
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
    fn clears_comments_while_preserving_rest_of_session() {
        use crate::models::{AiGroupingResult, AiStage, AiStageFile, CommentStatus, ReviewComment};

        let tmp = TempDir::new().unwrap();
        let storage = Storage::new(tmp.path().to_path_buf()).unwrap();

        let (_, session_file) = storage.session_path("/repo/a", "uncommitted");
        let empty = storage.clear_comments("/repo/a", "uncommitted").unwrap();
        assert!(empty.comments.is_empty());
        assert!(!session_file.exists());

        let mut session = storage.load_session("/repo/a", "uncommitted");
        session.reviewed_files.insert(
            "src/a.ts".into(),
            ReviewedFileRecord {
                content_hash: "hash-a".into(),
                reviewed_at: 100,
                auto_accepted: false,
            },
        );
        session
            .manually_unreviewed_hashes
            .insert("src/b.ts".into(), "hash-b".into());
        session.ai_grouping = Some(AiGroupingResult {
            generated_at: 200,
            preset_name: "Claude".into(),
            scope_key: Some("uncommitted:1".into()),
            stages: vec![AiStage {
                id: "stage-1".into(),
                title: "Stage 1".into(),
                description: String::new(),
                order: 1,
                files: vec![AiStageFile {
                    path: "src/a.ts".into(),
                    note: None,
                    symbol: None,
                }],
            }],
        });
        session.comments = vec![
            ReviewComment {
                id: "c1".into(),
                file_path: "src/a.ts".into(),
                start_line: Some(10),
                end_line: Some(10),
                side: None,
                code_snippet: None,
                body: "Draft comment".into(),
                status: CommentStatus::Draft,
                created_at: 1,
                updated_at: 1,
            },
            ReviewComment {
                id: "c2".into(),
                file_path: "src/b.ts".into(),
                start_line: None,
                end_line: None,
                side: None,
                code_snippet: None,
                body: "Sent comment".into(),
                status: CommentStatus::Sent,
                created_at: 2,
                updated_at: 2,
            },
        ];
        storage
            .save_session("/repo/a", "uncommitted", &session)
            .unwrap();

        let cleared = storage.clear_comments("/repo/a", "uncommitted").unwrap();
        assert!(cleared.comments.is_empty());
        assert_eq!(cleared.reviewed_files.len(), 1);
        assert_eq!(
            cleared.manually_unreviewed_hashes.get("src/b.ts").map(String::as_str),
            Some("hash-b")
        );
        assert!(cleared.ai_grouping.is_some());

        let reloaded = storage.load_session("/repo/a", "uncommitted");
        assert!(reloaded.comments.is_empty());
        assert_eq!(reloaded.reviewed_files["src/a.ts"].content_hash, "hash-a");
        assert_eq!(
            reloaded.manually_unreviewed_hashes.get("src/b.ts").map(String::as_str),
            Some("hash-b")
        );
        assert_eq!(
            reloaded.ai_grouping.as_ref().map(|g| g.preset_name.as_str()),
            Some("Claude")
        );
    }
}
