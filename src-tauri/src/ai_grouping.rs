use std::collections::HashSet;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use serde::Deserialize;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::git::{RawChangedFile, read_file_sides};
use crate::models::{
    AiCliPreset, AiCliSettings, AiExplainResult, AiGroupingResult, AiStage, AiStageFile,
    CompareSource, DiffFileEntry, PromptDelivery, UiLocale,
};
use crate::storage::now_unix_secs;

#[derive(Debug, Deserialize)]
struct RawAiResponse {
    stages: Vec<RawAiStage>,
}

#[derive(Debug, Deserialize)]
struct RawAiStage {
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    order: Option<usize>,
    #[serde(default)]
    files: Vec<RawAiStageFile>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum RawAiStageFile {
    PathOnly(String),
    Detailed {
        path: String,
        #[serde(default)]
        note: Option<String>,
        #[serde(default)]
        symbol: Option<String>,
    },
}

fn truncate_utf8_bytes(text: &str, max_bytes: usize) -> &str {
    let mut cut = text.len().min(max_bytes);
    while cut > 0 && !text.is_char_boundary(cut) {
        cut -= 1;
    }
    &text[..cut]
}

pub fn build_grouping_prompt(
    entries: &[DiffFileEntry],
    repo_root: &Path,
    source: &CompareSource,
    raw_files: &[RawChangedFile],
    include_full_diff: bool,
    locale: UiLocale,
) -> String {
    let mut prompt = match locale {
        UiLocale::Ru => String::from(
            "Ты помогаешь разработчику провести код-ревью изменений. \
Сгруппируй изменённые файлы в логические смысловые этапы в рекомендуемом порядке ревью: \
сначала изменения с широким радиусом поражения (схемы данных, публичные API, общая инфраструктура, ключевая логика), \
затем локальные правки, в конце механические и вспомогательные файлы.\n\
Пиши названия, описания и заметки к файлам на русском.\n\
Не вызывай инструменты и не читай файлы с диска — используй только данные из этого сообщения.\n\
В `description` кратко опиши суть изменений и отметь реальный риск, компромисс или признак заплатки вместо устранения причины, только если это видно из данных.\n\
В `note` пиши конкретно, что проверить в файле (контракт, граничный случай, побочный эффект), без общих фраз.\n\
Верни ТОЛЬКО валидный JSON без пояснений вокруг, строго по схеме:\n\
{\n\
  \"stages\": [\n\
    {\n\
      \"title\": \"Короткое название этапа на русском\",\n\
      \"description\": \"Суть этапа и главный риск/компромисс, если он есть (1-2 предложения)\",\n\
      \"order\": 1,\n\
      \"files\": [\n\
        { \"path\": \"exact/path/from/list\", \"note\": \"что конкретно проверить\", \"symbol\": \"опциональное имя функции/типа\" }\n\
      ]\n\
    }\n\
  ]\n\
}\n\n\
Список изменений:\n",
        ),
        UiLocale::En => String::from(
            "You are helping a developer conduct a code review. \
Group the changed files into logical review stages in the recommended review order: \
wide-blast-radius changes first (data/schemas, public APIs, shared infrastructure, core logic), \
then local changes, and mechanical or boilerplate files last.\n\
Write stage titles, descriptions, and file notes in English.\n\
Do not call tools or read files from disk — use only the data in this message.\n\
In `description`, summarize the behavioral change and flag any concrete risk, compromise, or patch-over-root-cause only if evidenced by the input.\n\
In `note`, state concretely what to verify in that file (contract, edge case, side effect) with no filler.\n\
Return ONLY valid JSON with no surrounding explanation, strictly matching this schema:\n\
{\n\
  \"stages\": [\n\
    {\n\
      \"title\": \"Short stage title in English\",\n\
      \"description\": \"Behavioral summary and key risk/compromise if any (1-2 sentences)\",\n\
      \"order\": 1,\n\
      \"files\": [\n\
        { \"path\": \"exact/path/from/list\", \"note\": \"what concretely to verify\", \"symbol\": \"optional function/type name\" }\n\
      ]\n\
    }\n\
  ]\n\
}\n\n\
Changed files:\n",
        ),
    };

    let mech_label = match locale {
        UiLocale::Ru => "механическая правка",
        UiLocale::En => "mechanical edit",
    };
    let ast_label = match locale {
        UiLocale::Ru => "AST-изменения",
        UiLocale::En => "AST changes",
    };

    for entry in entries {
        let status = format!("{:?}", entry.status);
        let mech = entry
            .mechanical
            .as_ref()
            .map(|m| format!(" | {mech_label}: {}", m.headline))
            .unwrap_or_default();
        prompt.push_str(&format!(
            "- {} [{}] +{} -{}{}\n",
            entry.path, status, entry.additions, entry.deletions, mech
        ));
        if !entry.changed_definitions.is_empty() {
            let defs: Vec<String> = entry
                .changed_definitions
                .iter()
                .take(12)
                .map(|d| format!("{} {} ({})", d.change_kind, d.qualified_name, d.kind))
                .collect();
            prompt.push_str(&format!("  {ast_label}: {}\n", defs.join(", ")));
        }
    }

    if include_full_diff {
        let entry_paths: HashSet<&str> = entries.iter().map(|e| e.path.as_str()).collect();
        prompt.push_str(match locale {
            UiLocale::Ru => "\nПолный текст изменений (усечён при превышении лимита):\n",
            UiLocale::En => "\nFull diff text (truncated if over limit):\n",
        });
        let mut budget = 120_000usize;
        for raw in raw_files {
            if !entry_paths.contains(raw.path.as_str()) {
                continue;
            }
            if budget == 0 {
                break;
            }
            let (before, after) = read_file_sides(repo_root, source, raw);
            let (Ok(b_str), Ok(a_str)) =
                (std::str::from_utf8(&before), std::str::from_utf8(&after))
            else {
                continue;
            };
            let unified = similar::TextDiff::from_lines(b_str, a_str)
                .unified_diff()
                .header(&raw.path, &raw.path)
                .to_string();
            let slice = truncate_utf8_bytes(&unified, budget);
            prompt.push_str(slice);
            prompt.push('\n');
            budget = budget.saturating_sub(slice.len());
        }
    }

    prompt
}

pub(crate) fn split_command_line(input: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;

    for ch in input.chars() {
        match ch {
            '\'' if !in_double => in_single = !in_single,
            '"' if !in_single => in_double = !in_double,
            c if c.is_whitespace() && !in_single && !in_double => {
                if !current.is_empty() {
                    parts.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        parts.push(current);
    }
    parts
}

fn resolve_antigravity_args(model: Option<&str>, effort: Option<&str>) -> (Vec<String>, String) {
    let model = model.map(str::trim).filter(|s| !s.is_empty());
    let effort = effort
        .map(str::trim)
        .filter(|s| matches!(*s, "low" | "medium" | "high" | "xhigh"));

    let mut args = vec!["--disable-slash-commands".to_string()];

    let label = match model {
        Some(family @ ("gemini-helium" | "gemini-4-hydrogen" | "gemini-4-neon" | "gemini-4-carbon")) => {
            let mut effective_effort = effort.unwrap_or("medium");
            if family == "gemini-4-carbon" && effective_effort == "xhigh" {
                effective_effort = "high";
            }
            let slug = format!("{family}-{effective_effort}");
            args.push("--model".to_string());
            args.push(slug.clone());
            format!("Antigravity ({slug})")
        }
        Some(explicit) => {
            args.push("--model".to_string());
            args.push(explicit.to_string());
            if let Some(eff) = effort {
                args.push("--effort".to_string());
                args.push(eff.to_string());
            }
            format!("Antigravity ({explicit})")
        }
        None => {
            if let Some(eff) = effort {
                args.push("--effort".to_string());
                args.push(eff.to_string());
                format!("Antigravity (agy -p, effort: {eff})")
            } else {
                "Antigravity (agy -p)".to_string()
            }
        }
    };

    (args, label)
}

fn non_empty_trimmed(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn codex_effort_supported(model: Option<&str>, effort: &str) -> bool {
    match effort {
        "persistent" => model == Some("gpt-6.3-astra"),
        "ultra" => !model.is_some_and(|m| m.ends_with("-luna")),
        _ => true,
    }
}

pub fn resolve_explain_cli_settings(settings: &AiCliSettings) -> AiCliSettings {
    let mut effective = settings.clone();
    effective.model = non_empty_trimmed(settings.explain_model.as_deref())
        .or_else(|| non_empty_trimmed(settings.model.as_deref()))
        .map(str::to_string);
    effective.effort = non_empty_trimmed(settings.explain_effort.as_deref())
        .or_else(|| non_empty_trimmed(settings.effort.as_deref()))
        .map(str::to_string);

    let codex_model = non_empty_trimmed(settings.codex_explain_model.as_deref())
        .or_else(|| non_empty_trimmed(settings.codex_model.as_deref()));
    let codex_effort = non_empty_trimmed(settings.codex_explain_effort.as_deref())
        .or_else(|| non_empty_trimmed(settings.codex_effort.as_deref()))
        .filter(|eff| codex_effort_supported(codex_model, eff));
    effective.codex_model = codex_model.map(str::to_string);
    effective.codex_effort = codex_effort.map(str::to_string);
    effective
}

pub fn resolve_cli_invocation(settings: &AiCliSettings, prompt: &str) -> Result<(String, Vec<String>, Option<String>, String), String> {
    match settings.preset {
        AiCliPreset::Claude => Ok((
            "claude".to_string(),
            vec!["-p".to_string()],
            Some(prompt.to_string()),
            "Claude (claude -p)".to_string(),
        )),
        AiCliPreset::Codex => {
            let mut args = vec!["exec".to_string()];
            for (flag, value) in [
                ("--model", settings.codex_model.as_deref()),
                ("--effort", settings.codex_effort.as_deref()),
            ] {
                if let Some(value) = value.map(str::trim).filter(|s| !s.is_empty()) {
                    args.extend([flag.to_string(), value.to_string()]);
                }
            }
            let label = format!("Codex (codex {})", args.join(" "));
            args.push("-".to_string());
            Ok(("codex".to_string(), args, Some(prompt.to_string()), label))
        }
        AiCliPreset::Antigravity => {
            let (mut args, label) =
                resolve_antigravity_args(settings.model.as_deref(), settings.effort.as_deref());
            args.push("-p".to_string());
            args.push(prompt.to_string());
            Ok(("agy".to_string(), args, None, label))
        }
        AiCliPreset::Custom => {
            let mut parts = split_command_line(&settings.custom_command);
            if parts.is_empty() {
                return Err("AI CLI command is not configured in Settings".to_string());
            }
            let program = parts.remove(0);
            let mut replaced_placeholder = false;
            for arg in &mut parts {
                if arg.contains("{prompt}") {
                    *arg = arg.replace("{prompt}", prompt);
                    replaced_placeholder = true;
                }
            }
            let stdin_payload = if replaced_placeholder {
                None
            } else if settings.delivery == PromptDelivery::Arg {
                parts.push(prompt.to_string());
                None
            } else {
                Some(prompt.to_string())
            };
            Ok((program.clone(), parts, stdin_payload, format!("Custom ({program})")))
        }
    }
}

pub fn parse_ai_grouping_json(raw_output: &str, preset_name: &str) -> Result<AiGroupingResult, String> {
    let trimmed = raw_output.trim();
    if trimmed.is_empty() {
        return Err("AI CLI returned an empty response".to_string());
    }

    // Strip optional markdown ```json ... ``` fences
    let unwrapped = if let Some(start) = trimmed.find("```json") {
        let after_fence = &trimmed[start + 7..];
        after_fence
            .find("```")
            .map(|end| after_fence[..end].trim())
            .unwrap_or(after_fence.trim())
    } else if let Some(start) = trimmed.find("```") {
        let after_fence = &trimmed[start + 3..];
        after_fence
            .find("```")
            .map(|end| after_fence[..end].trim())
            .unwrap_or(after_fence.trim())
    } else {
        trimmed
    };

    // Extract outermost JSON object
    let json_slice = match (unwrapped.find('{'), unwrapped.rfind('}')) {
        (Some(s), Some(e)) if e >= s => &unwrapped[s..=e],
        _ => {
            return Err(
                "Model response does not contain a JSON object with stages. Please try again."
                    .to_string(),
            );
        }
    };

    let parsed: RawAiResponse = serde_json::from_str(json_slice)
        .map_err(|e| format!("Invalid JSON from AI CLI: {e}"))?;

    if parsed.stages.is_empty() {
        return Err("Model returned an empty list of stages".to_string());
    }

    let mut stages: Vec<AiStage> = parsed
        .stages
        .into_iter()
        .enumerate()
        .map(|(idx, s)| AiStage {
            id: format!("stage-{}", idx + 1),
            title: s.title,
            description: s.description,
            order: s.order.unwrap_or(idx + 1),
            files: s
                .files
                .into_iter()
                .map(|f| match f {
                    RawAiStageFile::PathOnly(path) => AiStageFile {
                        path,
                        note: None,
                        symbol: None,
                    },
                    RawAiStageFile::Detailed { path, note, symbol } => {
                        AiStageFile { path, note, symbol }
                    }
                })
                .collect(),
        })
        .collect();

    stages.sort_by_key(|s| s.order);

    Ok(AiGroupingResult {
        generated_at: now_unix_secs(),
        preset_name: preset_name.to_string(),
        stages,
        scope_key: None,
    })
}

pub fn build_explain_prompt(
    path: &str,
    diff_excerpt: &str,
    start_line: Option<usize>,
    end_line: Option<usize>,
    question: Option<&str>,
    locale: UiLocale,
) -> String {
    let trimmed_diff = truncate_utf8_bytes(diff_excerpt, 24_000);
    let question = question.map(str::trim).filter(|q| !q.is_empty());
    match locale {
        UiLocale::Ru => {
            let location = match (start_line, end_line) {
                (Some(s), Some(e)) if e != s => format!("{path} (строки {s}–{e})"),
                (Some(s), _) => format!("{path} (строка {s})"),
                _ => path.to_string(),
            };
            let truncated_note = if trimmed_diff.len() < diff_excerpt.len() {
                "\n\n[Дифф усечён до 24 КБ]"
            } else {
                ""
            };
            let task = match question {
                Some(q) => format!(
                    "Кратко и конкретно ответь на вопрос о выделенном фрагменте на русском языке в Markdown, без воды. \
Если во фрагменте недостаточно контекста для точного ответа — прямо укажи это.\n{q}"
                ),
                None => "Кратко и по делу разбери изменение на русском в Markdown. \
Пропускай разделы, по которым в диффе нет конкретных фактов — не выдумывай замечания ради полноты. \
Называй конкретные символы и строки, без вводных фраз:\n\
1. **Что изменилось и зачем** — 1–2 предложения простым языком о поведении.\n\
2. **Причина vs заплатка** (только если это багфикс) — устранена ли корневая/структурная причина или добавлена заплатка поверх прежнего дизайна (флаг, обходная проверка, ретрай, ожидание).\n\
3. **Широкий радиус поражения** (только при реальном риске сбоя, уязвимости, потери данных или поломки контракта/вызывающих мест) — укажи конкретный вход или сценарий, на котором код сломается.\n\
4. **Компромиссы и сомнительные решения** (если есть) — что сделано, чем грозит и с какой вероятностью сработает (`Вероятная`, `Возможная` или `Маловероятная`) с конкретным триггером."
                    .to_string(),
            };
            format!(
                "Ты помогаешь разработчику быстро провести код-ревью.\n\
Не вызывай инструменты и не читай файлы с диска — анализируй только приведённый ниже фрагмент.\n\
{task}\n\n\
Цель: {location}\n\n\
```diff\n\
{trimmed_diff}{truncated_note}\n\
```\n"
            )
        }
        UiLocale::En => {
            let location = match (start_line, end_line) {
                (Some(s), Some(e)) if e != s => format!("{path} (lines {s}–{e})"),
                (Some(s), _) => format!("{path} (line {s})"),
                _ => path.to_string(),
            };
            let truncated_note = if trimmed_diff.len() < diff_excerpt.len() {
                "\n\n[Diff truncated to 24 KB]"
            } else {
                ""
            };
            let task = match question {
                Some(q) => format!(
                    "Answer the question about the selected excerpt concisely in English using Markdown, with no filler. \
If the snippet does not provide enough evidence, say so explicitly.\n{q}"
                ),
                None => "Explain concisely in English using Markdown. \
Omit any section that has no concrete evidence in the diff — do not invent findings. \
Name concrete symbols and lines, with no filler:\n\
1. **What changed and why** — 1–2 plain sentences about behavior.\n\
2. **Root cause vs patch** (bugfixes only) — whether the change fixes the underlying/structural cause or adds a patch on top of the old design (flag, guard, retry, wait, workaround).\n\
3. **Wide blast radius** (only for high-severity risks: outage, security, data loss, broken contracts or callers) — name the concrete input or scenario where it fails.\n\
4. **Compromises and questionable decisions** (if any) — what was done, its concrete cost, and likelihood (`Likely`, `Possible`, or `Unlikely`) with the realistic trigger."
                    .to_string(),
            };
            format!(
                "You are helping a developer perform a fast code review.\n\
Do not call tools or read files from disk — analyze only the snippet below.\n\
{task}\n\n\
Target: {location}\n\n\
```diff\n\
{trimmed_diff}{truncated_note}\n\
```\n"
            )
        }
    }
}

async fn run_ai_cli_raw(
    settings: &AiCliSettings,
    prompt: &str,
    repo_root: &Path,
) -> Result<(String, String), String> {
    let (program, args, stdin_payload, preset_name) = resolve_cli_invocation(settings, prompt)?;

    let mut cmd = Command::from(crate::cli::command(&program));
    cmd.args(&args)
        .current_dir(repo_root)
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(if stdin_payload.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        });

    let mut child = cmd.spawn().map_err(|e| {
        format!("Failed to launch `{program}`: {e}. Check that the CLI is installed and available in PATH.")
    })?;

    if let Some(payload) = stdin_payload
        && let Some(mut stdin) = child.stdin.take()
    {
        let _ = stdin.write_all(payload.as_bytes()).await;
        let _ = stdin.shutdown().await;
    }

    let output = tokio::time::timeout(Duration::from_secs(120), child.wait_with_output())
        .await
        .map_err(|_| format!("Timed out waiting for `{program}` (120s)"))?
        .map_err(|e| format!("Failed while running `{program}`: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let detail = if stderr.is_empty() {
            String::from_utf8_lossy(&output.stdout).trim().to_string()
        } else {
            stderr
        };
        return Err(if detail.is_empty() {
            format!("`{program}` exited with status ({:?})", output.status.code())
        } else {
            format!("`{program}` returned an error: {detail}")
        });
    }

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Ok((stdout, preset_name))
}

pub async fn run_ai_cli_grouping(
    settings: &AiCliSettings,
    prompt: &str,
    repo_root: &Path,
) -> Result<AiGroupingResult, String> {
    let (stdout, preset_name) = run_ai_cli_raw(settings, prompt, repo_root).await?;
    parse_ai_grouping_json(&stdout, &preset_name)
}

pub async fn run_ai_cli_explain(
    settings: &AiCliSettings,
    prompt: &str,
    repo_root: &Path,
) -> Result<AiExplainResult, String> {
    let effective = resolve_explain_cli_settings(settings);
    let (stdout, preset_name) = run_ai_cli_raw(&effective, prompt, repo_root).await?;
    if stdout.is_empty() {
        return Err("AI CLI returned an empty explanation".to_string());
    }
    Ok(AiExplainResult {
        explanation: stdout,
        preset_name,
        generated_at: now_unix_secs(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_fenced_and_raw_ai_json() {
        let fenced = "Вот результат:\n```json\n{\"stages\":[{\"title\":\"Модели\",\"description\":\"Типы\",\"order\":1,\"files\":[{\"path\":\"src/a.ts\",\"note\":\"проверить типы\"}]}]}\n```";
        let res = parse_ai_grouping_json(fenced, "Claude").unwrap();
        assert_eq!(res.stages.len(), 1);
        assert_eq!(res.stages[0].title, "Модели");
        assert_eq!(res.stages[0].files[0].path, "src/a.ts");

        assert!(parse_ai_grouping_json("не json вовсе", "Claude").is_err());
    }

    #[test]
    fn resolves_custom_cli_with_placeholder() {
        let settings = AiCliSettings {
            preset: AiCliPreset::Custom,
            custom_command: "my-ai --prompt \"{prompt}\"".into(),
            delivery: PromptDelivery::Arg,
            ..Default::default()
        };
        let (prog, args, stdin, _) = resolve_cli_invocation(&settings, "hello").unwrap();
        assert_eq!(prog, "my-ai");
        assert_eq!(args, vec!["--prompt", "hello"]);
        assert!(stdin.is_none());
    }

    #[test]
    fn resolves_builtin_cli_presets() {
        let claude = AiCliSettings {
            preset: AiCliPreset::Claude,
            custom_command: String::new(),
            delivery: PromptDelivery::Stdin,
            ..Default::default()
        };
        let (prog, args, stdin, _) = resolve_cli_invocation(&claude, "hello").unwrap();
        assert_eq!(prog, "claude");
        assert_eq!(args, vec!["-p"]);
        assert_eq!(stdin.as_deref(), Some("hello"));

        let codex = AiCliSettings {
            preset: AiCliPreset::Codex,
            custom_command: String::new(),
            delivery: PromptDelivery::Stdin,
            ..Default::default()
        };
        let (prog, args, stdin, _) = resolve_cli_invocation(&codex, "hello").unwrap();
        assert_eq!(prog, "codex");
        assert_eq!(args, vec!["exec", "-"]);
        assert_eq!(stdin.as_deref(), Some("hello"));

        let agy = AiCliSettings {
            preset: AiCliPreset::Antigravity,
            custom_command: String::new(),
            delivery: PromptDelivery::Stdin,
            ..Default::default()
        };
        let (prog, args, stdin, _) = resolve_cli_invocation(&agy, "hello").unwrap();
        assert_eq!(prog, "agy");
        assert_eq!(args, vec!["--disable-slash-commands", "-p", "hello"]);
        assert!(stdin.is_none());
    }

    #[test]
    fn resolves_codex_options_independently_of_antigravity() {
        let mut settings = AiCliSettings {
            preset: AiCliPreset::Codex,
            model: Some("gemini-helium".into()),
            effort: Some("low".into()),
            ..Default::default()
        };
        let (_, args, _, _) = resolve_cli_invocation(&settings, "hello").unwrap();
        assert_eq!(args, vec!["exec", "-"]);
        settings.codex_effort = Some("high".into());
        let (_, args, _, _) = resolve_cli_invocation(&settings, "hello").unwrap();
        assert_eq!(args, vec!["exec", "--effort", "high", "-"]);
        settings.codex_model = Some("gpt-6.3-astra".into());
        let (_, args, stdin, label) = resolve_cli_invocation(&settings, "hello").unwrap();
        assert_eq!(args, vec!["exec", "--model", "gpt-6.3-astra", "--effort", "high", "-"]);
        assert_eq!(stdin.as_deref(), Some("hello"));
        assert_eq!(label, "Codex (codex exec --model gpt-6.3-astra --effort high)");
    }

    #[test]
    fn resolves_antigravity_model_and_effort_presets() {
        let make = |model: Option<&str>, effort: Option<&str>| AiCliSettings {
            preset: AiCliPreset::Antigravity,
            custom_command: String::new(),
            delivery: PromptDelivery::Stdin,
            model: model.map(str::to_string),
            effort: effort.map(str::to_string),
            ..Default::default()
        };

        let (_, args, stdin, label) =
            resolve_cli_invocation(&make(Some("gemini-helium"), Some("low")), "hello").unwrap();
        assert_eq!(
            args,
            vec!["--disable-slash-commands", "--model", "gemini-helium-low", "-p", "hello"]
        );
        assert!(stdin.is_none());
        assert_eq!(label, "Antigravity (gemini-helium-low)");

        let (_, args, _, _) =
            resolve_cli_invocation(&make(Some("gemini-helium"), Some("xhigh")), "hello").unwrap();
        assert_eq!(
            args,
            vec!["--disable-slash-commands", "--model", "gemini-helium-xhigh", "-p", "hello"]
        );

        let (_, args, _, _) =
            resolve_cli_invocation(&make(Some("gemini-helium"), None), "hello").unwrap();
        assert_eq!(
            args,
            vec!["--disable-slash-commands", "--model", "gemini-helium-medium", "-p", "hello"]
        );

        let (_, args, _, _) =
            resolve_cli_invocation(&make(Some("gemini-4-hydrogen"), Some("high")), "hello")
                .unwrap();
        assert_eq!(
            args,
            vec!["--disable-slash-commands", "--model", "gemini-4-hydrogen-high", "-p", "hello"]
        );

        let (_, args, _, _) =
            resolve_cli_invocation(&make(Some("gemini-4-carbon"), Some("xhigh")), "hello").unwrap();
        assert_eq!(
            args,
            vec!["--disable-slash-commands", "--model", "gemini-4-carbon-high", "-p", "hello"]
        );

        let (_, args, _, label) =
            resolve_cli_invocation(&make(None, Some("low")), "hello").unwrap();
        assert_eq!(
            args,
            vec!["--disable-slash-commands", "--effort", "low", "-p", "hello"]
        );
        assert_eq!(label, "Antigravity (agy -p, effort: low)");
    }

    #[test]
    fn resolves_explain_overrides_and_inherits_main_settings() {
        let mut settings = AiCliSettings {
            preset: AiCliPreset::Antigravity,
            model: Some("gemini-4-neon".into()),
            effort: Some("xhigh".into()),
            codex_model: Some("gpt-6.3-astra".into()),
            codex_effort: Some("persistent".into()),
            ..Default::default()
        };

        // Inherits main model and effort when explain overrides are unset
        let (_, args, _, label) =
            resolve_cli_invocation(&resolve_explain_cli_settings(&settings), "q").unwrap();
        assert_eq!(
            args,
            vec!["--disable-slash-commands", "--model", "gemini-4-neon-xhigh", "-p", "q"]
        );
        assert_eq!(label, "Antigravity (gemini-4-neon-xhigh)");

        // Overriding only model to carbon clamps inherited xhigh to high
        settings.explain_model = Some("gemini-4-carbon".into());
        let (_, args, _, _) =
            resolve_cli_invocation(&resolve_explain_cli_settings(&settings), "q").unwrap();
        assert_eq!(
            args,
            vec!["--disable-slash-commands", "--model", "gemini-4-carbon-high", "-p", "q"]
        );

        // Overriding effort applies to explain only; grouping still uses main settings
        settings.explain_effort = Some("low".into());
        let (_, explain_args, _, _) =
            resolve_cli_invocation(&resolve_explain_cli_settings(&settings), "q").unwrap();
        let (_, grouping_args, _, _) = resolve_cli_invocation(&settings, "g").unwrap();
        assert_eq!(
            explain_args,
            vec!["--disable-slash-commands", "--model", "gemini-4-carbon-low", "-p", "q"]
        );
        assert_eq!(
            grouping_args,
            vec!["--disable-slash-commands", "--model", "gemini-4-neon-xhigh", "-p", "g"]
        );

        // Codex inherits main codex settings, drops incompatible inherited persistent on luna
        settings.preset = AiCliPreset::Codex;
        let (_, args, _, _) =
            resolve_cli_invocation(&resolve_explain_cli_settings(&settings), "q").unwrap();
        assert_eq!(args, vec!["exec", "--model", "gpt-6.3-astra", "--effort", "persistent", "-"]);

        settings.codex_explain_model = Some("gpt-6-luna".into());
        let (_, args, _, _) =
            resolve_cli_invocation(&resolve_explain_cli_settings(&settings), "q").unwrap();
        assert_eq!(args, vec!["exec", "--model", "gpt-6-luna", "-"]);

        settings.codex_explain_effort = Some("low".into());
        let (_, args, _, label) =
            resolve_cli_invocation(&resolve_explain_cli_settings(&settings), "q").unwrap();
        assert_eq!(args, vec!["exec", "--model", "gpt-6-luna", "--effort", "low", "-"]);
        assert_eq!(label, "Codex (codex exec --model gpt-6-luna --effort low)");
    }

    #[test]
    fn answers_the_question_instead_of_requesting_a_general_review() {
        let prompt = build_explain_prompt(
            "app.ts",
            "+foo()",
            Some(2),
            Some(2),
            Some("Why foo?"),
            UiLocale::En,
        );
        assert!(prompt.contains("Why foo?"));
        assert!(prompt.contains("+foo()"));
        assert!(!prompt.contains("What changed and why"));

        let blank_question = build_explain_prompt(
            "app.ts",
            "+foo()",
            Some(2),
            Some(2),
            Some("   "),
            UiLocale::En,
        );
        assert!(blank_question.contains("What changed and why"));
    }

    #[test]
    fn builds_explain_prompt_with_location_and_utf8_safe_truncation() {
        let prompt_ru = build_explain_prompt(
            "src/app.ts",
            "+const x = 1;\n",
            Some(10),
            Some(15),
            None,
            UiLocale::Ru,
        );
        assert!(prompt_ru.contains("src/app.ts (строки 10–15)"));
        assert!(prompt_ru.contains("+const x = 1;"));
        assert!(prompt_ru.contains("Причина vs заплатка"));
        assert!(prompt_ru.contains("Широкий радиус поражения"));
        assert!(prompt_ru.contains("Компромиссы и сомнительные решения"));

        let prompt_en = build_explain_prompt(
            "src/app.ts",
            "+const x = 1;\n",
            Some(10),
            Some(15),
            None,
            UiLocale::En,
        );
        assert!(prompt_en.contains("src/app.ts (lines 10–15)"));
        assert!(prompt_en.contains("Explain concisely in English"));
        assert!(prompt_en.contains("Root cause vs patch"));
        assert!(prompt_en.contains("Wide blast radius"));
        assert!(prompt_en.contains("Compromises and questionable decisions"));

        let big = "Ж".repeat(20_000);
        let truncated_ru = build_explain_prompt("src/big.ts", &big, None, None, None, UiLocale::Ru);
        assert!(truncated_ru.contains("усечён до 24 КБ"));

        let truncated_en = build_explain_prompt("src/big.ts", &big, None, None, None, UiLocale::En);
        assert!(truncated_en.contains("Diff truncated to 24 KB"));
    }

    #[test]
    fn grouping_prompt_full_diff_excludes_files_not_in_entries() {
        use crate::models::{FileStatus, ReviewStatus};

        let tmp = std::env::temp_dir().join(format!(
            "lgtmaybe-grouping-prompt-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(tmp.join("visible.ts"), "export const kept = 1;\n").unwrap();
        std::fs::write(tmp.join("hidden.ts"), "export const secretHidden = 2;\n").unwrap();

        let entry = DiffFileEntry {
            path: "visible.ts".to_string(),
            old_path: None,
            status: FileStatus::Untracked,
            additions: 1,
            deletions: 0,
            is_binary: false,
            is_image: false,
            is_large: false,
            is_minified: false,
            before_size_bytes: 0,
            after_size_bytes: 23,
            before_line_count: 0,
            after_line_count: 1,
            content_hash: "h".to_string(),
            change_badge: None,
            mechanical: None,
            auto_accepted: false,
            auto_accept_rule_id: None,
            auto_accept_rule_name: None,
            review_status: ReviewStatus::Unreviewed,
            changed_definitions: Vec::new(),
        };
        let raw_files = vec![
            RawChangedFile {
                path: "visible.ts".to_string(),
                old_path: None,
                status: FileStatus::Untracked,
                old_oid: None,
                new_oid: None,
            },
            RawChangedFile {
                path: "hidden.ts".to_string(),
                old_path: None,
                status: FileStatus::Untracked,
                old_oid: None,
                new_oid: None,
            },
        ];

        let prompt = build_grouping_prompt(
            &[entry],
            &tmp,
            &CompareSource::Uncommitted,
            &raw_files,
            true,
            UiLocale::En,
        );
        let _ = std::fs::remove_dir_all(&tmp);

        assert!(prompt.contains("visible.ts"));
        assert!(prompt.contains("kept = 1"));
        assert!(prompt.contains("wide-blast-radius"));
        assert!(prompt.contains("patch-over-root-cause"));
        assert!(!prompt.contains("hidden.ts"));
        assert!(!prompt.contains("secretHidden"));
    }
}
