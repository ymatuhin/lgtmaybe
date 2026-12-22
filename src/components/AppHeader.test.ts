// @vitest-environment happy-dom
import { createApp, h } from "vue";
import { describe, expect, it, vi } from "vitest";

import AppHeader from "./AppHeader.vue";
import type { RepoContext } from "../types/ipc";

const SAMPLE_REPO: RepoContext = {
  rootPath: "/tmp/demo",
  displayName: "demo",
  currentBranch: "main",
  headSha: "abcdef1234567",
  worktrees: [],
  recentRepos: [],
};

function mountHeader(options: {
  repoContext: RepoContext | null;
  draftCommentCount: number;
  overlayTitlebar?: boolean;
  onOpenPromptExport?: () => void;
}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp({
    render() {
      return h(AppHeader, {
        repoContext: options.repoContext,
        compareSource: { kind: "uncommitted" },
        commits: [],
        refs: [],
        reviewedCount: 1,
        totalFileCount: 3,
        draftCommentCount: options.draftCommentCount,
        totalCommentCount: options.draftCommentCount,
        isLoading: false,
        loadingLabel: null,
        isRunningAi: false,
        rightPanelOpen: false,
        rightPanelTab: "ai",
        aiStageCount: 0,
        overlayTitlebar: options.overlayTitlebar,
        onOpenPromptExport: options.onOpenPromptExport,
      });
    },
  });
  app.mount(container);

  return {
    container,
    unmount() {
      app.unmount();
      container.remove();
    },
  };
}

describe("AppHeader", () => {
  it("does not render settings button or right section without a repo", () => {
    const view = mountHeader({ repoContext: null, draftCommentCount: 0 });
    try {
      expect(view.container.textContent).not.toContain("Настройки");
      expect(view.container.querySelector(".header-right")).toBeNull();
      expect(view.container.textContent).not.toContain("Скопировать промпт");
    } finally {
      view.unmount();
    }
  });

  it("hides copy prompt button when there are no draft comments", () => {
    const view = mountHeader({ repoContext: SAMPLE_REPO, draftCommentCount: 0 });
    try {
      expect(view.container.textContent).not.toContain("Настройки");
      expect(view.container.querySelector(".header-right")).not.toBeNull();
      expect(view.container.textContent).not.toContain("Скопировать промпт");
    } finally {
      view.unmount();
    }
  });

  it("renders copy prompt as the rightmost item when draft comments exist", () => {
    const onOpenPromptExport = vi.fn();
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
      draftCommentCount: 2,
      onOpenPromptExport,
    });
    try {
      expect(view.container.textContent).not.toContain("Настройки");

      const headerRight = view.container.querySelector(".header-right");
      expect(headerRight).not.toBeNull();

      const lastChild = headerRight?.lastElementChild as HTMLButtonElement | null;
      expect(lastChild?.tagName).toBe("BUTTON");
      expect(lastChild?.textContent).toContain("Скопировать промпт");
      expect(lastChild?.querySelector(".count-chip")?.textContent?.trim()).toBe("2");

      lastChild?.click();
      expect(onOpenPromptExport).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it("marks header as deep drag region and toggles overlay titlebar class", () => {
    const defaultView = mountHeader({
      repoContext: SAMPLE_REPO,
      draftCommentCount: 0,
    });
    try {
      const header = defaultView.container.querySelector(".app-header");
      expect(header?.getAttribute("data-tauri-drag-region")).toBe("deep");
      expect(header?.classList.contains("has-overlay-titlebar")).toBe(false);
    } finally {
      defaultView.unmount();
    }

    const overlayView = mountHeader({
      repoContext: SAMPLE_REPO,
      draftCommentCount: 0,
      overlayTitlebar: true,
    });
    try {
      const header = overlayView.container.querySelector(".app-header");
      expect(header?.getAttribute("data-tauri-drag-region")).toBe("deep");
      expect(header?.classList.contains("has-overlay-titlebar")).toBe(true);
    } finally {
      overlayView.unmount();
    }
  });
});
