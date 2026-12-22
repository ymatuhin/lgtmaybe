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
  onOpenSettings?: () => void;
  onOpenShortcuts?: () => void;
  onToggleLeftPanel?: () => void;
  onToggleRightPanel?: () => void;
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
        draftCommentCount: options.draftCommentCount,
        isLoading: false,
        loadingLabel: null,
        leftPanelOpen: true,
        rightPanelOpen: false,
        overlayTitlebar: options.overlayTitlebar,
        onOpenPromptExport: options.onOpenPromptExport,
        onOpenSettings: options.onOpenSettings,
        onOpenShortcuts: options.onOpenShortcuts,
        onToggleLeftPanel: options.onToggleLeftPanel,
        onToggleRightPanel: options.onToggleRightPanel,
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
  it("does not render the right section without a repo", () => {
    const view = mountHeader({ repoContext: null, draftCommentCount: 0 });
    try {
      expect(view.container.querySelector(".header-right")).toBeNull();
      expect(view.container.textContent).not.toContain("Скопировать промпт");
    } finally {
      view.unmount();
    }
  });

  it("hides copy prompt button when there are no draft comments", () => {
    const view = mountHeader({ repoContext: SAMPLE_REPO, draftCommentCount: 0 });
    try {
      expect(view.container.querySelector(".header-right")).not.toBeNull();
      expect(view.container.textContent).not.toContain("Скопировать промпт");
    } finally {
      view.unmount();
    }
  });

  it("renders copy prompt button with draft count when draft comments exist", () => {
    const onOpenPromptExport = vi.fn();
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
      draftCommentCount: 2,
      onOpenPromptExport,
    });
    try {
      const button = Array.from(
        view.container.querySelectorAll<HTMLButtonElement>(".header-right button"),
      ).find((b) => b.textContent?.includes("Скопировать промпт"));
      expect(button?.querySelector(".count-chip")?.textContent?.trim()).toBe("2");

      button?.click();
      expect(onOpenPromptExport).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it("places panel toggles at the header edges and emits toggles", () => {
    const onToggleLeftPanel = vi.fn();
    const onToggleRightPanel = vi.fn();
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
      draftCommentCount: 2,
      onToggleLeftPanel,
      onToggleRightPanel,
    });
    try {
      const left = view.container.querySelector(".header-left")?.firstElementChild;
      const right = view.container.querySelector(".header-right")?.lastElementChild;
      expect(left?.getAttribute("aria-label")).toBe("Левая панель");
      expect(right?.getAttribute("aria-label")).toBe("Правая панель");
      expect(left?.getAttribute("aria-expanded")).toBe("true");
      expect(right?.getAttribute("aria-expanded")).toBe("false");
      expect(left?.hasAttribute("aria-pressed")).toBe(false);
      expect(right?.hasAttribute("aria-pressed")).toBe(false);
      (left as HTMLButtonElement).click();
      (right as HTMLButtonElement).click();
      expect(onToggleLeftPanel).toHaveBeenCalledTimes(1);
      expect(onToggleRightPanel).toHaveBeenCalledTimes(1);
      expect(view.container.textContent).not.toContain("просмотрено");
    } finally {
      view.unmount();
    }
  });

  it("emits settings and shortcuts from header buttons", () => {
    const onOpenSettings = vi.fn();
    const onOpenShortcuts = vi.fn();
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
      draftCommentCount: 0,
      onOpenSettings,
      onOpenShortcuts,
    });
    try {
      view.container
        .querySelector<HTMLButtonElement>('button[aria-label="Настройки"]')!
        .click();
      view.container
        .querySelector<HTMLButtonElement>('button[aria-label="Горячие клавиши"]')!
        .click();
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
      expect(onOpenShortcuts).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it("shows repo, branch and worktrees in one select, even with a single worktree", () => {
    const single = mountHeader({ repoContext: SAMPLE_REPO, draftCommentCount: 0 });
    try {
      const select = single.container.querySelector<HTMLSelectElement>(".repo-select")!;
      expect(select.options[0].textContent?.trim()).toBe("demo / main");
      const group = select.querySelector('optgroup[label="Рабочие деревья"]');
      expect(group?.textContent).toContain("Других рабочих деревьев нет");
    } finally {
      single.unmount();
    }

    const multi = mountHeader({
      repoContext: {
        ...SAMPLE_REPO,
        worktrees: [
          { path: "/tmp/demo", branch: "main", headSha: "a", isCurrent: true, isBare: false },
          { path: "/tmp/demo-feature", branch: "feature", headSha: "b", isCurrent: false, isBare: false },
        ],
      },
      draftCommentCount: 0,
    });
    try {
      const group = multi.container.querySelector('optgroup[label="Рабочие деревья"]');
      const labels = Array.from(group?.querySelectorAll("option") ?? []).map((o) =>
        o.textContent?.trim(),
      );
      expect(labels).toEqual(["demo-feature / feature"]);
    } finally {
      multi.unmount();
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
