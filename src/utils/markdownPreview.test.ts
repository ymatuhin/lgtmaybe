// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn(),
  highlightLines: vi.fn(),
}));

vi.mock("../api/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/tauri")>();
  return {
    ...actual,
    copyTextToClipboard: mocks.copyTextToClipboard,
  };
});

vi.mock("../composables/useSyntaxHighlighter", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../composables/useSyntaxHighlighter")>();
  return {
    ...actual,
    highlightLines: mocks.highlightLines,
  };
});

import { setLanguagePreference } from "../i18n";
import {
  highlightRenderedCodeBlocks,
  normalizeCodeLanguage,
  safeRenderMarkdown,
} from "./markdownPreview";

async function withMockSetHTML(
  run: (setHTMLSpy: ReturnType<typeof vi.fn>) => Promise<void>,
) {
  const setHTMLSpy = vi.fn(function (
    this: HTMLElement,
    html: string,
    _opts?: unknown,
  ) {
    // Simulate native Sanitizer removing <script> and on* handlers
    this.innerHTML = html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/\son\w+="[^"]*"/gi, "");
  });
  const proto = Element.prototype as unknown as Record<string, unknown>;
  const original = proto.setHTML;
  proto.setHTML = setHTMLSpy;
  try {
    await run(setHTMLSpy);
  } finally {
    if (original === undefined) {
      delete proto.setHTML;
    } else {
      proto.setHTML = original;
    }
  }
}

describe("safeRenderMarkdown", () => {
  beforeEach(() => {
    setLanguagePreference("ru");
    mocks.copyTextToClipboard.mockReset();
    mocks.copyTextToClipboard.mockResolvedValue(undefined);
    mocks.highlightLines.mockReset();
  });

  afterEach(() => {
    setLanguagePreference("system");
    vi.useRealTimers();
  });

  it("uses native setHTML sanitizer config when available and scrubs unsafe links, inputs, and untrusted classes", async () => {
    await withMockSetHTML(async (setHTMLSpy) => {
      const container = document.createElement("div");

      await safeRenderMarkdown(
        container,
        [
          "# Заголовок",
          "",
          "- Пункт с `кодом` и <kbd>⌘K</kbd>",
          "- [Безопасная ссылка](https://example.com)",
          "- [Почта](mailto:test@example.com)",
          "- [Якорь](#section)",
          "- [Относительный файл](./docs/guide.md)",
          "- [Лицензия](LICENSE)",
          "- [Опасная ссылка](javascript:alert(1))",
          "- [Protocol-relative](//evil.example/a)",
          '- <a href="/\\evil.example/b">Backslash-relative</a>',
          "",
          '<div class="spinner md-table-wrapper">Spoofed class</div>',
          '<input type="text" value="nope">',
          '<script>alert("xss")</script>',
          '<img src="//evil.example/img.png" onerror="alert(1)">',
        ].join("\n"),
      );

      expect(setHTMLSpy).toHaveBeenCalledTimes(1);
      const opts = setHTMLSpy.mock.calls[0][1] as {
        sanitizer: { elements: string[]; attributes: string[] };
      };
      expect(opts.sanitizer.elements).toContain("h1");
      expect(opts.sanitizer.elements).toContain("kbd");
      expect(opts.sanitizer.elements).not.toContain("script");
      expect(opts.sanitizer.attributes).toContain("href");
      expect(opts.sanitizer.attributes).toContain("open");
      expect(opts.sanitizer.attributes).toContain("start");
      expect(opts.sanitizer.attributes).not.toContain("onerror");

      expect(container.querySelector("h1")?.textContent).toBe("Заголовок");
      expect(container.querySelector("code")?.textContent).toBe("кодом");
      expect(container.querySelector("kbd")?.textContent).toBe("⌘K");
      expect(container.querySelector("script")).toBeNull();
      expect(container.querySelector('input[type="text"]')).toBeNull();
      expect(container.querySelector(".spinner")).toBeNull();
      expect(container.querySelector(".md-table-wrapper")).toBeNull();
      expect(container.querySelector("img")?.getAttribute("onerror")).toBeNull();
      expect(container.querySelector("img")?.getAttribute("src")).toBeNull();

      const links = Array.from(container.querySelectorAll("a"));
      expect(links[0]?.getAttribute("href")).toBe("https://example.com");
      expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
      expect(links[1]?.getAttribute("href")).toBe("mailto:test@example.com");
      expect(links[2]?.getAttribute("href")).toBe("#section");
      expect(links[3]?.getAttribute("href")).toBeNull();
      expect(links[3]?.getAttribute("title")).toBe("./docs/guide.md");
      expect(links[4]?.getAttribute("href")).toBeNull();
      expect(links[4]?.getAttribute("title")).toBe("LICENSE");
      expect(links[5]?.getAttribute("href")).toBeNull();
      expect(links[6]?.getAttribute("href")).toBeNull();
      expect(links[7]?.getAttribute("href")).toBeNull();
    });
  });

  it("falls back to DOMPurify with strict allowlist options when setHTML is unavailable", async () => {
    const proto = Element.prototype as unknown as Record<string, unknown>;
    const original = proto.setHTML;
    delete proto.setHTML;
    const domPurifyMod = await import("dompurify");
    const sanitizeSpy = vi
      .spyOn(domPurifyMod.default, "sanitize")
      .mockImplementation(((dirty: string | Node) => {
        const template = document.createElement("template");
        template.innerHTML = String(dirty)
          .replace(/<script[\s\S]*?<\/script>/gi, "")
          .replace(/\son\w+="[^"]*"/gi, "");
        return template.content;
      }) as unknown as typeof domPurifyMod.default.sanitize);
    try {
      const container = document.createElement("div");
      await safeRenderMarkdown(
        container,
        [
          '<details open><summary>Подробности</summary><p>Текст и <kbd>Esc</kbd></p></details>',
          '<ol start="3"><li>Третий</li></ol>',
          '<img src="https://example.com/a.png" onerror="alert(1)">',
          '<script>alert("xss")</script>',
        ].join("\n\n"),
      );

      expect(sanitizeSpy).toHaveBeenCalledTimes(1);
      const opts = sanitizeSpy.mock.calls[0][1] as Record<string, unknown>;
      expect(opts.RETURN_DOM_FRAGMENT).toBe(true);
      expect(opts.ALLOW_ARIA_ATTR).toBe(false);
      expect(opts.ALLOW_DATA_ATTR).toBe(false);
      expect(opts.ALLOWED_TAGS).toContain("kbd");
      expect(opts.ALLOWED_TAGS).not.toContain("script");
      expect(opts.ALLOWED_ATTR).toContain("open");
      expect(opts.ALLOWED_ATTR).toContain("start");

      expect(container.querySelector("script")).toBeNull();
      expect(container.querySelector("details")?.hasAttribute("open")).toBe(true);
      expect(container.querySelector("summary")?.textContent).toBe("Подробности");
      expect(container.querySelector("kbd")?.textContent).toBe("Esc");
      expect(container.querySelector("ol")?.getAttribute("start")).toBe("3");
      const img = container.querySelector("img");
      expect(img?.getAttribute("src")).toBe("https://example.com/a.png");
      expect(img?.getAttribute("onerror")).toBeNull();
    } finally {
      sanitizeSpy.mockRestore();
      if (original !== undefined) {
        proto.setHTML = original;
      }
    }
  });

  it("marks checked, unchecked, nested, and multi-paragraph task items without affecting plain list items", async () => {
    await withMockSetHTML(async () => {
      const container = document.createElement("div");

      await safeRenderMarkdown(
        container,
        [
          "- [x] Готовая задача",
          "  - [ ] Незавершённая подзадача",
          "- [ ] Задача с абзацами",
          "",
          "  Второй абзац описания",
          "- Обычный пункт",
        ].join("\n"),
      );

      const items = Array.from(container.querySelectorAll("li"));
      expect(items).toHaveLength(4);

      expect(items[0].classList.contains("md-task-item")).toBe(true);
      expect(items[0].classList.contains("md-task-checked")).toBe(true);
      const cb0 = items[0].querySelector<HTMLInputElement>("input.md-task-checkbox");
      expect(cb0?.disabled).toBe(true);
      expect(cb0?.checked).toBe(true);
      expect(cb0?.nextSibling?.nodeValue).toBe("Готовая задача");

      expect(items[1].classList.contains("md-task-item")).toBe(true);
      expect(items[1].classList.contains("md-task-checked")).toBe(false);

      expect(items[2].classList.contains("md-task-item")).toBe(true);
      expect(items[2].querySelectorAll("p")).toHaveLength(2);

      expect(items[3].classList.contains("md-task-item")).toBe(false);
    });
  });

  it("wraps rendered tables in a focusable scroll region and preserves column alignment", async () => {
    await withMockSetHTML(async () => {
      const container = document.createElement("div");

      await safeRenderMarkdown(
        container,
        [
          "| Команда | Центр | Число |",
          "| :--- | :---: | ---: |",
          "| build | ОК | 42 |",
        ].join("\n"),
      );

      const wrapper = container.querySelector(".md-table-wrapper");
      expect(wrapper).not.toBeNull();
      expect(wrapper?.getAttribute("role")).toBe("region");
      expect(wrapper?.getAttribute("aria-label")).toBe("Таблица");
      expect((wrapper as HTMLElement | null)?.tabIndex).toBe(0);

      const headers = Array.from(wrapper!.querySelectorAll("th"));
      expect(headers.map((th) => th.textContent)).toEqual([
        "Команда",
        "Центр",
        "Число",
      ]);
      expect(headers.map((th) => th.getAttribute("align"))).toEqual([
        "left",
        "center",
        "right",
      ]);
    });
  });

  it("enhances GitHub alerts with localized titles while preserving inline formatting and ignoring unknown markers", async () => {
    await withMockSetHTML(async () => {
      const container = document.createElement("div");

      await safeRenderMarkdown(
        container,
        [
          "> [!WARNING]",
          "> Не забудьте про **резервную копию** и `config.json`.",
          "",
          "> [!TIP]",
          ">",
          "> Отдельный абзац совета.",
          "",
          "> [!UNKNOWN]",
          "> Обычная цитата.",
        ].join("\n"),
      );

      const quotes = Array.from(container.querySelectorAll("blockquote"));
      expect(quotes).toHaveLength(3);

      expect(quotes[0].classList.contains("md-alert")).toBe(true);
      expect(quotes[0].classList.contains("md-alert-warning")).toBe(true);
      expect(quotes[0].querySelector(".md-alert-title")?.textContent).toBe(
        "Предупреждение",
      );
      expect(quotes[0].querySelector("strong")?.textContent).toBe(
        "резервную копию",
      );
      expect(quotes[0].querySelector("code")?.textContent).toBe("config.json");
      expect(quotes[0].textContent).not.toContain("[!WARNING]");

      expect(quotes[1].classList.contains("md-alert-tip")).toBe(true);
      expect(quotes[1].querySelector(".md-alert-title")?.textContent).toBe("Совет");
      expect(quotes[1].querySelectorAll("p")).toHaveLength(1);
      expect(quotes[1].querySelector("p")?.textContent).toBe(
        "Отдельный абзац совета.",
      );

      expect(quotes[2].classList.contains("md-alert")).toBe(false);
    });
  });

  it("wraps fenced code blocks with language label and copy button in full mode, and skips chrome in compact mode", async () => {
    vi.useFakeTimers();
    await withMockSetHTML(async () => {
      const fullContainer = document.createElement("div");
      const code = "const x = 1;\n  const y = 2;\n";
      await safeRenderMarkdown(
        fullContainer,
        "```ts\n" + code + "```",
        undefined,
        { mode: "full" },
      );

      const block = fullContainer.querySelector(".md-code-block");
      expect(block).not.toBeNull();
      expect(block?.querySelector(".md-code-lang")?.textContent).toBe(
        "TypeScript",
      );

      const copyBtn = block?.querySelector<HTMLButtonElement>(".md-code-copy");
      expect(copyBtn?.textContent).toBe("Копировать");
      copyBtn?.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(mocks.copyTextToClipboard).toHaveBeenCalledWith(code);
      expect(copyBtn?.textContent).toBe("Скопировано");
      expect(copyBtn?.classList.contains("is-copied")).toBe(true);

      vi.advanceTimersByTime(1600);
      expect(copyBtn?.textContent).toBe("Копировать");
      expect(copyBtn?.classList.contains("is-copied")).toBe(false);

      const compactContainer = document.createElement("div");
      await safeRenderMarkdown(
        compactContainer,
        "```ts\nconst a = 1;\n```",
        undefined,
        { mode: "compact" },
      );
      expect(compactContainer.querySelector(".md-code-block")).toBeNull();
      expect(compactContainer.querySelector("pre > code")?.textContent).toBe(
        "const a = 1;\n",
      );
    });
  });

  it("highlights supported fenced code blocks via highlightLines without losing text or newlines", async () => {
    mocks.highlightLines.mockResolvedValue([
      [
        { content: "const", offset: 0, color: "#c678dd" },
        { content: " n = 1;", offset: 5, color: "#abb2bf" },
      ],
      [{ content: "return n;", offset: 0, color: "#c678dd" }],
    ]);

    await withMockSetHTML(async () => {
      const container = document.createElement("div");
      document.body.appendChild(container);
      try {
        await safeRenderMarkdown(
          container,
          [
            "```ts",
            "const n = 1;",
            "return n;",
            "```",
            "",
            "```unknownlang",
            "raw text",
            "```",
          ].join("\n"),
        );

        await highlightRenderedCodeBlocks(container, {
          shikiTheme: "one-dark-pro",
          cacheKeyPrefix: "abc",
        });

        expect(normalizeCodeLanguage("ts")).toBe("typescript");
        expect(mocks.highlightLines).toHaveBeenCalledTimes(1);
        expect(mocks.highlightLines).toHaveBeenCalledWith(
          "md:abc:0",
          ["const n = 1;", "return n;", ""],
          "typescript",
          "one-dark-pro",
        );

        const tsCode = container.querySelector("code.language-ts");
        expect(tsCode?.textContent).toBe("const n = 1;\nreturn n;");
        const spans = Array.from(tsCode!.querySelectorAll("span"));
        expect(spans[0]?.style.color).toBe("#c678dd");
        expect(spans[0]?.textContent).toBe("const");

        const unknownCode = container.querySelector("code.language-unknownlang");
        expect(unknownCode?.querySelectorAll("span")).toHaveLength(0);
        expect(unknownCode?.textContent).toBe("raw text\n");
      } finally {
        container.remove();
      }
    });
  });

  it("preserves inline markdown diff marks when highlighting code blocks", async () => {
    mocks.highlightLines.mockResolvedValue([
      [
        { content: "const", offset: 0, color: "#c678dd" },
        { content: " mode = ", offset: 5, color: "#abb2bf" },
        { content: '"fast"', offset: 13, color: "#98c379" },
      ],
    ]);

    const container = document.createElement("div");
    container.innerHTML =
      '<div class="md-code-block"><pre class="md-diff-added"><code class="language-ts">const mode = <mark class="md-diff-span-add">"fast"</mark></code></pre></div>';
    document.body.appendChild(container);
    try {
      await highlightRenderedCodeBlocks(container, {
        shikiTheme: "one-dark-pro",
        cacheKeyPrefix: "diff-code",
      });

      const codeEl = container.querySelector("code.language-ts")!;
      expect(codeEl.textContent).toBe('const mode = "fast"');
      const mark = codeEl.querySelector("mark.md-diff-span-add");
      expect(mark?.textContent).toBe('"fast"');
      expect(mark?.querySelector("span")?.style.color).toBe("#98c379");
    } finally {
      container.remove();
    }
  });
});
