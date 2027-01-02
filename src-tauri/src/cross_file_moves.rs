use std::collections::{HashMap, HashSet};

use similar::{DiffTag, TextDiff};

use crate::classifier::compute_import_line_mask_for_path;
use crate::diff_engine::word_diff_spans;
use crate::models::{DiffLineKind, FileDiffDetail, MoveArrow, MoveDirection};

pub const MAX_CROSS_FILE_MOVE_FILES: usize = 200;
pub const MAX_CROSS_FILE_MOVE_TOTAL_BYTES: usize = 16 * 1024 * 1024;

const SHINGLE_LEN: usize = 3;
const MIN_MOVED_LINES: usize = 3;
const MIN_SUBSTANTIVE_LINES: usize = 2;
const MIN_MOVED_CHARS: usize = 40;
const MAX_SHINGLE_OCCURRENCES: usize = 10;
const MAX_MERGE_GAP_LINES: usize = 2;
const CROSS_FILE_MOVE_ID_OFFSET: usize = 1_000_000;

const VISIBILITY_PREFIXES: &[&str] = &[
    "export default ",
    "export ",
    "pub(crate) ",
    "pub(super) ",
    "pub ",
    "public ",
    "private ",
    "protected ",
    "internal ",
    "static ",
    "inline ",
    "async ",
];

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct CrossFileMoveKey {
    pub repo_path: String,
    pub target_key: String,
    pub ignore_whitespace: bool,
    pub byte_limit: usize,
    pub files_stamp: String,
}

pub struct CrossFileInput<'a> {
    pub path: &'a str,
    pub before: &'a str,
    pub after: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CrossFileMoveBlock {
    pub start_line: usize,
    pub end_line: usize,
    pub target_path: String,
    pub target_line: usize,
    pub move_id: usize,
    pub show_arrow: bool,
    pub header_pair: Option<(String, String)>,
}

#[derive(Debug, Clone, Default)]
pub struct CrossFileMoveIndex {
    outgoing: HashMap<String, Vec<CrossFileMoveBlock>>,
    incoming: HashMap<String, Vec<CrossFileMoveBlock>>,
}

impl CrossFileMoveIndex {
    pub fn is_empty(&self) -> bool {
        self.outgoing.is_empty() && self.incoming.is_empty()
    }

    pub fn outgoing_for(&self, path: &str) -> Option<&[CrossFileMoveBlock]> {
        self.outgoing.get(path).map(Vec::as_slice)
    }

    pub fn incoming_for(&self, path: &str) -> Option<&[CrossFileMoveBlock]> {
        self.incoming.get(path).map(Vec::as_slice)
    }
}

struct IndexedLine<'a> {
    line_no: usize,
    norm: String,
    raw: &'a str,
    is_import: bool,
    is_substantive: bool,
    non_ws_chars: usize,
}

struct Candidate {
    src_file_idx: usize,
    src_run_idx: usize,
    src_pos_start: usize,
    src_pos_end: usize,
    dst_file_idx: usize,
    dst_run_idx: usize,
    dst_pos_start: usize,
    dst_pos_end: usize,
    matched_non_empty: usize,
    total_non_ws_chars: usize,
    src_start_line: usize,
    dst_start_line: usize,
    header_pair: Option<(String, String)>,
}

struct SelectedFragment {
    src_file_idx: usize,
    dst_file_idx: usize,
    src_start_line: usize,
    src_end_line: usize,
    dst_start_line: usize,
    dst_end_line: usize,
    header_pair: Option<(String, String)>,
    move_id: usize,
    show_arrow: bool,
}

fn normalize_line(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut prev_ws = false;
    for ch in line.trim().chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    out
}

fn is_substantive_line(norm: &str) -> bool {
    if norm.is_empty() {
        return false;
    }
    !matches!(
        norm,
        "{" | "}"
            | "("
            | ")"
            | "["
            | "]"
            | ";"
            | ","
            | "};"
            | "});"
            | "]);"
            | "},"
            | "end"
            | "else"
            | "else {"
            | "break;"
            | "continue;"
    )
}

fn strip_visibility_prefix(norm: &str) -> &str {
    let mut cur = norm;
    loop {
        let mut stripped = false;
        for prefix in VISIBILITY_PREFIXES {
            if let Some(rest) = cur.strip_prefix(prefix) {
                cur = rest.trim_start();
                stripped = true;
                break;
            }
        }
        if !stripped {
            return cur;
        }
    }
}

fn build_indexed_run<'a>(
    range: std::ops::Range<usize>,
    lines: &[&'a str],
    import_mask: &[bool],
) -> Vec<IndexedLine<'a>> {
    let mut run = Vec::new();
    for idx in range {
        let Some(&raw) = lines.get(idx) else {
            continue;
        };
        let norm = normalize_line(raw);
        if norm.is_empty() {
            continue;
        }
        let non_ws_chars = norm.chars().filter(|c| !c.is_whitespace()).count();
        let is_substantive = is_substantive_line(&norm);
        let is_import = import_mask.get(idx).copied().unwrap_or(false);
        run.push(IndexedLine {
            line_no: idx + 1,
            norm,
            raw,
            is_import,
            is_substantive,
            non_ws_chars,
        });
    }
    run
}

fn validate_slice(del_slice: &[IndexedLine<'_>], add_slice: &[IndexedLine<'_>]) -> Option<usize> {
    let matched_non_empty = del_slice.len();
    if matched_non_empty < MIN_MOVED_LINES {
        return None;
    }
    let substantive_count = del_slice.iter().filter(|l| l.is_substantive).count();
    if substantive_count < MIN_SUBSTANTIVE_LINES {
        return None;
    }
    let total_non_ws_chars: usize = del_slice.iter().map(|l| l.non_ws_chars).sum();
    if total_non_ws_chars < MIN_MOVED_CHARS {
        return None;
    }
    if del_slice.iter().all(|l| l.is_import) || add_slice.iter().all(|l| l.is_import) {
        return None;
    }
    Some(total_non_ws_chars)
}

pub fn detect_cross_file_moves(
    files: &[CrossFileInput<'_>],
    ignore_whitespace: bool,
) -> CrossFileMoveIndex {
    if files.len() < 2 {
        return CrossFileMoveIndex::default();
    }

    let mut del_runs_by_file: Vec<Vec<Vec<IndexedLine<'_>>>> =
        (0..files.len()).map(|_| Vec::new()).collect();
    let mut add_runs_by_file: Vec<Vec<Vec<IndexedLine<'_>>>> =
        (0..files.len()).map(|_| Vec::new()).collect();

    for (file_idx, file) in files.iter().enumerate() {
        if file.before == file.after {
            continue;
        }
        let before_lines: Vec<&str> = file.before.lines().collect();
        let after_lines: Vec<&str> = file.after.lines().collect();
        let before_import_mask = compute_import_line_mask_for_path(file.path, file.before);
        let after_import_mask = compute_import_line_mask_for_path(file.path, file.after);

        let before_norm: Vec<String>;
        let after_norm: Vec<String>;
        let ops = if ignore_whitespace {
            before_norm = before_lines.iter().map(|l| normalize_line(l)).collect();
            after_norm = after_lines.iter().map(|l| normalize_line(l)).collect();
            let b_refs: Vec<&str> = before_norm.iter().map(String::as_str).collect();
            let a_refs: Vec<&str> = after_norm.iter().map(String::as_str).collect();
            TextDiff::from_slices(&b_refs, &a_refs).ops().to_vec()
        } else {
            TextDiff::from_slices(&before_lines, &after_lines)
                .ops()
                .to_vec()
        };

        for op in ops {
            match op.tag() {
                DiffTag::Equal => {}
                DiffTag::Delete => {
                    let run = build_indexed_run(op.old_range(), &before_lines, &before_import_mask);
                    if !run.is_empty() {
                        del_runs_by_file[file_idx].push(run);
                    }
                }
                DiffTag::Insert => {
                    let run = build_indexed_run(op.new_range(), &after_lines, &after_import_mask);
                    if !run.is_empty() {
                        add_runs_by_file[file_idx].push(run);
                    }
                }
                DiffTag::Replace => {
                    let del_run =
                        build_indexed_run(op.old_range(), &before_lines, &before_import_mask);
                    if !del_run.is_empty() {
                        del_runs_by_file[file_idx].push(del_run);
                    }
                    let add_run =
                        build_indexed_run(op.new_range(), &after_lines, &after_import_mask);
                    if !add_run.is_empty() {
                        add_runs_by_file[file_idx].push(add_run);
                    }
                }
            }
        }
    }

    // Build inverted index of 3-line normalized shingles across all added runs
    let mut shingle_index: HashMap<(&str, &str, &str), Vec<(usize, usize, usize)>> = HashMap::new();
    for (file_idx, runs) in add_runs_by_file.iter().enumerate() {
        for (run_idx, run) in runs.iter().enumerate() {
            if run.len() < SHINGLE_LEN {
                continue;
            }
            for pos in 0..=run.len() - SHINGLE_LEN {
                let key = (
                    run[pos].norm.as_str(),
                    run[pos + 1].norm.as_str(),
                    run[pos + 2].norm.as_str(),
                );
                let hits = shingle_index.entry(key).or_default();
                if hits.len() <= MAX_SHINGLE_OCCURRENCES {
                    hits.push((file_idx, run_idx, pos));
                }
            }
        }
    }

    if shingle_index.is_empty() {
        return CrossFileMoveIndex::default();
    }

    let mut candidates: Vec<Candidate> = Vec::new();

    for (src_file_idx, del_runs) in del_runs_by_file.iter().enumerate() {
        for (src_run_idx, del_run) in del_runs.iter().enumerate() {
            if del_run.len() < SHINGLE_LEN {
                continue;
            }
            // Tracks maximal `di_end` already extended for each `(dst_file_idx, dst_run_idx, diag)`
            // so we skip redundant probes inside the same match while still finding separate
            // fragments on the same diagonal after a mid-block edit.
            let mut diag_covered_end: HashMap<(usize, usize, isize), usize> = HashMap::new();

            for src_pos in 0..=del_run.len() - SHINGLE_LEN {
                let key = (
                    del_run[src_pos].norm.as_str(),
                    del_run[src_pos + 1].norm.as_str(),
                    del_run[src_pos + 2].norm.as_str(),
                );
                let Some(hits) = shingle_index.get(&key) else {
                    continue;
                };
                if hits.len() > MAX_SHINGLE_OCCURRENCES {
                    continue;
                }

                for &(dst_file_idx, dst_run_idx, dst_pos) in hits {
                    if dst_file_idx == src_file_idx {
                        continue;
                    }
                    let diag = dst_pos as isize - src_pos as isize;
                    let diag_key = (dst_file_idx, dst_run_idx, diag);
                    if diag_covered_end
                        .get(&diag_key)
                        .is_some_and(|&covered_end| src_pos < covered_end)
                    {
                        continue;
                    }

                    let add_run = &add_runs_by_file[dst_file_idx][dst_run_idx];

                    let mut di_start = src_pos;
                    let mut ai_start = dst_pos;
                    while di_start > 0
                        && ai_start > 0
                        && del_run[di_start - 1].norm == add_run[ai_start - 1].norm
                    {
                        di_start -= 1;
                        ai_start -= 1;
                    }

                    let mut di_end = src_pos + SHINGLE_LEN;
                    let mut ai_end = dst_pos + SHINGLE_LEN;
                    while di_end < del_run.len()
                        && ai_end < add_run.len()
                        && del_run[di_end].norm == add_run[ai_end].norm
                    {
                        di_end += 1;
                        ai_end += 1;
                    }

                    diag_covered_end.insert(diag_key, di_end);

                    // Top-line visibility extension (e.g., `fn foo()` -> `pub fn foo()`)
                    let mut header_pair: Option<(String, String)> = None;
                    if di_start > 0 && ai_start > 0 {
                        let del_prev = &del_run[di_start - 1];
                        let add_prev = &add_run[ai_start - 1];
                        if del_prev.norm != add_prev.norm {
                            let del_stripped = strip_visibility_prefix(&del_prev.norm);
                            let add_stripped = strip_visibility_prefix(&add_prev.norm);
                            if !del_stripped.is_empty()
                                && del_stripped == add_stripped
                                && is_substantive_line(del_stripped)
                            {
                                di_start -= 1;
                                ai_start -= 1;
                                header_pair =
                                    Some((del_prev.raw.to_string(), add_prev.raw.to_string()));
                            }
                        }
                    }

                    if let Some(total_non_ws_chars) =
                        validate_slice(&del_run[di_start..di_end], &add_run[ai_start..ai_end])
                    {
                        candidates.push(Candidate {
                            src_file_idx,
                            src_run_idx,
                            src_pos_start: di_start,
                            src_pos_end: di_end,
                            dst_file_idx,
                            dst_run_idx,
                            dst_pos_start: ai_start,
                            dst_pos_end: ai_end,
                            matched_non_empty: di_end - di_start,
                            total_non_ws_chars,
                            src_start_line: del_run[di_start].line_no,
                            dst_start_line: add_run[ai_start].line_no,
                            header_pair,
                        });
                    }
                }
            }
        }
    }

    if candidates.is_empty() {
        return CrossFileMoveIndex::default();
    }

    candidates.sort_by(|a, b| {
        b.matched_non_empty
            .cmp(&a.matched_non_empty)
            .then_with(|| b.total_non_ws_chars.cmp(&a.total_non_ws_chars))
            .then_with(|| files[a.src_file_idx].path.cmp(files[b.src_file_idx].path))
            .then_with(|| a.src_start_line.cmp(&b.src_start_line))
            .then_with(|| files[a.dst_file_idx].path.cmp(files[b.dst_file_idx].path))
            .then_with(|| a.dst_start_line.cmp(&b.dst_start_line))
    });

    let mut claimed_del: HashSet<(usize, usize)> = HashSet::new();
    let mut claimed_add: HashSet<(usize, usize)> = HashSet::new();
    let mut selected: Vec<SelectedFragment> = Vec::new();

    for cand in candidates {
        let del_run = &del_runs_by_file[cand.src_file_idx][cand.src_run_idx];
        let add_run = &add_runs_by_file[cand.dst_file_idx][cand.dst_run_idx];

        let mut s_start = cand.src_pos_start;
        let mut s_end = cand.src_pos_end;
        let mut d_start = cand.dst_pos_start;
        let mut d_end = cand.dst_pos_end;
        let mut header_pair = cand.header_pair;

        while s_start < s_end
            && (claimed_del.contains(&(cand.src_file_idx, del_run[s_start].line_no))
                || claimed_add.contains(&(cand.dst_file_idx, add_run[d_start].line_no)))
        {
            s_start += 1;
            d_start += 1;
            header_pair = None;
        }

        while s_start < s_end
            && (claimed_del.contains(&(cand.src_file_idx, del_run[s_end - 1].line_no))
                || claimed_add.contains(&(cand.dst_file_idx, add_run[d_end - 1].line_no)))
        {
            s_end -= 1;
            d_end -= 1;
        }

        if s_start >= s_end {
            continue;
        }

        let has_interior_overlap = (s_start..s_end).zip(d_start..d_end).any(|(si, di)| {
            claimed_del.contains(&(cand.src_file_idx, del_run[si].line_no))
                || claimed_add.contains(&(cand.dst_file_idx, add_run[di].line_no))
        });
        if has_interior_overlap {
            continue;
        }

        if validate_slice(&del_run[s_start..s_end], &add_run[d_start..d_end]).is_none() {
            continue;
        }

        for (si, di) in (s_start..s_end).zip(d_start..d_end) {
            claimed_del.insert((cand.src_file_idx, del_run[si].line_no));
            claimed_add.insert((cand.dst_file_idx, add_run[di].line_no));
        }

        selected.push(SelectedFragment {
            src_file_idx: cand.src_file_idx,
            dst_file_idx: cand.dst_file_idx,
            src_start_line: del_run[s_start].line_no,
            src_end_line: del_run[s_end - 1].line_no,
            dst_start_line: add_run[d_start].line_no,
            dst_end_line: add_run[d_end - 1].line_no,
            header_pair,
            move_id: 0,
            show_arrow: true,
        });
    }

    if selected.is_empty() {
        return CrossFileMoveIndex::default();
    }

    // Sort by (src_path, dst_path, src_start_line, dst_start_line) so adjacent fragments merge cleanly
    selected.sort_by(|a, b| {
        files[a.src_file_idx]
            .path
            .cmp(files[b.src_file_idx].path)
            .then_with(|| files[a.dst_file_idx].path.cmp(files[b.dst_file_idx].path))
            .then_with(|| a.src_start_line.cmp(&b.src_start_line))
            .then_with(|| a.dst_start_line.cmp(&b.dst_start_line))
    });

    let mut next_move_id = 1usize;
    for i in 0..selected.len() {
        let should_merge = if i > 0 {
            let prev = &selected[i - 1];
            let curr = &selected[i];
            curr.src_file_idx == prev.src_file_idx
                && curr.dst_file_idx == prev.dst_file_idx
                && curr.src_start_line > prev.src_end_line
                && curr.dst_start_line > prev.dst_end_line
                && (curr.src_start_line - prev.src_end_line - 1) <= MAX_MERGE_GAP_LINES
                && (curr.dst_start_line - prev.dst_end_line - 1) <= MAX_MERGE_GAP_LINES
        } else {
            false
        };

        if should_merge {
            selected[i].move_id = selected[i - 1].move_id;
            selected[i].show_arrow = false;
        } else {
            selected[i].move_id = next_move_id;
            next_move_id += 1;
            selected[i].show_arrow = true;
        }
    }

    let mut outgoing: HashMap<String, Vec<CrossFileMoveBlock>> = HashMap::new();
    let mut incoming: HashMap<String, Vec<CrossFileMoveBlock>> = HashMap::new();

    for frag in selected {
        let src_path = files[frag.src_file_idx].path.to_string();
        let dst_path = files[frag.dst_file_idx].path.to_string();

        outgoing
            .entry(src_path.clone())
            .or_default()
            .push(CrossFileMoveBlock {
                start_line: frag.src_start_line,
                end_line: frag.src_end_line,
                target_path: dst_path.clone(),
                target_line: frag.dst_start_line,
                move_id: frag.move_id,
                show_arrow: frag.show_arrow,
                header_pair: frag.header_pair.clone(),
            });

        incoming.entry(dst_path).or_default().push(CrossFileMoveBlock {
            start_line: frag.dst_start_line,
            end_line: frag.dst_end_line,
            target_path: src_path,
            target_line: frag.src_start_line,
            move_id: frag.move_id,
            show_arrow: frag.show_arrow,
            header_pair: frag.header_pair,
        });
    }

    for blocks in outgoing.values_mut() {
        blocks.sort_by_key(|b| (b.start_line, b.end_line));
    }
    for blocks in incoming.values_mut() {
        blocks.sort_by_key(|b| (b.start_line, b.end_line));
    }

    CrossFileMoveIndex { outgoing, incoming }
}

fn find_block_for_line(blocks: &[CrossFileMoveBlock], line_no: usize) -> Option<&CrossFileMoveBlock> {
    blocks
        .iter()
        .find(|b| b.start_line <= line_no && line_no <= b.end_line)
}

pub fn apply_cross_file_moves(detail: &mut FileDiffDetail, index: &CrossFileMoveIndex) {
    let outgoing = index.outgoing_for(&detail.path);
    let incoming = index.incoming_for(&detail.path);
    if outgoing.is_none() && incoming.is_none() {
        return;
    }

    for hunk in &mut detail.hunks {
        for line in &mut hunk.lines {
            if line.kind == DiffLineKind::Moved || line.kind == DiffLineKind::Context {
                continue;
            }
            if let (Some(old_line), None) = (line.old_line_number, line.new_line_number) {
                if let Some(blocks) = outgoing
                    && let Some(block) = find_block_for_line(blocks, old_line)
                {
                    line.kind = DiffLineKind::Moved;
                    line.spans = if old_line == block.start_line {
                        if let Some((ref src_raw, ref dst_raw)) = block.header_pair {
                            word_diff_spans(src_raw, dst_raw).0
                        } else {
                            Vec::new()
                        }
                    } else {
                        Vec::new()
                    };
                    if block.show_arrow && old_line == block.start_line {
                        line.move_arrow = Some(MoveArrow {
                            direction: MoveDirection::To,
                            target_line: block.target_line,
                            target_path: Some(block.target_path.clone()),
                            move_id: CROSS_FILE_MOVE_ID_OFFSET + block.move_id,
                        });
                    }
                }
            } else if let (None, Some(new_line)) = (line.old_line_number, line.new_line_number)
                && let Some(blocks) = incoming
                && let Some(block) = find_block_for_line(blocks, new_line)
            {
                line.kind = DiffLineKind::Moved;
                line.spans = if new_line == block.start_line {
                    if let Some((ref src_raw, ref dst_raw)) = block.header_pair {
                        word_diff_spans(src_raw, dst_raw).1
                    } else {
                        Vec::new()
                    }
                } else {
                    Vec::new()
                };
                if block.show_arrow && new_line == block.start_line {
                    line.move_arrow = Some(MoveArrow {
                        direction: MoveDirection::From,
                        target_line: block.target_line,
                        target_path: Some(block.target_path.clone()),
                        move_id: CROSS_FILE_MOVE_ID_OFFSET + block.move_id,
                    });
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff_engine::{DiffCache, compute_file_diff};
    use crate::models::{DiffEngineMode, FileStatus};

    fn make_detail(path: &str, status: FileStatus, before: &str, after: &str) -> FileDiffDetail {
        let cache = DiffCache::default();
        compute_file_diff(
            &cache,
            status,
            None,
            path,
            None,
            None,
            before.as_bytes(),
            after.as_bytes(),
            DiffEngineMode::Line,
            false,
            false,
            false,
            false,
            5_000,
            1_048_576,
        )
    }

    #[test]
    fn detects_verbatim_function_move_between_two_modified_files() {
        let src_before = "\
fn keep() {
    println!(\"stay\");
}

fn format_user(name: &str, age: u32) -> String {
    let trimmed = name.trim();
    let label = format!(\"{trimmed} ({age})\");
    label.to_uppercase()
}
";
        let src_after = "\
fn keep() {
    println!(\"stay\");
}
";
        let dst_before = "\
fn existing() {
    println!(\"hello\");
}
";
        let dst_after = "\
fn existing() {
    println!(\"hello\");
}

fn format_user(name: &str, age: u32) -> String {
    let trimmed = name.trim();
    let label = format!(\"{trimmed} ({age})\");
    label.to_uppercase()
}
";
        let index = detect_cross_file_moves(
            &[
                CrossFileInput {
                    path: "src/a.rs",
                    before: src_before,
                    after: src_after,
                },
                CrossFileInput {
                    path: "src/b.rs",
                    before: dst_before,
                    after: dst_after,
                },
            ],
            false,
        );

        let mut src_detail = make_detail("src/a.rs", FileStatus::Modified, src_before, src_after);
        let mut dst_detail = make_detail("src/b.rs", FileStatus::Modified, dst_before, dst_after);
        apply_cross_file_moves(&mut src_detail, &index);
        apply_cross_file_moves(&mut dst_detail, &index);

        let src_lines: Vec<_> = src_detail.hunks.iter().flat_map(|h| &h.lines).collect();
        let src_arrows: Vec<_> = src_lines
            .iter()
            .filter_map(|l| l.move_arrow.as_ref().map(|a| (l.old_line_number, a)))
            .collect();
        assert_eq!(src_arrows.len(), 1);
        assert_eq!(src_arrows[0].0, Some(5));
        assert_eq!(src_arrows[0].1.direction, MoveDirection::To);
        assert_eq!(src_arrows[0].1.target_path.as_deref(), Some("src/b.rs"));
        assert_eq!(src_arrows[0].1.target_line, 5);
        assert!(src_arrows[0].1.move_id >= CROSS_FILE_MOVE_ID_OFFSET);

        let moved_src_count = src_lines
            .iter()
            .filter(|l| l.kind == DiffLineKind::Moved)
            .count();
        assert_eq!(moved_src_count, 5);

        let dst_lines: Vec<_> = dst_detail.hunks.iter().flat_map(|h| &h.lines).collect();
        let dst_arrows: Vec<_> = dst_lines
            .iter()
            .filter_map(|l| l.move_arrow.as_ref().map(|a| (l.new_line_number, a)))
            .collect();
        assert_eq!(dst_arrows.len(), 1);
        assert_eq!(dst_arrows[0].0, Some(5));
        assert_eq!(dst_arrows[0].1.direction, MoveDirection::From);
        assert_eq!(dst_arrows[0].1.target_path.as_deref(), Some("src/a.rs"));
        assert_eq!(dst_arrows[0].1.target_line, 5);
        assert_eq!(src_arrows[0].1.move_id, dst_arrows[0].1.move_id);
    }

    #[test]
    fn detects_moves_into_new_file_and_from_deleted_file() {
        let moved_into_new = "\
export function computeDiscount(price: number, percent: number): number {
  const clamped = Math.max(0, Math.min(100, percent));
  return price * (1 - clamped / 100);
}
";
        let moved_from_deleted = "\
export function parseCurrency(raw: string): number {
  const cleaned = raw.replace(/[^0-9.-]/g, '');
  return Number.parseFloat(cleaned);
}
";

        let index = detect_cross_file_moves(
            &[
                CrossFileInput {
                    path: "src/pricing.ts",
                    before: &format!("const BASE = 10;\n\n{moved_into_new}"),
                    after: &format!("const BASE = 10;\n\n{moved_from_deleted}"),
                },
                CrossFileInput {
                    path: "src/discount.ts",
                    before: "",
                    after: moved_into_new,
                },
                CrossFileInput {
                    path: "src/legacy.ts",
                    before: moved_from_deleted,
                    after: "",
                },
            ],
            false,
        );

        let out_pricing = index.outgoing_for("src/pricing.ts").unwrap();
        assert_eq!(out_pricing.len(), 1);
        assert_eq!(out_pricing[0].target_path, "src/discount.ts");
        assert_eq!(out_pricing[0].target_line, 1);

        let in_discount = index.incoming_for("src/discount.ts").unwrap();
        assert_eq!(in_discount.len(), 1);
        assert_eq!(in_discount[0].target_path, "src/pricing.ts");

        let out_legacy = index.outgoing_for("src/legacy.ts").unwrap();
        assert_eq!(out_legacy.len(), 1);
        assert_eq!(out_legacy[0].target_path, "src/pricing.ts");

        let in_pricing = index.incoming_for("src/pricing.ts").unwrap();
        assert_eq!(in_pricing.len(), 1);
        assert_eq!(in_pricing[0].target_path, "src/legacy.ts");
    }

    #[test]
    fn splits_one_deleted_block_into_two_destination_files() {
        let fn_alpha = "\
function alphaCalculate(values: number[]): number {
  const filtered = values.filter((v) => v > 0);
  return filtered.reduce((acc, v) => acc + v, 0);
}";
        let fn_beta = "\
function betaNormalize(values: number[]): number[] {
  const max = Math.max(...values, 1);
  return values.map((v) => v / max);
}";

        let index = detect_cross_file_moves(
            &[
                CrossFileInput {
                    path: "src/monolith.ts",
                    before: &format!("const header = true;\n\n{fn_alpha}\n\n{fn_beta}\n"),
                    after: "const header = true;\n",
                },
                CrossFileInput {
                    path: "src/alpha.ts",
                    before: "",
                    after: &format!("{fn_alpha}\n"),
                },
                CrossFileInput {
                    path: "src/beta.ts",
                    before: "",
                    after: &format!("{fn_beta}\n"),
                },
            ],
            false,
        );

        let outgoing = index.outgoing_for("src/monolith.ts").unwrap();
        assert_eq!(outgoing.len(), 2);
        assert_eq!(outgoing[0].target_path, "src/alpha.ts");
        assert_eq!(outgoing[1].target_path, "src/beta.ts");
        assert_ne!(outgoing[0].move_id, outgoing[1].move_id);
        assert!(outgoing[0].show_arrow);
        assert!(outgoing[1].show_arrow);
    }

    #[test]
    fn detects_reindented_moved_block() {
        let src_before = "\
function wrap() {
  const items = [1, 2, 3];
  const doubled = items.map((n) => n * 2);
  const summary = doubled.reduce((a, b) => a + b, 0);
  return summary.toString();
}
";
        let src_after = "function wrap() {\n  return '';\n}\n";
        let dst_before = "function helper() {\n    return '';\n}\n";
        let dst_after = "\
function helper() {
    const items = [1, 2, 3];
    const doubled = items.map((n) => n * 2);
    const summary = doubled.reduce((a, b) => a + b, 0);
    return summary.toString();
}
";
        let index = detect_cross_file_moves(
            &[
                CrossFileInput {
                    path: "src/one.ts",
                    before: src_before,
                    after: src_after,
                },
                CrossFileInput {
                    path: "src/two.ts",
                    before: dst_before,
                    after: dst_after,
                },
            ],
            false,
        );

        let outgoing = index.outgoing_for("src/one.ts").unwrap();
        assert_eq!(outgoing.len(), 1);
        assert_eq!(outgoing[0].start_line, 2);
        assert_eq!(outgoing[0].end_line, 5);
        assert_eq!(outgoing[0].target_path, "src/two.ts");
        assert_eq!(outgoing[0].target_line, 2);
    }

    #[test]
    fn extends_visibility_modifier_on_signature_and_computes_word_spans() {
        let rs_before = "\
fn helper_calc(input: &[i32]) -> i32 {
    let mut total = 0;
    for value in input {
        total += value * 2;
    }
    total
}
";
        let rs_after_dst = "\
pub fn helper_calc(input: &[i32]) -> i32 {
    let mut total = 0;
    for value in input {
        total += value * 2;
    }
    total
}
";
        let ts_before = "\
function helperFormat(value: string): string {
  const cleaned = value.trim();
  const normalized = cleaned.toLowerCase();
  return `[${normalized}]`;
}
";
        let ts_after_dst = "\
export function helperFormat(value: string): string {
  const cleaned = value.trim();
  const normalized = cleaned.toLowerCase();
  return `[${normalized}]`;
}
";

        let index = detect_cross_file_moves(
            &[
                CrossFileInput {
                    path: "src/a.rs",
                    before: rs_before,
                    after: "",
                },
                CrossFileInput {
                    path: "src/b.rs",
                    before: "",
                    after: rs_after_dst,
                },
                CrossFileInput {
                    path: "src/a.ts",
                    before: ts_before,
                    after: "",
                },
                CrossFileInput {
                    path: "src/b.ts",
                    before: "",
                    after: ts_after_dst,
                },
            ],
            false,
        );

        let mut rs_dst_detail = make_detail("src/b.rs", FileStatus::Added, "", rs_after_dst);
        apply_cross_file_moves(&mut rs_dst_detail, &index);
        let rs_first = &rs_dst_detail.hunks[0].lines[0];
        assert_eq!(rs_first.kind, DiffLineKind::Moved);
        assert_eq!(rs_first.new_line_number, Some(1));
        assert!(rs_first.move_arrow.is_some());
        assert_eq!(
            rs_first.move_arrow.as_ref().unwrap().target_path.as_deref(),
            Some("src/a.rs")
        );
        assert!(!rs_first.spans.is_empty(), "expected word diff spans for `pub `");

        let mut ts_dst_detail = make_detail("src/b.ts", FileStatus::Added, "", ts_after_dst);
        apply_cross_file_moves(&mut ts_dst_detail, &index);
        let ts_first = &ts_dst_detail.hunks[0].lines[0];
        assert_eq!(ts_first.kind, DiffLineKind::Moved);
        assert_eq!(ts_first.new_line_number, Some(1));
        assert!(ts_first.move_arrow.is_some());
        assert!(!ts_first.spans.is_empty(), "expected word diff spans for `export `");
    }

    #[test]
    fn mid_block_single_line_edit_stays_red_green_with_single_arrow() {
        let src_before = "\
fn process_items(items: &[String]) -> Vec<String> {
    let mut output = Vec::with_capacity(items.len());
    for item in items {
        let trimmed = item.trim();
        let prefix = \"old_prefix\";
        let combined = format!(\"{prefix}:{trimmed}\");
        if !combined.is_empty() {
            output.push(combined);
        }
    }
    output
}
";
        let dst_after = "\
fn process_items(items: &[String]) -> Vec<String> {
    let mut output = Vec::with_capacity(items.len());
    for item in items {
        let trimmed = item.trim();
        let prefix = \"new_prefix\";
        let combined = format!(\"{prefix}:{trimmed}\");
        if !combined.is_empty() {
            output.push(combined);
        }
    }
    output
}
";
        let index = detect_cross_file_moves(
            &[
                CrossFileInput {
                    path: "src/old.rs",
                    before: src_before,
                    after: "",
                },
                CrossFileInput {
                    path: "src/new.rs",
                    before: "",
                    after: dst_after,
                },
            ],
            false,
        );

        let mut src_detail = make_detail("src/old.rs", FileStatus::Deleted, src_before, "");
        let mut dst_detail = make_detail("src/new.rs", FileStatus::Added, "", dst_after);
        apply_cross_file_moves(&mut src_detail, &index);
        apply_cross_file_moves(&mut dst_detail, &index);

        let src_lines: Vec<_> = src_detail.hunks.iter().flat_map(|h| &h.lines).collect();
        let dst_lines: Vec<_> = dst_detail.hunks.iter().flat_map(|h| &h.lines).collect();

        // Edited line 5 remains Deleted / Added
        let src_line5 = src_lines
            .iter()
            .find(|l| l.old_line_number == Some(5))
            .unwrap();
        assert_eq!(src_line5.kind, DiffLineKind::Deleted);

        let dst_line5 = dst_lines
            .iter()
            .find(|l| l.new_line_number == Some(5))
            .unwrap();
        assert_eq!(dst_line5.kind, DiffLineKind::Added);

        // Surrounding lines (1..=4 and 6..=12) are Moved
        for line_no in [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12] {
            let s = src_lines
                .iter()
                .find(|l| l.old_line_number == Some(line_no))
                .unwrap();
            assert_eq!(s.kind, DiffLineKind::Moved, "src line {line_no}");
            let d = dst_lines
                .iter()
                .find(|l| l.new_line_number == Some(line_no))
                .unwrap();
            assert_eq!(d.kind, DiffLineKind::Moved, "dst line {line_no}");
        }

        // Only 1 MoveArrow on the top line on each side
        let src_arrows: Vec<_> = src_lines
            .iter()
            .filter(|l| l.move_arrow.is_some())
            .collect();
        let dst_arrows: Vec<_> = dst_lines
            .iter()
            .filter(|l| l.move_arrow.is_some())
            .collect();
        assert_eq!(src_arrows.len(), 1);
        assert_eq!(src_arrows[0].old_line_number, Some(1));
        assert_eq!(dst_arrows.len(), 1);
        assert_eq!(dst_arrows[0].new_line_number, Some(1));
    }

    #[test]
    fn pure_import_block_is_not_flagged_as_cross_file_move() {
        let imports = "\
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
";
        let index = detect_cross_file_moves(
            &[
                CrossFileInput {
                    path: "src/a.ts",
                    before: imports,
                    after: "",
                },
                CrossFileInput {
                    path: "src/b.ts",
                    before: "",
                    after: imports,
                },
            ],
            false,
        );
        assert!(index.is_empty());
    }

    #[test]
    fn tiny_or_boilerplate_lines_are_not_flagged() {
        let boilerplate = "{\n  return;\n}\n";
        let index = detect_cross_file_moves(
            &[
                CrossFileInput {
                    path: "src/a.ts",
                    before: boilerplate,
                    after: "",
                },
                CrossFileInput {
                    path: "src/b.ts",
                    before: "",
                    after: boilerplate,
                },
            ],
            false,
        );
        assert!(index.is_empty());
    }

    #[test]
    fn apply_cross_file_moves_does_not_overwrite_existing_intra_file_moved_lines() {
        let moved_fn = "\
fn shared_helper(value: i32) -> i32 {
    let doubled = value * 2;
    let adjusted = doubled + 10;
    adjusted
}
";
        let index = detect_cross_file_moves(
            &[
                CrossFileInput {
                    path: "src/a.rs",
                    before: moved_fn,
                    after: "",
                },
                CrossFileInput {
                    path: "src/b.rs",
                    before: "",
                    after: moved_fn,
                },
            ],
            false,
        );

        let mut detail = make_detail("src/a.rs", FileStatus::Deleted, moved_fn, "");
        let existing_arrow = MoveArrow {
            direction: MoveDirection::To,
            target_line: 99,
            target_path: None,
            move_id: 7,
        };
        detail.hunks[0].lines[0].kind = DiffLineKind::Moved;
        detail.hunks[0].lines[0].move_arrow = Some(existing_arrow.clone());

        apply_cross_file_moves(&mut detail, &index);

        assert_eq!(detail.hunks[0].lines[0].kind, DiffLineKind::Moved);
        assert_eq!(detail.hunks[0].lines[0].move_arrow, Some(existing_arrow));
    }
}
