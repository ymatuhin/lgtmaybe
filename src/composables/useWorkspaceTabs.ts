import { computed, ref } from "vue";

import type { CompareSource, OpenTabPayload, RepoContext } from "../types/ipc";
import type { FileFilter } from "../utils/fileTree";

export interface TabUiSnapshot {
  selectedFilePath: string | null;
  selectedStageId: string | null;
  scrollTop: number;
  scrollAnchorPath?: string | null;
  scrollAnchorOffset?: number;
  collapsedFilePaths: string[];
  fileFilter: FileFilter;
  searchQuery: string;
  isRightPanelOpen?: boolean;
  seenUpdatedVersions?: Record<string, string>;
}

export interface WorkspaceTab {
  id: string;
  repoPath: string | null;
  title: string | null;
  branch: string | null;
  compareSource: CompareSource;
  hasUpdate: boolean;
  pendingRefArg: string | null;
  openReviewPanelOnActivate: boolean;
  pendingContextError?: string | null;
  snapshot: TabUiSnapshot | null;
}

export type IncomingTabOutcome =
  | { kind: "load-active"; tab: WorkspaceTab; contextError: string | null }
  | { kind: "background-added"; tab: WorkspaceTab }
  | { kind: "background-updated"; tab: WorkspaceTab }
  | { kind: "noop" };

function normalizeRepoPath(path: string): string {
  return path.replace(/\/+$/, "") || path;
}

function folderName(path: string): string {
  return normalizeRepoPath(path).split("/").filter(Boolean).pop() ?? path;
}

export function useWorkspaceTabs() {
  let nextId = 1;

  function createEmptyTab(): WorkspaceTab {
    return {
      id: `tab-${nextId++}`,
      repoPath: null,
      title: null,
      branch: null,
      compareSource: { kind: "uncommitted" },
      hasUpdate: false,
      pendingRefArg: null,
      openReviewPanelOnActivate: false,
      pendingContextError: null,
      snapshot: null,
    };
  }

  const initialTab = createEmptyTab();
  const tabs = ref<WorkspaceTab[]>([initialTab]);
  const activeTabId = ref<string>(initialTab.id);

  const activeTab = computed(
    () => tabs.value.find((t) => t.id === activeTabId.value) ?? tabs.value[0],
  );

  function saveActiveSnapshot(snapshot: TabUiSnapshot) {
    const current = activeTab.value;
    if (!current) return;
    current.snapshot = {
      ...snapshot,
      collapsedFilePaths: [...snapshot.collapsedFilePaths],
      seenUpdatedVersions: snapshot.seenUpdatedVersions
        ? { ...snapshot.seenUpdatedVersions }
        : undefined,
    };
  }

  function syncActiveFromWorkspace(
    repoContext: RepoContext | null,
    compareSource: CompareSource,
  ) {
    const current = activeTab.value;
    if (!current) return;
    if (!repoContext) {
      current.repoPath = null;
      current.title = null;
      current.branch = null;
      current.compareSource = { kind: "uncommitted" };
      current.hasUpdate = false;
      current.pendingRefArg = null;
      current.openReviewPanelOnActivate = false;
      return;
    }
    current.repoPath = repoContext.rootPath;
    current.title = repoContext.displayName || folderName(repoContext.rootPath);
    current.branch = repoContext.currentBranch || null;
    current.compareSource = compareSource;
    current.hasUpdate = false;
    current.pendingRefArg = null;
    current.openReviewPanelOnActivate = false;
  }

  function createTab(snapshot?: TabUiSnapshot): WorkspaceTab {
    if (snapshot) {
      saveActiveSnapshot(snapshot);
    }
    const tab = createEmptyTab();
    tabs.value = [...tabs.value, tab];
    activeTabId.value = tab.id;
    return tab;
  }

  function activateTab(
    tabId: string,
    snapshot?: TabUiSnapshot,
  ): WorkspaceTab | null {
    if (tabId === activeTabId.value) return null;
    const target = tabs.value.find((t) => t.id === tabId);
    if (!target) return null;
    if (snapshot) {
      saveActiveSnapshot(snapshot);
    }
    activeTabId.value = target.id;
    target.hasUpdate = false;
    return target;
  }

  function activateTabByIndex(
    index: number,
    snapshot?: TabUiSnapshot,
  ): WorkspaceTab | null {
    const target = tabs.value[index];
    if (!target) return null;
    return activateTab(target.id, snapshot);
  }

  function activateRelativeTab(
    delta: 1 | -1,
    snapshot?: TabUiSnapshot,
  ): WorkspaceTab | null {
    if (tabs.value.length <= 1) return null;
    const currentIdx = tabs.value.findIndex((t) => t.id === activeTabId.value);
    const nextIdx =
      (currentIdx + delta + tabs.value.length) % tabs.value.length;
    return activateTab(tabs.value[nextIdx].id, snapshot);
  }

  function closeTab(tabId: string): {
    closedLast: boolean;
    nextActive: WorkspaceTab | null;
  } {
    if (tabs.value.length <= 1) {
      return { closedLast: true, nextActive: null };
    }
    const idx = tabs.value.findIndex((t) => t.id === tabId);
    if (idx === -1) {
      return { closedLast: false, nextActive: null };
    }
    const wasActive = tabId === activeTabId.value;
    const nextList = tabs.value.filter((t) => t.id !== tabId);
    tabs.value = nextList;

    if (!wasActive) {
      return { closedLast: false, nextActive: null };
    }

    const fallback = nextList[Math.min(idx, nextList.length - 1)];
    activeTabId.value = fallback.id;
    fallback.hasUpdate = false;
    return { closedLast: false, nextActive: fallback };
  }

  function receiveIncomingLaunch(payload: OpenTabPayload): IncomingTabOutcome {
    if (!payload.repoPath) {
      return { kind: "noop" };
    }
    const normalized = normalizeRepoPath(payload.repoPath);
    const existing = tabs.value.find(
      (t) => t.repoPath && normalizeRepoPath(t.repoPath) === normalized,
    );

    if (existing) {
      if (payload.displayName) existing.title = payload.displayName;
      if (payload.currentBranch) existing.branch = payload.currentBranch;
      existing.compareSource = payload.compareSource ?? { kind: "uncommitted" };
      existing.pendingRefArg = payload.compareSource
        ? null
        : payload.initialRefArg;
      existing.snapshot = null;
      if (payload.contextApplied) {
        existing.openReviewPanelOnActivate = true;
      }

      if (existing.id === activeTabId.value) {
        existing.hasUpdate = false;
        existing.pendingContextError = null;
        return {
          kind: "load-active",
          tab: existing,
          contextError: payload.contextError,
        };
      }

      existing.hasUpdate = true;
      existing.pendingContextError = payload.contextError;
      return { kind: "background-updated", tab: existing };
    }

    const current = activeTab.value;
    if (current && !current.repoPath) {
      current.repoPath = payload.repoPath;
      current.title = payload.displayName || folderName(payload.repoPath);
      current.branch = payload.currentBranch;
      current.compareSource = payload.compareSource ?? { kind: "uncommitted" };
      current.pendingRefArg = payload.compareSource
        ? null
        : payload.initialRefArg;
      current.openReviewPanelOnActivate = payload.contextApplied;
      current.hasUpdate = false;
      return {
        kind: "load-active",
        tab: current,
        contextError: payload.contextError,
      };
    }

    const bgTab: WorkspaceTab = {
      id: `tab-${nextId++}`,
      repoPath: payload.repoPath,
      title: payload.displayName || folderName(payload.repoPath),
      branch: payload.currentBranch,
      compareSource: payload.compareSource ?? { kind: "uncommitted" },
      hasUpdate: true,
      pendingRefArg: payload.compareSource ? null : payload.initialRefArg,
      openReviewPanelOnActivate: payload.contextApplied,
      pendingContextError: payload.contextError,
      snapshot: null,
    };
    tabs.value = [...tabs.value, bgTab];
    return { kind: "background-added", tab: bgTab };
  }

  return {
    tabs,
    activeTabId,
    activeTab,
    saveActiveSnapshot,
    syncActiveFromWorkspace,
    createTab,
    activateTab,
    activateTabByIndex,
    activateRelativeTab,
    closeTab,
    receiveIncomingLaunch,
  };
}
