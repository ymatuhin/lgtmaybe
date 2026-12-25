use omnidiff::{DefinitionKind, Diff, Language, Side};
use serde_json::Value;

use crate::models::ChangeBadge;

#[allow(dead_code)]
pub fn classify_change(path: &str, before: &str, after: &str, diff: &Diff) -> Option<ChangeBadge> {
    classify_change_with_code(path, before, after, diff, None)
}

pub fn classify_change_with_code(
    path: &str,
    before: &str,
    after: &str,
    diff: &Diff,
    parsed_codes: Option<(&omnidiff::code::Code, &omnidiff::code::Code)>,
) -> Option<ChangeBadge> {
    if path == "package.json" || path.ends_with("/package.json") {
        return dependency_change(before, after);
    }
    if before.is_empty() || after.is_empty() || before == after {
        return None;
    }
    if path.ends_with(".vue") || path.ends_with(".svelte") {
        let vue = path.ends_with(".vue");
        let (old_styles, old_template, new_styles, new_template) = match parsed_codes {
            Some((before_code, after_code)) => {
                let (os, ot) = component_blocks_from_code(before, before_code)?;
                let (ns, nt) = component_blocks_from_code(after, after_code)?;
                (os, ot, ns, nt)
            }
            None => {
                let (os, ot) = component_blocks(before, vue)?;
                let (ns, nt) = component_blocks(after, vue)?;
                (os, ot, ns, nt)
            }
        };
        if old_styles == new_styles {
            return Some(ChangeBadge::StylesOnly);
        }
        if vue && old_template == new_template {
            return Some(ChangeBadge::TemplateOnly);
        }
    }
    reordered_functions(diff).then_some(ChangeBadge::MovesOnly)
}

fn component_blocks(src: &str, vue: bool) -> Option<(String, String)> {
    let lang = if vue { Language::Vue } else { Language::HTML };
    let code = omnidiff::code::Code::parse_only(src, &lang);
    component_blocks_from_code(src, &code)
}

fn component_blocks_from_code(src: &str, code: &omnidiff::code::Code) -> Option<(String, String)> {
    let root = code.ast.as_ref()?.root_node();
    let mut cursor = root.walk();
    let mut without_styles = String::new();
    let mut without_template = String::new();
    let mut style_end = 0;
    let mut template_end = 0;
    for node in root.named_children(&mut cursor) {
        let (rest, end) = match node.kind() {
            "style_element" => (&mut without_styles, &mut style_end),
            "template_element" => (&mut without_template, &mut template_end),
            _ => continue,
        };
        rest.push_str(src.get(*end..node.start_byte())?);
        *end = node.end_byte();
    }
    without_styles.push_str(src.get(style_end..)?);
    without_template.push_str(src.get(template_end..)?);
    Some((without_styles, without_template))
}

fn dependency_change(before: &str, after: &str) -> Option<ChangeBadge> {
    let mut old: serde_json::Map<String, Value> =
        serde_json::from_str(if before.is_empty() { "{}" } else { before }).ok()?;
    let new: serde_json::Map<String, Value> = serde_json::from_str(after).ok()?;
    let mut changed = false;
    let sections = [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "peerDependencies",
    ];
    for key in sections {
        let Some(deps) = new.get(key).and_then(Value::as_object) else {
            continue;
        };
        for (name, version) in deps {
            let Some(previous) = old.get_mut(key).and_then(|deps| deps.get_mut(name)) else {
                if sections.iter().any(|section| {
                    old.get(*section)
                        .is_some_and(|deps| deps.get(name).is_some())
                }) {
                    continue;
                }
                return Some(ChangeBadge::NewDependency);
            };
            if previous != version && previous.is_string() && version.is_string() {
                *previous = version.clone();
                changed = true;
            }
        }
    }
    (changed && old == new).then_some(ChangeBadge::VersionsOnly)
}

fn reordered_functions(diff: &Diff) -> bool {
    let parts = |side| {
        let src = diff.text(side);
        let mut functions = Vec::new();
        let mut gaps = Vec::new();
        let mut end = 0;
        for def in diff.definitions_of(side) {
            let range = def.span().bytes.clone();
            if range.start < end
                || !matches!(
                    def.kind(),
                    DefinitionKind::Function | DefinitionKind::Method
                )
            {
                continue;
            }
            gaps.push(&src[end..range.start]);
            end = range.end;
            functions.push(&src[range]);
        }
        gaps.push(&src[end..]);
        (functions, gaps)
    };
    let (mut old, old_gaps) = parts(Side::Before);
    if old.len() < 2 {
        return false;
    }
    let (mut new, new_gaps) = parts(Side::After);
    if old == new || old_gaps != new_gaps {
        return false;
    }
    old.sort_unstable();
    new.sort_unstable();
    old == new
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn badge(path: &str, old: &str, new: &str) -> Option<ChangeBadge> {
        let diff = Diff::from_texts(old, new, Path::new(path), Path::new(path));
        classify_change(path, old, new, &diff)
    }

    #[test]
    fn component_changes_are_confined_to_one_kind_of_block() {
        let old = "<template><p>Hello</p></template>\n<script>let x = 1</script>\n<style>p {color:red}</style>";
        for path in ["App.vue", "App.svelte"] {
            assert_eq!(
                badge(path, old, &old.replace("red", "blue")),
                Some(ChangeBadge::StylesOnly)
            );
            assert_eq!(
                badge(path, old, &old.replace("red", "blue").replace('1', "2")),
                None
            );
        }
        assert_eq!(
            badge("App.vue", old, &old.replace("Hello", "Hi")),
            Some(ChangeBadge::TemplateOnly)
        );
    }

    #[test]
    fn compares_package_dependencies() {
        let old = r#"{"dependencies":{"a":"1"},"version":"1"}"#;
        assert_eq!(
            badge("web/package.json", old, &old.replacen('1', "2", 1)),
            Some(ChangeBadge::VersionsOnly)
        );
        assert_eq!(badge("package.json", old, &old.replace('1', "2")), None);
        assert_eq!(
            badge("package.json", "{}", old),
            Some(ChangeBadge::NewDependency)
        );
        assert_eq!(badge("package.json", old, "{}"), None);
        assert_eq!(
            badge(
                "package.json",
                old,
                &old.replace("dependencies", "devDependencies")
            ),
            None
        );
        assert_eq!(badge("package.json", "[]", old), None);
    }

    #[test]
    fn only_unchanged_functions_can_move() {
        let a = "function a() { return 1; }\n";
        let b = "function b() { return 2; }\n";
        let old = format!("{a}{b}");
        let new = format!("{b}{a}");
        assert_eq!(badge("app.ts", &old, &new), Some(ChangeBadge::MovesOnly));
        assert_eq!(badge("app.ts", &old, &new.replace('1', "3")), None);
    }
}
