use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Duration;

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RepoChangedPayload {
    repo_path: String,
    git_changed: bool,
}

fn canonical_or_self(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn is_ignored_worktree_component(name: &str) -> bool {
    matches!(
        name,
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
    )
}

fn is_ignored_git_meta_rel(rel: &Path, is_shared_common_dir: bool) -> bool {
    if rel
        .file_name()
        .is_some_and(|name| name.to_string_lossy().ends_with(".lock"))
    {
        return true;
    }

    let mut components = rel.components().filter_map(|c| match c {
        Component::Normal(os) => Some(os.to_string_lossy()),
        _ => None,
    });
    let Some(first) = components.next() else {
        return false;
    };

    if matches!(first.as_ref(), "objects" | "logs") {
        return true;
    }

    // Ignore main worktree index noise when watching git_common_dir from a linked worktree
    if is_shared_common_dir && first.as_ref() == "index" {
        return true;
    }

    // For sibling worktree dirs under `<common_dir>/worktrees/<name>/...`, keep add/remove
    // and branch/HEAD updates, but ignore noisy staging/log writes from other worktrees.
    if first.as_ref() == "worktrees" {
        let Some(_wt_name) = components.next() else {
            return false;
        };
        if let Some(third) = components.next() {
            return !matches!(third.as_ref(), "HEAD" | "gitdir");
        }
        return false;
    }

    false
}

#[derive(Debug, Clone)]
struct WatchFilter {
    repo_root: PathBuf,
    git_dir: Option<PathBuf>,
    git_common_dir: Option<PathBuf>,
}

impl WatchFilter {
    fn new(repo_root: PathBuf, git_dir: Option<PathBuf>, git_common_dir: Option<PathBuf>) -> Self {
        Self {
            repo_root: canonical_or_self(&repo_root),
            git_dir: git_dir.as_deref().map(canonical_or_self),
            git_common_dir: git_common_dir.as_deref().map(canonical_or_self),
        }
    }

    /// Returns `None` if the event path should be ignored, `Some(true)` for git metadata
    /// changes, and `Some(false)` for working-tree file changes.
    fn classify(&self, path: &Path) -> Option<bool> {
        // Check active worktree git_dir first (more specific than git_common_dir)
        if let Some(ref gdir) = self.git_dir
            && let Ok(rel) = path.strip_prefix(gdir)
        {
            return (!is_ignored_git_meta_rel(rel, false)).then_some(true);
        }

        // Check shared git_common_dir (refs, packed-refs, worktrees, main HEAD)
        if let Some(ref common) = self.git_common_dir
            && let Ok(rel) = path.strip_prefix(common)
        {
            let is_shared = self.git_dir.as_ref().is_some_and(|g| g != common);
            return (!is_ignored_git_meta_rel(rel, is_shared)).then_some(true);
        }

        if let Ok(rel) = path.strip_prefix(&self.repo_root) {
            if let Ok(git_rel) = rel.strip_prefix(".git") {
                return (!is_ignored_git_meta_rel(git_rel, false)).then_some(true);
            }
            for component in rel.components() {
                if let Component::Normal(name) = component
                    && is_ignored_worktree_component(&name.to_string_lossy())
                {
                    return None;
                }
            }
            return Some(false);
        }

        None
    }
}

type WatchKey = (PathBuf, Option<PathBuf>, Option<PathBuf>);

struct ActiveWindowWatch {
    key: WatchKey,
    _watchers: Vec<RecommendedWatcher>,
}

#[derive(Default)]
pub struct RepoWatcherManager {
    watches: Mutex<HashMap<String, ActiveWindowWatch>>,
}

impl RepoWatcherManager {
    pub fn watch_repo(
        &self,
        app: AppHandle,
        window_label: String,
        repo_path: PathBuf,
        git_dir: Option<PathBuf>,
        git_common_dir: Option<PathBuf>,
    ) -> Result<(), String> {
        let repo_str = repo_path.to_string_lossy().to_string();
        let filter = WatchFilter::new(repo_path.clone(), git_dir.clone(), git_common_dir.clone());
        let watch_key: WatchKey = (
            filter.repo_root.clone(),
            filter.git_dir.clone(),
            filter.git_common_dir.clone(),
        );
        if self
            .watches
            .lock()
            .unwrap()
            .get(&window_label)
            .is_some_and(|active| active.key == watch_key)
        {
            return Ok(());
        }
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

        let make_watcher =
            |watch_path: &Path,
             sender: mpsc::Sender<bool>,
             watch_filter: WatchFilter|
             -> Result<RecommendedWatcher, String> {
                let mut w = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
                    let Ok(event) = res else {
                        return;
                    };
                    if matches!(event.kind, EventKind::Access(_)) {
                        return;
                    }
                    let mut matched = false;
                    let mut git_changed = false;
                    for p in &event.paths {
                        if let Some(is_git) = watch_filter.classify(p) {
                            matched = true;
                            git_changed |= is_git;
                        }
                    }
                    if matched {
                        let _ = sender.send(git_changed);
                    }
                })
                .map_err(|e| format!("Failed to start file watcher: {e}"))?;

                w.watch(watch_path, RecursiveMode::Recursive)
                    .map_err(|e| format!("Failed to watch path {}: {e}", watch_path.display()))?;
                Ok(w)
            };

        let mut watch_roots: Vec<PathBuf> = vec![filter.repo_root.clone()];

        // Prefer watching git_common_dir when it already contains git_dir (linked worktrees),
        // so both active worktree metadata and shared refs/worktrees are observed without duplicates.
        if let Some(ref common) = filter.git_common_dir
            && !common.starts_with(&filter.repo_root)
            && common.exists()
        {
            watch_roots.push(common.clone());
        }
        if let Some(ref gdir) = filter.git_dir
            && !watch_roots.iter().any(|root| gdir.starts_with(root))
            && gdir.exists()
        {
            watch_roots.push(gdir.clone());
        }

        let mut active_watchers = Vec::with_capacity(watch_roots.len());
        for (idx, root) in watch_roots.iter().enumerate() {
            match make_watcher(root, tx.clone(), filter.clone()) {
                Ok(w) => active_watchers.push(w),
                Err(err) if idx == 0 => return Err(err),
                Err(_) => {}
            }
        }

        self.watches.lock().unwrap().insert(
            window_label,
            ActiveWindowWatch {
                key: watch_key,
                _watchers: active_watchers,
            },
        );
        Ok(())
    }

    pub fn stop_watching(&self, window_label: &str) {
        self.watches.lock().unwrap().remove(window_label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn does_not_ignore_repo_inside_ancestor_dir_named_build_or_out() {
        let filter = WatchFilter {
            repo_root: PathBuf::from("/Users/dev/build/out/my-repo"),
            git_dir: Some(PathBuf::from("/Users/dev/build/out/my-repo/.git")),
            git_common_dir: Some(PathBuf::from("/Users/dev/build/out/my-repo/.git")),
        };

        assert_eq!(
            filter.classify(Path::new("/Users/dev/build/out/my-repo/src/app.ts")),
            Some(false)
        );
        assert_eq!(
            filter.classify(Path::new("/Users/dev/build/out/my-repo/dist/app.js")),
            None
        );
        assert_eq!(
            filter.classify(Path::new("/Users/dev/build/out/my-repo/src/worktrees/view.ts")),
            Some(false)
        );
    }

    #[test]
    fn classifies_linked_worktree_and_common_git_dir_events() {
        let filter = WatchFilter {
            repo_root: PathBuf::from("/repos/app-wt"),
            git_dir: Some(PathBuf::from("/repos/app/.git/worktrees/app-wt")),
            git_common_dir: Some(PathBuf::from("/repos/app/.git")),
        };

        // Working tree edits
        assert_eq!(
            filter.classify(Path::new("/repos/app-wt/src/lib.rs")),
            Some(false)
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app-wt/target/debug/app")),
            None
        );

        // Active worktree git metadata
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/worktrees/app-wt/HEAD")),
            Some(true)
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/worktrees/app-wt/index")),
            Some(true)
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/worktrees/app-wt/index.lock")),
            None
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/worktrees/app-wt/logs/HEAD")),
            None
        );

        // Shared git_common_dir events (commits, branches, tags, sibling worktrees)
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/refs/heads/feature")),
            Some(true)
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/packed-refs")),
            Some(true)
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/packed-refs.lock")),
            None
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/objects/ab/1234")),
            None
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/worktrees/other-wt")),
            Some(true)
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/worktrees/other-wt/HEAD")),
            Some(true)
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/worktrees/other-wt/index")),
            None
        );
        // Main worktree index should not spam linked worktree
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/index")),
            None
        );
    }

    #[test]
    fn ignores_lock_files_and_other_worktree_index_in_main_repo() {
        let filter = WatchFilter {
            repo_root: PathBuf::from("/repos/app"),
            git_dir: Some(PathBuf::from("/repos/app/.git")),
            git_common_dir: Some(PathBuf::from("/repos/app/.git")),
        };

        assert_eq!(filter.classify(Path::new("/repos/app/.git/HEAD")), Some(true));
        assert_eq!(filter.classify(Path::new("/repos/app/.git/index")), Some(true));
        assert_eq!(filter.classify(Path::new("/repos/app/.git/index.lock")), None);
        assert_eq!(filter.classify(Path::new("/repos/app/.git/HEAD.lock")), None);
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/refs/heads/main.lock")),
            None
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/worktrees/wt-1/HEAD")),
            Some(true)
        );
        assert_eq!(
            filter.classify(Path::new("/repos/app/.git/worktrees/wt-1/index")),
            None
        );
    }
}
