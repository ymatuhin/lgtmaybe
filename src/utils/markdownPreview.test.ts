// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguagePreference } from "../i18n";
import { safeRenderMarkdown } from "./markdownPreview";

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
  beforeEach(() => setLanguagePreference("ru"));
  afterEach(() => setLanguagePreference("system"));
  it("uses native setHTML sanitizer config when available and scrubs unsafe links", async () => {
    await withMockSetHTML(async (setHTMLSpy) => {
      const container = document.createElement("div");

      await safeRenderMarkdown(
        container,
        [
          "# Заголовок",
          "",
          "- Пункт с `кодом`",
          "- [Безопасная ссылка](https://example.com)",
          "- [Опасная ссылка](javascript:alert(1))",
          "- [Protocol-relative](//evil.example/a)",
          "",
          '<script>alert("xss")</script>',
          '<img src="//evil.example/img.png" onerror="alert(1)">',
        ].join("\n"),
      );

      expect(setHTMLSpy).toHaveBeenCalledTimes(1);
      const opts = setHTMLSpy.mock.calls[0][1] as {
        sanitizer: { elements: string[]; attributes: string[] };
      };
      expect(opts.sanitizer.elements).toContain("h1");
      expect(opts.sanitizer.elements).not.toContain("script");
      expect(opts.sanitizer.attributes).toContain("href");
      expect(opts.sanitizer.attributes).not.toContain("onerror");

      expect(container.querySelector("h1")?.textContent).toBe("Заголовок");
      expect(container.querySelector("code")?.textContent).toBe("кодом");
      expect(container.querySelector("script")).toBeNull();
      expect(container.querySelector("img")?.getAttribute("onerror")).toBeNull();
      expect(container.querySelector("img")?.getAttribute("src")).toBeNull();

      const links = Array.from(container.querySelectorAll("a"));
      expect(links[0]?.getAttribute("href")).toBe("https://example.com");
      expect(links[0]?.getAttribute("rel")).toBe("noopener noreferrer");
      expect(links[1]?.getAttribute("href")).toBeNull();
      expect(links[2]?.getAttribute("href")).toBeNull();
    });
  });

  it("wraps rendered tables in a focusable scroll region", async () => {
    await withMockSetHTML(async () => {
      const container = document.createElement("div");

      await safeRenderMarkdown(
        container,
        ["| Команда | Описание |", "| --- | --- |", "| build | Сборка |"].join(
          "\n",
        ),
      );

      const wrapper = container.querySelector(".md-table-wrapper");
      expect(wrapper).not.toBeNull();
      expect(wrapper?.getAttribute("role")).toBe("region");
      expect(wrapper?.getAttribute("aria-label")).toBe("Таблица");
      expect((wrapper as HTMLElement | null)?.tabIndex).toBe(0);
      expect(wrapper?.querySelector("table th")?.textContent).toBe("Команда");
    });
  });
});
