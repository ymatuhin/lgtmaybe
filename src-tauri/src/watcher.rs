use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Duration;

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RepoChangedPayload {
    repo_path: String,
    git_changed: bool,
}

fn should_ignore_path(path: &Path) -> bool {
    for component in path.components() {
        let name = component.as_os_str().to_string_lossy();
        if matches!(
            name.as_ref(),
            "node_modules"
                | "target"
                | "dist"
                | "build"
                | "out"
                | "coverage"
                | ".vite"
                | ".next"
                | ".nuxt"
                | ".svelte-kit"
                | ".cache"
                | ".turbo"
                | ".DS_Store"
                | "__pycache__"
                | ".venv"
                | ".pytest_cache"
                | ".mypy_cache"
                | ".idea"
        ) {
            return true;
        }
    }
    let s = path.to_string_lossy();
    s.contains("/.git/objects/")
        || s.contains("/.git/logs/")
        || s.ends_with(".git/index.lock")
}

fn is_git_meta_path(path: &Path) -> bool {
    let s = path.to_string_lossy();
    s.contains("/.git/") || s.ends_with("/.git") || s.contains("/worktrees/")
}

#[derive(Default)]
pub struct RepoWatcherManager {
    watches: Mutex<HashMap<String, Vec<RecommendedWatcher>>>,
}

impl RepoWatcherManager {
    pub fn watch_repo(
        &self,
        app: AppHandle,
        window_label: String,
        repo_path: PathBuf,
        git_dir: Option<PathBuf>,
    ) -> Result<(), String> {
        let repo_str = repo_path.to_string_lossy().to_string();
        let (tx, rx) = mpsc::channel::<bool>();

        // Trailing-edge debounce thread: emits 250ms after the last event in a burst
        let app_for_thread = app.clone();
        let label_for_thread = window_label.clone();
        let repo_for_thread = repo_str.clone();
        std::thread::spawn(move || {
            let debounce = Duration::from_millis(250);
            while let Ok(mut git_changed) = rx.recv() {
                loop {
                    match rx.recv_timeout(debounce) {
                        Ok(more_git) => git_changed |= more_git,
                        Err(RecvTimeoutError::Timeout) => {
                            let _ = app_for_thread.emit_to(
                                &label_for_thread,
                                "repo-changed",
                                RepoChangedPayload {
                                    repo_path: repo_for_thread.clone(),
                                    git_changed,
                                },
                            );
                            break;
                        }
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
            }
        });

        let make_watcher = |watch_path: &Path, sender: mpsc::Sender<bool>| -> Result<RecommendedWatcher, String> {
            let mut w = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
                let Ok(event) = res else {
                    return;
                };
                let relevant: Vec<&PathBuf> = event
                    .paths
                    .iter()
                    .filter(|p| !should_ignore_path(p))
                    .collect();
                if relevant.is_empty() {
                    return;
                }
                let git_changed = relevant.iter().any(|p| is_git_meta_path(p));
                let _ = sender.send(git_changed);
            })
            .map_err(|e| format!("Не удалось запустить отслеживание файлов: {e}"))?;

            w.watch(watch_path, RecursiveMode::Recursive)
                .map_err(|e| format!("Не удалось подписаться на изменения {}: {e}", watch_path.display()))?;
            Ok(w)
        };

        let mut active_watchers = vec![make_watcher(&repo_path, tx.clone())?];
        if let Some(gdir) = git_dir
            && !gdir.starts_with(&repo_path)
            && gdir.exists()
            && let Ok(git_watcher) = make_watcher(&gdir, tx)
        {
            active_watchers.push(git_watcher);
        }

        self.watches
            .lock()
            .unwrap()
            .insert(window_label, active_watchers);
        Ok(())
    }

    pub fn stop_watching(&self, window_label: &str) {
        self.watches.lock().unwrap().remove(window_label);
    }
}
