use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use rayon::prelude::*;

use crate::models::{
    CommitEntry, CompareSource, FileStatus, GitRefEntry, GitRefKind, RecentRepo, RepoContext,
    UncommittedScope, WorktreeInfo,
};

#[derive(Debug, Clone)]
pub struct RawChangedFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: FileStatus,
    pub old_oid: Option<String>,
    pub new_oid: Option<String>,
    pub old_mode: Option<String>,
    pub new_mode: Option<String>,
}

impl RawChangedFile {
    pub fn is_before_submodule(&self) -> bool {
        self.old_mode.as_deref() == Some("160000")
    }

    pub fn is_after_submodule(&self) -> bool {
        self.new_mode.as_deref() == Some("160000")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileSideData {
    Loaded(Vec<u8>),
    Oversized { size_bytes: usize, stamp: String },
}

impl FileSideData {
    pub fn size_bytes(&self) -> usize {
        match self {
            FileSideData::Loaded(bytes) => bytes.len(),
            FileSideData::Oversized { size_bytes, .. } => *size_bytes,
        }
    }

    pub fn is_oversized(&self) -> bool {
        matches!(self, FileSideData::Oversized { .. })
    }

    pub fn as_loaded(&self) -> Option<&[u8]> {
        match self {
            FileSideData::Loaded(bytes) => Some(bytes.as_slice()),
            FileSideData::Oversized { .. } => None,
        }
    }

    pub fn content_hash(&self) -> String {
        match self {
            FileSideData::Loaded(bytes) => crate::storage::sha256_hex(bytes),
            FileSideData::Oversized { stamp, .. } => {
                crate::storage::sha256_hex(format!("oversized:{stamp}").as_bytes())
            }
        }
    }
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

pub fn resolve_range_base(
    repo_root: &Path,
    base: &str,
    head: &str,
    merge_base: bool,
) -> Result<String, String> {
    if !merge_base {
        return Ok(base.to_string());
    }
    let mb = run_git_text(repo_root, &["merge-base", base, head])
        .map_err(|err| {
            if err.is_empty() || err.contains("exited with code Some(1)") {
                format!("No common ancestor (merge-base) found between `{base}` and `{head}`")
            } else {
                err
            }
        })?
        .trim()
        .to_string();
    if mb.is_empty() {
        return Err(format!(
            "No common ancestor (merge-base) found between `{base}` and `{head}`"
        ));
    }
    Ok(mb)
}

pub fn resolve_session_target_key(repo_root: &Path, source: &CompareSource) -> String {
    match source {
        CompareSource::Uncommitted { scope } => {
            let head_sha = run_git_text(repo_root, &["rev-parse", "--verify", "HEAD"])
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "unborn".to_string());
            match scope {
                UncommittedScope::All => format!("uncommitted:{head_sha}"),
                UncommittedScope::Staged => format!("uncommitted:staged:{head_sha}"),
                UncommittedScope::Worktree => format!("uncommitted:worktree:{head_sha}"),
            }
        }
        CompareSource::Commit { sha } => format!("commit:{sha}"),
        CompareSource::Range {
            base,
            head,
            merge_base,
        } => {
            let sep = if *merge_base { "..." } else { ".." };
            format!("range:{base}{sep}{head}")
        }
    }
}

pub fn resolve_review_scope_key(repo_root: &Path, source: &CompareSource) -> String {
    match source {
        CompareSource::Commit { sha } => format!("commit:{sha}"),
        CompareSource::Range {
            base,
            head,
            merge_base,
        } => {
            let resolve_ref = |r: &str| {
                run_git_text(repo_root, &["rev-parse", "--verify", &format!("{r}^{{commit}}")])
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| r.to_string())
            };
            if *merge_base {
                let effective_base = resolve_range_base(repo_root, base, head, true)
                    .unwrap_or_else(|_| resolve_ref(base));
                format!("range:{effective_base}...{}", resolve_ref(head))
            } else {
                format!("range:{}..{}", resolve_ref(base), resolve_ref(head))
            }
        }
        CompareSource::Uncommitted { scope } => {
            let head_sha = run_git_text(repo_root, &["rev-parse", "--verify", "HEAD"])
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "unborn".to_string());
            match scope {
                UncommittedScope::All => format!("uncommitted:{head_sha}"),
                UncommittedScope::Staged => format!("uncommitted:staged:{head_sha}"),
                UncommittedScope::Worktree => format!("uncommitted:worktree:{head_sha}"),
            }
        }
    }
}

pub fn get_repo_context(repo_root: &Path, recent_repos: &[RecentRepo]) -> Result<RepoContext, String> {
    let canonical = resolve_repo_root(repo_root)?;
    let display_name = canonical
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| canonical.to_string_lossy().to_string());

    let head_sha = run_git_text(&canonical, &["rev-parse", "--verify", "HEAD"])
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
            run_git_text(&canonical, &["rev-parse", "--verify", "--short", "HEAD"])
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
            "--format=%H%x1f%h%x1f%s%x1f%an%x1f%cr%x1f%ct%x1f%P%x1f%b%x1e",
        ],
    )?;

    let mut commits = Vec::new();
    for record in raw.split('\x1e') {
        let trimmed = record.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.splitn(8, '\x1f').collect();
        if parts.len() < 7 {
            continue;
        }
        let parents = parts[6]
            .split_whitespace()
            .map(|s| s.to_string())
            .collect();
        let body = parts
            .get(7)
            .map(|s| s.trim().to_string())
            .unwrap_or_default();
        commits.push(CommitEntry {
            sha: parts[0].to_string(),
            short_sha: parts[1].to_string(),
            summary: parts[2].to_string(),
            body,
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
        return Ok(CompareSource::uncommitted_all());
    }
    if let Some((base_part, head_part)) = trimmed.split_once("...") {
        let base_ref = if base_part.is_empty() { "HEAD" } else { base_part };
        let head_ref = if head_part.is_empty() { "HEAD" } else { head_part };
        validate_git_ref(base_ref)?;
        validate_git_ref(head_ref)?;
        let _ = resolve_range_base(repo_root, base_ref, head_ref, true)?;
        return Ok(CompareSource::Range {
            base: base_ref.to_string(),
            head: head_ref.to_string(),
            merge_base: true,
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
            merge_base: false,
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
            merge_base: false,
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
        let parents = header_str.bytes().take_while(|&b| b == b':').count();
        let (old_mode, new_mode, old_oid, new_oid) = if parents >= 2 {
            // Combined diff header: "::mode1 mode2 mode3 oid1 oid2 oid3 STATUS"
            let old_mode = header_parts
                .first()
                .map(|s| s.trim_start_matches(':'))
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let new_mode = header_parts
                .get(parents)
                .filter(|s| !s.is_empty())
                .map(|s| (*s).to_string());
            let old_oid = header_parts.get(parents + 1).and_then(|s| parse_oid(s));
            let new_oid = header_parts.get(2 * parents + 1).and_then(|s| parse_oid(s));
            (old_mode, new_mode, old_oid, new_oid)
        } else {
            let old_mode = header_parts
                .first()
                .map(|s| s.trim_start_matches(':'))
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let new_mode = header_parts
                .get(1)
                .filter(|s| !s.is_empty())
                .map(|s| (*s).to_string());
            let old_oid = header_parts.get(2).and_then(|s| parse_oid(s));
            let new_oid = header_parts.get(3).and_then(|s| parse_oid(s));
            (old_mode, new_mode, old_oid, new_oid)
        };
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
                old_mode,
                new_mode,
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
                old_mode,
                new_mode,
            });
        }
    }
    files
}

fn append_untracked_files(repo_root: &Path, files: &mut Vec<RawChangedFile>) {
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
                old_mode: None,
                new_mode: None,
            });
        }
    }
}

pub fn list_changed_files(
    repo_root: &Path,
    source: &CompareSource,
) -> Result<Vec<RawChangedFile>, String> {
    match source {
        CompareSource::Uncommitted {
            scope: UncommittedScope::All,
        } => {
            let mut files = if has_head_commit(repo_root) {
                let raw = run_git(
                    repo_root,
                    &["diff", "-M", "--no-abbrev", "--raw", "-z", "HEAD", "--"],
                )?;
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
                        old_mode: None,
                        new_mode: None,
                    })
                    .collect()
            };

            append_untracked_files(repo_root, &mut files);
            files.sort_by(|a, b| a.path.cmp(&b.path));
            Ok(files)
        }
        CompareSource::Uncommitted {
            scope: UncommittedScope::Staged,
        } => {
            let raw = if has_head_commit(repo_root) {
                run_git(
                    repo_root,
                    &[
                        "diff",
                        "--cached",
                        "-M",
                        "--no-abbrev",
                        "--raw",
                        "-z",
                        "HEAD",
                        "--",
                    ],
                )?
            } else {
                run_git(
                    repo_root,
                    &["diff", "--cached", "-M", "--no-abbrev", "--raw", "-z"],
                )?
            };
            let mut files = parse_raw_z_output(&raw);
            files.sort_by(|a, b| a.path.cmp(&b.path));
            Ok(files)
        }
        CompareSource::Uncommitted {
            scope: UncommittedScope::Worktree,
        } => {
            let raw = run_git(repo_root, &["diff", "-M", "--no-abbrev", "--raw", "-z"])?;
            let mut files = parse_raw_z_output(&raw);
            append_untracked_files(repo_root, &mut files);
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
                    "--no-abbrev",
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
        CompareSource::Range {
            base,
            head,
            merge_base,
        } => {
            validate_git_ref(base)?;
            validate_git_ref(head)?;
            let effective_base = resolve_range_base(repo_root, base, head, *merge_base)?;
            let raw = run_git(
                repo_root,
                &[
                    "diff",
                    "-M",
                    "--no-abbrev",
                    "--raw",
                    "-z",
                    &effective_base,
                    head,
                    "--",
                ],
            )?;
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

pub fn read_git_blobs_batch_bounded(
    repo_root: &Path,
    specs: &[String],
    max_bytes: usize,
) -> HashMap<String, FileSideData> {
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
        .args(["cat-file", "--batch-check"])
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

    let mut small_specs: Vec<String> = Vec::new();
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
            let oid = parts[0];
            let obj_type = parts[parts.len() - 2];
            let Ok(size) = parts[parts.len() - 1].parse::<usize>() else {
                continue;
            };
            if obj_type != "blob" {
                continue;
            }
            if size > max_bytes {
                result.insert(
                    (*spec).to_string(),
                    FileSideData::Oversized {
                        size_bytes: size,
                        stamp: format!("blob:{oid}:{size}"),
                    },
                );
            } else {
                small_specs.push((*spec).to_string());
            }
        }
        drop(reader);
        let _ = writer.join();
    });

    let _ = child.wait();

    if !small_specs.is_empty() {
        for (spec, bytes) in read_git_blobs_batch(repo_root, &small_specs) {
            result.insert(spec, FileSideData::Loaded(bytes));
        }
    }

    result
}

fn before_blob_spec(
    source: &CompareSource,
    file: &RawChangedFile,
    has_head: bool,
    effective_range_base: Option<&str>,
) -> Option<String> {
    if file.is_before_submodule() {
        return None;
    }
    let old_path = file.old_path.as_deref().unwrap_or(&file.path);
    match source {
        CompareSource::Uncommitted {
            scope: UncommittedScope::All | UncommittedScope::Staged,
        } => {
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
        CompareSource::Uncommitted {
            scope: UncommittedScope::Worktree,
        } => {
            if matches!(file.status, FileStatus::Added | FileStatus::Untracked) {
                None
            } else {
                Some(
                    file.old_oid
                        .clone()
                        .unwrap_or_else(|| format!(":0:{old_path}")),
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
                let effective = effective_range_base.unwrap_or(base);
                Some(
                    file.old_oid
                        .clone()
                        .unwrap_or_else(|| format!("{effective}:{old_path}")),
                )
            }
        }
    }
}

fn after_blob_spec(source: &CompareSource, file: &RawChangedFile) -> Option<String> {
    if file.is_after_submodule() || file.status == FileStatus::Deleted {
        return None;
    }
    match source {
        CompareSource::Uncommitted {
            scope: UncommittedScope::All | UncommittedScope::Worktree,
        } => None,
        CompareSource::Uncommitted {
            scope: UncommittedScope::Staged,
        } => Some(
            file.new_oid
                .clone()
                .unwrap_or_else(|| format!(":0:{}", file.path)),
        ),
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

fn synthesize_submodule_before(file: &RawChangedFile) -> Vec<u8> {
    file.old_oid
        .as_ref()
        .map(|oid| format!("Subproject commit {oid}\n").into_bytes())
        .unwrap_or_default()
}

fn synthesize_submodule_after(
    repo_root: &Path,
    source: &CompareSource,
    file: &RawChangedFile,
) -> Vec<u8> {
    if file.status == FileStatus::Deleted {
        return Vec::new();
    }
    if !source.reads_worktree_after() {
        return file
            .new_oid
            .as_ref()
            .map(|oid| format!("Subproject commit {oid}\n").into_bytes())
            .unwrap_or_default();
    }
    let sub_path = repo_root.join(&file.path);
    if !sub_path.join(".git").exists() {
        return file
            .new_oid
            .as_ref()
            .map(|oid| format!("Subproject commit {oid}\n").into_bytes())
            .unwrap_or_default();
    }
    let sha = run_git_text(&sub_path, &["rev-parse", "--verify", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| file.new_oid.clone());
    let Some(sha) = sha else {
        return Vec::new();
    };
    let is_dirty = run_git_text(&sub_path, &["status", "--porcelain"])
        .ok()
        .is_some_and(|s| !s.trim().is_empty());
    if is_dirty {
        format!("Subproject commit {sha}-dirty\n").into_bytes()
    } else {
        format!("Subproject commit {sha}\n").into_bytes()
    }
}

fn read_symlink_bytes(full_path: &Path) -> Vec<u8> {
    match std::fs::read_link(full_path) {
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
    }
}

fn read_worktree_after(repo_root: &Path, file: &RawChangedFile) -> Vec<u8> {
    if file.is_after_submodule() {
        return synthesize_submodule_after(repo_root, &CompareSource::uncommitted_all(), file);
    }
    if file.status == FileStatus::Deleted {
        return Vec::new();
    }
    let full_path = repo_root.join(&file.path);
    let Ok(meta) = std::fs::symlink_metadata(&full_path) else {
        return Vec::new();
    };
    if meta.file_type().is_symlink() {
        return read_symlink_bytes(&full_path);
    }
    if !meta.is_file() {
        return Vec::new();
    }
    std::fs::read(&full_path).unwrap_or_default()
}

fn format_metadata_stamp(meta: &std::fs::Metadata) -> String {
    let (secs, nanos) = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| (d.as_secs(), d.subsec_nanos()))
        .unwrap_or((0, 0));
    let is_symlink = meta.file_type().is_symlink();
    format!("wt:{secs}:{nanos}:{}:{is_symlink}", meta.len())
}

pub fn worktree_file_stamp(repo_root: &Path, file: &RawChangedFile) -> String {
    if file.is_after_submodule() {
        let bytes = synthesize_submodule_after(repo_root, &CompareSource::uncommitted_all(), file);
        return format!("sub:{}", String::from_utf8_lossy(&bytes));
    }
    if file.status == FileStatus::Deleted {
        return "deleted".to_string();
    }
    let full_path = repo_root.join(&file.path);
    match std::fs::symlink_metadata(&full_path) {
        Ok(meta) => format_metadata_stamp(&meta),
        Err(_) => "missing".to_string(),
    }
}

fn read_worktree_after_bounded(
    repo_root: &Path,
    file: &RawChangedFile,
    max_bytes: usize,
) -> FileSideData {
    if file.is_after_submodule() {
        return FileSideData::Loaded(synthesize_submodule_after(
            repo_root,
            &CompareSource::uncommitted_all(),
            file,
        ));
    }
    if file.status == FileStatus::Deleted {
        return FileSideData::Loaded(Vec::new());
    }
    let full_path = repo_root.join(&file.path);
    let Ok(meta) = std::fs::symlink_metadata(&full_path) else {
        return FileSideData::Loaded(Vec::new());
    };
    if meta.file_type().is_symlink() {
        return FileSideData::Loaded(read_symlink_bytes(&full_path));
    }
    if !meta.is_file() {
        return FileSideData::Loaded(Vec::new());
    }
    if meta.len() > max_bytes as u64 {
        return FileSideData::Oversized {
            size_bytes: meta.len() as usize,
            stamp: format_metadata_stamp(&meta),
        };
    }
    let Ok(f) = std::fs::File::open(&full_path) else {
        return FileSideData::Loaded(Vec::new());
    };
    let mut buf = Vec::with_capacity((meta.len() as usize).min(max_bytes));
    if f.take((max_bytes.saturating_add(1)) as u64)
        .read_to_end(&mut buf)
        .is_err()
    {
        return FileSideData::Loaded(Vec::new());
    }
    if buf.len() > max_bytes {
        let stamp_meta = std::fs::symlink_metadata(&full_path).unwrap_or(meta);
        return FileSideData::Oversized {
            size_bytes: stamp_meta.len().max(buf.len() as u64) as usize,
            stamp: format_metadata_stamp(&stamp_meta),
        };
    }
    FileSideData::Loaded(buf)
}

fn maybe_resolve_effective_range_base(
    repo_root: &Path,
    source: &CompareSource,
    files: &[RawChangedFile],
) -> Option<String> {
    if let CompareSource::Range {
        base,
        head,
        merge_base: true,
    } = source
        && files
            .iter()
            .any(|f| !f.is_before_submodule() && f.status != FileStatus::Added && f.old_oid.is_none())
    {
        return resolve_range_base(repo_root, base, head, true).ok();
    }
    None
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
        CompareSource::Uncommitted {
            scope: UncommittedScope::All | UncommittedScope::Staged,
        } => files.iter().any(|f| f.old_oid.is_some()) || has_head_commit(repo_root),
        _ => true,
    };
    let effective_range_base = maybe_resolve_effective_range_base(repo_root, source, files);

    let mut specs = Vec::with_capacity(files.len() * 2);
    let mut per_file_specs: Vec<(Option<String>, Option<String>)> = Vec::with_capacity(files.len());
    for file in files {
        let before_spec =
            before_blob_spec(source, file, has_head, effective_range_base.as_deref());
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

    if source.reads_worktree_after() {
        files
            .par_iter()
            .zip(per_file_specs.par_iter())
            .map(|(file, (before_spec, _))| {
                let before = if file.is_before_submodule() {
                    synthesize_submodule_before(file)
                } else {
                    before_spec
                        .as_deref()
                        .and_then(|s| blobs.get(s))
                        .cloned()
                        .unwrap_or_default()
                };
                let after = read_worktree_after(repo_root, file);
                (before, after)
            })
            .collect()
    } else {
        files
            .iter()
            .zip(per_file_specs)
            .map(|(file, (before_spec, after_spec))| {
                let before = if file.is_before_submodule() {
                    synthesize_submodule_before(file)
                } else {
                    before_spec
                        .as_deref()
                        .and_then(|s| blobs.get(s))
                        .cloned()
                        .unwrap_or_default()
                };
                let after = if file.is_after_submodule() {
                    synthesize_submodule_after(repo_root, source, file)
                } else {
                    after_spec
                        .as_deref()
                        .and_then(|s| blobs.get(s))
                        .cloned()
                        .unwrap_or_default()
                };
                (before, after)
            })
            .collect()
    }
}

pub fn read_file_sides_batch_bounded(
    repo_root: &Path,
    source: &CompareSource,
    files: &[RawChangedFile],
    max_bytes: usize,
) -> Vec<(FileSideData, FileSideData)> {
    if files.is_empty() {
        return Vec::new();
    }

    let has_head = match source {
        CompareSource::Uncommitted {
            scope: UncommittedScope::All | UncommittedScope::Staged,
        } => files.iter().any(|f| f.old_oid.is_some()) || has_head_commit(repo_root),
        _ => true,
    };
    let effective_range_base = maybe_resolve_effective_range_base(repo_root, source, files);

    let mut specs = Vec::with_capacity(files.len() * 2);
    let mut per_file_specs: Vec<(Option<String>, Option<String>)> = Vec::with_capacity(files.len());
    for file in files {
        let before_spec =
            before_blob_spec(source, file, has_head, effective_range_base.as_deref());
        let after_spec = after_blob_spec(source, file);
        if let Some(ref s) = before_spec {
            specs.push(s.clone());
        }
        if let Some(ref s) = after_spec {
            specs.push(s.clone());
        }
        per_file_specs.push((before_spec, after_spec));
    }

    let blobs = read_git_blobs_batch_bounded(repo_root, &specs, max_bytes);

    if source.reads_worktree_after() {
        files
            .par_iter()
            .zip(per_file_specs.par_iter())
            .map(|(file, (before_spec, _))| {
                let before = if file.is_before_submodule() {
                    FileSideData::Loaded(synthesize_submodule_before(file))
                } else {
                    before_spec
                        .as_deref()
                        .and_then(|s| blobs.get(s))
                        .cloned()
                        .unwrap_or_else(|| FileSideData::Loaded(Vec::new()))
                };
                let after = read_worktree_after_bounded(repo_root, file, max_bytes);
                (before, after)
            })
            .collect()
    } else {
        files
            .iter()
            .zip(per_file_specs)
            .map(|(file, (before_spec, after_spec))| {
                let before = if file.is_before_submodule() {
                    FileSideData::Loaded(synthesize_submodule_before(file))
                } else {
                    before_spec
                        .as_deref()
                        .and_then(|s| blobs.get(s))
                        .cloned()
                        .unwrap_or_else(|| FileSideData::Loaded(Vec::new()))
                };
                let after = if file.is_after_submodule() {
                    FileSideData::Loaded(synthesize_submodule_after(repo_root, source, file))
                } else {
                    after_spec
                        .as_deref()
                        .and_then(|s| blobs.get(s))
                        .cloned()
                        .unwrap_or_else(|| FileSideData::Loaded(Vec::new()))
                };
                (before, after)
            })
            .collect()
    }
}

pub fn read_file_sides_bounded(
    repo_root: &Path,
    source: &CompareSource,
    file: &RawChangedFile,
    max_bytes: usize,
) -> (FileSideData, FileSideData) {
    read_file_sides_batch_bounded(repo_root, source, std::slice::from_ref(file), max_bytes)
        .into_iter()
        .next()
        .unwrap_or_else(|| (FileSideData::Loaded(Vec::new()), FileSideData::Loaded(Vec::new())))
}

pub fn read_file_after_batch(
    repo_root: &Path,
    source: &CompareSource,
    files: &[RawChangedFile],
) -> Vec<Vec<u8>> {
    if files.is_empty() {
        return Vec::new();
    }
    if source.reads_worktree_after() {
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

    files
        .iter()
        .zip(after_specs)
        .map(|(file, spec)| {
            if file.is_after_submodule() {
                synthesize_submodule_after(repo_root, source, file)
            } else {
                spec.as_deref()
                    .and_then(|s| blobs.get(s))
                    .cloned()
                    .unwrap_or_default()
            }
        })
        .collect()
}

pub fn read_file_after_batch_bounded(
    repo_root: &Path,
    source: &CompareSource,
    files: &[RawChangedFile],
    max_bytes: usize,
) -> Vec<FileSideData> {
    if files.is_empty() {
        return Vec::new();
    }
    if source.reads_worktree_after() {
        return files
            .par_iter()
            .map(|file| read_worktree_after_bounded(repo_root, file, max_bytes))
            .collect();
    }

    let after_specs: Vec<Option<String>> = files
        .iter()
        .map(|f| after_blob_spec(source, f))
        .collect();
    let specs: Vec<String> = after_specs.iter().flatten().cloned().collect();
    let blobs = read_git_blobs_batch_bounded(repo_root, &specs, max_bytes);

    files
        .iter()
        .zip(after_specs)
        .map(|(file, spec)| {
            if file.is_after_submodule() {
                FileSideData::Loaded(synthesize_submodule_after(repo_root, source, file))
            } else {
                spec.as_deref()
                    .and_then(|s| blobs.get(s))
                    .cloned()
                    .unwrap_or_else(|| FileSideData::Loaded(Vec::new()))
            }
        })
        .collect()
}

pub fn read_file_after_bounded(
    repo_root: &Path,
    source: &CompareSource,
    file: &RawChangedFile,
    max_bytes: usize,
) -> FileSideData {
    read_file_after_batch_bounded(repo_root, source, std::slice::from_ref(file), max_bytes)
        .into_iter()
        .next()
        .unwrap_or_else(|| FileSideData::Loaded(Vec::new()))
}

pub fn canonical_after_hash(
    repo_root: &Path,
    source: &CompareSource,
    file: &RawChangedFile,
    after: &FileSideData,
    byte_limit: usize,
) -> String {
    match after {
        FileSideData::Oversized { .. } => after.content_hash(),
        FileSideData::Loaded(bytes) if bytes.len() <= byte_limit => {
            crate::storage::sha256_hex(bytes)
        }
        FileSideData::Loaded(_) => {
            read_file_after_bounded(repo_root, source, file, byte_limit).content_hash()
        }
    }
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
        let unborn = list_changed_files(root, &CompareSource::uncommitted_all()).unwrap();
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

        let changes = list_changed_files(root, &CompareSource::uncommitted_all()).unwrap();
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
                merge_base: false,
            },
        )
        .unwrap();
        assert_eq!(range_files.len(), 2);

        let refs = list_refs(root).unwrap();
        assert!(refs.iter().any(|r| r.name == "main" && r.kind == GitRefKind::Branch));

        let parsed = parse_cli_ref(root, "main").unwrap();
        assert!(matches!(parsed, CompareSource::Range { base, head, merge_base: false } if base == "main" && head == "HEAD"));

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
            resolve_review_scope_key(root, &CompareSource::uncommitted_all()),
            "uncommitted:unborn"
        );

        std::fs::write(root.join("a.txt"), "1\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "c1"]);
        let c1 = list_commits(root, 5, 0).unwrap()[0].sha.clone();
        assert_eq!(
            resolve_review_scope_key(root, &CompareSource::uncommitted_all()),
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
            resolve_review_scope_key(root, &CompareSource::uncommitted_all()),
            format!("uncommitted:{c2}")
        );
        assert_eq!(
            resolve_review_scope_key(
                root,
                &CompareSource::Range {
                    base: "HEAD~1".into(),
                    head: "HEAD".into(),
                    merge_base: false,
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

    #[test]
    fn session_target_key_isolates_uncommitted_across_head_changes() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        git_cmd(root, &["init", "-b", "main"]);

        assert_eq!(
            resolve_session_target_key(root, &CompareSource::uncommitted_all()),
            "uncommitted:unborn"
        );

        std::fs::write(root.join("a.txt"), "1\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "c1"]);
        let c1 = list_commits(root, 5, 0).unwrap()[0].sha.clone();
        let key1 = resolve_session_target_key(root, &CompareSource::uncommitted_all());
        assert_eq!(key1, format!("uncommitted:{c1}"));

        std::fs::write(root.join("a.txt"), "2\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "c2"]);
        let c2 = list_commits(root, 5, 0).unwrap()[0].sha.clone();
        let key2 = resolve_session_target_key(root, &CompareSource::uncommitted_all());
        assert_eq!(key2, format!("uncommitted:{c2}"));
        assert_ne!(key1, key2);

        assert_eq!(
            resolve_session_target_key(root, &CompareSource::Commit { sha: c1.clone() }),
            format!("commit:{c1}")
        );
        assert_eq!(
            resolve_session_target_key(
                root,
                &CompareSource::Range {
                    base: "main".into(),
                    head: "HEAD".into(),
                    merge_base: false,
                }
            ),
            "range:main..HEAD"
        );
        assert_eq!(
            resolve_session_target_key(
                root,
                &CompareSource::Range {
                    base: "main".into(),
                    head: "HEAD".into(),
                    merge_base: true,
                }
            ),
            "range:main...HEAD"
        );
    }

    #[test]
    fn parses_file_modes_and_synthesizes_submodule_gitlinks() {
        let tmp = TempDir::new().unwrap();
        let sub_src = tmp.path().join("sub-src");
        let main_repo = tmp.path().join("main-repo");
        std::fs::create_dir_all(&sub_src).unwrap();
        std::fs::create_dir_all(&main_repo).unwrap();

        git_cmd(&sub_src, &["init", "-b", "main"]);
        std::fs::write(sub_src.join("lib.txt"), "v1\n").unwrap();
        git_cmd(&sub_src, &["add", "."]);
        git_cmd(&sub_src, &["commit", "-m", "sub c1"]);
        let sub_c1 = list_commits(&sub_src, 5, 0).unwrap()[0].sha.clone();

        git_cmd(&main_repo, &["init", "-b", "main"]);
        std::fs::write(main_repo.join("run.sh"), "#!/bin/sh\necho hi\n").unwrap();
        git_cmd(&main_repo, &["add", "run.sh"]);
        git_cmd(
            &main_repo,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                sub_src.to_str().unwrap(),
                "deps/sub",
            ],
        );
        git_cmd(&main_repo, &["commit", "-m", "init with sub"]);

        // Mode-only change on run.sh
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                main_repo.join("run.sh"),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
            let uncommitted =
                list_changed_files(&main_repo, &CompareSource::uncommitted_all()).unwrap();
            let script = uncommitted.iter().find(|f| f.path == "run.sh").unwrap();
            assert_eq!(script.old_mode.as_deref(), Some("100644"));
            assert_eq!(script.new_mode.as_deref(), Some("100755"));
            std::fs::set_permissions(
                main_repo.join("run.sh"),
                std::fs::Permissions::from_mode(0o644),
            )
            .unwrap();
        }

        // Dirty submodule in uncommitted worktree
        let sub_wt = main_repo.join("deps/sub");
        std::fs::write(sub_wt.join("lib.txt"), "dirty\n").unwrap();
        let dirty_files =
            list_changed_files(&main_repo, &CompareSource::uncommitted_all()).unwrap();
        let sub_entry = dirty_files.iter().find(|f| f.path == "deps/sub").unwrap();
        assert!(sub_entry.is_before_submodule() && sub_entry.is_after_submodule());
        let (before, after) =
            read_file_sides(&main_repo, &CompareSource::uncommitted_all(), sub_entry);
        assert_eq!(
            String::from_utf8_lossy(&before),
            format!("Subproject commit {sub_c1}\n")
        );
        assert_eq!(
            String::from_utf8_lossy(&after),
            format!("Subproject commit {sub_c1}-dirty\n")
        );

        // Commit inside submodule and advance gitlink in main repo
        git_cmd(&sub_wt, &["add", "."]);
        git_cmd(&sub_wt, &["commit", "-m", "sub c2"]);
        let sub_c2 = list_commits(&sub_wt, 5, 0).unwrap()[0].sha.clone();
        git_cmd(&main_repo, &["add", "deps/sub"]);
        git_cmd(&main_repo, &["commit", "-m", "bump sub"]);

        let head_sha = list_commits(&main_repo, 5, 0).unwrap()[0].sha.clone();
        let src = CompareSource::Commit { sha: head_sha };
        let commit_files = list_changed_files(&main_repo, &src).unwrap();
        let sub_commit = commit_files.iter().find(|f| f.path == "deps/sub").unwrap();
        assert!(sub_commit.is_before_submodule() && sub_commit.is_after_submodule());
        let (cb, ca) = read_file_sides(&main_repo, &src, sub_commit);
        assert_eq!(
            String::from_utf8_lossy(&cb),
            format!("Subproject commit {sub_c1}\n")
        );
        assert_eq!(
            String::from_utf8_lossy(&ca),
            format!("Subproject commit {sub_c2}\n")
        );
    }

    #[test]
    fn bounded_reads_mark_oversized_blobs_and_worktree_files() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        git_cmd(root, &["init", "-b", "main"]);

        std::fs::write(root.join("small.txt"), "ok\n").unwrap();
        std::fs::write(root.join("big.txt"), vec![b'a'; 200]).unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "c1"]);

        std::fs::write(root.join("small.txt"), "ok2\n").unwrap();
        std::fs::write(root.join("big.txt"), vec![b'b'; 250]).unwrap();

        let files = list_changed_files(root, &CompareSource::uncommitted_all()).unwrap();
        let bounded = read_file_sides_batch_bounded(
            root,
            &CompareSource::uncommitted_all(),
            &files,
            100,
        );
        for (file, (before, after)) in files.iter().zip(bounded.iter()) {
            match file.path.as_str() {
                "small.txt" => {
                    assert_eq!(before.as_loaded(), Some(b"ok\n".as_slice()));
                    assert_eq!(after.as_loaded(), Some(b"ok2\n".as_slice()));
                }
                "big.txt" => {
                    assert!(before.is_oversized());
                    assert_eq!(before.size_bytes(), 200);
                    assert!(after.is_oversized());
                    assert_eq!(after.size_bytes(), 250);
                }
                other => panic!("unexpected {other}"),
            }
        }
    }

    #[test]
    fn separates_staged_worktree_and_all_uncommitted_scopes() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        git_cmd(root, &["init", "-b", "main"]);

        // Unborn repo: staged + worktree edit + untracked
        std::fs::write(root.join("new.txt"), "staged\n").unwrap();
        git_cmd(root, &["add", "new.txt"]);
        std::fs::write(root.join("new.txt"), "worktree\n").unwrap();
        std::fs::write(root.join("untracked.txt"), "u\n").unwrap();

        let unborn_staged = CompareSource::Uncommitted {
            scope: UncommittedScope::Staged,
        };
        let staged_files = list_changed_files(root, &unborn_staged).unwrap();
        assert_eq!(staged_files.len(), 1);
        assert_eq!(staged_files[0].path, "new.txt");
        let (sb, sa) = read_file_sides(root, &unborn_staged, &staged_files[0]);
        assert!(sb.is_empty());
        assert_eq!(sa, b"staged\n");

        let unborn_wt = CompareSource::Uncommitted {
            scope: UncommittedScope::Worktree,
        };
        let wt_files = list_changed_files(root, &unborn_wt).unwrap();
        assert_eq!(wt_files.len(), 2);
        let new_wt = wt_files.iter().find(|f| f.path == "new.txt").unwrap();
        let (wb, wa) = read_file_sides(root, &unborn_wt, new_wt);
        assert_eq!(wb, b"staged\n");
        assert_eq!(wa, b"worktree\n");

        // Commit base state
        git_cmd(root, &["add", "new.txt"]);
        git_cmd(root, &["commit", "-m", "initial"]);

        // Modify new.txt in index (v2), then modify again in worktree (v3)
        std::fs::write(root.join("new.txt"), "v2\n").unwrap();
        git_cmd(root, &["add", "new.txt"]);
        std::fs::write(root.join("new.txt"), "v3\n").unwrap();

        let staged_src = CompareSource::Uncommitted {
            scope: UncommittedScope::Staged,
        };
        let staged_list = list_changed_files(root, &staged_src).unwrap();
        assert_eq!(staged_list.len(), 1);
        let (sb2, sa2) = read_file_sides(root, &staged_src, &staged_list[0]);
        assert_eq!(sb2, b"worktree\n");
        assert_eq!(sa2, b"v2\n");

        let wt_src = CompareSource::Uncommitted {
            scope: UncommittedScope::Worktree,
        };
        let wt_list = list_changed_files(root, &wt_src).unwrap();
        assert_eq!(wt_list.len(), 2);
        let wt_new = wt_list.iter().find(|f| f.path == "new.txt").unwrap();
        let (wb2, wa2) = read_file_sides(root, &wt_src, wt_new);
        assert_eq!(wb2, b"v2\n");
        assert_eq!(wa2, b"v3\n");

        let all_src = CompareSource::uncommitted_all();
        let all_list = list_changed_files(root, &all_src).unwrap();
        let all_new = all_list.iter().find(|f| f.path == "new.txt").unwrap();
        let (ab, aa) = read_file_sides(root, &all_src, all_new);
        assert_eq!(ab, b"worktree\n");
        assert_eq!(aa, b"v3\n");
    }

    #[test]
    fn compares_diverged_branches_with_merge_base_and_reads_commit_body() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        git_cmd(root, &["init", "-b", "main"]);

        std::fs::write(root.join("shared.txt"), "base\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "base commit", "-m", "Line 1\nLine 2"]);

        let commits = list_commits(root, 5, 0).unwrap();
        assert_eq!(commits[0].summary, "base commit");
        assert_eq!(commits[0].body, "Line 1\nLine 2");

        // Branch off feature and add feature.txt
        git_cmd(root, &["checkout", "-b", "feature"]);
        std::fs::write(root.join("feature.txt"), "feat\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "feature change"]);

        // Advance main with main-only.txt
        git_cmd(root, &["checkout", "main"]);
        std::fs::write(root.join("main-only.txt"), "main\n").unwrap();
        git_cmd(root, &["add", "."]);
        git_cmd(root, &["commit", "-m", "main change"]);

        // Direct main..feature includes both main-only.txt (deleted) and feature.txt (added)
        let direct = list_changed_files(
            root,
            &CompareSource::Range {
                base: "main".into(),
                head: "feature".into(),
                merge_base: false,
            },
        )
        .unwrap();
        assert_eq!(direct.len(), 2);

        // Merge-base main...feature includes only feature.txt
        let mb_src = CompareSource::Range {
            base: "main".into(),
            head: "feature".into(),
            merge_base: true,
        };
        let mb_files = list_changed_files(root, &mb_src).unwrap();
        assert_eq!(mb_files.len(), 1);
        assert_eq!(mb_files[0].path, "feature.txt");

        let parsed = parse_cli_ref(root, "main...feature").unwrap();
        assert_eq!(parsed, mb_src);
    }

    #[test]
    fn compare_source_serde_uses_camel_case_fields() {
        let range = CompareSource::Range {
            base: "main".into(),
            head: "feature".into(),
            merge_base: true,
        };
        let json = serde_json::to_string(&range).unwrap();
        assert!(json.contains("\"mergeBase\":true"), "unexpected json: {json}");
        let roundtrip: CompareSource = serde_json::from_str(&json).unwrap();
        assert_eq!(roundtrip, range);

        let staged = CompareSource::Uncommitted {
            scope: UncommittedScope::Staged,
        };
        let staged_json = serde_json::to_string(&staged).unwrap();
        assert!(
            staged_json.contains("\"scope\":\"staged\""),
            "unexpected json: {staged_json}"
        );
        let staged_roundtrip: CompareSource = serde_json::from_str(&staged_json).unwrap();
        assert_eq!(staged_roundtrip, staged);
    }

    #[test]
    fn parse_raw_z_output_handles_combined_conflict_headers() {
        let raw = b"::100644 100644 100644 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 3333333333333333333333333333333333333333 UU\0conflict.txt\0";
        let files = parse_raw_z_output(raw);
        assert_eq!(files.len(), 1);
        let f = &files[0];
        assert_eq!(f.path, "conflict.txt");
        assert_eq!(f.old_mode.as_deref(), Some("100644"));
        assert_eq!(f.new_mode.as_deref(), Some("100644"));
        assert_eq!(
            f.old_oid.as_deref(),
            Some("1111111111111111111111111111111111111111")
        );
        assert_eq!(
            f.new_oid.as_deref(),
            Some("3333333333333333333333333333333333333333")
        );
    }

    #[test]
    fn submodule_handles_uninitialized_advanced_dirty_and_type_change() {
        let tmp = TempDir::new().unwrap();
        let main_repo = tmp.path().join("main-repo");
        let sub_src = tmp.path().join("sub-src");
        std::fs::create_dir_all(&main_repo).unwrap();
        std::fs::create_dir_all(&sub_src).unwrap();

        git_cmd(&sub_src, &["init", "-b", "main"]);
        std::fs::write(sub_src.join("lib.txt"), "v1\n").unwrap();
        git_cmd(&sub_src, &["add", "."]);
        git_cmd(&sub_src, &["commit", "-m", "sub c1"]);
        let sub_c1 = list_commits(&sub_src, 5, 0).unwrap()[0].sha.clone();

        git_cmd(&main_repo, &["init", "-b", "main"]);
        git_cmd(
            &main_repo,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                sub_src.to_str().unwrap(),
                "deps/sub",
            ],
        );
        git_cmd(&main_repo, &["commit", "-m", "init with sub"]);

        // 1. Submodule both advanced and dirty reports new SHA with -dirty
        let sub_wt = main_repo.join("deps/sub");
        std::fs::write(sub_wt.join("lib.txt"), "v2\n").unwrap();
        git_cmd(&sub_wt, &["add", "."]);
        git_cmd(&sub_wt, &["commit", "-m", "sub c2"]);
        let sub_c2 = list_commits(&sub_wt, 5, 0).unwrap()[0].sha.clone();
        std::fs::write(sub_wt.join("lib.txt"), "v2-dirty\n").unwrap();

        let sub_file = RawChangedFile {
            path: "deps/sub".into(),
            old_path: None,
            status: FileStatus::Modified,
            old_oid: Some(sub_c1.clone()),
            new_oid: Some(sub_c2.clone()),
            old_mode: Some("160000".into()),
            new_mode: Some("160000".into()),
        };
        let after_dirty = read_worktree_after(&main_repo, &sub_file);
        assert_eq!(
            String::from_utf8_lossy(&after_dirty),
            format!("Subproject commit {sub_c2}-dirty\n")
        );

        // 2. Uninitialized submodule dir (no .git) falls back to new_oid, not parent HEAD
        let uninit_dir = main_repo.join("deps/uninit");
        std::fs::create_dir_all(&uninit_dir).unwrap();
        let uninit_file = RawChangedFile {
            path: "deps/uninit".into(),
            old_path: None,
            status: FileStatus::Modified,
            old_oid: Some(sub_c1.clone()),
            new_oid: Some(sub_c2.clone()),
            old_mode: Some("160000".into()),
            new_mode: Some("160000".into()),
        };
        let uninit_after = read_worktree_after(&main_repo, &uninit_file);
        assert_eq!(
            String::from_utf8_lossy(&uninit_after),
            format!("Subproject commit {sub_c2}\n")
        );

        // 3. Type change 160000 -> 100644 reads regular file as after bytes, submodule as before
        std::fs::write(main_repo.join("switched.txt"), "regular content\n").unwrap();
        let type_change_file = RawChangedFile {
            path: "switched.txt".into(),
            old_path: None,
            status: FileStatus::TypeChanged,
            old_oid: Some(sub_c1.clone()),
            new_oid: None,
            old_mode: Some("160000".into()),
            new_mode: Some("100644".into()),
        };
        assert!(type_change_file.is_before_submodule());
        assert!(!type_change_file.is_after_submodule());
        let (tc_before, tc_after) = read_file_sides(
            &main_repo,
            &CompareSource::uncommitted_all(),
            &type_change_file,
        );
        assert_eq!(
            String::from_utf8_lossy(&tc_before),
            format!("Subproject commit {sub_c1}\n")
        );
        assert_eq!(String::from_utf8_lossy(&tc_after), "regular content\n");
    }

    #[test]
    fn disambiguates_head_when_file_named_head_exists() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        git_cmd(root, &["init", "-b", "main"]);

        std::fs::write(root.join("HEAD"), "v1\n").unwrap();
        git_cmd(root, &["add", "HEAD"]);
        git_cmd(root, &["commit", "-m", "initial with HEAD file"]);

        let all_src = CompareSource::uncommitted_all();
        let staged_src = CompareSource::Uncommitted {
            scope: UncommittedScope::Staged,
        };
        let worktree_src = CompareSource::Uncommitted {
            scope: UncommittedScope::Worktree,
        };

        // Clean branch with a file named HEAD must not fail with ambiguous argument
        assert!(list_changed_files(root, &all_src).unwrap().is_empty());
        assert!(list_changed_files(root, &staged_src).unwrap().is_empty());
        assert!(list_changed_files(root, &worktree_src).unwrap().is_empty());

        // Modified in worktree
        std::fs::write(root.join("HEAD"), "v2\n").unwrap();
        let all_files = list_changed_files(root, &all_src).unwrap();
        assert_eq!(all_files.len(), 1);
        assert_eq!(all_files[0].path, "HEAD");
        assert_eq!(all_files[0].status, FileStatus::Modified);
        let (before, after) = read_file_sides(root, &all_src, &all_files[0]);
        assert_eq!(before, b"v1\n");
        assert_eq!(after, b"v2\n");

        // Staged modification
        git_cmd(root, &["add", "HEAD"]);
        let staged_files = list_changed_files(root, &staged_src).unwrap();
        assert_eq!(staged_files.len(), 1);
        assert_eq!(staged_files[0].path, "HEAD");
        assert_eq!(staged_files[0].status, FileStatus::Modified);
        let (s_before, s_after) = read_file_sides(root, &staged_src, &staged_files[0]);
        assert_eq!(s_before, b"v1\n");
        assert_eq!(s_after, b"v2\n");

        // Empty orphan branch with HEAD file still on disk
        git_cmd(root, &["checkout", "--orphan", "empty-branch"]);
        git_cmd(root, &["rm", "-rf", "--cached", "."]);
        assert!(!has_head_commit(root));
        let ctx = get_repo_context(root, &[]).unwrap();
        assert_eq!(ctx.head_sha, None);

        let orphan_all = list_changed_files(root, &all_src).unwrap();
        assert_eq!(orphan_all.len(), 1);
        assert_eq!(orphan_all[0].path, "HEAD");
        assert_eq!(orphan_all[0].status, FileStatus::Untracked);
        assert!(list_changed_files(root, &staged_src).unwrap().is_empty());
        let orphan_wt = list_changed_files(root, &worktree_src).unwrap();
        assert_eq!(orphan_wt.len(), 1);
        assert_eq!(orphan_wt[0].path, "HEAD");
        assert_eq!(orphan_wt[0].status, FileStatus::Untracked);
    }
}
