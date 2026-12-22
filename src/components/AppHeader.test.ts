// @vitest-environment happy-dom
import { createApp, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import AppHeader from "./AppHeader.vue";
import type { GitRefEntry, RepoContext } from "../types/ipc";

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
  refs?: GitRefEntry[];
  loadingLabel?: string | null;
  overlayTitlebar?: boolean;
  onOpenRepo?: (path: string) => void;
  onSwitchBranch?: (payload: { branch: string; isRemote: boolean }) => void;
  onOpenPromptExport?: () => void;
  onOpenSettings?: () => void;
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
        refs: options.refs ?? [],
        draftCommentCount: options.draftCommentCount,
        isLoading: false,
        loadingLabel: options.loadingLabel ?? null,
        leftPanelOpen: true,
        rightPanelOpen: false,
        overlayTitlebar: options.overlayTitlebar,
        onOpenRepo: options.onOpenRepo,
        onSwitchBranch: options.onSwitchBranch,
        onOpenPromptExport: options.onOpenPromptExport,
        onOpenSettings: options.onOpenSettings,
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
  beforeEach(() => setLanguagePreference("ru"));
  afterEach(() => setLanguagePreference("system"));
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

  it("emits settings from header button and does not render shortcuts button", () => {
    const onOpenSettings = vi.fn();
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
      draftCommentCount: 0,
      onOpenSettings,
    });
    try {
      view.container
        .querySelector<HTMLButtonElement>('button[aria-label="Настройки"]')!
        .click();
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
      expect(
        Array.from(view.container.querySelectorAll("button")).some(
          (b) =>
            b.textContent?.trim() === "?" ||
            b.getAttribute("aria-label") === "Горячие клавиши",
        ),
      ).toBe(false);
    } finally {
      view.unmount();
    }
  });

  it("searches projects, worktrees and branches independently", async () => {
    const onOpenRepo = vi.fn();
    const onSwitchBranch = vi.fn();
    const multi = mountHeader({
      repoContext: {
        ...SAMPLE_REPO,
        recentRepos: [{ name: "other", path: "/tmp/other", lastOpenedAt: 0 }],
        worktrees: [
          { path: "/tmp/demo", branch: "main", headSha: "a", isCurrent: true, isBare: false },
          { path: "/tmp/demo-feature", branch: "feature", headSha: "b", isCurrent: false, isBare: false },
        ],
      },
      refs: [
        { name: "main", kind: "branch", sha: "a" },
        { name: "feature", kind: "branch", sha: "b" },
        { name: "fix/local", kind: "branch", sha: "c" },
        { name: "origin/main", kind: "remote", sha: "a" },
        { name: "origin/remote-only", kind: "remote", sha: "d" },
        { name: "v1.0.0", kind: "tag", sha: "e" },
      ],
      draftCommentCount: 0,
      onOpenRepo,
      onSwitchBranch,
    });
    try {
      const open = async (label: string) => {
        multi.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click();
        await nextTick();
      };
      const rows = () => Array.from(multi.container.querySelectorAll<HTMLButtonElement>(".row"));
      await open("Проект");
      expect(rows()).toHaveLength(2);
      rows()[1].click();
      expect(onOpenRepo).toHaveBeenCalledWith("/tmp/other");
      await open("Рабочее дерево");
      expect(rows()[0].textContent).toContain("Основное дерево");
      rows()[1].click();
      expect(onOpenRepo).toHaveBeenCalledWith("/tmp/demo-feature");
      onOpenRepo.mockClear();

      await open("Ветка");
      expect(rows()).toHaveLength(4);
      expect(rows()[1].textContent).toContain("feature (дерево: demo-feature)");
      rows()[0].click();
      expect(onOpenRepo).not.toHaveBeenCalled();
      expect(onSwitchBranch).not.toHaveBeenCalled();
      await open("Ветка");
      rows()[1].click();
      expect(onOpenRepo).toHaveBeenCalledWith("/tmp/demo-feature");
      expect(onSwitchBranch).not.toHaveBeenCalled();

      await open("Ветка");
      rows()[2].click();
      expect(onSwitchBranch).toHaveBeenCalledWith({ branch: "fix/local", isRemote: false });
      await open("Ветка");
      const input = multi.container.querySelector("input")!;
      input.value = "REMOTE";
      input.dispatchEvent(new Event("input"));
      await nextTick();
      expect(rows()).toHaveLength(1);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      expect(onSwitchBranch).toHaveBeenCalledWith({ branch: "origin/remote-only", isRemote: true });
    } finally {
      multi.unmount();
    }
  });

  it("shows detached HEAD and disables all pickers during loading", () => {
    const detached = mountHeader({
      repoContext: { ...SAMPLE_REPO, currentBranch: "abcdef1" },
      refs: [{ name: "main", kind: "branch", sha: "a" }],
      loadingLabel: "Переключение на main…",
      draftCommentCount: 0,
    });
    try {
      const buttons = detached.container.querySelectorAll<HTMLButtonElement>(".trigger");
      expect(buttons).toHaveLength(3);
      expect(buttons[2].textContent).toContain("abcdef1");
      expect(Array.from(buttons).every(button => button.disabled)).toBe(true);
    } finally {
      detached.unmount();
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
