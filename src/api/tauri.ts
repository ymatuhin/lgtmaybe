import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { ask, open as openDialog } from "@tauri-apps/plugin-dialog";
import { writeText as writeClipboardText } from "@tauri-apps/plugin-clipboard-manager";

import { getMessages } from "../i18n";
import type {
  AiExplainResult,
  AiGroupingResult,
  AppSettings,
  CliInstallResult,
  CommentStatus,
  CommitEntry,
  CompareSource,
  ContextExpansion,
  DiffEngineMode,
  DiffEntriesResponse,
  DiffFileEntry,
  DiffSearchResponse,
  DiffSummariesEnrichedPayload,
  FileDiffDetail,
  GitRefEntry,
  ImageDiffDetail,
  LaunchTarget,
  RecentRepo,
  RepoContext,
  ReviewComment,
  ReviewSession,
  UiLocale,
} from "../types/ipc";

export async function getLaunchTarget(): Promise<LaunchTarget> {
  return invoke<LaunchTarget>("get_launch_target");
}

export async function getSettings(): Promise<AppSettings> {
  return invoke<AppSettings>("get_settings");
}

export async function pruneRecentRepos(): Promise<RecentRepo[]> {
  return invoke<RecentRepo[]>("prune_recent_repos");
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke<AppSettings>("save_settings", { settings });
}

export async function syncAppLocale(locale: UiLocale): Promise<void> {
  return invoke<void>("sync_app_locale", { locale });
}

export async function openRepo(
  path: string,
  refArg?: string | null,
): Promise<[RepoContext, CompareSource | null]> {
  return invoke<[RepoContext, CompareSource | null]>("open_repo", {
    path,
    refArg: refArg ?? null,
  });
}

export async function loadRepoContext(repoPath: string): Promise<RepoContext> {
  return invoke<RepoContext>("load_repo_context", { repoPath });
}

export async function switchBranch(
  repoPath: string,
  branch: string,
  isRemote: boolean,
): Promise<RepoContext> {
  return invoke<RepoContext>("switch_branch", { repoPath, branch, isRemote });
}

export async function pickRepoDirectory(): Promise<string | null> {
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: getMessages().workspace.pickRepoTitle,
  });
  return typeof selected === "string" ? selected : null;
}

export async function confirmDestructiveAction(
  message: string,
  okLabel: string,
): Promise<boolean> {
  return ask(message, {
    kind: "warning",
    okLabel,
    cancelLabel: getMessages().common.cancel,
  });
}

export async function loadCommits(
  repoPath: string,
  limit = 60,
  offset = 0,
): Promise<CommitEntry[]> {
  return invoke<CommitEntry[]>("load_commits", { repoPath, limit, offset });
}

export async function loadRefs(repoPath: string): Promise<GitRefEntry[]> {
  return invoke<GitRefEntry[]>("load_refs", { repoPath });
}

export async function loadDiffEntries(
  repoPath: string,
  source: CompareSource,
): Promise<DiffEntriesResponse> {
  return invoke<DiffEntriesResponse>("load_diff_entries", { repoPath, source });
}

export async function loadFileDiff(params: {
  repoPath: string;
  source: CompareSource;
  path: string;
  engine: DiffEngineMode;
  ignoreWhitespace: boolean;
  forceFullView: boolean;
  sinceLastReview: boolean;
}): Promise<FileDiffDetail> {
  return invoke<FileDiffDetail>("load_file_diff", params);
}

export async function expandContextLines(params: {
  afterHash: string;
  oldStart: number;
  newStart: number;
  newEnd: number;
}): Promise<ContextExpansion> {
  return invoke<ContextExpansion>("expand_context_lines", params);
}

export async function loadFileLines(hash: string): Promise<string[] | null> {
  return invoke<string[] | null>("load_file_lines", { hash });
}

export async function loadImageDiff(
  repoPath: string,
  source: CompareSource,
  path: string,
  sinceLastReview: boolean,
): Promise<ImageDiffDetail> {
  return invoke<ImageDiffDetail>("load_image_diff", {
    repoPath,
    source,
    path,
    sinceLastReview,
  });
}

export async function setFileReviewed(
  repoPath: string,
  source: CompareSource,
  path: string,
  reviewed: boolean,
): Promise<ReviewSession> {
  return invoke<ReviewSession>("set_file_reviewed", {
    repoPath,
    source,
    path,
    reviewed,
  });
}

export async function setFilesReviewed(
  repoPath: string,
  source: CompareSource,
  paths: string[],
  reviewed: boolean,
): Promise<ReviewSession> {
  return invoke<ReviewSession>("set_files_reviewed", {
    repoPath,
    source,
    paths,
    reviewed,
  });
}

export async function upsertComment(
  repoPath: string,
  source: CompareSource,
  comment: ReviewComment,
): Promise<ReviewSession> {
  return invoke<ReviewSession>("upsert_comment", { repoPath, source, comment });
}

export async function deleteComment(
  repoPath: string,
  source: CompareSource,
  commentId: string,
): Promise<ReviewSession> {
  return invoke<ReviewSession>("delete_comment", { repoPath, source, commentId });
}

export async function updateCommentsStatus(
  repoPath: string,
  source: CompareSource,
  commentIds: string[],
  status: CommentStatus,
): Promise<ReviewSession> {
  return invoke<ReviewSession>("update_comments_status", {
    repoPath,
    source,
    commentIds,
    status,
  });
}

export async function clearComments(
  repoPath: string,
  source: CompareSource,
): Promise<ReviewSession> {
  return invoke<ReviewSession>("clear_comments", { repoPath, source });
}

export async function resetReviewSession(
  repoPath: string,
  source: CompareSource,
): Promise<ReviewSession> {
  return invoke<ReviewSession>("reset_review_session", { repoPath, source });
}

export async function runAiGrouping(
  repoPath: string,
  source: CompareSource,
  entries: DiffFileEntry[],
  includeFullDiff: boolean,
  locale?: UiLocale,
): Promise<AiGroupingResult> {
  return invoke<AiGroupingResult>("run_ai_grouping", {
    repoPath,
    source,
    entries,
    includeFullDiff,
    locale: locale ?? null,
  });
}

export async function runAiExplain(params: {
  repoPath: string;
  source: CompareSource;
  path: string;
  startLine?: number | null;
  endLine?: number | null;
  snippet?: string | null;
  question?: string | null;
  locale?: UiLocale;
}): Promise<AiExplainResult> {
  return invoke<AiExplainResult>("run_ai_explain", {
    repoPath: params.repoPath,
    source: params.source,
    path: params.path,
    startLine: params.startLine ?? null,
    endLine: params.endLine ?? null,
    snippet: params.snippet ?? null,
    question: params.question ?? null,
    locale: params.locale ?? null,
  });
}

export async function searchDiffText(
  repoPath: string,
  source: CompareSource,
  query: string,
  scopePaths?: string[] | null,
): Promise<DiffSearchResponse> {
  return invoke<DiffSearchResponse>("search_diff_text", {
    repoPath,
    source,
    query,
    scopePaths: scopePaths ?? null,
  });
}

export async function openInEditor(
  repoPath: string,
  filePath: string,
  line?: number | null,
): Promise<void> {
  return invoke<void>("open_in_editor", {
    repoPath,
    filePath,
    line: line ?? null,
  });
}

export async function installCliCommand(): Promise<CliInstallResult> {
  return invoke<CliInstallResult>("install_cli_command");
}

export async function copyTextToClipboard(text: string): Promise<void> {
  try {
    await writeClipboardText(text);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}

export async function listenRepoChanged(
  handler: (payload: { repoPath: string; gitChanged: boolean }) => void,
): Promise<UnlistenFn> {
  return listen<{ repoPath: string; gitChanged: boolean }>(
    "repo-changed",
    (event) => {
      handler(event.payload);
    },
  );
}

export async function listenDiffSummariesEnriched(
  handler: (payload: DiffSummariesEnrichedPayload) => void,
): Promise<UnlistenFn> {
  return listen<DiffSummariesEnrichedPayload>(
    "diff-summaries-enriched",
    (event) => {
      handler(event.payload);
    },
  );
}

export function isMacOsTauri(): boolean {
  return (
    isTauri() &&
    typeof navigator !== "undefined" &&
    /Mac/i.test(navigator.userAgent)
  );
}

export async function watchWindowFullscreen(
  handler: (isFullscreen: boolean) => void,
): Promise<UnlistenFn> {
  const win = getCurrentWebviewWindow();
  let active = true;
  let syncSeq = 0;
  const sync = async () => {
    const seq = ++syncSeq;
    try {
      const current = await win.isFullscreen();
      if (active && seq === syncSeq) {
        handler(current);
      }
    } catch {
      // Non-Tauri preview
    }
  };
  await sync();
  const unlisten = await win.onResized(() => {
    void sync();
  });
  return () => {
    active = false;
    unlisten();
  };
}

export async function listenOpenSettings(
  handler: () => void,
): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen("open-settings", () => {
    handler();
  });
}

export function formatError(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return getMessages().common.unknownError;
}
