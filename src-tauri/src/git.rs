use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use rayon::prelude::*;

use crate::models::{
    CommitEntry, CompareSource, FileStatus, GitRefEntry, GitRefKind, RecentRepo, RepoContext,
    WorktreeInfo,
};

#[derive(Debug, Clone)]
pub struct RawChangedFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: FileStatus,
    pub old_oid: Option<String>,
    pub new_oid: Option<String>,
}

fn run_git(repo_root: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let output = crate::cli::command("git")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .arg("-C")
        .arg(repo_root)
        .args(args)
        .output()
        .map_err(|e| format!("Failed to launch git: {e}"))?;

    if output.status.success() {
        Ok(output.stdout)
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            format!("git {:?} exited with code {:?}", args, output.status.code())
        } else {
            stderr
        })
    }
}

fn run_git_text(repo_root: &Path, args: &[&str]) -> Result<String, String> {
    let bytes = run_git(repo_root, args)?;
    Ok(String::from_utf8_lossy(&bytes).to_string())
}

pub fn resolve_repo_root(path: &Path) -> Result<PathBuf, String> {
    let target = if path.is_file() {
        path.parent().unwrap_or(path)
    } else {
        path
    };
    let out = run_git_text(target, &["rev-parse", "--show-toplevel"])?;
    let trimmed = out.trim();
    if trimmed.is_empty() {
        return Err("The selected directory is not a Git repository".to_string());
    }
    Ok(PathBuf::from(trimmed))
}

pub fn resolve_git_dir(repo_root: &Path) -> Option<PathBuf> {
    let out = run_git_text(repo_root, &["rev-parse", "--absolute-git-dir"]).ok()?;
    let trimmed = out.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(PathBuf::from(trimmed))
    }
}

pub fn resolve_git_common_dir(repo_root: &Path) -> Option<PathBuf> {
    let out = run_git_text(repo_root, &["rev-parse", "--git-common-dir"]).ok()?;
    let trimmed = out.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = PathBuf::from(trimmed);
    let abs = if path.is_absolute() {
        path
    } else {
        repo_root.join(path)
    };
    Some(std::fs::canonicalize(&abs).unwrap_or(abs))
}

fn validate_git_ref(ref_str: &str) -> Result<(), String> {
    let trimmed = ref_str.trim();
    if trimmed.is_empty() {
        return Err("Empty Git ref".to_string());
    }
    if trimmed.starts_with('-') {
        return Err(format!("Invalid Git ref `{trimmed}`"));
    }
    Ok(())
}

pub fn has_head_commit(repo_root: &Path) -> bool {
    run_git(repo_root, &["rev-parse", "--verify", "HEAD"]).is_ok()
}

pub fn resolve_review_scope_key(repo_root: &Path, source: &CompareSource) -> String {
    match source {
        CompareSource::Commit { sha } => format!("commit:{sha}"),
        CompareSource::Range { base, head } => {
            let resolve_ref = |r: &str| {
                run_git_text(repo_root, &["rev-parse", "--verify", &format!("{r}^{{commit}}")])
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| r.to_string())
            };
            format!("range:{}..{}", resolve_ref(base), resolve_ref(head))
        }
        CompareSource::Uncommitted => {
            let head_sha = run_git_text(repo_root, &["rev-parse", "--verify", "HEAD"])
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "unborn".to_string());
            format!("uncommitted:{head_sha}")
        }
    }
}

pub fn get_repo_context(repo_root: &Path, recent_repos: &[RecentRepo]) -> Result<RepoContext, String> {
    let canonical = resolve_repo_root(repo_root)?;
    let display_name = canonical
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| canonical.to_string_lossy().to_string());

    let head_sha = run_git_text(&canonical, &["rev-parse", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let current_branch = run_git_text(&canonical, &["symbolic-ref", "HEAD"])
        .map(|s| {
            let trimmed = s.trim();
            trimmed
                .strip_prefix("refs/heads/")
                .unwrap_or(trimmed)
                .to_string()
        })
        .or_else(|_| {
            run_git_text(&canonical, &["rev-parse", "--short", "HEAD"])
                .map(|s| s.trim().to_string())
        })
        .unwrap_or_else(|_| "HEAD (empty)".to_string());

    let worktrees = list_worktrees(&canonical).unwrap_or_default();

    Ok(RepoContext {
        root_path: canonical.to_string_lossy().to_string(),
        display_name,
        current_branch,
        head_sha,
        worktrees,
        recent_repos: recent_repos.to_vec(),
    })
}

pub fn list_worktrees(repo_root: &Path) -> Result<Vec<WorktreeInfo>, String> {
    let raw = run_git_text(repo_root, &["worktree", "list", "--porcelain"])?;
    let current_canon = std::fs::canonicalize(repo_root).unwrap_or_else(|_| repo_root.to_path_buf());
    let mut result = Vec::new();

    let mut path = String::new();
    let mut head_sha = String::new();
    let mut branch = String::new();
    let mut is_bare = false;

    let flush = |result: &mut Vec<WorktreeInfo>,
                 path: &mut String,
                 head_sha: &mut String,
                 branch: &mut String,
                 is_bare: &mut bool| {
        let path = std::mem::take(path);
        let head_sha = std::mem::take(head_sha);
        let branch = std::mem::take(branch);
        let is_bare = std::mem::take(is_bare);
        if path.is_empty() || (!is_bare && !crate::storage::repo_exists(&path)) {
            return;
        }
        let wt_canon = std::fs::canonicalize(&path).unwrap_or_else(|_| PathBuf::from(&path));
        let display_branch = if !branch.is_empty() {
            branch
        } else if is_bare {
            "(bare)".to_string()
        } else if !head_sha.is_empty() {
            head_sha.chars().take(7).collect()
        } else {
            "HEAD".to_string()
        };

        result.push(WorktreeInfo {
            path,
            branch: display_branch,
            head_sha,
            is_current: wt_canon == current_canon,
            is_bare,
        });
    };

    for line in raw.lines() {
        if line.trim().is_empty() {
            flush(&mut result, &mut path, &mut head_sha, &mut branch, &mut is_bare);
            continue;
        }
        if let Some(rest) = line.strip_prefix("worktree ") {
            path = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("HEAD ") {
            head_sha = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("branch ") {
            branch = rest
                .trim()
                .strip_prefix("refs/heads/")
                .unwrap_or(rest.trim())
                .to_string();
        } else if line.trim() == "bare" {
            is_bare = true;
        } else if line.trim() == "detached" && branch.is_empty() {
            branch = "(detached)".to_string();
        }
    }
    flush(&mut result, &mut path, &mut head_sha, &mut branch, &mut is_bare);

    Ok(result)
}

pub fn switch_branch(repo_root: &Path, branch: &str, is_remote: bool) -> Result<(), String> {
    let trimmed = branch.trim();
    validate_git_ref(trimmed)?;
    if is_remote {
        let remote_ref = format!(
            "refs/remotes/{}",
            trimmed.strip_prefix("refs/remotes/").unwrap_or(trimmed)
        );
        run_git(repo_root, &["switch", "--track", &remote_ref])?;
    } else {
        run_git(repo_root, &["switch", "--no-guess", trimmed])?;
    }
    Ok(())
}

pub fn list_commits(repo_root: &Path, limit: usize, offset: usize) -> Result<Vec<CommitEntry>, String> {
    if !has_head_commit(repo_root) {
        return Ok(Vec::new());
    }
    let limit_arg = format!("-n{limit}");
    let skip_arg = format!("--skip={offset}");
    let raw = run_git_text(
        repo_root,
        &[
            "log",
            &limit_arg,
            &skip_arg,
            "--format=%H%x1f%h%x1f%s%x1f%an%x1f%cr%x1f%ct%x1f%P%x1e",
        ],
    )?;

    let mut commits = Vec::new();
    for record in raw.split('\x1e') {
        let trimmed = record.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split('\x1f').collect();
        if parts.len() < 7 {
            continue;
        }
        let parents = parts[6]
            .split_whitespace()
            .map(|s| s.to_string())
            .collect();
        commits.push(CommitEntry {
            sha: parts[0].to_string(),
            short_sha: parts[1].to_string(),
            summary: parts[2].to_string(),
            author: parts[3].to_string(),
            relative_date: parts[4].to_string(),
            timestamp: parts[5].parse::<i64>().unwrap_or(0),
            parents,
        });
    }
    Ok(commits)
}

pub fn list_refs(repo_root: &Path) -> Result<Vec<GitRefEntry>, String> {
    let raw = run_git_text(
        repo_root,
        &[
            "for-each-ref",
            "--sort=-creatordate",
            "--format=%(refname)%1f%(objectname:short)%1f%(creatordate:short)%1f%(if)%(authorname)%(then)%(authorname)%(else)%(taggername)%(end)%1f%(subject)",
            "refs/heads",
            "refs/tags",
            "refs/remotes",
        ],
    )?;

    let mut refs = Vec::new();
    for line in raw.lines() {
        let parts: Vec<&str> = line.splitn(5, '\x1f').collect();
        if parts.len() < 5 {
            continue;
        }
        let full_name = parts[0];
        if full_name.ends_with("/HEAD") {
            continue;
        }
        let (name, kind) = if let Some(branch) = full_name.strip_prefix("refs/heads/") {
            (branch, GitRefKind::Branch)
        } else if let Some(tag) = full_name.strip_prefix("refs/tags/") {
            (tag, GitRefKind::Tag)
        } else if let Some(remote) = full_name.strip_prefix("refs/remotes/") {
            (remote, GitRefKind::Remote)
        } else {
            continue;
        };
        refs.push(GitRefEntry {
            date: parts[2].to_string(),
            author: parts[3].to_string(),
            subject: parts[4].to_string(),
            name: name.to_string(),
            kind,
            sha: parts[1].to_string(),
        });
    }
    Ok(refs)
}

pub fn parse_cli_ref(repo_root: &Path, ref_arg: &str) -> Result<CompareSource, String> {
    let trimmed = ref_arg.trim();
    if trimmed.is_empty() {
        return Ok(CompareSource::Uncommitted);
    }
    if let Some((base_part, head_part)) = trimmed.split_once("...") {
        let base_ref = if base_part.is_empty() { "HEAD" } else { base_part };
        let head_ref = if head_part.is_empty() { "HEAD" } else { head_part };
        validate_git_ref(base_ref)?;
        validate_git_ref(head_ref)?;
        let merge_base = run_git_text(repo_root, &["merge-base", base_ref, head_ref])?
            .trim()
            .to_string();
        return Ok(CompareSource::Range {
            base: merge_base,
            head: head_ref.to_string(),
        });
    }
    if let Some((base_part, head_part)) = trimmed.split_once("..") {
        let base_ref = if base_part.is_empty() { "HEAD" } else { base_part };
        let head_ref = if head_part.is_empty() { "HEAD" } else { head_part };
        validate_git_ref(base_ref)?;
        validate_git_ref(head_ref)?;
        return Ok(CompareSource::Range {
            base: base_ref.to_string(),
            head: head_ref.to_string(),
        });
    }
    validate_git_ref(trimmed)?;

    // Check if ref_arg is a named branch/tag/remote ref -> compare ref..HEAD
    let is_named_ref = run_git(
        repo_root,
        &["show-ref", "--verify", &format!("refs/heads/{trimmed}")],
    )
    .is_ok()
        || run_git(
            repo_root,
            &["show-ref", "--verify", &format!("refs/tags/{trimmed}")],
        )
        .is_ok()
        || run_git(
            repo_root,
            &["show-ref", "--verify", &format!("refs/remotes/{trimmed}")],
        )
        .is_ok();

    if is_named_ref {
        return Ok(CompareSource::Range {
            base: trimmed.to_string(),
            head: "HEAD".to_string(),
        });
    }

    // Otherwise verify commit SHA
    let resolved = run_git_text(repo_root, &["rev-parse", "--verify", &format!("{trimmed}^{{commit}}")])?;
    Ok(CompareSource::Commit {
        sha: resolved.trim().to_string(),
    })
}

fn parse_oid(token: &str) -> Option<String> {
    if token.is_empty() || token.bytes().all(|b| b == b'0') {
        None
    } else {
        Some(token.to_string())
    }
}

fn parse_raw_z_output(bytes: &[u8]) -> Vec<RawChangedFile> {
    let mut files = Vec::new();
    let tokens: Vec<&[u8]> = bytes.split(|&b| b == 0).collect();
    let mut idx = 0;

    while idx < tokens.len() {
        let header = tokens[idx];
        if header.is_empty() {
            idx += 1;
            continue;
        }
        // Raw header format: ":oldmode newmode oldsha newsha STATUS"
        let header_str = String::from_utf8_lossy(header);
        if !header_str.starts_with(':') {
            idx += 1;
            continue;
        }
        let header_parts: Vec<&str> = header_str.split_whitespace().collect();
        let old_oid = header_parts.get(2).and_then(|s| parse_oid(s));
        let new_oid = header_parts.get(3).and_then(|s| parse_oid(s));
        let status_code = header_parts.last().copied().unwrap_or("");
        idx += 1;
        if idx >= tokens.len() {
            break;
        }

        if status_code.starts_with('R') || status_code.starts_with('C') {
            if idx + 1 >= tokens.len() {
                break;
            }
            let old_path = String::from_utf8_lossy(tokens[idx]).to_string();
            let new_path = String::from_utf8_lossy(tokens[idx + 1]).to_string();
            idx += 2;
            files.push(RawChangedFile {
                path: new_path,
                old_path: Some(old_path),
                status: if status_code.starts_with('R') {
                    FileStatus::Renamed
                } else {
                    FileStatus::Added
                },
                old_oid,
                new_oid,
            });
        } else {
            let path = String::from_utf8_lossy(tokens[idx]).to_string();
            idx += 1;
            let status = match status_code.chars().next() {
                Some('A') => FileStatus::Added,
                Some('D') => FileStatus::Deleted,
                Some('T') => FileStatus::TypeChanged,
                _ => FileStatus::Modified,
            };
            files.push(RawChangedFile {
                path,
                old_path: None,
                status,
                old_oid,
                new_oid,
            });
        }
    }
    files
}

pub fn list_changed_files(
    repo_root: &Path,
    source: &CompareSource,
) -> Result<Vec<RawChangedFile>, String> {
    match source {
        CompareSource::Uncommitted => {
            let mut files = if has_head_commit(repo_root) {
                let raw = run_git(repo_root, &["diff", "-M", "--raw", "-z", "HEAD"])?;
                parse_raw_z_output(&raw)
            } else {
                // Unborn repo: list staged files
                let staged = run_git(repo_root, &["ls-files", "-z"]).unwrap_or_default();
                staged
                    .split(|&b| b == 0)
                    .filter(|s| !s.is_empty())
                    .map(|s| RawChangedFile {
                        path: String::from_utf8_lossy(s).to_string(),
                        old_path: None,
                        status: FileStatus::Added,
                        old_oid: None,
                        new_oid: None,
                    })
                    .collect()
            };

            // Add untracked files (excluding .gitignore)
            let untracked = run_git(
                repo_root,
                &["ls-files", "--others", "--exclude-standard", "-z"],
            )
            .unwrap_or_default();
            let mut seen_paths: HashSet<String> = files.iter().map(|f| f.path.clone()).collect();
            for item in untracked.split(|&b| b == 0).filter(|s| !s.is_empty()) {
                let path = String::from_utf8_lossy(item).to_string();
                if seen_paths.insert(path.clone()) {
                    files.push(RawChangedFile {
                        path,
                        old_path: None,
                        status: FileStatus::Untracked,
                        old_oid: None,
                        new_oid: None,
                    });
                }
            }
            files.sort_by(|a, b| a.path.cmp(&b.path));
            Ok(files)
        }
        CompareSource::Commit { sha } => {
            validate_git_ref(sha)?;
            let raw = run_git(
                repo_root,
                &[
                    "diff-tree",
                    "--root",
                    "-m",
                    "--first-parent",
                    "-r",
                    "-M",
                    "--raw",
                    "-z",
                    "--no-commit-id",
                    sha,
                    "--",
                ],
            )?;
            let mut files = parse_raw_z_output(&raw);
            files.sort_by(|a, b| a.path.cmp(&b.path));
            Ok(files)
        }
        CompareSource::Range { base, head } => {
            validate_git_ref(base)?;
            validate_git_ref(head)?;
            let raw = run_git(repo_root, &["diff", "-M", "--raw", "-z", base, head, "--"])?;
            let mut files = parse_raw_z_output(&raw);
            files.sort_by(|a, b| a.path.cmp(&b.path));
            Ok(files)
        }
    }
}

pub fn read_git_blobs_batch(repo_root: &Path, specs: &[String]) -> HashMap<String, Vec<u8>> {
    let mut seen = HashSet::new();
    let unique_specs: Vec<&str> = specs
        .iter()
        .map(String::as_str)
        .filter(|s| !s.is_empty() && seen.insert(*s))
        .collect();

    let mut result = HashMap::with_capacity(unique_specs.len());
    if unique_specs.is_empty() {
        return result;
    }

    let Ok(mut child) = crate::cli::command("git")
        .arg("-C")
        .arg(repo_root)
        .args(["cat-file", "--batch"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return result;
    };

    let Some(mut stdin) = child.stdin.take() else {
        let _ = child.wait();
        return result;
    };
    let Some(stdout) = child.stdout.take() else {
        drop(stdin);
        let _ = child.wait();
        return result;
    };

    let specs_ref = &unique_specs;
    std::thread::scope(|scope| {
        let writer = scope.spawn(move || {
            for spec in specs_ref {
                if spec.contains('\n') || spec.contains('\r') {
                    continue;
                }
                if stdin.write_all(spec.as_bytes()).is_err() || stdin.write_all(b"\n").is_err() {
                    break;
                }
            }
            let _ = stdin.flush();
            drop(stdin);
        });

        let mut reader = BufReader::new(stdout);
        let mut header = String::new();
        for spec in specs_ref {
            if spec.contains('\n') || spec.contains('\r') {
                continue;
            }
            header.clear();
            match reader.read_line(&mut header) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
            let trimmed = header.trim_end_matches(['\r', '\n']);
            if trimmed.ends_with(" missing") || trimmed.ends_with(" ambiguous") {
                continue;
            }
            let parts: Vec<&str> = trimmed.split_whitespace().collect();
            if parts.len() < 3 {
                continue;
            }
            let obj_type = parts[parts.len() - 2];
            let Ok(size) = parts[parts.len() - 1].parse::<usize>() else {
                continue;
            };
            let mut buf = vec![0u8; size];
            if reader.read_exact(&mut buf).is_err() {
                break;
            }
            let mut trailing_nl = [0u8; 1];
            let _ = reader.read_exact(&mut trailing_nl);
            if obj_type == "blob" {
                result.insert((*spec).to_string(), buf);
            }
        }
        drop(reader);
        let _ = writer.join();
    });

    let _ = child.wait();
    result
}

fn before_blob_spec(
    source: &CompareSource,
    file: &RawChangedFile,
    has_head: bool,
) -> Option<String> {
    let old_path = file.old_path.as_deref().unwrap_or(&file.path);
    match source {
        CompareSource::Uncommitted => {
            if matches!(file.status, FileStatus::Added | FileStatus::Untracked) || !has_head {
                None
            } else {
                Some(
                    file.old_oid
                        .clone()
                        .unwrap_or_else(|| format!("HEAD:{old_path}")),
                )
            }
        }
        CompareSource::Commit { sha } => {
            if file.status == FileStatus::Added {
                None
            } else {
                Some(
                    file.old_oid
                        .clone()
                        .unwrap_or_else(|| format!("{sha}^:{old_path}")),
                )
            }
        }
        CompareSource::Range { base, .. } => {
            if file.status == FileStatus::Added {
                None
            } else {
                Some(
                    file.old_oid
                        .clone()
                        .unwrap_or_else(|| format!("{base}:{old_path}")),
                )
            }
        }
    }
}

fn after_blob_spec(source: &CompareSource, file: &RawChangedFile) -> Option<String> {
    if file.status == FileStatus::Deleted {
        return None;
    }
    match source {
        CompareSource::Uncommitted => None,
        CompareSource::Commit { sha } => Some(
            file.new_oid
                .clone()
                .unwrap_or_else(|| format!("{sha}:{}", file.path)),
        ),
        CompareSource::Range { head, .. } => Some(
            file.new_oid
                .clone()
                .unwrap_or_else(|| format!("{head}:{}", file.path)),
        ),
    }
}

fn read_worktree_after(repo_root: &Path, file: &RawChangedFile) -> Vec<u8> {
    if file.status == FileStatus::Deleted {
        return Vec::new();
    }
    let full_path = repo_root.join(&file.path);
    if let Ok(meta) = std::fs::symlink_metadata(&full_path)
        && meta.file_type().is_symlink()
    {
        return match std::fs::read_link(&full_path) {
            Ok(target) => {
                #[cfg(unix)]
                {
                    use std::os::unix::ffi::OsStrExt;
                    target.as_os_str().as_bytes().to_vec()
                }
                #[cfg(not(unix))]
                {
                    target.to_string_lossy().into_owned().into_bytes()
                }
            }
            Err(_) => Vec::new(),
        };
    }
    std::fs::read(&full_path).unwrap_or_default()
}

pub fn read_file_sides_batch(
    repo_root: &Path,
    source: &CompareSource,
    files: &[RawChangedFile],
) -> Vec<(Vec<u8>, Vec<u8>)> {
    if files.is_empty() {
        return Vec::new();
    }

    let has_head = match source {
        CompareSource::Uncommitted => {
            files.iter().any(|f| f.old_oid.is_some()) || has_head_commit(repo_root)
        }
        _ => true,
    };

    let mut specs = Vec::with_capacity(files.len() * 2);
    let mut per_file_specs: Vec<(Option<String>, Option<String>)> = Vec::with_capacity(files.len());
    for file in files {
        let before_spec = before_blob_spec(source, file, has_head);
        let after_spec = after_blob_spec(source, file);
        if let Some(ref s) = before_spec {
            specs.push(s.clone());
        }
        if let Some(ref s) = after_spec {
            specs.push(s.clone());
        }
        per_file_specs.push((before_spec, after_spec));
    }

    let blobs = read_git_blobs_batch(repo_root, &specs);

    if matches!(source, CompareSource::Uncommitted) {
        files
            .par_iter()
            .zip(per_file_specs.par_iter())
            .map(|(file, (before_spec, _))| {
                let before = before_spec
                    .as_deref()
                    .and_then(|s| blobs.get(s))
                    .cloned()
                    .unwrap_or_default();
                let after = read_worktree_after(repo_root, file);
                (before, after)
            })
            .collect()
    } else {
        per_file_specs
            .into_iter()
            .map(|(before_spec, after_spec)| {
                let before = before_spec
                    .as_deref()
                    .and_then(|s| blobs.get(s))
                    .cloned()
                    .unwrap_or_default();
                let after = after_spec
                    .as_deref()
                    .and_then(|s| blobs.get(s))
                    .cloned()
                    .unwrap_or_default();
                (before, after)
            })
            .collect()
    }
}

pub fn read_file_after_batch(
    repo_root: &Path,
    source: &CompareSource,
    files: &[RawChangedFile],
) -> Vec<Vec<u8>> {
    if files.is_empty() {
        return Vec::new();
    }
    if matches!(source, CompareSource::Uncommitted) {
        return files
            .par_iter()
            .map(|file| read_worktree_after(repo_root, file))
            .collect();
    }

    let after_specs: Vec<Option<String>> = files
        .iter()
        .map(|f| after_blob_spec(source, f))
        .collect();
    let specs: Vec<String> = after_specs.iter().flatten().cloned().collect();
    let blobs = read_git_blobs_batch(repo_root, &specs);

    after_specs
        .into_iter()
        .map(|spec| {
            spec.as_deref()
                .and_then(|s| blobs.get(s))
                .cloned()
                .unwrap_or_default()
        })
        .collect()
}

pub fn read_file_after(
    repo_root: &Path,
    source: &CompareSource,
    file: &RawChangedFile,
) -> Vec<u8> {
    read_file_after_batch(repo_root, source, std::slice::from_ref(file))
        .into_iter()
        .next()
        .unwrap_or_default()
}

pub fn read_file_sides(
    repo_root: &Path,
    source: &CompareSource,
    file: &RawChangedFile,
) -> (Vec<u8>, Vec<u8>) {
    read_file_sides_batch(repo_root, source, std::slice::from_ref(file))
        .into_iter()
        .next()
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use tempfile::TempDir;

    fn git_cmd(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.com")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.com")
            .status()
            .expect("git command failed");
        assert!(status.success(), "git {:?} failed", args);
    }

    #[test]
    fn uncommitted_history_compare_and_rename() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        git_cmd(root, &["init", "-b", "main"]);

        // Unborn repo with untracked file
        std::fs::write(root.join("a.txt"), "hello\n").unwrap();
        let unborn = list_changed_files(root, &CompareSource::Uncommitted).unwrap();
        assert_eq!(unborn.len(), 1);
        assert_eq!(unborn[0].status, FileStatus::Untracked);

        // First commit
        git_cmd(root, &["add", "a.txt"]);
        git_cmd(root, &["commit", "-m", "initial"]);

        // Rename + modify + untracked
        std::fs::remove_file(root.join("a.txt")).unwrap();
        std::fs::write(root.join("b.txt"), "hello\n").unwrap();
        std::fs::write(root.join("untracked.txt"), "new\n").unwrap();
        git_cmd(root, &["add", "a.txt", "b.txt"]);

        let changes = list_changed_files(root, &CompareSource::Uncommitted).unwrap();
        assert!(changes.iter().any(|f| f.path == "b.txt" && f.status == FileStatus::Renamed && f.old_path.as_deref() == Some("a.txt")));
        assert!(changes.iter().any(|f| f.path == "untracked.txt" && f.status == FileStatus::Untracked));

        // Commit second change and test History & Compare
        git_cmd(root, &["add", "untracked.txt"]);
        git_cmd(root, &["commit", "-m", "second"]);

        let commits = list_commits(root, 10, 0).unwrap();
        assert_eq!(commits.len(), 2);

        let root_commit_files = list_changed_files(root, &CompareSource::Commit { sha: commits[1].sha.clone() }).unwrap();
        assert_eq!(root_commit_files.len(), 1);
        assert_eq!(root_commit_files[0].path, "a.txt");

        let range_files = list_changed_files(
            root,
            &CompareSource::Range {
                base: commits[1].sha.clone(),
                head: commits[0].sha.clone(),
            },
        )
        .unwrap();
        assert_eq!(range_files.len(), 2);

        let refs = list_refs(root).unwrap();
        assert!(refs.iter().any(|r| r.name == "main" && r.kind == GitRefKind::Branch));

        let parsed = parse_cli_ref(root, "main").unwrap();
        assert!(matches!(parsed, CompareSource::Range { base, head } if base == "main" && head == "HEAD"));

        let parsed_sha = parse_cli_ref(root, &commits[0].sha).unwrap();
        assert!(matches!(parsed_sha, CompareSource::Commit { .. }));
    }

    #[test]
    fn batch_reads_oids_and_after_only() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        git_cmd(root, &["init", "-b", "main"]);

        std::fs::write(root.join("keep.txt"), "v1\n").unwrap();
        std::fs::write(root.join("drop.txt"), "gone\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "c1"]);

        std::fs::write(root.join("keep.txt"), "v2\n").unwrap();
        std::fs::remove_file(root.join("drop.txt")).unwrap();
        std::fs::write(root.join("added.txt"), "new\n").unwrap();
        git_cmd(root, &["add", "-A"]);
        git_cmd(root, &["commit", "-m", "c2"]);

        let commits = list_commits(root, 5, 0).unwrap();
        let src = CompareSource::Commit {
            sha: commits[0].sha.clone(),
        };
        let files = list_changed_files(root, &src).unwrap();
        assert_eq!(files.len(), 3);

        let keep = files.iter().find(|f| f.path == "keep.txt").unwrap();
        assert!(keep.old_oid.is_some());
        assert!(keep.new_oid.is_some());

        let sides = read_file_sides_batch(root, &src, &files);
        let afters = read_file_after_batch(root, &src, &files);
        for (idx, file) in files.iter().enumerate() {
            match file.path.as_str() {
                "keep.txt" => {
                    assert_eq!(sides[idx].0, b"v1\n");
                    assert_eq!(sides[idx].1, b"v2\n");
                    assert_eq!(afters[idx], b"v2\n");
                }
                "drop.txt" => {
                    assert_eq!(sides[idx].0, b"gone\n");
                    assert!(sides[idx].1.is_empty());
                    assert!(afters[idx].is_empty());
                }
                "added.txt" => {
                    assert!(sides[idx].0.is_empty());
                    assert_eq!(sides[idx].1, b"new\n");
                    assert_eq!(afters[idx], b"new\n");
                }
                other => panic!("unexpected file {other}"),
            }
        }
    }

    #[test]
    fn resolves_review_scope_key_per_head_commit_and_range() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        git_cmd(root, &["init", "-b", "main"]);

        assert_eq!(
            resolve_review_scope_key(root, &CompareSource::Uncommitted),
            "uncommitted:unborn"
        );

        std::fs::write(root.join("a.txt"), "1\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "c1"]);
        let c1 = list_commits(root, 5, 0).unwrap()[0].sha.clone();
        assert_eq!(
            resolve_review_scope_key(root, &CompareSource::Uncommitted),
            format!("uncommitted:{c1}")
        );
        assert_eq!(
            resolve_review_scope_key(root, &CompareSource::Commit { sha: c1.clone() }),
            format!("commit:{c1}")
        );

        std::fs::write(root.join("a.txt"), "2\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "c2"]);
        let c2 = list_commits(root, 5, 0).unwrap()[0].sha.clone();
        assert_ne!(c1, c2);
        assert_eq!(
            resolve_review_scope_key(root, &CompareSource::Uncommitted),
            format!("uncommitted:{c2}")
        );
        assert_eq!(
            resolve_review_scope_key(
                root,
                &CompareSource::Range {
                    base: "HEAD~1".into(),
                    head: "HEAD".into(),
                }
            ),
            format!("range:{c1}..{c2}")
        );
    }

    #[test]
    fn switches_local_and_remote_branches_and_rejects_conflicts() {
        let remote_dir = TempDir::new().unwrap();
        git_cmd(remote_dir.path(), &["init", "--bare", "-b", "main"]);

        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        git_cmd(root, &["init", "-b", "main"]);
        std::fs::write(root.join("file.txt"), "base\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "initial"]);

        git_cmd(root, &["checkout", "-b", "feature/local"]);
        std::fs::write(root.join("file.txt"), "feature\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "feature commit"]);

        let remote_url = remote_dir.path().to_string_lossy().to_string();
        git_cmd(root, &["remote", "add", "origin", &remote_url]);
        git_cmd(root, &["push", "origin", "main", "feature/local:refs/heads/remote-only"]);
        git_cmd(root, &["fetch", "origin"]);

        switch_branch(root, "main", false).unwrap();
        assert_eq!(get_repo_context(root, &[]).unwrap().current_branch, "main");

        // Dirty file conflicting with feature/local should fail cleanly without changing branch
        std::fs::write(root.join("file.txt"), "dirty local edit\n").unwrap();
        let err = switch_branch(root, "feature/local", false).unwrap_err();
        assert!(!err.is_empty());
        assert_eq!(get_repo_context(root, &[]).unwrap().current_branch, "main");
        std::fs::write(root.join("file.txt"), "base\n").unwrap();

        // Local switch uses --no-guess and refuses remote-only branches
        assert!(switch_branch(root, "remote-only", false).is_err());

        // Branch and tag with identical name keep clean branch name in list_refs and can be switched
        git_cmd(root, &["branch", "release"]);
        git_cmd(root, &["tag", "release"]);
        let refs = list_refs(root).unwrap();
        assert!(refs.iter().any(|r| r.name == "release" && r.kind == GitRefKind::Branch));
        assert!(refs.iter().any(|r| r.name == "release" && r.kind == GitRefKind::Tag));
        switch_branch(root, "release", false).unwrap();
        assert_eq!(get_repo_context(root, &[]).unwrap().current_branch, "release");

        // Remote branch creates local tracking branch (also accepts refs/remotes/ prefix)
        switch_branch(root, "refs/remotes/origin/remote-only", true).unwrap();
        assert_eq!(
            get_repo_context(root, &[]).unwrap().current_branch,
            "remote-only"
        );
        let upstream = run_git_text(
            root,
            &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
        )
        .unwrap();
        assert_eq!(upstream.trim(), "origin/remote-only");

        // Rejects option-like branch names
        assert!(switch_branch(root, "--detach", false).is_err());
    }

    #[test]
    fn resolves_worktree_git_dirs_and_lists_worktrees() {
        let tmp = TempDir::new().unwrap();
        let main_root = tmp.path().join("main-repo");
        let wt_root = tmp.path().join("linked-wt");
        std::fs::create_dir_all(&main_root).unwrap();

        git_cmd(&main_root, &["init", "-b", "main"]);
        std::fs::write(main_root.join("a.txt"), "1\n").unwrap();
        git_cmd(&main_root, &["add", "."]);
        git_cmd(&main_root, &["commit", "-m", "initial"]);

        git_cmd(
            &main_root,
            &["worktree", "add", "-b", "feat/wt", wt_root.to_str().unwrap()],
        );

        let main_canon = std::fs::canonicalize(&main_root).unwrap();
        let wt_canon = std::fs::canonicalize(&wt_root).unwrap();

        let main_git_dir = std::fs::canonicalize(resolve_git_dir(&main_root).unwrap()).unwrap();
        let main_common_dir =
            std::fs::canonicalize(resolve_git_common_dir(&main_root).unwrap()).unwrap();
        assert_eq!(main_git_dir, main_canon.join(".git"));
        assert_eq!(main_common_dir, main_canon.join(".git"));

        let wt_git_dir = std::fs::canonicalize(resolve_git_dir(&wt_root).unwrap()).unwrap();
        let wt_common_dir =
            std::fs::canonicalize(resolve_git_common_dir(&wt_root).unwrap()).unwrap();
        assert!(wt_git_dir.starts_with(main_canon.join(".git").join("worktrees")));
        assert_eq!(wt_common_dir, main_canon.join(".git"));

        let from_wt = list_worktrees(&wt_root).unwrap();
        assert_eq!(from_wt.len(), 2);
        let wt_entry = from_wt
            .iter()
            .find(|w| std::fs::canonicalize(&w.path).unwrap() == wt_canon)
            .unwrap();
        assert!(wt_entry.is_current);
        assert_eq!(wt_entry.branch, "feat/wt");

        let main_entry = from_wt
            .iter()
            .find(|w| std::fs::canonicalize(&w.path).unwrap() == main_canon)
            .unwrap();
        assert!(!main_entry.is_current);
        assert_eq!(main_entry.branch, "main");
    }
}
