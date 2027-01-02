export type UncommittedScope = "all" | "staged" | "worktree";

export type CompareSource =
  | { kind: "uncommitted"; scope?: UncommittedScope }
  | { kind: "commit"; sha: string }
  | { kind: "range"; base: string; head: string; mergeBase?: boolean };

export interface WorktreeInfo {
  path: string;
  branch: string;
  headSha: string;
  isCurrent: boolean;
  isBare: boolean;
}

export interface RecentRepo {
  path: string;
  name: string;
  lastOpenedAt: number;
}

export interface RepoContext {
  rootPath: string;
  displayName: string;
  currentBranch: string;
  headSha: string | null;
  worktrees: WorktreeInfo[];
  recentRepos: RecentRepo[];
}

export interface CommitEntry {
  sha: string;
  shortSha: string;
  summary: string;
  body?: string;
  author: string;
  relativeDate: string;
  timestamp: number;
  parents: string[];
}

export interface GitRefEntry {
  author?: string;
  date?: string;
  subject?: string;
  name: string;
  kind: "branch" | "tag" | "remote";
  sha: string;
}

export type FileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "untracked"
  | "typeChanged";

export type MechanicalCategory =
  | "pureFileRename"
  | "importsOnly"
  | "symbolRename"
  | "identifierReplace"
  | "formattingOnly"
  | "commentsOnly"
  | "typesOnly";

export interface MechanicalSummary {
  category: MechanicalCategory;
  headline: string;
  details: string | null;
  occurrences: number | null;
  oldSymbol: string | null;
  newSymbol: string | null;
  symbolKind?: string | null;
  importsAdded: number | null;
  importsRemoved: number | null;
}

export type DiffSide = "before" | "after";

export interface ChangedDefinitionSummary {
  kind: string;
  changeKind: string;
  name: string;
  qualifiedName: string;
  beforeName: string | null;
  line?: number | null;
  side?: DiffSide | null;
}

export type ReviewStatus = "unreviewed" | "reviewed" | "updated";

export type ChangeBadge =
  | "stylesOnly"
  | "templateOnly"
  | "movesOnly"
  | "versionsOnly"
  | "newDependency";

export interface DiffFileEntry {
  path: string;
  oldPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  isBinary: boolean;
  isImage: boolean;
  isLarge: boolean;
  isMinified: boolean;
  beforeSizeBytes: number;
  afterSizeBytes: number;
  beforeLineCount: number;
  afterLineCount: number;
  beforeHash?: string;
  contentHash: string;
  changeBadge?: ChangeBadge | null;
  mechanical: MechanicalSummary | null;
  autoAccepted: boolean;
  autoAcceptRuleName: string | null;
  autoAcceptRuleId?: string | null;
  reviewStatus: ReviewStatus;
  changedDefinitions: ChangedDefinitionSummary[];
}

export type DiffEngineMode = "structural" | "line";
export type DiffSpanOperation = "insert" | "delete" | "update" | "move";

export interface DiffSpan {
  operation: DiffSpanOperation;
  startCol: number;
  endCol: number;
}

export type MoveDirection = "to" | "from";

export interface MoveArrow {
  direction: MoveDirection;
  targetLine: number;
  targetPath?: string | null;
  moveId: number;
}

export type DiffLineKind = "context" | "added" | "deleted" | "modified" | "moved";

export interface DiffLine {
  kind: DiffLineKind;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  text: string;
  spans: DiffSpan[];
  moveArrow: MoveArrow | null;
}

export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export interface CollapsedGap {
  id: string;
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
  lineCount: number;
}

export interface DiffHunk {
  id: string;
  header: string;
  contextHeader?: string | null;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
  isImportBlock: boolean;
  gapBefore: CollapsedGap | null;
}

export interface BinaryFileInfo {
  format: string;
  beforeSizeBytes: number;
  afterSizeBytes: number;
}

export interface FileDiffDetail {
  path: string;
  oldPath: string | null;
  language: string;
  engineUsed: DiffEngineMode;
  isStructuralAvailable: boolean;
  isLarge: boolean;
  isMinified: boolean;
  isBinary: boolean;
  isImage: boolean;
  isForcedFullView: boolean;
  binaryInfo: BinaryFileInfo | null;
  hunks: DiffHunk[];
  trailingGap: CollapsedGap | null;
  beforeLineCount: number;
  afterLineCount: number;
  mechanical: MechanicalSummary | null;
  canShowSinceLastReview: boolean;
  isShowingSinceLastReview: boolean;
  beforeHash: string;
  afterHash: string;
}

export interface ContextExpansion {
  lines: DiffLine[];
}

export interface ImageSideInfo {
  dataUrl: string;
  format: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  isTooLarge?: boolean;
}

export interface ImageDiffDetail {
  path: string;
  before: ImageSideInfo | null;
  after: ImageSideInfo | null;
  sizeDeltaBytes: number;
  canShowSinceLastReview: boolean;
  isShowingSinceLastReview: boolean;
}

export interface ReviewStageFile {
  path: string;
  note: string | null;
  symbol: string | null;
}

export interface ReviewStage {
  id: string;
  title: string;
  description: string;
  order: number;
  files: ReviewStageFile[];
}

export interface ReviewContext {
  generatedAt: number;
  summary: string | null;
  stages: ReviewStage[];
  scopeKey?: string | null;
}

export interface ReviewedFileRecord {
  contentHash: string;
  reviewedAt: number;
  autoAccepted: boolean;
}

export interface ReviewSession {
  repoHash: string;
  targetKey: string;
  reviewedFiles: Record<string, ReviewedFileRecord>;
  manuallyUnreviewedHashes: Record<string, string>;
  reviewContext: ReviewContext | null;
}

export interface DiffEntriesResponse {
  entries: DiffFileEntry[];
  session: ReviewSession;
  totalAdditions: number;
  totalDeletions: number;
}

export interface EntryAstSummaryUpdate {
  path: string;
  beforeHash?: string;
  contentHash: string;
  changeBadge?: ChangeBadge | null;
  mechanical: MechanicalSummary | null;
  changedDefinitions: ChangedDefinitionSummary[];
  autoAccepted?: boolean;
  autoAcceptRuleId?: string | null;
  autoAcceptRuleName?: string | null;
}

export interface DiffSummariesEnrichedPayload {
  repoPath: string;
  targetKey: string;
  updates: EntryAstSummaryUpdate[];
}

export interface AutoAcceptRule {
  id: string;
  name: string;
  enabled: boolean;
  globPattern: string | null;
  mechanicalCategories: MechanicalCategory[];
  maxChangedLines: number | null;
}

export interface DiffSearchMatch {
  path: string;
  lineNumber: number;
  side: DiffSide;
  lineKind: DiffLineKind;
  text: string;
  matchStartCol: number;
  matchEndCol: number;
}

export interface DiffSearchResponse {
  matches: DiffSearchMatch[];
  totalMatches: number;
  truncated: boolean;
}

export type EditorPreset = "cursor" | "vsCode" | "zed" | "webStorm" | "custom";

export interface EditorSettings {
  preset: EditorPreset;
  customCommand: string;
}

export type UiLocale = "ru" | "en";
export type LanguagePreference = "system" | UiLocale;
export type ThemeMode = "system" | "light" | "dark";
export type ViewMode = "unified" | "split";
export type MarkdownPreviewMode = "after" | "split";

export interface AppSettings {
  language: LanguagePreference;
  themeMode: ThemeMode;
  iconPack: string;
  darkScheme: string;
  lightScheme: string;
  uiZoomPercent: number;
  fontFamily: string;
  fontSizePx: number;
  lineHeight: number;
  tabSize: number;
  diffEngine: DiffEngineMode;
  viewMode: ViewMode;
  ignoreWhitespace: boolean;
  collapseImports: boolean;
  rangeMergeBase: boolean;
  wordWrap: boolean;
  compactSplit: boolean;
  leftPanelOpen: boolean;
  leftPanelWidthPx: number;
  rightPanelWidthPx: number;
  previewByFileType: Record<string, boolean>;
  markdownPreviewMode: MarkdownPreviewMode | null;
  largeFileLineLimit: number;
  largeFileByteLimit: number;
  autoAcceptRules: AutoAcceptRule[];
  editor: EditorSettings;
  recentRepos: RecentRepo[];
}

export interface LaunchTarget {
  repoPath: string | null;
  initialRefArg: string | null;
  contextPath: string | null;
}

export interface OpenTabPayload {
  repoPath: string | null;
  displayName: string | null;
  currentBranch: string | null;
  compareSource: CompareSource | null;
  initialRefArg: string | null;
  contextApplied: boolean;
  contextError: string | null;
}

export interface OpenRepoResponse {
  repoContext: RepoContext;
  compareSource: CompareSource | null;
  contextApplied: boolean;
  contextError: string | null;
}

export interface CliInstallResult {
  installedPath: string;
  binDir: string;
  inPath: boolean;
}
