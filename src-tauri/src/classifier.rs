use std::collections::HashSet;
use std::path::Path;

use omnidiff::{DefinitionKind, Diff, Language, Operation, Preset, Side};
use similar::{ChangeTag, TextDiff};

use crate::models::{
    ChangedDefinitionSummary, DiffSide, FileStatus, MechanicalCategory, MechanicalSummary,
};

pub fn extract_changed_definitions(diff: &Diff) -> Vec<ChangedDefinitionSummary> {
    if !diff.is_structural() {
        return Vec::new();
    }
    diff.changed_definitions()
        .map(|change| {
            let def = change.definition();
            let side = if change.after().is_some() {
                DiffSide::After
            } else {
                DiffSide::Before
            };
            ChangedDefinitionSummary {
                kind: change.definition_kind().as_str().to_string(),
                change_kind: change.kind().as_str().to_string(),
                name: def.name().to_string(),
                qualified_name: change.qualified_name().to_string(),
                before_name: change.before().map(|b| b.name().to_string()),
                line: Some(def.name_span().start.row + 1),
                side: Some(side),
            }
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ImportLanguage {
    JsLike,
    Rust,
    Python,
    Go,
    CCpp,
    CSharp,
    JavaKotlinScala,
    SwiftDart,
    Ruby,
    Php,
}

fn import_language_for_path(path: &str) -> Option<ImportLanguage> {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())?
        .to_ascii_lowercase();
    match ext.as_str() {
        "js" | "jsx" | "ts" | "tsx" | "mjs" | "cjs" | "mts" | "cts" | "vue" | "svelte" => {
            Some(ImportLanguage::JsLike)
        }
        "rs" => Some(ImportLanguage::Rust),
        "py" => Some(ImportLanguage::Python),
        "go" => Some(ImportLanguage::Go),
        "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" => Some(ImportLanguage::CCpp),
        "cs" => Some(ImportLanguage::CSharp),
        "java" | "kt" | "kts" | "scala" => Some(ImportLanguage::JavaKotlinScala),
        "swift" | "dart" => Some(ImportLanguage::SwiftDart),
        "rb" => Some(ImportLanguage::Ruby),
        "php" => Some(ImportLanguage::Php),
        _ => None,
    }
}

fn is_import_statement_line_for_lang(lang: ImportLanguage, line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() {
        return false;
    }
    match lang {
        ImportLanguage::JsLike => {
            t.starts_with("import ")
                || t.starts_with("import{")
                || t.starts_with("export {")
                || t.starts_with("export type {")
                || t.starts_with("export * from ")
                || t.starts_with("export type * from ")
        }
        ImportLanguage::Python => {
            t.starts_with("import ") || (t.starts_with("from ") && t.contains(" import "))
        }
        ImportLanguage::Rust => {
            t.starts_with("use ")
                || t.starts_with("pub use ")
                || t.starts_with("pub(crate) use ")
                || t.starts_with("pub(super) use ")
                || t.starts_with("extern crate ")
        }
        ImportLanguage::Go => {
            t.starts_with("import ") || t.starts_with("import (") || t.starts_with("package ")
        }
        ImportLanguage::CCpp => t.starts_with("#include "),
        ImportLanguage::CSharp => {
            if t.starts_with("await using ")
                || t.starts_with("using (")
                || t.starts_with("using(")
                || t.starts_with("using var ")
                || t.contains('{')
            {
                return false;
            }
            t.starts_with("using ") || t.starts_with("global using ")
        }
        ImportLanguage::JavaKotlinScala => t.starts_with("import ") || t.starts_with("package "),
        ImportLanguage::SwiftDart => t.starts_with("import "),
        ImportLanguage::Ruby => t.starts_with("require ") || t.starts_with("require_relative "),
        ImportLanguage::Php => t.starts_with("use "),
    }
}

fn strip_trailing_line_comment(lang: ImportLanguage, line: &str) -> &str {
    let allow_slash_slash = matches!(
        lang,
        ImportLanguage::JsLike
            | ImportLanguage::Rust
            | ImportLanguage::Go
            | ImportLanguage::CCpp
            | ImportLanguage::CSharp
            | ImportLanguage::JavaKotlinScala
            | ImportLanguage::SwiftDart
            | ImportLanguage::Php
    );
    let allow_hash = matches!(
        lang,
        ImportLanguage::Python | ImportLanguage::Ruby | ImportLanguage::Php
    );
    let allow_backtick = matches!(lang, ImportLanguage::JsLike | ImportLanguage::Go);
    let bytes = line.as_bytes();
    let mut quote: Option<u8> = None;
    let mut escaped = false;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        if b == b'\'' || b == b'"' || (allow_backtick && b == b'`') {
            quote = Some(b);
            i += 1;
            continue;
        }
        if allow_slash_slash && b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            return &line[..i];
        }
        if allow_hash && b == b'#' {
            return &line[..i];
        }
        i += 1;
    }
    line
}

fn update_delimiter_depth(
    lang: ImportLanguage,
    code: &str,
    brace_depth: &mut i32,
    paren_depth: &mut i32,
) {
    let allow_backtick = matches!(lang, ImportLanguage::JsLike | ImportLanguage::Go);
    let bytes = code.as_bytes();
    let mut quote: Option<u8> = None;
    let mut escaped = false;
    for &b in bytes {
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == q {
                quote = None;
            }
            continue;
        }
        match b {
            b'\'' | b'"' => quote = Some(b),
            b'`' if allow_backtick => quote = Some(b),
            b'{' => *brace_depth += 1,
            b'}' => *brace_depth = (*brace_depth - 1).max(0),
            b'(' => *paren_depth += 1,
            b')' => *paren_depth = (*paren_depth - 1).max(0),
            _ => {}
        }
    }
}

/// Computes which 0-based lines in `text` belong to import/export/use blocks for `path`.
pub fn compute_import_line_mask_for_path(path: &str, text: &str) -> Vec<bool> {
    let lines: Vec<&str> = text.lines().collect();
    let mut mask = vec![false; lines.len()];
    let Some(lang) = import_language_for_path(path) else {
        return mask;
    };

    let supports_multiline = matches!(
        lang,
        ImportLanguage::JsLike | ImportLanguage::Rust | ImportLanguage::Python | ImportLanguage::Go
    );
    let mut in_multiline_import = false;
    let mut in_go_import_paren = false;
    let mut brace_depth = 0i32;
    let mut paren_depth = 0i32;

    for (idx, line) in lines.iter().enumerate() {
        let code = strip_trailing_line_comment(lang, line).trim();

        if in_go_import_paren {
            mask[idx] = true;
            update_delimiter_depth(lang, code, &mut brace_depth, &mut paren_depth);
            if paren_depth <= 0 {
                in_go_import_paren = false;
                paren_depth = 0;
                brace_depth = 0;
            }
            continue;
        }

        if in_multiline_import {
            mask[idx] = true;
            update_delimiter_depth(lang, code, &mut brace_depth, &mut paren_depth);
            if brace_depth <= 0 && paren_depth <= 0 {
                in_multiline_import = false;
                brace_depth = 0;
                paren_depth = 0;
            }
            continue;
        }

        if lang == ImportLanguage::Go && code.starts_with("import (") {
            mask[idx] = true;
            brace_depth = 0;
            paren_depth = 0;
            update_delimiter_depth(lang, code, &mut brace_depth, &mut paren_depth);
            if paren_depth > 0 {
                in_go_import_paren = true;
            }
            continue;
        }

        if is_import_statement_line_for_lang(lang, code) {
            mask[idx] = true;
            if supports_multiline {
                brace_depth = 0;
                paren_depth = 0;
                update_delimiter_depth(lang, code, &mut brace_depth, &mut paren_depth);
                if brace_depth > 0 || paren_depth > 0 {
                    in_multiline_import = true;
                }
            }
        }
    }
    mask
}

fn is_keyword_or_literal(text: &str) -> bool {
    matches!(
        text,
        "true"
            | "false"
            | "null"
            | "undefined"
            | "None"
            | "True"
            | "False"
            | "nil"
            | "NaN"
            | "Infinity"
            | "break"
            | "continue"
            | "return"
            | "yield"
            | "await"
            | "async"
            | "and"
            | "or"
            | "not"
            | "in"
            | "is"
            | "const"
            | "let"
            | "var"
            | "mut"
            | "pub"
            | "fn"
            | "def"
            | "class"
            | "struct"
            | "enum"
            | "if"
            | "else"
            | "for"
            | "while"
            | "match"
            | "switch"
            | "case"
            | "default"
            | "try"
            | "catch"
            | "throw"
            | "public"
            | "private"
            | "protected"
            | "static"
            | "readonly"
            | "import"
            | "export"
            | "from"
            | "as"
            | "new"
            | "delete"
            | "typeof"
            | "void"
            | "this"
            | "self"
            | "super"
    )
}

fn is_valid_identifier(text: &str) -> bool {
    let mut chars = text.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_' || first == '$') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
}

fn definition_kind_key(kind: DefinitionKind) -> &'static str {
    match kind {
        DefinitionKind::Function => "function",
        DefinitionKind::Method => "method",
        DefinitionKind::Struct => "struct",
        DefinitionKind::Enum => "enum",
        DefinitionKind::Class => "class",
        DefinitionKind::Interface => "interface",
        DefinitionKind::Trait => "trait",
        DefinitionKind::TypeAlias => "typeAlias",
        DefinitionKind::Constant => "constant",
        DefinitionKind::Variable => "variable",
        DefinitionKind::Module => "module",
        DefinitionKind::Macro => "macro",
        _ => "symbol",
    }
}

fn count_changed_lines(before: &str, after: &str) -> usize {
    TextDiff::from_lines(before, after)
        .iter_all_changes()
        .filter(|c| c.tag() != ChangeTag::Equal)
        .count()
}

fn is_js_ts_language(lang: Language) -> bool {
    matches!(
        lang,
        Language::JavaScript | Language::TypeScript | Language::TSX
    )
}

fn is_markdown_path(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| matches!(ext.to_ascii_lowercase().as_str(), "md" | "markdown"))
}

fn prev_non_ws_char(src: &str, byte_pos: usize) -> Option<(usize, char)> {
    let prefix = src.get(..byte_pos)?;
    prefix.char_indices().rev().find(|(_, c)| !c.is_whitespace())
}

fn next_non_ws_char(src: &str, byte_pos: usize) -> Option<(usize, char)> {
    let suffix = src.get(byte_pos..)?;
    suffix
        .char_indices()
        .find(|(_, c)| !c.is_whitespace())
        .map(|(rel, c)| (byte_pos + rel, c))
}

fn trailing_ascii_ident(s: &str) -> &str {
    let trimmed = s.trim_end();
    let bytes = trimmed.as_bytes();
    let mut start = bytes.len();
    while start > 0 {
        let b = bytes[start - 1];
        if b.is_ascii_alphanumeric() || b == b'_' || b == b'$' {
            start -= 1;
        } else {
            break;
        }
    }
    &trimmed[start..]
}

fn is_control_header_close_paren(src: &str, close_paren_pos: usize) -> bool {
    let prefix = match src.get(..=close_paren_pos) {
        Some(p) => p,
        None => return false,
    };
    let mut depth = 0i32;
    let mut open_pos = None;
    for (idx, ch) in prefix.char_indices().rev() {
        match ch {
            ')' => depth += 1,
            '(' => {
                depth -= 1;
                if depth == 0 {
                    open_pos = Some(idx);
                    break;
                }
            }
            _ => {}
        }
    }
    let Some(open_idx) = open_pos else {
        return false;
    };
    let before_open = src[..open_idx].trim_end();
    let word = trailing_ascii_ident(before_open);
    if matches!(word, "if" | "for" | "while") {
        return true;
    }
    if word == "await" {
        let before_await = &before_open[..before_open.len() - word.len()];
        if trailing_ascii_ident(before_await) == "for" {
            return true;
        }
    }
    false
}

fn is_safe_trailing_comma(src: &str, comma_pos: usize) -> bool {
    let next_ch = next_non_ws_char(src, comma_pos + 1).map(|(_, c)| c);
    let prev_ch = prev_non_ws_char(src, comma_pos).map(|(_, c)| c);
    matches!(next_ch, Some(')' | ']' | '}')) && !matches!(prev_ch, None | Some(',' | '(' | '[' | '{'))
}

fn is_safe_js_semicolon(src: &str, semi_pos: usize) -> bool {
    if let Some((prev_pos, prev_ch)) = prev_non_ws_char(src, semi_pos) {
        if matches!(prev_ch, ';' | '{') {
            return false;
        }
        if prev_ch == ')' && is_control_header_close_paren(src, prev_pos) {
            return false;
        }
    } else {
        return false;
    }

    // Require `;` followed only by horizontal whitespace before newline/EOF or `}`
    let rest = &src[semi_pos + 1..];
    for ch in rest.chars() {
        match ch {
            ' ' | '\t' | '\r' => continue,
            '\n' | '}' => return true,
            _ => return false,
        }
    }
    true
}

fn is_safe_formatting_span(src: &str, range: std::ops::Range<usize>, allow_semicolon: bool) -> bool {
    let Some(slice) = src.get(range.clone()) else {
        return false;
    };
    for (rel_idx, ch) in slice.char_indices() {
        if ch.is_whitespace() {
            continue;
        }
        let abs_pos = range.start + rel_idx;
        match ch {
            ',' => {
                if !is_safe_trailing_comma(src, abs_pos) {
                    return false;
                }
            }
            ';' if allow_semicolon => {
                if !is_safe_js_semicolon(src, abs_pos) {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

fn is_formatting_only_text_structural(
    before: &str,
    after: &str,
    allow_comma: bool,
    allow_semicolon: bool,
) -> bool {
    let mut b_iter = before
        .char_indices()
        .filter(|(_, c)| !c.is_whitespace())
        .peekable();
    let mut a_iter = after
        .char_indices()
        .filter(|(_, c)| !c.is_whitespace())
        .peekable();

    loop {
        match (b_iter.peek().copied(), a_iter.peek().copied()) {
            (None, None) => return true,
            (Some((_, bc)), Some((_, ac))) if bc == ac => {
                b_iter.next();
                a_iter.next();
            }
            (Some((bi, ',')), _) if allow_comma && is_safe_trailing_comma(before, bi) => {
                b_iter.next();
            }
            (_, Some((ai, ','))) if allow_comma && is_safe_trailing_comma(after, ai) => {
                a_iter.next();
            }
            (Some((bi, ';')), _) if allow_semicolon && is_safe_js_semicolon(before, bi) => {
                b_iter.next();
            }
            (_, Some((ai, ';'))) if allow_semicolon && is_safe_js_semicolon(after, ai) => {
                a_iter.next();
            }
            _ => return false,
        }
    }
}

fn is_formatting_only_non_structural(path: &str, before: &str, after: &str) -> bool {
    if is_markdown_path(path) {
        return false;
    }
    let before_lines: Vec<&str> = before.split('\n').collect();
    let after_lines: Vec<&str> = after.split('\n').collect();
    if before_lines.len() != after_lines.len() {
        return false;
    }
    before_lines
        .iter()
        .zip(after_lines.iter())
        .all(|(b, a)| b.trim_end_matches([' ', '\t', '\r']) == a.trim_end_matches([' ', '\t', '\r']))
}

fn has_asi_newline_boundary_change(before: &str, after: &str) -> bool {
    let count_asi_nl = |s: &str| -> usize {
        let mut count = 0usize;
        for line in s.lines() {
            if matches!(
                trailing_ascii_ident(line),
                "return" | "throw" | "break" | "continue" | "yield"
            ) {
                count += 1;
            }
        }
        count
    };
    count_asi_nl(before) != count_asi_nl(after)
}

fn check_formatting_only(
    path: &str,
    before: &str,
    after: &str,
    diff: &Diff,
    before_minimal: &[omnidiff::TextChange],
    after_minimal: &[omnidiff::TextChange],
) -> bool {
    if is_markdown_path(path) || diff.language() == Language::MarkDown {
        return false;
    }

    if !diff.is_structural()
        || matches!(diff.language(), Language::YAML | Language::ShellScript)
    {
        return is_formatting_only_non_structural(path, before, after);
    }

    if diff
        .changed_definitions()
        .any(|d| d.is_renamed() || d.is_moved() || !d.is_modified())
    {
        return false;
    }

    let lang = diff.language();
    if lang == Language::Python {
        return before_minimal.is_empty()
            && after_minimal.is_empty()
            && is_formatting_only_text_structural(before, after, false, false);
    }

    let allow_semicolon = is_js_ts_language(lang);
    if allow_semicolon && has_asi_newline_boundary_change(before, after) {
        return false;
    }

    let check_span = |src: &str, other_src: &str, c: &omnidiff::TextChange| -> bool {
        match c.operation {
            Operation::Insert | Operation::Delete => {
                is_safe_formatting_span(src, c.span.bytes.clone(), allow_semicolon)
            }
            Operation::Move => {
                // omnidiff can emit Move when a block is line-wrapped (e.g. `{ return a; }` -> multiline).
                // Allow Move only when its text is preserved inside `other` and overall stripped text matches.
                let Some(other) = c.other.as_ref() else {
                    return false;
                };
                let Some(src_slice) = src.get(c.span.bytes.clone()) else {
                    return false;
                };
                let Some(other_slice) = other_src.get(other.bytes.clone()) else {
                    return false;
                };
                let strip = |s: &str| -> String {
                    s.chars()
                        .filter(|ch| {
                            !ch.is_whitespace()
                                && *ch != ','
                                && !(allow_semicolon && *ch == ';')
                        })
                        .collect()
                };
                let s1 = strip(src_slice);
                let s2 = strip(other_slice);
                !s1.is_empty() && (s1 == s2 || s2.contains(&s1) || s1.contains(&s2))
            }
            _ => false,
        }
    };

    let spans_safe = before_minimal
        .iter()
        .all(|c| check_span(before, after, c))
        && after_minimal.iter().all(|c| check_span(after, before, c));

    spans_safe && is_formatting_only_text_structural(before, after, true, allow_semicolon)
}

fn is_comment_node_kind(kind: &str) -> bool {
    omnidiff::diff::nodes::is_comment(kind)
        || matches!(kind, "multiline_comment" | "doc_comment" | "Comment")
}

fn unquote_attr_value(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    }
}

fn embedded_block_language(
    element_kind: &str,
    lang_attr: Option<&str>,
    type_attr: Option<&str>,
) -> Option<Language> {
    let lang = lang_attr.map(|v| v.trim().to_ascii_lowercase());
    match element_kind {
        "script_element" => {
            if let Some(script_type) = type_attr
                .map(|v| v.trim().to_ascii_lowercase())
                .filter(|v| !v.is_empty())
            {
                let is_js_or_ts_type = matches!(
                    script_type.as_str(),
                    "module"
                        | "text/javascript"
                        | "application/javascript"
                        | "text/ecmascript"
                        | "application/ecmascript"
                        | "text/typescript"
                        | "application/typescript"
                );
                if !is_js_or_ts_type {
                    return None;
                }
            }
            match lang.as_deref() {
                None | Some("" | "js" | "javascript" | "jsx" | "mjs" | "cjs") => {
                    Some(Language::JavaScript)
                }
                Some("ts" | "typescript" | "mts" | "cts") => Some(Language::TypeScript),
                Some("tsx") => Some(Language::TSX),
                Some(_) => None,
            }
        }
        "style_element" => match lang.as_deref() {
            None | Some("" | "css" | "scss" | "postcss" | "less") => Some(Language::CSS),
            Some(_) => None,
        },
        _ => None,
    }
}

fn parse_for_comments(src: &str, lang: Language) -> Option<omnidiff::code::Code> {
    let code = omnidiff::code::Code::parse_only(src, &lang);
    if code.ast.is_some() {
        return Some(code);
    }
    // omnidiff enforces requires_clean_parse for Vue, so any parse error in <template>
    // drops the entire AST. HTML parses the same SFC tags (<script>/<style>/<!-- -->)
    // with local error recovery.
    if lang == Language::Vue {
        let html_code = omnidiff::code::Code::parse_only(src, &Language::HTML);
        if html_code.ast.is_some() {
            return Some(html_code);
        }
    }
    None
}

fn is_css_url_slash_false_positive(src: &str, start_byte: usize) -> bool {
    let before = &src.as_bytes()[..start_byte];
    if before.last() == Some(&b':') {
        return true;
    }
    let trimmed = before
        .iter()
        .rposition(|&b| !matches!(b, b' ' | b'\t'))
        .map_or(&[][..], |i| &before[..=i]);
    if let Some(before_paren) = trimmed.strip_suffix(b"(") {
        let len = before_paren.len();
        if len >= 3
            && before_paren[len - 3..].eq_ignore_ascii_case(b"url")
            && (len == 3 || !before_paren[len - 4].is_ascii_alphanumeric())
        {
            return true;
        }
    }
    false
}

fn collect_comment_ranges(
    code: &omnidiff::code::Code,
    lang: Language,
    base_offset: usize,
    out: &mut Vec<(usize, usize)>,
) {
    let Some(tree) = code.ast.as_ref() else {
        return;
    };
    let src = code.contents.as_str();
    let has_embedded_blocks = matches!(lang, Language::Vue | Language::HTML);
    let mut stack = vec![tree.root_node()];
    while let Some(node) = stack.pop() {
        if is_comment_node_kind(node.kind()) {
            if node.kind() == "js_comment"
                && is_css_url_slash_false_positive(src, node.start_byte())
            {
                continue;
            }
            out.push((base_offset + node.start_byte(), base_offset + node.end_byte()));
            continue;
        }
        if has_embedded_blocks && matches!(node.kind(), "script_element" | "style_element") {
            let mut lang_attr = None;
            let mut type_attr = None;
            let mut raw_range = None;

            let mut cursor = node.walk();
            for child in node.children(&mut cursor) {
                match child.kind() {
                    "start_tag" => {
                        let mut tag_cursor = child.walk();
                        for tag_child in child.children(&mut tag_cursor) {
                            if tag_child.kind() != "attribute" {
                                continue;
                            }
                            let mut attr_name = None;
                            let mut attr_value = None;
                            let mut attr_cursor = tag_child.walk();
                            for attr_child in tag_child.children(&mut attr_cursor) {
                                match attr_child.kind() {
                                    "attribute_name" => {
                                        attr_name = src.get(attr_child.byte_range());
                                    }
                                    "attribute_value" | "quoted_attribute_value" => {
                                        attr_value = src
                                            .get(attr_child.byte_range())
                                            .map(unquote_attr_value);
                                    }
                                    _ => {}
                                }
                            }
                            if let Some(name) = attr_name {
                                if name.eq_ignore_ascii_case("lang") {
                                    lang_attr = attr_value;
                                } else if name.eq_ignore_ascii_case("type") {
                                    type_attr = attr_value;
                                }
                            }
                        }
                    }
                    "raw_text" => {
                        raw_range = Some(child.byte_range());
                    }
                    _ => {}
                }
            }

            if let (Some(embedded_lang), Some(range)) = (
                embedded_block_language(node.kind(), lang_attr, type_attr),
                raw_range,
            ) && let Some(raw_src) = src.get(range.clone())
            {
                let sub_code = omnidiff::code::Code::parse_only(raw_src, &embedded_lang);
                collect_comment_ranges(&sub_code, embedded_lang, base_offset + range.start, out);
            }
            continue;
        }
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            stack.push(child);
        }
    }
}

fn has_possible_comment_marker(src: &str, lang: Language) -> bool {
    match lang {
        Language::Python
        | Language::Ruby
        | Language::ShellScript
        | Language::YAML
        | Language::Perl
        | Language::R
        | Language::Bazel => src.contains('#'),
        Language::HTML | Language::Vue => {
            src.contains("<!--") || src.contains("//") || src.contains("/*")
        }
        Language::XML => src.contains("<!--"),
        Language::CSS => src.contains("/*") || src.contains("//"),
        Language::LUA | Language::SQL => src.contains("--") || src.contains("/*"),
        Language::JavaScript
        | Language::TypeScript
        | Language::TSX
        | Language::Rust
        | Language::Go
        | Language::Java
        | Language::Kotlin
        | Language::Swift
        | Language::C
        | Language::CPP
        | Language::CSharp
        | Language::Dart
        | Language::Scala
        | Language::ProtoBuf => src.contains("//") || src.contains("/*"),
        Language::PHP => src.contains("//") || src.contains("/*") || src.contains('#'),
        _ => true,
    }
}

fn strip_comments_with_code(
    src: &str,
    lang: Language,
    preparsed: Option<&omnidiff::code::Code>,
) -> Option<String> {
    let owned_code;
    let code = match preparsed {
        Some(c) if c.ast.is_some() => c,
        _ => {
            owned_code = parse_for_comments(src, lang)?;
            &owned_code
        }
    };
    let mut comment_ranges: Vec<(usize, usize)> = Vec::new();
    collect_comment_ranges(code, lang, 0, &mut comment_ranges);
    if comment_ranges.is_empty() {
        return Some(src.to_string());
    }
    comment_ranges.sort_unstable_by_key(|&(start, _)| start);

    let bytes = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut prev = 0usize;
    for (start, end) in comment_ranges {
        let mut cut_start = start.max(prev);
        let mut cut_end = end.min(src.len()).max(cut_start);

        let line_start = bytes[..cut_start]
            .iter()
            .rposition(|&b| b == b'\n')
            .map_or(0, |i| i + 1);
        let only_ws_before = bytes[line_start..cut_start]
            .iter()
            .all(|&b| matches!(b, b' ' | b'\t'));

        let line_end_after = if cut_end > cut_start && bytes[cut_end - 1] == b'\n' {
            Some(cut_end)
        } else {
            let mut after_ws = cut_end;
            while after_ws < bytes.len() && matches!(bytes[after_ws], b' ' | b'\t') {
                after_ws += 1;
            }
            if after_ws < bytes.len() && bytes[after_ws] == b'\r' {
                if after_ws + 1 < bytes.len() && bytes[after_ws + 1] == b'\n' {
                    Some(after_ws + 2)
                } else {
                    Some(after_ws + 1)
                }
            } else if after_ws < bytes.len() && bytes[after_ws] == b'\n' {
                Some(after_ws + 1)
            } else if after_ws == bytes.len() {
                Some(after_ws)
            } else {
                None
            }
        };

        let needs_separator = if only_ws_before && let Some(le) = line_end_after {
            cut_start = line_start.max(prev);
            cut_end = le;
            false
        } else {
            while cut_start > prev && matches!(bytes[cut_start - 1], b' ' | b'\t') {
                cut_start -= 1;
            }
            cut_start > line_start
                && line_end_after.is_none()
                && cut_end < bytes.len()
                && !matches!(bytes[cut_end], b' ' | b'\t' | b'\r' | b'\n')
        };

        if cut_start > prev {
            out.push_str(&src[prev..cut_start]);
        }
        if needs_separator {
            out.push(' ');
        }
        prev = cut_end;
    }
    if prev < src.len() {
        out.push_str(&src[prev..]);
    }
    Some(out)
}

fn is_comments_only(
    status: FileStatus,
    before: &str,
    after: &str,
    diff: &Diff,
    parsed_codes: Option<(&omnidiff::code::Code, &omnidiff::code::Code)>,
) -> bool {
    if matches!(
        status,
        FileStatus::Added | FileStatus::Untracked | FileStatus::Deleted
    ) {
        return false;
    }

    let lang = diff.language();
    if !diff.is_structural() && lang != Language::Vue {
        return false;
    }

    if !has_possible_comment_marker(before, lang) && !has_possible_comment_marker(after, lang) {
        return false;
    }

    if diff
        .changed_definitions()
        .any(|d| d.is_renamed() || d.is_moved() || !d.is_modified())
    {
        return false;
    }

    let (before_code, after_code) = match parsed_codes {
        Some((b, a)) => (Some(b), Some(a)),
        None => (None, None),
    };

    matches!(
        (
            strip_comments_with_code(before, lang, before_code),
            strip_comments_with_code(after, lang, after_code)
        ),
        (Some(b), Some(a)) if b == a
    )
}

fn expand_to_identifier(source: &str, range: std::ops::Range<usize>) -> &str {
    let bytes = source.as_bytes();
    let is_ident_byte = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'$';
    let mut start = range.start.min(bytes.len());
    let mut end = range.end.min(bytes.len());
    while start > 0 && is_ident_byte(bytes[start - 1]) {
        start -= 1;
    }
    while end < bytes.len() && is_ident_byte(bytes[end]) {
        end += 1;
    }
    source.get(start..end).unwrap_or("").trim()
}

fn is_type_only_line(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() {
        return true;
    }
    t.starts_with("interface ")
        || t.starts_with("export interface ")
        || t.starts_with("type ")
        || t.starts_with("export type ")
        || t.starts_with("import type ")
        || t.starts_with("declare ")
        || t.starts_with("export declare ")
}

fn is_type_span_text(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() {
        return true;
    }
    t.starts_with(':')
        || t.starts_with("->")
        || t.starts_with("as ")
        || t.starts_with("satisfies ")
        || (t.starts_with('<') && t.ends_with('>'))
        || t == "readonly"
        || t == "type"
}

fn strip_simple_type_annotations(line: &str) -> String {
    // Conservative stripper for inline TS/Python annotations (`: Type`, `-> Type`, `as Type`).
    // Only used when omnidiff already confirmed structural changes are small.
    let mut out = String::with_capacity(line.len());
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == ':' && i + 1 < chars.len() && chars[i + 1] == ' ' {
            // Skip until `,`, `)`, `=`, `{`, `;` (balanced brackets)
            let mut j = i + 1;
            let mut depth = 0i32;
            while j < chars.len() {
                match chars[j] {
                    '<' | '(' | '[' | '{' => depth += 1,
                    '>' | ')' | ']' | '}' => {
                        if depth == 0 {
                            break;
                        }
                        depth -= 1;
                    }
                    ',' | '=' | ';' if depth == 0 => break,
                    _ => {}
                }
                j += 1;
            }
            i = j;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn check_types_only(before: &str, after: &str, diff: &Diff) -> Option<usize> {
    let lang = diff.language();
    let is_typed_lang = matches!(
        lang,
        Language::TypeScript
            | Language::TSX
            | Language::Python
            | Language::Rust
            | Language::Go
            | Language::Java
            | Language::Kotlin
            | Language::Swift
            | Language::CSharp
    );
    if !is_typed_lang || !diff.is_structural() {
        return None;
    }

    let before_ranges = diff.ranges(Side::Before, Preset::Minimal);
    let after_ranges = diff.ranges(Side::After, Preset::Minimal);
    if before_ranges.is_empty() && after_ranges.is_empty() {
        return None;
    }
    if before_ranges.iter().any(|r| r.operation == Operation::Move)
        || after_ranges.iter().any(|r| r.operation == Operation::Move)
    {
        return None;
    }

    let changed_defs: Vec<_> = diff.changed_definitions().collect();
    let before_lines: Vec<&str> = before.lines().collect();
    let after_lines: Vec<&str> = after.lines().collect();

    // Case A: Only TypeScript/Python interface or type alias definitions changed
    if !changed_defs.is_empty()
        && matches!(lang, Language::TypeScript | Language::TSX)
        && changed_defs.iter().all(|c| {
            matches!(
                c.definition_kind(),
                DefinitionKind::Interface | DefinitionKind::TypeAlias
            )
        })
    {
        // Ensure no minimal changes exist outside those type definitions or type-only lines
        let all_in_types = before_ranges.iter().all(|r| {
            let line = before_lines.get(r.span.start.row).copied().unwrap_or("");
            is_type_only_line(line)
                || changed_defs.iter().any(|d| {
                    d.before().is_some_and(|def| {
                        r.span.bytes.start >= def.span().bytes.start
                            && r.span.bytes.end <= def.span().bytes.end
                    })
                })
        }) && after_ranges.iter().all(|r| {
            let line = after_lines.get(r.span.start.row).copied().unwrap_or("");
            is_type_only_line(line)
                || changed_defs.iter().any(|d| {
                    d.after().is_some_and(|def| {
                        r.span.bytes.start >= def.span().bytes.start
                            && r.span.bytes.end <= def.span().bytes.end
                    })
                })
        });
        if all_in_types {
            return Some(before_ranges.len().max(after_ranges.len()));
        }
    }

    // Case B: Inline type annotations added/updated/deleted (e.g., `: string`, `-> int`, `as Foo`)
    let before_ok = before_ranges.iter().all(|r| {
        let slice = before.get(r.span.bytes.clone()).unwrap_or("");
        is_type_span_text(slice)
            || before_lines
                .get(r.span.start.row)
                .copied()
                .is_some_and(is_type_only_line)
    });
    let after_ok = after_ranges.iter().all(|r| {
        let slice = after.get(r.span.bytes.clone()).unwrap_or("");
        is_type_span_text(slice)
            || after_lines
                .get(r.span.start.row)
                .copied()
                .is_some_and(is_type_only_line)
    });

    if before_ok && after_ok {
        // Double check that stripping type annotations on lines keeps executable code equivalent
        // (preserving leading indentation for Python where indentation is semantic).
        let normalize_line = |l: &str| -> String {
            let stripped = strip_simple_type_annotations(l);
            if lang == Language::Python {
                let indent: String = l.chars().take_while(|c| c.is_whitespace()).collect();
                format!("{indent}{stripped}")
            } else {
                stripped
            }
        };
        let b_stripped: Vec<String> = before
            .lines()
            .filter(|l| !is_type_only_line(l))
            .map(normalize_line)
            .collect();
        let a_stripped: Vec<String> = after
            .lines()
            .filter(|l| !is_type_only_line(l))
            .map(normalize_line)
            .collect();
        if b_stripped == a_stripped {
            return Some(before_ranges.len().max(after_ranges.len()));
        }
    }

    None
}

pub fn classify_mechanical(
    status: FileStatus,
    old_path: Option<&str>,
    new_path: &str,
    before: &str,
    after: &str,
    diff: &Diff,
) -> Option<MechanicalSummary> {
    classify_mechanical_with_code(status, old_path, new_path, before, after, diff, None)
}

pub fn classify_mechanical_with_code(
    status: FileStatus,
    old_path: Option<&str>,
    new_path: &str,
    before: &str,
    after: &str,
    diff: &Diff,
    parsed_codes: Option<(&omnidiff::code::Code, &omnidiff::code::Code)>,
) -> Option<MechanicalSummary> {
    // 1. Pure file rename (no content changes)
    if status == FileStatus::Renamed && before == after {
        return Some(MechanicalSummary::pure_file_rename(
            old_path.unwrap_or(new_path),
            new_path,
        ));
    }

    if before == after {
        return None;
    }

    let before_minimal = diff.ranges(Side::Before, Preset::Minimal);
    let after_minimal = diff.ranges(Side::After, Preset::Minimal);

    // 2. Formatting only (whitespace, line wraps, or safe formatting punctuation)
    if check_formatting_only(new_path, before, after, diff, &before_minimal, &after_minimal) {
        let changed_lines = count_changed_lines(before, after);
        return Some(MechanicalSummary {
            category: MechanicalCategory::FormattingOnly,
            headline: format!("Formatting only ({changed_lines} lines)"),
            details: Some("Only whitespace, indentation, or line breaks changed".to_string()),
            occurrences: Some(changed_lines),
            old_symbol: None,
            new_symbol: None,
            symbol_kind: None,
            imports_added: None,
            imports_removed: None,
        });
    }

    // 3. Comments only
    if is_comments_only(status, before, after, diff, parsed_codes) {
        let changed_lines = count_changed_lines(before, after);
        return Some(MechanicalSummary {
            category: MechanicalCategory::CommentsOnly,
            headline: format!("Comments only ({changed_lines} lines)"),
            details: Some("Only comments changed without code changes".to_string()),
            occurrences: Some(changed_lines),
            old_symbol: None,
            new_symbol: None,
            symbol_kind: None,
            imports_added: None,
            imports_removed: None,
        });
    }

    // 4. Imports only
    let before_mask = compute_import_line_mask_for_path(new_path, before);
    let after_mask = compute_import_line_mask_for_path(new_path, after);
    let line_diff = TextDiff::from_lines(before, after);
    let mut imports_added = 0usize;
    let mut imports_removed = 0usize;
    let mut all_changes_in_imports = true;
    let mut has_non_blank_change = false;

    for change in line_diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Equal => {}
            ChangeTag::Delete => {
                let text = change.value().trim();
                if text.is_empty() {
                    continue;
                }
                has_non_blank_change = true;
                let idx = change.old_index().unwrap_or(0);
                if before_mask.get(idx).copied().unwrap_or(false) {
                    imports_removed += 1;
                } else {
                    all_changes_in_imports = false;
                    break;
                }
            }
            ChangeTag::Insert => {
                let text = change.value().trim();
                if text.is_empty() {
                    continue;
                }
                has_non_blank_change = true;
                let idx = change.new_index().unwrap_or(0);
                if after_mask.get(idx).copied().unwrap_or(false) {
                    imports_added += 1;
                } else {
                    all_changes_in_imports = false;
                    break;
                }
            }
        }
    }

    if (!diff.is_structural() || diff.changed_definitions().next().is_none())
        && has_non_blank_change
        && all_changes_in_imports
        && (imports_added > 0 || imports_removed > 0)
    {
        return Some(MechanicalSummary {
            category: MechanicalCategory::ImportsOnly,
            headline: format!("Imports updated: +{imports_added} -{imports_removed}"),
            details: Some("Only import/export statements changed".to_string()),
            occurrences: Some(imports_added + imports_removed),
            old_symbol: None,
            new_symbol: None,
            symbol_kind: None,
            imports_added: Some(imports_added),
            imports_removed: Some(imports_removed),
        });
    }

    // 5. Symbol rename or identifier replacement
    if diff.is_structural()
        && !before_minimal.is_empty()
        && before_minimal.len() == after_minimal.len()
        && before_minimal.iter().all(|c| c.operation == Operation::Update)
        && after_minimal.iter().all(|c| c.operation == Operation::Update)
    {
        let mut old_tokens = HashSet::new();
        let mut new_tokens = HashSet::new();
        let mut all_identifiers = true;

        for (b_change, a_change) in before_minimal.iter().zip(after_minimal.iter()) {
            let old_tok = expand_to_identifier(before, b_change.span.bytes.clone());
            let new_tok = expand_to_identifier(after, a_change.span.bytes.clone());
            if !is_valid_identifier(old_tok)
                || !is_valid_identifier(new_tok)
                || is_keyword_or_literal(old_tok)
                || is_keyword_or_literal(new_tok)
                || old_tok == new_tok
            {
                all_identifiers = false;
                break;
            }
            old_tokens.insert(old_tok.to_string());
            new_tokens.insert(new_tok.to_string());
        }

        if all_identifiers && old_tokens.len() == 1 && new_tokens.len() == 1 {
            let old_sym = old_tokens.into_iter().next().unwrap();
            let new_sym = new_tokens.into_iter().next().unwrap();
            let occurrences = after_minimal.len();

            let renamed_def_kind = diff
                .changed_definitions()
                .find(|d| {
                    d.is_renamed()
                        && d.before().is_some_and(|b| b.name() == old_sym)
                        && d.after().is_some_and(|a| a.name() == new_sym)
                })
                .map(|d| d.definition_kind())
                .or_else(|| {
                    diff.definitions_of(Side::Before)
                        .iter()
                        .find(|b| b.name() == old_sym)
                        .and_then(|b| {
                            diff.definitions_of(Side::After)
                                .iter()
                                .find(|a| a.name() == new_sym && a.kind() == b.kind())
                                .map(|a| a.kind())
                        })
                });

            if let Some(def_kind) = renamed_def_kind {
                let kind_key = definition_kind_key(def_kind);
                let kind_label = if kind_key == "typeAlias" { "type" } else { kind_key };
                return Some(MechanicalSummary {
                    category: MechanicalCategory::SymbolRename,
                    headline: format!(
                        "Renamed {kind_label} `{old_sym}` → `{new_sym}`, {occurrences} occurrences"
                    ),
                    details: Some("Only symbol name changed without logic changes".to_string()),
                    occurrences: Some(occurrences),
                    old_symbol: Some(old_sym),
                    new_symbol: Some(new_sym),
                    symbol_kind: Some(kind_key.to_string()),
                    imports_added: None,
                    imports_removed: None,
                });
            }

            return Some(MechanicalSummary {
                category: MechanicalCategory::IdentifierReplace,
                headline: format!("Replaced identifier `{old_sym}` → `{new_sym}`, {occurrences} occurrences"),
                details: Some("Only references to the identifier were updated in this file".to_string()),
                occurrences: Some(occurrences),
                old_symbol: Some(old_sym),
                new_symbol: Some(new_sym),
                symbol_kind: None,
                imports_added: None,
                imports_removed: None,
            });
        }
    }

    // 6. Types only
    if let Some(type_changes) = check_types_only(before, after, diff) {
        return Some(MechanicalSummary {
            category: MechanicalCategory::TypesOnly,
            headline: format!("Types only ({type_changes} changes)"),
            details: Some("Only type annotations or type declarations changed".to_string()),
            occurrences: Some(type_changes),
            old_symbol: None,
            new_symbol: None,
            symbol_kind: None,
            imports_added: None,
            imports_removed: None,
        });
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn run_classify(status: FileStatus, old_p: Option<&str>, path: &str, before: &str, after: &str) -> Option<MechanicalSummary> {
        let diff = Diff::from_texts(before, after, Path::new(old_p.unwrap_or(path)), Path::new(path));
        classify_mechanical(status, old_p, path, before, after, &diff)
    }

    #[test]
    fn classifies_pure_rename() {
        let res = run_classify(FileStatus::Renamed, Some("a.ts"), "b.ts", "const x = 1;\n", "const x = 1;\n").unwrap();
        assert_eq!(res.category, MechanicalCategory::PureFileRename);

        let legacy: MechanicalCategory = serde_json::from_str("\"pureRename\"").unwrap();
        assert_eq!(legacy, MechanicalCategory::PureFileRename);
    }

    #[test]
    fn extracts_changed_definitions_with_line_and_side() {
        let before = "function keep() {\n  return 1;\n}\n\nfunction oldFn() {\n  return 2;\n}\n";
        let after = "function keep() {\n  return 1;\n}\n\nfunction newFn() {\n  return 3;\n}\n";
        let diff = Diff::from_texts(before, after, Path::new("mod.ts"), Path::new("mod.ts"));
        let defs = extract_changed_definitions(&diff);
        let added = defs.iter().find(|d| d.name == "newFn").unwrap();
        assert_eq!(added.line, Some(5));
        assert_eq!(added.side, Some(DiffSide::After));
        let removed = defs.iter().find(|d| d.name == "oldFn").unwrap();
        assert_eq!(removed.line, Some(5));
        assert_eq!(removed.side, Some(DiffSide::Before));
    }

    #[test]
    fn classifies_formatting_only() {
        let before = "function add(a: number, b: number) { return a + b; }\n";
        let after = "function add(\n  a: number,\n  b: number,\n) {\n  return a + b;\n}\n";
        let res = run_classify(FileStatus::Modified, None, "math.ts", before, after).unwrap();
        assert_eq!(res.category, MechanicalCategory::FormattingOnly);
    }

    #[test]
    fn classifies_imports_only() {
        let before = "import { a } from './a';\n\nexport const x = a();\n";
        let after = "import { a } from './a';\nimport { b } from './b';\n\nexport const x = a();\n";
        let res = run_classify(FileStatus::Modified, None, "app.ts", before, after).unwrap();
        assert_eq!(res.category, MechanicalCategory::ImportsOnly);
        assert_eq!(res.imports_added, Some(1));
        assert_eq!(res.imports_removed, Some(0));
    }

    #[test]
    fn classifies_symbol_rename_and_identifier_replace() {
        let before = "function parseConfig() { return 1; }\nconst a = parseConfig();\n";
        let after = "function loadConfig() { return 1; }\nconst a = loadConfig();\n";
        let res = run_classify(FileStatus::Modified, None, "cfg.ts", before, after).unwrap();
        assert_eq!(res.category, MechanicalCategory::SymbolRename);
        assert_eq!(res.old_symbol.as_deref(), Some("parseConfig"));
        assert_eq!(res.new_symbol.as_deref(), Some("loadConfig"));

        let call_before = "const x = parseConfig();\nconst y = parseConfig();\n";
        let call_after = "const x = loadConfig();\nconst y = loadConfig();\n";
        let call_res = run_classify(FileStatus::Modified, None, "use.ts", call_before, call_after).unwrap();
        assert_eq!(call_res.category, MechanicalCategory::IdentifierReplace);
    }

    #[test]
    fn classifies_types_only() {
        let before = "export interface User {\n  id: string;\n}\nexport const ok = true;\n";
        let after = "export interface User {\n  id: string;\n  name: string;\n}\nexport const ok = true;\n";
        let res = run_classify(FileStatus::Modified, None, "types.ts", before, after).unwrap();
        assert_eq!(res.category, MechanicalCategory::TypesOnly);
    }

    #[test]
    fn does_not_misclassify_logic_change() {
        let before = "function sum(a: number, b: number) {\n  return a + b;\n}\n";
        let after = "function sum(a: number, b: number) {\n  return a * b + 1;\n}\n";
        let res = run_classify(FileStatus::Modified, None, "sum.ts", before, after);
        assert!(res.is_none());
    }

    #[test]
    fn classifies_comments_only_edits_across_languages() {
        // Word insertion inside a Russian line comment
        let before = concat!(
            "// Вложенное меню «Преобразовать в»: desktop-поповер открывает его\n",
            "// по hover, мобильный bottom sheet — по клику. Брейкпоинт — как у\n",
            "// патченного EditorJS (см. ADR 0003)\n",
            "const mobile = window.matchMedia(\"(max-width: 767px)\").matches;\n",
        );
        let after = concat!(
            "// Вложенное меню «Преобразовать в»: desktop-поповер открывает его\n",
            "// по hover, мобильный bottom sheet — по клику. Брейкпоинт — как у\n",
            "// патченного EditorJS (см. корневой ADR 0003)\n",
            "const mobile = window.matchMedia(\"(max-width: 767px)\").matches;\n",
        );
        let res = run_classify(FileStatus::Modified, None, "menu.ts", before, after).unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);

        // Single identifier-like word edit inside comment must not become IdentifierReplace
        let res = run_classify(
            FileStatus::Modified,
            None,
            "note.ts",
            "// oldName\nexport const x = 1;\n",
            "// newName\nexport const x = 1;\n",
        )
        .unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);

        // Multi-line consecutive // comments inserted inside a function and at top level
        let fn_before = "function run() {\n  return 1;\n}\n";
        let fn_after = "// top line 1\n// top line 2\nfunction run() {\n  // inner 1\n  // inner 2\n  return 1;\n}\n";
        let res = run_classify(FileStatus::Modified, None, "fn.ts", fn_before, fn_after).unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);

        // Deleting a block / JSDoc comment
        let jsdoc_before = "/**\n * Old doc\n * second line\n */\nexport function f() { return 1; }\n";
        let jsdoc_after = "export function f() { return 1; }\n";
        let res =
            run_classify(FileStatus::Modified, None, "doc.ts", jsdoc_before, jsdoc_after).unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);

        // Inline trailing comment
        let res = run_classify(
            FileStatus::Modified,
            None,
            "inline.ts",
            "const x = 1; // old\n",
            "const x = 1; // new\n",
        )
        .unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);

        // Rust doc comment
        let res = run_classify(
            FileStatus::Modified,
            None,
            "lib.rs",
            "/// Old docs\npub fn run() -> i32 { 1 }\n",
            "/// New docs\npub fn run() -> i32 { 1 }\n",
        )
        .unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);

        // Python # comment
        let res = run_classify(
            FileStatus::Modified,
            None,
            "app.py",
            "# old note\ndef run():\n    return 1\n",
            "# new note\ndef run():\n    return 1\n",
        )
        .unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);
    }

    #[test]
    fn does_not_misclassify_non_comment_changes_as_comments_only() {
        // String literal containing `//`
        let res = run_classify(
            FileStatus::Modified,
            None,
            "url.ts",
            "export const url = \"https://example.com/v1/items\";\n",
            "export const url = \"https://example.com/v2/users?all=1\";\n",
        );
        assert!(res.is_none());

        // Commenting out code
        let res = run_classify(
            FileStatus::Modified,
            None,
            "comment_out.ts",
            "const x = 1;\nconst y = 2;\n",
            "// const x = 1;\nconst y = 2;\n",
        );
        assert!(res.is_none());

        // Uncommenting code
        let res = run_classify(
            FileStatus::Modified,
            None,
            "uncomment.ts",
            "// const x = 1;\nconst y = 2;\n",
            "const x = 1;\nconst y = 2;\n",
        );
        assert!(res.is_none());

        // Both comment and code changed
        let res = run_classify(
            FileStatus::Modified,
            None,
            "mixed.ts",
            "// old\nconst x = 1;\n",
            "// new\nconst x = 2;\n",
        );
        assert!(res.is_none());

        // Comment edit combined with whitespace change inside a string literal
        let res = run_classify(
            FileStatus::Modified,
            None,
            "str_ws.ts",
            "function greet() {\n  // old comment\n  return \"hello world\";\n}\n",
            "function greet() {\n  // new comment text\n  return \"hello  world\";\n}\n",
        );
        assert!(res.is_none());

        // Newly added or deleted file containing only comments
        let added = run_classify(
            FileStatus::Added,
            None,
            "new.ts",
            "",
            "// just a comment\n",
        );
        assert!(added.is_none());

        let deleted = run_classify(
            FileStatus::Deleted,
            None,
            "old.ts",
            "// just a comment\n",
            "",
        );
        assert!(deleted.is_none());
    }

    #[test]
    fn classifies_comments_only_in_vue_sfc_sections_and_html() {
        // Real-world Vue SFC with <script setup lang="ts">, <template>, and <style lang="scss" module>
        let vue_before = concat!(
            "<template>\n",
            "  <!-- Шапка профиля (ADR 0024) -->\n",
            "  <header :class=\"$style.mobileOnly\">\n",
            "    <span>{{ mounted ? 'ok' : '' }}</span>\n",
            "  </header>\n",
            "</template>\n\n",
            "<script setup lang=\"ts\">\n",
            "const mounted = ref(false);\n",
            "// Prepaint-кеш показывает мою кнопку профиля ещё до гидрации (ADR 0024).\n",
            "// видимой даже если профиль не загрузился (ADR 0030)\n",
            "const profileStyle = computed(() => (mounted.value ? {} : undefined));\n",
            "</script>\n\n",
            "<style lang=\"scss\" module>\n",
            "// Удвоенный класс: HeaderIconCell лежит в том же слое features (ADR 0025),\n",
            "// при равной специфичности исход решал бы порядок css-чанков\n",
            ".mobileOnly.mobileOnly {\n",
            "  @include media.from-tablet-wide {\n",
            "    /* Слой features перебивает display и color самого RawSvg (ADR 0025) */\n",
            "    display: var(--ho, inline-flex);\n",
            "  }\n",
            "}\n",
            "</style>\n",
        );
        let vue_after = concat!(
            "<template>\n",
            "  <!-- Шапка профиля (корневой ADR 0015) -->\n",
            "  <header :class=\"$style.mobileOnly\">\n",
            "    <span>{{ mounted ? 'ok' : '' }}</span>\n",
            "  </header>\n",
            "</template>\n\n",
            "<script setup lang=\"ts\">\n",
            "const mounted = ref(false);\n",
            "// Prepaint-кеш показывает мою кнопку профиля ещё до гидрации (корневой ADR 0015).\n",
            "// видимой даже если профиль не загрузился (корневой ADR 0018)\n",
            "const profileStyle = computed(() => (mounted.value ? {} : undefined));\n",
            "</script>\n\n",
            "<style lang=\"scss\" module>\n",
            "// Удвоенный класс: HeaderIconCell лежит в том же слое features (корневой ADR 0016),\n",
            "// при равной специфичности исход решал бы порядок css-чанков\n",
            ".mobileOnly.mobileOnly {\n",
            "  @include media.from-tablet-wide {\n",
            "    /* Слой features перебивает display и color самого RawSvg (корневой ADR 0016) */\n",
            "    display: var(--ho, inline-flex);\n",
            "  }\n",
            "}\n",
            "</style>\n",
        );
        let res = run_classify(
            FileStatus::Modified,
            None,
            "LifehackerHeaderUI.vue",
            vue_before,
            vue_after,
        )
        .unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);

        // Multiple <script> and <style> blocks with comment insertion/deletion
        let multi_before = concat!(
            "<script lang=\"ts\">\n",
            "export const TAG = 'a';\n",
            "</script>\n",
            "<script setup lang=\"ts\">\n",
            "// old setup note\n",
            "const x = 1;\n",
            "</script>\n",
            "<style scoped>\n",
            "/* old css note */\n",
            ".a { color: red; }\n",
            "</style>\n",
        );
        let multi_after = concat!(
            "<script lang=\"ts\">\n",
            "// added note\n",
            "export const TAG = 'a';\n",
            "</script>\n",
            "<script setup lang=\"ts\">\n",
            "const x = 1;\n",
            "</script>\n",
            "<style scoped>\n",
            ".a { color: red; }\n",
            "</style>\n",
        );
        let res = run_classify(
            FileStatus::Modified,
            None,
            "MultiBlock.vue",
            multi_before,
            multi_after,
        )
        .unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);

        // Vue file where <template> fails tree-sitter-vue-next clean-parse check (HTML fallback)
        let broken_tpl_before = concat!(
            "<template>\n",
            "  <div v-bind=\"unclosed\" =><span>ok</span></div>\n",
            "</template>\n",
            "<script setup lang=\"ts\">\n",
            "// old comment\n",
            "const count = 1;\n",
            "</script>\n",
        );
        let broken_tpl_after = concat!(
            "<template>\n",
            "  <div v-bind=\"unclosed\" =><span>ok</span></div>\n",
            "</template>\n",
            "<script setup lang=\"ts\">\n",
            "// new comment\n",
            "const count = 1;\n",
            "</script>\n",
        );
        let diff = Diff::from_texts(
            broken_tpl_before,
            broken_tpl_after,
            Path::new("BrokenTpl.vue"),
            Path::new("BrokenTpl.vue"),
        );
        assert!(
            !diff.is_structural(),
            "fixture must exercise non-structural Vue fallback"
        );
        let res = classify_mechanical(
            FileStatus::Modified,
            None,
            "BrokenTpl.vue",
            broken_tpl_before,
            broken_tpl_after,
            &diff,
        )
        .unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);

        // Plain HTML with embedded <script> and <style> comments
        let html_before = "<html><head><style>/* old */ body { margin: 0; }</style></head><body><script>// old\nconsole.log(1);</script></body></html>\n";
        let html_after = "<html><head><style>/* new */ body { margin: 0; }</style></head><body><script>// new\nconsole.log(1);</script></body></html>\n";
        let res = run_classify(
            FileStatus::Modified,
            None,
            "index.html",
            html_before,
            html_after,
        )
        .unwrap();
        assert_eq!(res.category, MechanicalCategory::CommentsOnly);
    }

    #[test]
    fn does_not_misclassify_non_comment_changes_in_vue_sfc() {
        // Code change inside <script> alongside comment change
        let res = run_classify(
            FileStatus::Modified,
            None,
            "Comp.vue",
            "<script setup lang=\"ts\">\n// old\nconst x = 1;\n</script>\n",
            "<script setup lang=\"ts\">\n// new\nconst x = 2;\n</script>\n",
        );
        assert!(res.is_none());

        // Style rule change inside <style lang="scss">
        let res = run_classify(
            FileStatus::Modified,
            None,
            "Comp.vue",
            "<style lang=\"scss\">\n// old\n.a { color: red; }\n</style>\n",
            "<style lang=\"scss\">\n// new\n.a { color: blue; }\n</style>\n",
        );
        assert!(res.is_none());

        // URL with `//` inside <style lang="scss"> must not be treated as a line comment
        let res = run_classify(
            FileStatus::Modified,
            None,
            "Bg.vue",
            "<style lang=\"scss\">\n.hero { background: url(https://example.com/v1/a.png); }\n</style>\n",
            "<style lang=\"scss\">\n.hero { background: url(https://example.com/v2/b.png); }\n</style>\n",
        );
        assert!(res.is_none());

        // Protocol-relative URL inside <style lang="scss"> and standalone .scss
        let res = run_classify(
            FileStatus::Modified,
            None,
            "Proto.vue",
            "<style lang=\"scss\">\n.hero { background: url(//example.com/v1/a.png); }\n</style>\n",
            "<style lang=\"scss\">\n.hero { background: url(//example.com/v2/b.png); }\n</style>\n",
        );
        assert!(res.is_none());

        let res = run_classify(
            FileStatus::Modified,
            None,
            "styles.scss",
            ".hero { background: url(https://example.com/v1/a.png); }\n",
            ".hero { background: url(https://example.com/v2/b.png); }\n",
        );
        assert!(res.is_none());

        // Quoted URL with `//` inside <style lang="scss">
        let res = run_classify(
            FileStatus::Modified,
            None,
            "Content.vue",
            "<style lang=\"scss\">\n.hero::after { content: \"https://example.com/v1/a\"; }\n</style>\n",
            "<style lang=\"scss\">\n.hero::after { content: \"https://example.com/v2/b\"; }\n</style>\n",
        );
        assert!(res.is_none());

        // `//` text inside <template> is rendered text, not a comment
        let res = run_classify(
            FileStatus::Modified,
            None,
            "Text.vue",
            "<template><p>// old text</p></template>\n",
            "<template><p>// updated copy here</p></template>\n",
        );
        assert!(res.is_none());

        // HTML comment-like string inside <script> is a string literal
        let res = run_classify(
            FileStatus::Modified,
            None,
            "HtmlStr.vue",
            "<script setup lang=\"ts\">\nconst html = \"<!-- old banner -->\";\n</script>\n",
            "<script setup lang=\"ts\">\nconst html = \"<!-- updated hero copy -->\";\n</script>\n",
        );
        assert!(res.is_none());

        // Commenting out code in <script> or <style>
        let res = run_classify(
            FileStatus::Modified,
            None,
            "CommentOut.vue",
            "<script setup lang=\"ts\">\nconst x = 1;\n</script>\n",
            "<script setup lang=\"ts\">\n// const x = 1;\n</script>\n",
        );
        assert!(res.is_none());

        // Changing tag attribute on <script>
        let res = run_classify(
            FileStatus::Modified,
            None,
            "Attr.vue",
            "<script setup lang=\"ts\">\nconst x = 1;\n</script>\n",
            "<script lang=\"ts\">\nconst x = 1;\n</script>\n",
        );
        assert!(res.is_none());

        // Non-JS <script type="application/json"> containing `//`
        let res = run_classify(
            FileStatus::Modified,
            None,
            "JsonScript.html",
            "<script type=\"application/json\">\n// old payload\n</script>\n",
            "<script type=\"application/json\">\n// updated json payload\n</script>\n",
        );
        assert!(res.is_none());

        // Unknown embedded language (<style lang="sass">)
        let res = run_classify(
            FileStatus::Modified,
            None,
            "Sass.vue",
            "<style lang=\"sass\">\n// old note\n.a\n  color: red\n</style>\n",
            "<style lang=\"sass\">\n// updated sass note\n.a\n  color: red\n</style>\n",
        );
        assert!(res.is_none());
    }

    #[test]
    fn does_not_classify_keyword_or_boolean_swap_as_identifier_replace() {
        let res = run_classify(
            FileStatus::Modified,
            None,
            "auth.ts",
            "export const isAdmin = false;\n",
            "export const isAdmin = true;\n",
        );
        assert!(res.is_none());
    }

    #[test]
    fn rejects_semantic_formatting_false_positives() {
        // Python dedent out of `if` block changes control flow
        let py_before = "def run(is_admin):\n    if is_admin:\n        log()\n        delete_all()\n";
        let py_after = "def run(is_admin):\n    if is_admin:\n        log()\n    delete_all()\n";
        assert!(run_classify(FileStatus::Modified, None, "app.py", py_before, py_after).is_none());

        // Python trailing comma changes tuple vs expression
        assert!(
            run_classify(FileStatus::Modified, None, "app.py", "x = (1,)\n", "x = (1)\n").is_none()
        );

        // JS empty statement after `if (...)` changes control flow
        assert!(
            run_classify(
                FileStatus::Modified,
                None,
                "auth.js",
                "if (isAdmin); deleteAll();\n",
                "if (isAdmin) deleteAll();\n",
            )
            .is_none()
        );

        // JS sparse array hole removal changes array length and indices
        assert!(
            run_classify(
                FileStatus::Modified,
                None,
                "arr.js",
                "const a = [1, , 2];\n",
                "const a = [1, 2];\n",
            )
            .is_none()
        );

        // Non-structural files: YAML indentation, shell, CSV, .env, Markdown trailing spaces
        assert!(
            run_classify(
                FileStatus::Modified,
                None,
                "config.yaml",
                "a:\n  b: 1\n  c: 2\n",
                "a:\n  b: 1\nc: 2\n",
            )
            .is_none()
        );
        assert!(
            run_classify(
                FileStatus::Modified,
                None,
                "deploy.sh",
                "echo a; echo b\n",
                "echo a echo b\n",
            )
            .is_none()
        );
        assert!(
            run_classify(
                FileStatus::Modified,
                None,
                "data.csv",
                "a,b,c\n1,,3\n",
                "a,b,c\n1,3\n",
            )
            .is_none()
        );
        assert!(
            run_classify(
                FileStatus::Modified,
                None,
                ".env",
                "FOO=bar baz\n",
                "FOO=barbaz\n",
            )
            .is_none()
        );
        assert!(
            run_classify(
                FileStatus::Modified,
                None,
                "README.md",
                "line one  \nline two\n",
                "line one\nline two\n",
            )
            .is_none()
        );

        // Non-structural pure CRLF -> LF IS formatting only
        let crlf = run_classify(
            FileStatus::Modified,
            None,
            "config.yaml",
            "a: 1\r\nb: 2\r\n",
            "a: 1\nb: 2\n",
        )
        .unwrap();
        assert_eq!(crlf.category, MechanicalCategory::FormattingOnly);
    }

    #[test]
    fn rejects_imports_only_false_positives() {
        // C# `using (...) { ... }` is a disposable scope, not a namespace import
        let cs_before = "class A {\n  void Run() {\n    using (var s = Open()) {\n      s.Read();\n    }\n  }\n}\n";
        let cs_after = "class A {\n  void Run() {\n    using (var s = OpenV2()) {\n      s.Write();\n    }\n  }\n}\n";
        assert!(run_classify(FileStatus::Modified, None, "App.cs", cs_before, cs_after).is_none());

        // JS dynamic import(...) is runtime code
        let js_before = "export async function load() {\n  return import('./v1/a');\n}\n";
        let js_after = "export async function load() {\n  return import('./v2/b');\n}\n";
        let js_res = run_classify(FileStatus::Modified, None, "load.ts", js_before, js_after);
        assert_ne!(
            js_res.as_ref().map(|r| r.category),
            Some(MechanicalCategory::ImportsOnly)
        );
        assert!(js_res.is_none());

        // SQL `from users` must not be classified as ImportsOnly
        let sql_before = "select *\nfrom users\n";
        let sql_after = "select *\nfrom admins\n";
        let sql_res = run_classify(FileStatus::Modified, None, "query.sql", sql_before, sql_after);
        assert_ne!(
            sql_res.as_ref().map(|r| r.category),
            Some(MechanicalCategory::ImportsOnly)
        );
        assert!(
            run_classify(
                FileStatus::Modified,
                None,
                "query.sql",
                "select *\nfrom users where active = 1\n",
                "select *\nfrom admins order by id\n",
            )
            .is_none()
        );

        // Markdown `from ...` must not be classified as ImportsOnly
        let md_before = "# Notes\nfrom version 1\n";
        let md_after = "# Notes\nfrom version 2\n";
        assert!(run_classify(FileStatus::Modified, None, "NOTES.md", md_before, md_after).is_none());

        // Multiline Python import with trailing comment must not swallow following function body
        let py_before = "from foo import (\n    a,\n)  # noqa\ndef check():\n    return True\n";
        let py_after = "from foo import (\n    a,\n)  # noqa\ndef check():\n    return False\n";
        assert_ne!(
            run_classify(FileStatus::Modified, None, "app.py", py_before, py_after)
                .map(|r| r.category),
            Some(MechanicalCategory::ImportsOnly)
        );

        // Multiline Rust import with trailing comment must not swallow following function body
        let rs_before = "use foo::{\n    a,\n}; // allow\nfn check() -> bool {\n    true\n}\n";
        let rs_after = "use foo::{\n    a,\n}; // allow\nfn check() -> bool {\n    false\n}\n";
        assert_ne!(
            run_classify(FileStatus::Modified, None, "lib.rs", rs_before, rs_after)
                .map(|r| r.category),
            Some(MechanicalCategory::ImportsOnly)
        );

        // Unclosed paren in single-line import comment must not mask subsequent lines
        let py_comment_before = "import os  # (see note\nx = 1\n";
        let py_comment_after = "import os  # (see note\nx = 2\n";
        assert_ne!(
            run_classify(
                FileStatus::Modified,
                None,
                "note.py",
                py_comment_before,
                py_comment_after
            )
            .map(|r| r.category),
            Some(MechanicalCategory::ImportsOnly)
        );

        // Removing inline block comment must not glue adjacent tokens (`return /* note */foo;`)
        let js_glue_before = "let x = 1;\nreturn /* note */foo;\n";
        let js_glue_after = "let x = 1;\nreturnfoo;\n";
        assert_ne!(
            run_classify(
                FileStatus::Modified,
                None,
                "glue.js",
                js_glue_before,
                js_glue_after
            )
            .map(|r| r.category),
            Some(MechanicalCategory::CommentsOnly)
        );
    }
}
