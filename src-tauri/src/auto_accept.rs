use globset::{Glob, GlobMatcher};

use crate::models::{AutoAcceptRule, MechanicalCategory, ReviewStatus, ReviewedFileRecord};

pub struct CompiledAutoAcceptRule {
    pub name: String,
    pub glob_matcher: Option<GlobMatcher>,
    pub mechanical_categories: Vec<MechanicalCategory>,
    pub max_changed_lines: Option<usize>,
}

pub fn default_auto_accept_rules() -> Vec<AutoAcceptRule> {
    vec![
        AutoAcceptRule {
            id: "default-lock-files".into(),
            name: "Lock-файлы".into(),
            enabled: true,
            glob_pattern: Some(
                "{*.lock,package-lock.json,pnpm-lock.yaml,bun.lockb,go.sum,Package.resolved}".into(),
            ),
            mechanical_categories: vec![],
            max_changed_lines: None,
        },
        AutoAcceptRule {
            id: "default-generated-files".into(),
            name: "Сгенерированные файлы".into(),
            enabled: true,
            glob_pattern: Some(
                "{*.generated.*,*.gen.*,*.pb.go,*_pb2.py,*.min.js,*.min.css,**/dist/**}".into(),
            ),
            mechanical_categories: vec![],
            max_changed_lines: None,
        },
        AutoAcceptRule {
            id: "default-snapshots".into(),
            name: "Снапшоты".into(),
            enabled: true,
            glob_pattern: Some("{*.snap,**/__snapshots__/**}".into()),
            mechanical_categories: vec![],
            max_changed_lines: None,
        },
        AutoAcceptRule {
            id: "default-tests".into(),
            name: "Тесты".into(),
            enabled: true,
            glob_pattern: Some("{*.test.*,*.spec.*,*_test.*,test_*.*,**/__tests__/**}".into()),
            mechanical_categories: vec![],
            max_changed_lines: None,
        },
        AutoAcceptRule {
            id: "default-stories".into(),
            name: "Стори".into(),
            enabled: true,
            glob_pattern: Some("{*.stories.*,*.story.*}".into()),
            mechanical_categories: vec![],
            max_changed_lines: None,
        },
        AutoAcceptRule {
            id: "default-mocks".into(),
            name: "Моки".into(),
            enabled: true,
            glob_pattern: Some(
                "{*.mock.*,*.mocks.*,*_mock.*,mock_*.*,mock.*,mocks.*,**/__mocks__/**,**/mocks/**,**/mock/**}".into(),
            ),
            mechanical_categories: vec![],
            max_changed_lines: None,
        },
        AutoAcceptRule {
            id: "default-pure-rename".into(),
            name: "Чистый перенос файла".into(),
            enabled: true,
            glob_pattern: None,
            mechanical_categories: vec![MechanicalCategory::PureFileRename],
            max_changed_lines: None,
        },
        AutoAcceptRule {
            id: "default-formatting-only".into(),
            name: "Только форматирование".into(),
            enabled: true,
            glob_pattern: None,
            mechanical_categories: vec![MechanicalCategory::FormattingOnly],
            max_changed_lines: None,
        },
        AutoAcceptRule {
            id: "default-imports-only".into(),
            name: "Только импорты".into(),
            enabled: true,
            glob_pattern: None,
            mechanical_categories: vec![MechanicalCategory::ImportsOnly],
            max_changed_lines: None,
        },
        AutoAcceptRule {
            id: "default-comments-only".into(),
            name: "Только комментарии".into(),
            enabled: true,
            glob_pattern: None,
            mechanical_categories: vec![MechanicalCategory::CommentsOnly],
            max_changed_lines: None,
        },
    ]
}

pub fn rules_need_mechanical_classification(rules: &[AutoAcceptRule]) -> bool {
    rules.iter().any(|rule| {
        rule.enabled
            && rule
                .mechanical_categories
                .iter()
                .any(|cat| *cat != MechanicalCategory::PureFileRename)
    })
}

pub fn compile_auto_accept_rules(rules: &[AutoAcceptRule]) -> Vec<CompiledAutoAcceptRule> {
    let mut compiled = Vec::new();
    for rule in rules {
        if !rule.enabled {
            continue;
        }
        let pattern = rule
            .glob_pattern
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty());
        let has_any_condition = pattern.is_some()
            || !rule.mechanical_categories.is_empty()
            || rule.max_changed_lines.is_some();
        if !has_any_condition {
            continue;
        }
        let glob_matcher = match pattern {
            Some(p) => match Glob::new(p) {
                Ok(glob) => Some(glob.compile_matcher()),
                Err(_) => continue,
            },
            None => None,
        };
        compiled.push(CompiledAutoAcceptRule {
            name: rule.name.clone(),
            glob_matcher,
            mechanical_categories: rule.mechanical_categories.clone(),
            max_changed_lines: rule.max_changed_lines,
        });
    }
    compiled
}

pub fn match_compiled_auto_accept_rule(
    rules: &[CompiledAutoAcceptRule],
    path: &str,
    mechanical_category: Option<MechanicalCategory>,
    changed_lines: usize,
) -> Option<String> {
    let file_name = std::path::Path::new(path)
        .file_name()
        .map(|s| s.to_string_lossy())
        .unwrap_or_default();

    for rule in rules {
        if let Some(ref matcher) = rule.glob_matcher
            && !matcher.is_match(path)
            && !matcher.is_match(file_name.as_ref())
        {
            continue;
        }

        if !rule.mechanical_categories.is_empty() {
            match mechanical_category {
                Some(cat) if rule.mechanical_categories.contains(&cat) => {}
                _ => continue,
            }
        }

        if let Some(max_lines) = rule.max_changed_lines
            && changed_lines > max_lines
        {
            continue;
        }

        return Some(rule.name.clone());
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedFileReviewState {
    pub review_status: ReviewStatus,
    pub auto_accepted: bool,
    pub should_save_auto: bool,
    pub should_revoke_auto: bool,
}

pub fn resolve_file_review_state(
    existing_record: Option<&ReviewedFileRecord>,
    after_hash: &str,
    has_matched_rule: bool,
    manually_unreviewed: bool,
) -> ResolvedFileReviewState {
    if let Some(rec) = existing_record {
        if rec.content_hash == after_hash {
            if rec.auto_accepted && !has_matched_rule {
                ResolvedFileReviewState {
                    review_status: ReviewStatus::Unreviewed,
                    auto_accepted: false,
                    should_save_auto: false,
                    should_revoke_auto: true,
                }
            } else {
                ResolvedFileReviewState {
                    review_status: ReviewStatus::Reviewed,
                    auto_accepted: rec.auto_accepted,
                    should_save_auto: false,
                    should_revoke_auto: false,
                }
            }
        } else {
            ResolvedFileReviewState {
                review_status: ReviewStatus::Updated,
                auto_accepted: false,
                should_save_auto: false,
                should_revoke_auto: false,
            }
        }
    } else if has_matched_rule && !manually_unreviewed {
        ResolvedFileReviewState {
            review_status: ReviewStatus::Reviewed,
            auto_accepted: true,
            should_save_auto: true,
            should_revoke_auto: false,
        }
    } else {
        ResolvedFileReviewState {
            review_status: ReviewStatus::Unreviewed,
            auto_accepted: false,
            should_save_auto: false,
            should_revoke_auto: false,
        }
    }
}

pub fn match_auto_accept_rule(
    rules: &[AutoAcceptRule],
    path: &str,
    mechanical_category: Option<MechanicalCategory>,
    changed_lines: usize,
) -> Option<String> {
    let compiled = compile_auto_accept_rules(rules);
    match_compiled_auto_accept_rule(&compiled, path, mechanical_category, changed_lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_glob_category_and_max_lines() {
        let rules = vec![
            AutoAcceptRule {
                id: "1".into(),
                name: "Lock files".into(),
                enabled: true,
                glob_pattern: Some("*.lock".into()),
                mechanical_categories: vec![],
                max_changed_lines: None,
            },
            AutoAcceptRule {
                id: "2".into(),
                name: "Small formatting".into(),
                enabled: true,
                glob_pattern: None,
                mechanical_categories: vec![MechanicalCategory::FormattingOnly],
                max_changed_lines: Some(20),
            },
            AutoAcceptRule {
                id: "3".into(),
                name: "Disabled".into(),
                enabled: false,
                glob_pattern: Some("**/*".into()),
                mechanical_categories: vec![],
                max_changed_lines: None,
            },
        ];

        assert_eq!(
            match_auto_accept_rule(&rules, "Cargo.lock", None, 500),
            Some("Lock files".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/app.ts", Some(MechanicalCategory::FormattingOnly), 12),
            Some("Small formatting".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/app.ts", Some(MechanicalCategory::FormattingOnly), 50),
            None
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/app.ts", None, 5),
            None
        );
    }

    #[test]
    fn resolves_review_state_and_revokes_stale_auto_accept() {
        // 1. New auto-accept when matched and not manually unreviewed
        let newly_auto = resolve_file_review_state(None, "h1", true, false);
        assert_eq!(newly_auto.review_status, ReviewStatus::Reviewed);
        assert!(newly_auto.auto_accepted);
        assert!(newly_auto.should_save_auto);
        assert!(!newly_auto.should_revoke_auto);

        // 2. Manual unreview blocks re-auto-accept for same hash
        let blocked = resolve_file_review_state(None, "h1", true, true);
        assert_eq!(blocked.review_status, ReviewStatus::Unreviewed);
        assert!(!blocked.auto_accepted);
        assert!(!blocked.should_save_auto);
        assert!(!blocked.should_revoke_auto);

        // 3. Manual review stays Reviewed even when no rule matches
        let manual_rec = ReviewedFileRecord {
            content_hash: "h1".into(),
            reviewed_at: 10,
            auto_accepted: false,
        };
        let manual_kept = resolve_file_review_state(Some(&manual_rec), "h1", false, false);
        assert_eq!(manual_kept.review_status, ReviewStatus::Reviewed);
        assert!(!manual_kept.auto_accepted);
        assert!(!manual_kept.should_revoke_auto);

        // 4. Stale auto-accept is revoked when rule is disabled/deleted/narrowed
        let auto_rec = ReviewedFileRecord {
            content_hash: "h1".into(),
            reviewed_at: 10,
            auto_accepted: true,
        };
        let revoked = resolve_file_review_state(Some(&auto_rec), "h1", false, false);
        assert_eq!(revoked.review_status, ReviewStatus::Unreviewed);
        assert!(!revoked.auto_accepted);
        assert!(!revoked.should_save_auto);
        assert!(revoked.should_revoke_auto);

        // 5. Changed content marks previously reviewed file as Updated
        let updated = resolve_file_review_state(Some(&auto_rec), "h2", true, false);
        assert_eq!(updated.review_status, ReviewStatus::Updated);
        assert!(!updated.auto_accepted);
        assert!(!updated.should_save_auto);
        assert!(!updated.should_revoke_auto);
    }

    #[test]
    fn default_rules_match_expected_files_and_ignore_regular_code() {
        let rules = default_auto_accept_rules();
        assert_eq!(rules.len(), 10);

        assert_eq!(
            match_auto_accept_rule(&rules, "Cargo.lock", None, 200),
            Some("Lock-файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "packages/web/pnpm-lock.yaml", None, 400),
            Some("Lock-файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "package-lock.json", None, 300),
            Some("Lock-файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "go.sum", None, 50),
            Some("Lock-файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "Package.resolved", None, 50),
            Some("Lock-файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/api.generated.ts", None, 100),
            Some("Сгенерированные файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "proto/svc.pb.go", None, 100),
            Some("Сгенерированные файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "dist/app.min.js", None, 10),
            Some("Сгенерированные файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "dist/bundle.js", None, 10),
            Some("Сгенерированные файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "packages/web/dist/app.js", None, 10),
            Some("Сгенерированные файлы".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "Button.test.ts.snap", None, 20),
            Some("Снапшоты".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "__snapshots__/card.txt", None, 20),
            Some("Снапшоты".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/ui/__snapshots__/card.txt", None, 20),
            Some("Снапшоты".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/components/SettingsDialog.test.ts", None, 40),
            Some("Тесты".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/api/client.spec.ts", None, 25),
            Some("Тесты".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "internal/auth/service_test.go", None, 30),
            Some("Тесты".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "tests/test_parser.py", None, 15),
            Some("Тесты".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/__tests__/fixtures.ts", None, 15),
            Some("Тесты".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/components/Button.stories.tsx", None, 50),
            Some("Стори".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/components/Card.stories.mdx", None, 20),
            Some("Стори".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/components/Badge.story.vue", None, 20),
            Some("Стори".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/api/client.mock.ts", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/api/client.mocks.ts", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "internal/auth/service_mock.go", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "internal/auth/mock_service.go", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/api/mock.ts", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/components/Button/mocks.ts", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "__mocks__/axios.ts", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/api/__mocks__/client.ts", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "mocks/user.json", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/mocks/handlers.ts", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "mock/server.go", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "internal/mock/store.go", None, 20),
            Some("Моки".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(&rules, "src/moved.ts", Some(MechanicalCategory::PureFileRename), 0),
            Some("Чистый перенос файла".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(
                &rules,
                "src/app.ts",
                Some(MechanicalCategory::FormattingOnly),
                42
            ),
            Some("Только форматирование".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(
                &rules,
                "src/app.ts",
                Some(MechanicalCategory::ImportsOnly),
                8
            ),
            Some("Только импорты".to_string())
        );
        assert_eq!(
            match_auto_accept_rule(
                &rules,
                "src/app.ts",
                Some(MechanicalCategory::CommentsOnly),
                2
            ),
            Some("Только комментарии".to_string())
        );
        assert_eq!(match_auto_accept_rule(&rules, "src/app.ts", None, 10), None);
        assert_eq!(match_auto_accept_rule(&rules, "src/contest.ts", None, 10), None);
        assert_eq!(match_auto_accept_rule(&rules, "src/history.ts", None, 10), None);
        assert_eq!(match_auto_accept_rule(&rules, "src/hammock.ts", None, 10), None);
        assert_eq!(match_auto_accept_rule(&rules, "src/mockingbird.ts", None, 10), None);
        assert_eq!(match_auto_accept_rule(&rules, "src/hammock/file.ts", None, 10), None);
        assert_eq!(match_auto_accept_rule(&rules, "src/mocking/file.ts", None, 10), None);
    }

    #[test]
    fn pure_rename_alone_does_not_require_inline_ast() {
        let mut rules = default_auto_accept_rules();
        assert!(rules_need_mechanical_classification(&rules));

        for rule in &mut rules {
            if rule
                .mechanical_categories
                .iter()
                .any(|c| *c != MechanicalCategory::PureFileRename)
            {
                rule.enabled = false;
            }
        }
        assert!(!rules_need_mechanical_classification(&rules));
    }
}
