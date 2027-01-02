// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import AppHeader from "./AppHeader.vue";
import type {
  CommitEntry,
  CompareSource,
  GitRefEntry,
  RepoContext,
} from "../types/ipc";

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
  compareSource?: CompareSource;
  commits?: CommitEntry[];
  rangeCommits?: CommitEntry[];
  isLoadingRangeCommits?: boolean;
  rangeOrigin?: {
    base: string;
    head: string;
    mergeBase?: boolean;
    commits: CommitEntry[];
  } | null;
  refs?: GitRefEntry[];
  loadingLabel?: string | null;
  defaultRangeMergeBase?: boolean;
  onOpenRepo?: (path: string) => void;
  onChangeSource?: (source: CompareSource) => void;
  onSelectRangeCommit?: (sha: string) => void;
  onReturnToRange?: () => void;
  onUpdateRangeMergeBasePreference?: (enabled: boolean) => void;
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
        compareSource: options.compareSource ?? { kind: "uncommitted" },
        commits: options.commits ?? [],
        rangeCommits: options.rangeCommits,
        isLoadingRangeCommits: options.isLoadingRangeCommits,
        rangeOrigin: options.rangeOrigin,
        refs: options.refs ?? [],
        isLoading: false,
        loadingLabel: options.loadingLabel ?? null,
        leftPanelOpen: true,
        rightPanelOpen: false,
        defaultRangeMergeBase: options.defaultRangeMergeBase,
        onOpenRepo: options.onOpenRepo,
        onChangeSource: options.onChangeSource,
        onSelectRangeCommit: options.onSelectRangeCommit,
        onReturnToRange: options.onReturnToRange,
        onUpdateRangeMergeBasePreference:
          options.onUpdateRangeMergeBasePreference,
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
  it("does not render the right section or open-repo button without a repo", () => {
    const view = mountHeader({ repoContext: null });
    try {
      expect(view.container.querySelector(".header-right")).toBeNull();
      expect(view.container.querySelectorAll("button")).toHaveLength(0);
    } finally {
      view.unmount();
    }
  });

  it("places panel toggles at the header edges and emits toggles", () => {
    const onToggleLeftPanel = vi.fn();
    const onToggleRightPanel = vi.fn();
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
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

  it("searches projects and worktrees independently and renders current branch as read-only badge", async () => {
    const onOpenRepo = vi.fn();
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
      onOpenRepo,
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

      expect(
        multi.container.querySelector('button[aria-label="Ветка"]'),
      ).toBeNull();
      const branchBadge = multi.container.querySelector<HTMLElement>(".branch-badge");
      expect(branchBadge).not.toBeNull();
      expect(branchBadge?.getAttribute("aria-label")).toBeNull();
      expect(branchBadge?.getAttribute("title")).toBe("Ветка: main");
      expect(branchBadge?.textContent?.trim()).toBe("main");
    } finally {
      multi.unmount();
    }
  });

  it("shows detached HEAD in read-only badge and disables pickers during loading", () => {
    const detached = mountHeader({
      repoContext: { ...SAMPLE_REPO, currentBranch: "abcdef1" },
      refs: [{ name: "main", kind: "branch", sha: "a" }],
      loadingLabel: "Сканирование изменений…",
    });
    try {
      const buttons = detached.container.querySelectorAll<HTMLButtonElement>(".trigger");
      expect(buttons).toHaveLength(1);
      expect(buttons[0].disabled).toBe(true);
      expect(
        detached.container.querySelector(".branch-badge")?.textContent?.trim(),
      ).toBe("abcdef1");
    } finally {
      detached.unmount();
    }
  });

  it("hides worktree picker for single-worktree repo and shows it for multi-worktree repo", () => {
    const single = mountHeader({
      repoContext: {
        ...SAMPLE_REPO,
        worktrees: [
          { path: "/tmp/demo", branch: "main", headSha: "a", isCurrent: true, isBare: false },
        ],
      },
    });
    const multi = mountHeader({
      repoContext: {
        ...SAMPLE_REPO,
        worktrees: [
          { path: "/tmp/demo", branch: "main", headSha: "a", isCurrent: true, isBare: false },
          { path: "/tmp/demo-wt", branch: "feat", headSha: "b", isCurrent: false, isBare: false },
        ],
      },
    });
    try {
      expect(
        single.container.querySelector('button[aria-label="Рабочее дерево"]'),
      ).toBeNull();
      expect(single.container.querySelector(".separator")?.textContent).toBe("/");

      expect(
        multi.container.querySelector('button[aria-label="Рабочее дерево"]'),
      ).not.toBeNull();
      expect(multi.container.querySelector(".separator")?.textContent).toBe("/");
    } finally {
      single.unmount();
      multi.unmount();
    }
  });

  it("uses HeaderPicker for range base and compare refs, supports search, and emits changeSource", async () => {
    const onChangeSource = vi.fn();
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
      compareSource: { kind: "range", base: "main", head: "HEAD" },
      refs: [
        { name: "main", kind: "branch", sha: "aaa1111", author: "Alice", date: "1d", subject: "init" },
        { name: "release/v2", kind: "branch", sha: "bbb2222", author: "Bob", date: "2h", subject: "prep" },
        { name: "v1.0.0", kind: "tag", sha: "ccc3333" },
        { name: "origin/dev", kind: "remote", sha: "ddd4444" },
      ],
      onChangeSource,
    });
    try {
      expect(view.container.querySelectorAll("select")).toHaveLength(0);

      const baseTrigger = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="База"]',
      )!;
      expect(baseTrigger.textContent).toContain("main");
      baseTrigger.click();
      await nextTick();

      const baseInput = view.container.querySelector<HTMLInputElement>(".menu input")!;
      baseInput.value = "v1.0";
      baseInput.dispatchEvent(new Event("input"));
      await nextTick();

      const baseRows = Array.from(view.container.querySelectorAll<HTMLButtonElement>(".row"));
      expect(baseRows).toHaveLength(1);
      expect(baseRows[0].textContent).toContain("v1.0.0");
      baseRows[0].click();
      await nextTick();

      expect(onChangeSource).toHaveBeenCalledWith({
        kind: "range",
        base: "v1.0.0",
        head: "HEAD",
      });

      const headTrigger = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Сравнить с"]',
      )!;
      headTrigger.click();
      await nextTick();

      const headInput = view.container.querySelector<HTMLInputElement>(".menu input")!;
      headInput.value = "origin/dev";
      headInput.dispatchEvent(new Event("input"));
      await nextTick();

      const headRows = Array.from(view.container.querySelectorAll<HTMLButtonElement>(".row"));
      expect(headRows).toHaveLength(1);
      headRows[0].click();
      await nextTick();

      expect(onChangeSource).toHaveBeenLastCalledWith({
        kind: "range",
        base: "v1.0.0",
        head: "origin/dev",
      });

      // Toggle merge-base checkbox (...) and swap refs
      const mergeBaseCheckbox = view.container.querySelector<HTMLInputElement>(
        '.range-check-toggle input[type="checkbox"]',
      )!;
      expect(mergeBaseCheckbox.checked).toBe(false);
      mergeBaseCheckbox.checked = true;
      mergeBaseCheckbox.dispatchEvent(new Event("change"));
      await nextTick();
      expect(onChangeSource).toHaveBeenLastCalledWith({
        kind: "range",
        base: "v1.0.0",
        head: "origin/dev",
        mergeBase: true,
      });

      view.container
        .querySelector<HTMLButtonElement>('button[aria-label="Поменять местами"]')!
        .click();
      await nextTick();
      expect(onChangeSource).toHaveBeenLastCalledWith({
        kind: "range",
        base: "origin/dev",
        head: "v1.0.0",
        mergeBase: true,
      });
    } finally {
      view.unmount();
    }
  });

  it("renders merge-base checkbox with help popover, persists preference on toggle, and restores default when entering range mode", async () => {
    const onUpdatePref = vi.fn();
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
      compareSource: { kind: "range", base: "main", head: "v0.0.10" },
      onUpdateRangeMergeBasePreference: onUpdatePref,
    });

    try {
      const toggleLabel = view.container.querySelector<HTMLLabelElement>(
        ".range-check-toggle",
      )!;
      expect(toggleLabel.textContent?.trim()).toBe("От ветвления (...)");
      expect(toggleLabel.getAttribute("title")).toContain("main...v0.0.10");

      const checkbox = toggleLabel.querySelector<HTMLInputElement>(
        'input[type="checkbox"]',
      )!;
      expect(checkbox.checked).toBe(false);

      const helpBtn =
        view.container.querySelector<HTMLButtonElement>(".filter-help-btn")!;
      const popoverId = helpBtn.getAttribute("popovertarget")!;
      expect(popoverId).toBeTruthy();
      expect(helpBtn.getAttribute("aria-expanded")).toBe("false");

      const popover = view.container.querySelector<HTMLElement>(
        `#${CSS.escape(popoverId)}`,
      )!;
      expect(popover.getAttribute("popover")).toBe("auto");
      expect(popover.querySelector(".range-help-title")?.textContent?.trim()).toBe(
        "От ветвления (...)",
      );
      expect(popover.querySelectorAll(".range-help-item")).toHaveLength(0);
      expect(popover.querySelectorAll(".range-help-body")).toHaveLength(2);
      expect(popover.textContent).toContain("main..v0.0.10");
      expect(popover.textContent).toContain("main...v0.0.10");
      expect(popover.textContent).toContain("⇄");

      // Checking merge-base emits preference update
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event("change"));
      await nextTick();
      expect(onUpdatePref).toHaveBeenCalledWith(true);

      // Toggle events update aria-expanded on the ? button
      popover.dispatchEvent(Object.assign(new Event("toggle"), { newState: "open" }));
      await nextTick();
      expect(helpBtn.getAttribute("aria-expanded")).toBe("true");

      popover.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" }));
      await nextTick();
      expect(helpBtn.getAttribute("aria-expanded")).toBe("false");
    } finally {
      view.unmount();
    }

    // Switching to range mode respects saved defaultRangeMergeBase: true
    const onChangeSource = vi.fn();
    const viewSaved = mountHeader({
      repoContext: SAMPLE_REPO,
      compareSource: { kind: "uncommitted" },
      refs: [{ name: "main", kind: "branch", sha: "abc1234" }],
      defaultRangeMergeBase: true,
      onChangeSource,
    });
    try {
      const rangeBtn = Array.from(
        viewSaved.container.querySelectorAll<HTMLButtonElement>("button"),
      ).find((b) => b.textContent?.trim() === "Сравнение")!;
      rangeBtn.click();
      await nextTick();
      expect(onChangeSource).toHaveBeenCalledWith({
        kind: "range",
        base: "main",
        head: "HEAD",
        mergeBase: true,
      });
    } finally {
      viewSaved.unmount();
    }
  });

  it("switches uncommitted scope filter between all, staged, and worktree", async () => {
    const compareSource = ref<CompareSource>({ kind: "uncommitted" });
    const onChangeSource = vi.fn((next: CompareSource) => {
      compareSource.value = next;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const app = createApp({
      render() {
        return h(AppHeader, {
          repoContext: SAMPLE_REPO,
          compareSource: compareSource.value,
          commits: [],
          refs: [],
          isLoading: false,
          loadingLabel: null,
          leftPanelOpen: true,
          rightPanelOpen: false,
          onChangeSource,
        });
      },
    });
    app.mount(container);
    try {
      const buttons = container.querySelectorAll<HTMLButtonElement>(
        '.uncommitted-scope button',
      );
      expect(buttons).toHaveLength(3);
      expect(buttons[0].getAttribute("aria-pressed")).toBe("true");

      // Clicking already-active scope button is a no-op
      buttons[0].click();
      await nextTick();
      expect(onChangeSource).not.toHaveBeenCalled();

      buttons[1].click();
      await nextTick();
      expect(onChangeSource).toHaveBeenLastCalledWith({
        kind: "uncommitted",
        scope: "staged",
      });

      buttons[2].click();
      await nextTick();
      expect(onChangeSource).toHaveBeenLastCalledWith({
        kind: "uncommitted",
        scope: "worktree",
      });

      buttons[0].click();
      await nextTick();
      expect(onChangeSource).toHaveBeenLastCalledWith({ kind: "uncommitted" });
    } finally {
      app.unmount();
      container.remove();
    }
  });

  it("shows commit body and navigates to previous and next commits", async () => {
    const onChangeSource = vi.fn();
    const commits: CommitEntry[] = [
      {
        sha: "ccc3333",
        shortSha: "ccc3333",
        summary: "latest",
        body: "",
        author: "Alice",
        relativeDate: "1m",
        timestamp: 300,
        parents: ["bbb2222"],
      },
      {
        sha: "bbb2222",
        shortSha: "bbb2222",
        summary: "middle",
        body: "Detailed explanation\nSecond line",
        author: "Bob",
        relativeDate: "5m",
        timestamp: 200,
        parents: ["aaa1111"],
      },
      {
        sha: "aaa1111",
        shortSha: "aaa1111",
        summary: "oldest",
        body: "",
        author: "Carol",
        relativeDate: "10m",
        timestamp: 100,
        parents: [],
      },
    ];
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
      compareSource: { kind: "commit", sha: "bbb2222" },
      commits,
      onChangeSource,
    });
    try {
      expect(view.container.querySelector(".commit-body-text")?.textContent).toBe(
        "Detailed explanation\nSecond line",
      );
      const prevBtn = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Предыдущий коммит"]',
      )!;
      const nextBtn = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Следующий коммит"]',
      )!;
      expect(prevBtn.disabled).toBe(false);
      expect(nextBtn.disabled).toBe(false);

      prevBtn.click();
      expect(onChangeSource).toHaveBeenLastCalledWith({
        kind: "commit",
        sha: "aaa1111",
      });
      nextBtn.click();
      expect(onChangeSource).toHaveBeenLastCalledWith({
        kind: "commit",
        sha: "ccc3333",
      });
    } finally {
      view.unmount();
    }

    const latestView = mountHeader({
      repoContext: SAMPLE_REPO,
      compareSource: { kind: "commit", sha: "ccc3333" },
      commits,
    });
    try {
      expect(latestView.container.querySelector(".commit-body-bar")).toBeNull();
      expect(
        latestView.container.querySelector<HTMLButtonElement>(
          'button[aria-label="Следующий коммит"]',
        )!.disabled,
      ).toBe(true);
      expect(
        latestView.container.querySelector<HTMLButtonElement>(
          'button[aria-label="Предыдущий коммит"]',
        )!.disabled,
      ).toBe(false);
    } finally {
      latestView.unmount();
    }
  });

  it("marks header as deep drag region", () => {
    const view = mountHeader({
      repoContext: SAMPLE_REPO,
    });
    try {
      const header = view.container.querySelector(".app-header");
      expect(header?.getAttribute("data-tauri-drag-region")).toBe("deep");
    } finally {
      view.unmount();
    }
  });

  it("closes open picker when clicking drag-region header or tab bar above it", async () => {
    const tabBar = document.createElement("nav");
    tabBar.className = "tab-bar";
    tabBar.setAttribute("data-tauri-drag-region", "deep");
    document.body.appendChild(tabBar);

    const simulateTauriDrag = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-tauri-drag-region="deep"]')) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    document.addEventListener("mousedown", simulateTauriDrag);

    const view = mountHeader({
      repoContext: SAMPLE_REPO,
    });
    try {
      const trigger = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Проект"]',
      )!;
      const header = view.container.querySelector<HTMLElement>(".app-header")!;

      trigger.click();
      await nextTick();
      const menu = view.container.querySelector<HTMLElement>(".menu")!;
      expect(menu).not.toBeNull();
      expect(menu.getAttribute("data-tauri-drag-region")).toBe("false");

      // Mousedown inside menu keeps it open
      menu.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      await nextTick();
      expect(view.container.querySelector(".menu")).not.toBeNull();

      // Clicking the header drag-region bar closes the menu
      header.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      await nextTick();
      expect(view.container.querySelector(".menu")).toBeNull();

      // Reopen and click the tab bar above it
      trigger.click();
      await nextTick();
      expect(view.container.querySelector(".menu")).not.toBeNull();

      tabBar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      await nextTick();
      expect(view.container.querySelector(".menu")).toBeNull();

      // Reopen and click trigger button to toggle closed without reopening
      trigger.click();
      await nextTick();
      expect(view.container.querySelector(".menu")).not.toBeNull();

      trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      trigger.click();
      await nextTick();
      expect(view.container.querySelector(".menu")).toBeNull();
    } finally {
      document.removeEventListener("mousedown", simulateTauriDrag);
      view.unmount();
      tabBar.remove();
    }
  });

  it("renders range commits picker in range mode and navigates within range origin in commit mode", async () => {
    const rangeCommits: CommitEntry[] = [
      {
        sha: "r222222",
        shortSha: "r222222",
        summary: "second range commit",
        body: "Range commit body",
        author: "Alice",
        relativeDate: "2m",
        timestamp: 200,
        parents: ["r111111"],
      },
      {
        sha: "r111111",
        shortSha: "r111111",
        summary: "first range commit",
        body: "",
        author: "Bob",
        relativeDate: "5m",
        timestamp: 100,
        parents: ["base000"],
      },
    ];

    const loadingView = mountHeader({
      repoContext: SAMPLE_REPO,
      compareSource: { kind: "range", base: "main", head: "HEAD" },
      rangeCommits: [],
      isLoadingRangeCommits: true,
    });
    try {
      const trigger = loadingView.container.querySelector<HTMLButtonElement>(
        '.range-commits-picker button[aria-label="Коммиты в диапазоне"]',
      )!;
      expect(trigger.disabled).toBe(true);
      expect(trigger.textContent).toContain("Коммиты…");
    } finally {
      loadingView.unmount();
    }

    const onSelectRangeCommit = vi.fn();
    const rangeView = mountHeader({
      repoContext: SAMPLE_REPO,
      compareSource: { kind: "range", base: "main", head: "HEAD", mergeBase: true },
      rangeCommits,
      isLoadingRangeCommits: false,
      onSelectRangeCommit,
    });
    try {
      const trigger = rangeView.container.querySelector<HTMLButtonElement>(
        '.range-commits-picker button[aria-label="Коммиты в диапазоне"]',
      )!;
      expect(trigger.disabled).toBe(false);
      expect(trigger.textContent).toContain("2 коммита");

      trigger.click();
      await nextTick();
      const rows = Array.from(
        rangeView.container.querySelectorAll<HTMLButtonElement>(".range-commits-picker .row"),
      );
      expect(rows).toHaveLength(2);
      expect(rows[0].textContent).toContain("r222222 · second range commit");
      rows[0].click();
      expect(onSelectRangeCommit).toHaveBeenCalledWith("r222222");
    } finally {
      rangeView.unmount();
    }

    const onChangeSource = vi.fn();
    const onReturnToRange = vi.fn();
    const onStepRangeCommit = vi.fn();
    const commitView = mountHeader({
      repoContext: SAMPLE_REPO,
      compareSource: { kind: "commit", sha: "r222222" },
      commits: [
        {
          sha: "other99",
          shortSha: "other99",
          summary: "unrelated commit",
          body: "",
          author: "Carol",
          relativeDate: "1d",
          timestamp: 50,
          parents: [],
        },
      ],
      rangeOrigin: {
        base: "main",
        head: "HEAD",
        mergeBase: true,
        commits: rangeCommits,
      },
      onChangeSource,
      onSelectRangeCommit: onStepRangeCommit,
      onReturnToRange,
    });
    try {
      const backBtn = commitView.container.querySelector<HTMLButtonElement>(
        ".range-back-btn",
      )!;
      expect(backBtn).not.toBeNull();
      expect(backBtn.textContent).toContain("К main...HEAD");
      expect(commitView.container.querySelector(".commit-body-text")?.textContent).toBe(
        "Range commit body",
      );

      backBtn.click();
      expect(onReturnToRange).toHaveBeenCalledTimes(1);

      // Stepping to previous commit in range emits selectRangeCommit, not changeSource
      const prevBtn = commitView.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Предыдущий коммит"]',
      )!;
      const nextBtn = commitView.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Следующий коммит"]',
      )!;
      expect(nextBtn.disabled).toBe(true);
      expect(prevBtn.disabled).toBe(false);
      prevBtn.click();
      expect(onStepRangeCommit).toHaveBeenCalledWith("r111111");
      expect(onChangeSource).not.toHaveBeenCalled();

      // Selecting from commit picker also emits selectRangeCommit
      commitView.container
        .querySelector<HTMLButtonElement>('.commit-select button[aria-label="Выбрать коммит"]')!
        .click();
      await nextTick();
      const rows = Array.from(
        commitView.container.querySelectorAll<HTMLButtonElement>(".commit-select .row"),
      );
      expect(rows).toHaveLength(2);
      rows[1].click();
      expect(onStepRangeCommit).toHaveBeenLastCalledWith("r111111");
      expect(onChangeSource).not.toHaveBeenCalled();
    } finally {
      commitView.unmount();
    }
  });
});
