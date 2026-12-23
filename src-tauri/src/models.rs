use std::collections::{BTreeMap, HashMap};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CompareSource {
    Uncommitted,
    Commit { sha: String },
    Range { base: String, head: String },
}

impl CompareSource {
    pub fn target_key(&self) -> String {
        match self {
            CompareSource::Uncommitted => "uncommitted".to_string(),
            CompareSource::Commit { sha } => format!("commit:{sha}"),
            CompareSource::Range { base, head } => format!("range:{base}..{head}"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfo {
    pub path: String,
    pub branch: String,
    pub head_sha: String,
    pub is_current: bool,
    pub is_bare: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentRepo {
    pub path: String,
    pub name: String,
    pub last_opened_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoContext {
    pub root_path: String,
    pub display_name: String,
    pub current_branch: String,
    pub head_sha: Option<String>,
    pub worktrees: Vec<WorktreeInfo>,
    pub recent_repos: Vec<RecentRepo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitEntry {
    pub sha: String,
    pub short_sha: String,
    pub summary: String,
    pub author: String,
    pub relative_date: String,
    pub timestamp: i64,
    pub parents: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitRefKind {
    Branch,
    Tag,
    Remote,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRefEntry {
    pub author: String,
    pub date: String,
    pub subject: String,
    pub name: String,
    pub kind: GitRefKind,
    pub sha: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Untracked,
    TypeChanged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MechanicalCategory {
    #[serde(alias = "pureRename")]
    PureFileRename,
    ImportsOnly,
    SymbolRename,
    IdentifierReplace,
    FormattingOnly,
    CommentsOnly,
    TypesOnly,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MechanicalSummary {
    pub category: MechanicalCategory,
    pub headline: String,
    pub details: Option<String>,
    pub occurrences: Option<usize>,
    pub old_symbol: Option<String>,
    pub new_symbol: Option<String>,
    #[serde(default)]
    pub symbol_kind: Option<String>,
    pub imports_added: Option<usize>,
    pub imports_removed: Option<usize>,
}

impl MechanicalSummary {
    pub fn pure_file_rename(old_path: &str, new_path: &str) -> Self {
        Self {
            category: MechanicalCategory::PureFileRename,
            headline: format!("{old_path} → {new_path}"),
            details: Some("File moved or renamed without content changes".to_string()),
            occurrences: None,
            old_symbol: None,
            new_symbol: None,
            symbol_kind: None,
            imports_added: None,
            imports_removed: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedDefinitionSummary {
    pub kind: String,
    pub change_kind: String,
    pub name: String,
    pub qualified_name: String,
    pub before_name: Option<String>,
    #[serde(default)]
    pub line: Option<usize>,
    #[serde(default)]
    pub side: Option<CommentSide>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeBadge {
    StylesOnly,
    TemplateOnly,
    MovesOnly,
    VersionsOnly,
    NewDependency,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewStatus {
    Unreviewed,
    Reviewed,
    Updated,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffFileEntry {
    pub path: String,
    pub old_path: Option<String>,
    pub status: FileStatus,
    pub additions: usize,
    pub deletions: usize,
    pub is_binary: bool,
    pub is_image: bool,
    pub is_large: bool,
    pub is_minified: bool,
    pub before_size_bytes: usize,
    pub after_size_bytes: usize,
    pub before_line_count: usize,
    pub after_line_count: usize,
    pub content_hash: String,
    pub change_badge: Option<ChangeBadge>,
    pub mechanical: Option<MechanicalSummary>,
    pub auto_accepted: bool,
    pub auto_accept_rule_id: Option<String>,
    pub auto_accept_rule_name: Option<String>,
    pub review_status: ReviewStatus,
    pub changed_definitions: Vec<ChangedDefinitionSummary>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum DiffEngineMode {
    #[default]
    Structural,
    Line,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffSpanOperation {
    Insert,
    Delete,
    Update,
    Move,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSpan {
    pub operation: DiffSpanOperation,
    pub start_col: usize,
    pub end_col: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MoveDirection {
    To,
    From,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveArrow {
    pub direction: MoveDirection,
    pub target_line: usize,
    pub move_id: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffLineKind {
    Context,
    Added,
    Deleted,
    Modified,
    Moved,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub old_line_number: Option<usize>,
    pub new_line_number: Option<usize>,
    pub text: String,
    pub spans: Vec<DiffSpan>,
    pub move_arrow: Option<MoveArrow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollapsedGap {
    pub id: String,
    pub old_start: usize,
    pub old_end: usize,
    pub new_start: usize,
    pub new_end: usize,
    pub line_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub id: String,
    pub header: String,
    #[serde(default)]
    pub context_header: Option<String>,
    pub old_start: usize,
    pub old_count: usize,
    pub new_start: usize,
    pub new_count: usize,
    pub lines: Vec<DiffLine>,
    pub is_import_block: bool,
    pub gap_before: Option<CollapsedGap>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryFileInfo {
    pub format: String,
    pub before_size_bytes: usize,
    pub after_size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiffDetail {
    pub path: String,
    pub old_path: Option<String>,
    pub language: String,
    pub engine_used: DiffEngineMode,
    pub is_structural_available: bool,
    pub is_large: bool,
    pub is_minified: bool,
    pub is_binary: bool,
    pub is_image: bool,
    pub is_forced_full_view: bool,
    pub binary_info: Option<BinaryFileInfo>,
    pub hunks: Vec<DiffHunk>,
    pub trailing_gap: Option<CollapsedGap>,
    pub before_line_count: usize,
    pub after_line_count: usize,
    pub mechanical: Option<MechanicalSummary>,
    pub can_show_since_last_review: bool,
    pub is_showing_since_last_review: bool,
    pub before_hash: String,
    pub after_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextExpansion {
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSideInfo {
    pub data_url: String,
    pub format: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageDiffDetail {
    pub path: String,
    pub before: Option<ImageSideInfo>,
    pub after: Option<ImageSideInfo>,
    pub size_delta_bytes: i64,
    pub can_show_since_last_review: bool,
    pub is_showing_since_last_review: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommentSide {
    Before,
    After,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommentStatus {
    Draft,
    Sent,
    Resolved,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewComment {
    pub id: String,
    pub file_path: String,
    pub start_line: Option<usize>,
    pub end_line: Option<usize>,
    pub side: Option<CommentSide>,
    pub code_snippet: Option<String>,
    pub body: String,
    pub status: CommentStatus,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStageFile {
    pub path: String,
    pub note: Option<String>,
    pub symbol: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStage {
    pub id: String,
    pub title: String,
    pub description: String,
    pub order: usize,
    pub files: Vec<AiStageFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiGroupingResult {
    pub generated_at: u64,
    pub preset_name: String,
    pub stages: Vec<AiStage>,
    #[serde(default)]
    pub scope_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedFileRecord {
    pub content_hash: String,
    pub reviewed_at: u64,
    pub auto_accepted: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSession {
    pub repo_hash: String,
    pub target_key: String,
    pub reviewed_files: HashMap<String, ReviewedFileRecord>,
    #[serde(default)]
    pub manually_unreviewed_hashes: HashMap<String, String>,
    pub comments: Vec<ReviewComment>,
    pub ai_grouping: Option<AiGroupingResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffEntriesResponse {
    pub entries: Vec<DiffFileEntry>,
    pub session: ReviewSession,
    pub total_additions: usize,
    pub total_deletions: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryAstSummaryUpdate {
    pub path: String,
    pub content_hash: String,
    pub change_badge: Option<ChangeBadge>,
    pub mechanical: Option<MechanicalSummary>,
    pub changed_definitions: Vec<ChangedDefinitionSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSummariesEnrichedPayload {
    pub repo_path: String,
    pub target_key: String,
    pub updates: Vec<EntryAstSummaryUpdate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoAcceptRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub glob_pattern: Option<String>,
    #[serde(default)]
    pub mechanical_categories: Vec<MechanicalCategory>,
    pub max_changed_lines: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum AiCliPreset {
    #[default]
    Claude,
    Codex,
    Antigravity,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum PromptDelivery {
    #[default]
    Stdin,
    Arg,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCliSettings {
    pub preset: AiCliPreset,
    pub custom_command: String,
    pub delivery: PromptDelivery,
    #[serde(default)]
    pub language: AiLanguagePreference,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub codex_model: Option<String>,
    #[serde(default)]
    pub codex_effort: Option<String>,
    #[serde(default)]
    pub explain_model: Option<String>,
    #[serde(default)]
    pub explain_effort: Option<String>,
    #[serde(default)]
    pub codex_explain_model: Option<String>,
    #[serde(default)]
    pub codex_explain_effort: Option<String>,
    #[serde(default)]
    pub include_full_diff: bool,
    #[serde(default)]
    pub auto_run_on_load: bool,
}

impl Default for AiCliSettings {
    fn default() -> Self {
        Self {
            preset: AiCliPreset::Claude,
            custom_command: "claude -p".to_string(),
            delivery: PromptDelivery::Stdin,
            language: AiLanguagePreference::App,
            model: None,
            effort: None,
            codex_model: None,
            codex_effort: None,
            explain_model: None,
            explain_effort: None,
            codex_explain_model: None,
            codex_explain_effort: None,
            include_full_diff: false,
            auto_run_on_load: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum UiLocale {
    Ru,
    #[default]
    En,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum LanguagePreference {
    #[default]
    System,
    Ru,
    En,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum AiLanguagePreference {
    #[default]
    App,
    Ru,
    En,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum ThemeMode {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum ViewMode {
    #[default]
    Unified,
    Split,
}

pub const DEFAULT_UI_ZOOM_PERCENT: u16 = 100;
pub const MIN_UI_ZOOM_PERCENT: u16 = 75;
pub const MAX_UI_ZOOM_PERCENT: u16 = 200;

pub const DEFAULT_LEFT_PANEL_WIDTH_PX: u16 = 290;
pub const MIN_LEFT_PANEL_WIDTH_PX: u16 = 200;
pub const MAX_LEFT_PANEL_WIDTH_PX: u16 = 540;

pub const DEFAULT_RIGHT_PANEL_WIDTH_PX: u16 = 310;
pub const MIN_RIGHT_PANEL_WIDTH_PX: u16 = 240;
pub const MAX_RIGHT_PANEL_WIDTH_PX: u16 = 540;

fn default_ui_zoom_percent() -> u16 {
    DEFAULT_UI_ZOOM_PERCENT
}

pub fn clamp_ui_zoom_percent(value: u16) -> u16 {
    value.clamp(MIN_UI_ZOOM_PERCENT, MAX_UI_ZOOM_PERCENT)
}

fn default_true() -> bool {
    true
}

fn default_left_panel_width_px() -> u16 {
    DEFAULT_LEFT_PANEL_WIDTH_PX
}

fn default_right_panel_width_px() -> u16 {
    DEFAULT_RIGHT_PANEL_WIDTH_PX
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExplainResult {
    pub explanation: String,
    pub preset_name: String,
    pub generated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSearchMatch {
    pub path: String,
    pub line_number: usize,
    pub side: CommentSide,
    pub line_kind: DiffLineKind,
    pub text: String,
    pub match_start_col: usize,
    pub match_end_col: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSearchResponse {
    pub matches: Vec<DiffSearchMatch>,
    pub total_matches: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum EditorPreset {
    #[default]
    Cursor,
    VsCode,
    Zed,
    WebStorm,
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorSettings {
    pub preset: EditorPreset,
    pub custom_command: String,
}

impl Default for EditorSettings {
    fn default() -> Self {
        Self {
            preset: EditorPreset::Cursor,
            custom_command: "code -g \"{path}:{line}\"".to_string(),
        }
    }
}

fn default_word_wrap() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default)]
    pub language: LanguagePreference,
    pub theme_mode: ThemeMode,
    #[serde(default = "default_icon_pack")]
    pub icon_pack: String,
    pub dark_scheme: String,
    pub light_scheme: String,
    #[serde(default = "default_ui_zoom_percent")]
    pub ui_zoom_percent: u16,
    pub font_family: String,
    pub font_size_px: u8,
    pub line_height: f32,
    pub tab_size: u8,
    pub diff_engine: DiffEngineMode,
    pub view_mode: ViewMode,
    #[serde(default)]
    pub ignore_whitespace: bool,
    #[serde(default)]
    pub collapse_imports: bool,
    #[serde(default = "default_word_wrap")]
    pub word_wrap: bool,
    #[serde(default = "default_true")]
    pub left_panel_open: bool,
    #[serde(default)]
    pub right_panel_open: bool,
    #[serde(default = "default_left_panel_width_px")]
    pub left_panel_width_px: u16,
    #[serde(default = "default_right_panel_width_px")]
    pub right_panel_width_px: u16,
    #[serde(default)]
    pub preview_by_file_type: BTreeMap<String, bool>,
    pub large_file_line_limit: usize,
    pub large_file_byte_limit: usize,
    #[serde(default = "crate::auto_accept::default_auto_accept_rules")]
    pub auto_accept_rules: Vec<AutoAcceptRule>,
    #[serde(default)]
    pub auto_accept_rules_initialized: bool,
    #[serde(default)]
    pub ai_cli: AiCliSettings,
    #[serde(default)]
    pub editor: EditorSettings,
    #[serde(default)]
    pub recent_repos: Vec<RecentRepo>,
}

fn default_icon_pack() -> String {
    "catppuccin".to_string()
}

impl AppSettings {
    pub fn clamp_values(&mut self) {
        self.ui_zoom_percent = clamp_ui_zoom_percent(self.ui_zoom_percent);
        self.left_panel_width_px = self
            .left_panel_width_px
            .clamp(MIN_LEFT_PANEL_WIDTH_PX, MAX_LEFT_PANEL_WIDTH_PX);
        self.right_panel_width_px = self
            .right_panel_width_px
            .clamp(MIN_RIGHT_PANEL_WIDTH_PX, MAX_RIGHT_PANEL_WIDTH_PX);
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            language: LanguagePreference::System,
            theme_mode: ThemeMode::System,
            icon_pack: default_icon_pack(),
            dark_scheme: "zed-one-dark".to_string(),
            light_scheme: "zed-one-light".to_string(),
            ui_zoom_percent: DEFAULT_UI_ZOOM_PERCENT,
            font_family: "\"JetBrains Mono\", \"SF Mono\", \"Fira Code\", ui-monospace, Menlo, monospace".to_string(),
            font_size_px: 13,
            line_height: 1.55,
            tab_size: 4,
            diff_engine: DiffEngineMode::Structural,
            view_mode: ViewMode::Unified,
            ignore_whitespace: false,
            collapse_imports: false,
            word_wrap: true,
            left_panel_open: true,
            right_panel_open: false,
            left_panel_width_px: DEFAULT_LEFT_PANEL_WIDTH_PX,
            right_panel_width_px: DEFAULT_RIGHT_PANEL_WIDTH_PX,
            preview_by_file_type: BTreeMap::new(),
            large_file_line_limit: 5_000,
            large_file_byte_limit: 1_048_576,
            auto_accept_rules: crate::auto_accept::default_auto_accept_rules(),
            auto_accept_rules_initialized: true,
            ai_cli: AiCliSettings::default(),
            editor: EditorSettings::default(),
            recent_repos: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LaunchTarget {
    pub repo_path: Option<String>,
    pub initial_ref_arg: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliInstallResult {
    pub installed_path: String,
    pub bin_dir: String,
    pub in_path: bool,
}
