use std::fs;
use std::io::Read;
use std::path::Path;

use serde::Deserialize;

use crate::models::{ReviewContext, ReviewStage, ReviewStageFile};
use crate::storage::now_unix_secs;

const MAX_CONTEXT_FILE_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Deserialize)]
struct RawReviewContext {
    #[serde(default)]
    summary: Option<String>,
    #[serde(default)]
    stages: Vec<RawReviewStage>,
}

#[derive(Debug, Deserialize)]
struct RawReviewStage {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    order: Option<usize>,
    #[serde(default)]
    files: Vec<RawReviewStageFile>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum RawReviewStageFile {
    PathOnly(String),
    Detailed {
        path: String,
        #[serde(default)]
        note: Option<String>,
        #[serde(default)]
        symbol: Option<String>,
    },
}

fn clean_optional_text(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn normalize_relative_path(raw: &str) -> String {
    raw.trim().trim_start_matches("./").to_string()
}

pub fn parse_review_context_json(raw: &str) -> Result<ReviewContext, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Review context file is empty".to_string());
    }

    let parsed: RawReviewContext = serde_json::from_str(trimmed)
        .map_err(|e| format!("Invalid review context JSON: {e}"))?;

    let summary = clean_optional_text(parsed.summary);

    let mut indexed_stages: Vec<(usize, usize, ReviewStage)> = parsed
        .stages
        .into_iter()
        .enumerate()
        .filter_map(|(idx, s)| {
            let title = s.title.trim().to_string();
            let description = s.description.trim().to_string();
            let files: Vec<ReviewStageFile> = s
                .files
                .into_iter()
                .filter_map(|f| match f {
                    RawReviewStageFile::PathOnly(path) => {
                        let normalized = normalize_relative_path(&path);
                        (!normalized.is_empty()).then_some(ReviewStageFile {
                            path: normalized,
                            note: None,
                            symbol: None,
                        })
                    }
                    RawReviewStageFile::Detailed { path, note, symbol } => {
                        let normalized = normalize_relative_path(&path);
                        (!normalized.is_empty()).then_some(ReviewStageFile {
                            path: normalized,
                            note: clean_optional_text(note),
                            symbol: clean_optional_text(symbol),
                        })
                    }
                })
                .collect();

            if title.is_empty() || files.is_empty() {
                return None;
            }

            let order = s.order.unwrap_or(idx + 1);
            Some((
                order,
                idx,
                ReviewStage {
                    id: format!("stage-{}", idx + 1),
                    title,
                    description,
                    order,
                    files,
                },
            ))
        })
        .collect();

    indexed_stages.sort_by_key(|(order, idx, _)| (*order, *idx));
    let stages: Vec<ReviewStage> = indexed_stages
        .into_iter()
        .enumerate()
        .map(|(i, (_, _, mut stage))| {
            stage.id = format!("stage-{}", i + 1);
            stage
        })
        .collect();

    if summary.is_none() && stages.is_empty() {
        return Err("Review context must include a summary or at least one stage".to_string());
    }

    Ok(ReviewContext {
        generated_at: now_unix_secs(),
        summary,
        stages,
        scope_key: None,
    })
}

pub fn load_review_context_file(path: &Path) -> Result<ReviewContext, String> {
    let file = fs::File::open(path)
        .map_err(|e| format!("Failed to read review context `{}`: {e}", path.display()))?;
    let mut bytes = Vec::new();
    file.take(MAX_CONTEXT_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Failed to read review context `{}`: {e}", path.display()))?;
    if bytes.len() as u64 > MAX_CONTEXT_FILE_BYTES {
        return Err(format!(
            "Review context file `{}` exceeds {} bytes limit",
            path.display(),
            MAX_CONTEXT_FILE_BYTES
        ));
    }
    let content = String::from_utf8(bytes)
        .map_err(|e| format!("Review context `{}` is not valid UTF-8: {e}", path.display()))?;
    parse_review_context_json(&content)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_summary_and_stages_with_mixed_file_entries() {
        let json = r#"{
            "summary": "  Refactored CLI argument parsing.  ",
            "stages": [
                {
                    "title": "UI",
                    "order": 2,
                    "files": ["./src/App.vue"]
                },
                {
                    "title": "Backend",
                    "description": "Core parser changes",
                    "order": 1,
                    "files": [
                        { "path": "src-tauri/src/lib.rs", "symbol": "parse_launch_args", "note": "Check relative paths" }
                    ]
                }
            ]
        }"#;

        let ctx = parse_review_context_json(json).unwrap();
        assert_eq!(ctx.summary.as_deref(), Some("Refactored CLI argument parsing."));
        assert_eq!(ctx.stages.len(), 2);
        assert_eq!(ctx.stages[0].title, "Backend");
        assert_eq!(ctx.stages[0].id, "stage-1");
        assert_eq!(ctx.stages[0].files[0].symbol.as_deref(), Some("parse_launch_args"));
        assert_eq!(ctx.stages[1].title, "UI");
        assert_eq!(ctx.stages[1].id, "stage-2");
        assert_eq!(ctx.stages[1].files[0].path, "src/App.vue");
    }

    #[test]
    fn accepts_summary_only_and_rejects_empty_context() {
        let summary_only = parse_review_context_json(r#"{"summary":"Small fix"}"#).unwrap();
        assert_eq!(summary_only.summary.as_deref(), Some("Small fix"));
        assert!(summary_only.stages.is_empty());

        assert!(parse_review_context_json(r#"{"summary":"  ","stages":[]}"#).is_err());
        assert!(parse_review_context_json("not json").is_err());
    }

    #[test]
    fn load_review_context_file_enforces_size_limit_and_reports_missing_file() {
        let tmp = tempfile::TempDir::new().unwrap();
        let missing = tmp.path().join("missing.json");
        assert!(load_review_context_file(&missing).is_err());

        let oversized = tmp.path().join("big.json");
        let payload = format!(
            "{{\"summary\":\"{}\"}}",
            "a".repeat(MAX_CONTEXT_FILE_BYTES as usize + 16)
        );
        fs::write(&oversized, payload).unwrap();
        let err = load_review_context_file(&oversized).unwrap_err();
        assert!(err.contains("exceeds"));
    }
}
