import { describe, expect, it } from "vitest";

import { useWorkspaceTabs } from "./useWorkspaceTabs";

describe("useWorkspaceTabs", () => {
  it("starts with a single empty tab and creates additional tabs", () => {
    const state = useWorkspaceTabs();
    expect(state.tabs.value).toHaveLength(1);
    expect(state.activeTab.value.repoPath).toBeNull();

    state.createTab();
    expect(state.tabs.value).toHaveLength(2);
  });

  it("opens incoming CLI launches in background with unread dot when a repo is already active", () => {
    const state = useWorkspaceTabs();
    state.syncActiveFromWorkspace(
      {
        rootPath: "/repo/one",
        displayName: "one",
        currentBranch: "main",
        headSha: "aaa",
        worktrees: [],
        recentRepos: [],
      },
      { kind: "uncommitted" },
    );

    const firstId = state.activeTabId.value;
    const outcome = state.receiveIncomingLaunch({
      repoPath: "/repo/two",
      displayName: "two",
      currentBranch: "feat/tabs",
      compareSource: null,
      initialRefArg: null,
      contextApplied: true,
      contextError: null,
    });

    expect(outcome.kind).toBe("background-added");
    expect(state.activeTabId.value).toBe(firstId);
    expect(state.tabs.value).toHaveLength(2);
    expect(state.tabs.value[1]).toMatchObject({
      repoPath: "/repo/two",
      title: "two",
      branch: "feat/tabs",
      hasUpdate: true,
      openReviewPanelOnActivate: true,
    });

    const activated = state.activateTab(state.tabs.value[1].id);
    expect(activated?.hasUpdate).toBe(false);
    expect(state.activeTabId.value).toBe(state.tabs.value[1].id);
  });

  it("reuses and marks an existing inactive tab when the same repo is launched again", () => {
    const state = useWorkspaceTabs();
    state.syncActiveFromWorkspace(
      {
        rootPath: "/repo/one",
        displayName: "one",
        currentBranch: "main",
        headSha: "aaa",
        worktrees: [],
        recentRepos: [],
      },
      { kind: "uncommitted" },
    );

    state.receiveIncomingLaunch({
      repoPath: "/repo/two",
      displayName: "two",
      currentBranch: "main",
      compareSource: null,
      initialRefArg: null,
      contextApplied: false,
      contextError: null,
    });
    state.tabs.value[1].hasUpdate = false;

    const second = state.receiveIncomingLaunch({
      repoPath: "/repo/two/",
      displayName: "two",
      currentBranch: "fix/bug",
      compareSource: { kind: "commit", sha: "abc1234" },
      initialRefArg: "abc1234",
      contextApplied: true,
      contextError: null,
    });

    expect(second.kind).toBe("background-updated");
    expect(state.tabs.value).toHaveLength(2);
    expect(state.tabs.value[1]).toMatchObject({
      branch: "fix/bug",
      compareSource: { kind: "commit", sha: "abc1234" },
      hasUpdate: true,
      openReviewPanelOnActivate: true,
    });
  });

  it("loads directly into an empty active tab on incoming launch", () => {
    const state = useWorkspaceTabs();
    const outcome = state.receiveIncomingLaunch({
      repoPath: "/repo/first",
      displayName: "first",
      currentBranch: "main",
      compareSource: null,
      initialRefArg: null,
      contextApplied: false,
      contextError: null,
    });

    expect(outcome.kind).toBe("load-active");
    expect(state.tabs.value).toHaveLength(1);
    expect(state.activeTab.value.repoPath).toBe("/repo/first");
    expect(state.activeTab.value.hasUpdate).toBe(false);
  });

  it("signals closedLast when closing the only remaining tab and falls back to neighbor otherwise", () => {
    const state = useWorkspaceTabs();
    expect(state.closeTab(state.activeTabId.value)).toEqual({
      closedLast: true,
      nextActive: null,
    });

    const firstId = state.activeTabId.value;
    const second = state.createTab();
    expect(state.activeTabId.value).toBe(second.id);

    const closed = state.closeTab(second.id);
    expect(closed.closedLast).toBe(false);
    expect(closed.nextActive?.id).toBe(firstId);
    expect(state.tabs.value).toHaveLength(1);
  });

  it("resets compareSource to uncommitted, clears stale snapshot, and stores pendingContextError on re-launch without ref", () => {
    const state = useWorkspaceTabs();
    state.syncActiveFromWorkspace(
      {
        rootPath: "/repo/one",
        displayName: "one",
        currentBranch: "main",
        headSha: "aaa",
        worktrees: [],
        recentRepos: [],
      },
      { kind: "uncommitted" },
    );

    state.receiveIncomingLaunch({
      repoPath: "/repo/two",
      displayName: "two",
      currentBranch: "main",
      compareSource: { kind: "commit", sha: "abc1234" },
      initialRefArg: "abc1234",
      contextApplied: false,
      contextError: null,
    });
    state.tabs.value[1].snapshot = {
      selectedFilePath: "a.ts",
      selectedStageId: null,
      scrollTop: 500,
      collapsedFilePaths: [],
      fileFilter: "unreviewed",
      searchQuery: "old",
      isRightPanelOpen: true,
    };

    const updated = state.receiveIncomingLaunch({
      repoPath: "/repo/two",
      displayName: "two",
      currentBranch: "main",
      compareSource: null,
      initialRefArg: null,
      contextApplied: true,
      contextError: "Bad context",
    });

    expect(updated.kind).toBe("background-updated");
    expect(state.tabs.value[1].compareSource).toEqual({ kind: "uncommitted" });
    expect(state.tabs.value[1].snapshot).toBeNull();
    expect(state.tabs.value[1].pendingContextError).toBe("Bad context");
    expect(state.tabs.value[1].openReviewPanelOnActivate).toBe(true);
  });
});
