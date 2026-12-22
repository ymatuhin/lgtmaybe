import { marked } from "marked";

import { getMessages } from "../i18n";

const ALLOWED_ELEMENTS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "br",
  "hr",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "strong",
  "b",
  "em",
  "i",
  "del",
  "s",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "input",
  "span",
  "div",
  "details",
  "summary",
];

const ALLOWED_ATTRIBUTES = [
  "href",
  "src",
  "alt",
  "title",
  "class",
  "type",
  "checked",
  "disabled",
  "align",
];

type DomPurifyInstance = typeof import("dompurify")["default"];
let domPurifyPromise: Promise<DomPurifyInstance> | null = null;

function loadDomPurify(): Promise<DomPurifyInstance> {
  domPurifyPromise ??= import("dompurify").then((mod) => {
    const raw = (mod.default ?? mod) as unknown as DomPurifyInstance &
      ((win: Window) => DomPurifyInstance);
    return typeof raw.sanitize === "function" ? raw : raw(window);
  });
  return domPurifyPromise;
}

function isSafeUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("//") || trimmed.startsWith("\\\\")) {
    return false;
  }
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return true;
  }
  try {
    const parsed = new URL(trimmed, "https://example.invalid");
    return (
      parsed.protocol === "http:" ||
      parsed.protocol === "https:" ||
      parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

function scrubRenderedLinksAndInputs(container: HTMLElement) {
  for (const anchor of container.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const href = anchor.getAttribute("href") ?? "";
    if (!isSafeUrl(href)) {
      anchor.removeAttribute("href");
    } else if (/^https?:/i.test(href)) {
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    }
  }
  for (const img of container.querySelectorAll<HTMLImageElement>("img[src]")) {
    const src = img.getAttribute("src") ?? "";
    if (!isSafeUrl(src)) {
      img.removeAttribute("src");
    }
  }
  for (const input of container.querySelectorAll<HTMLInputElement>("input")) {
    if (input.getAttribute("type")?.toLowerCase() !== "checkbox") {
      input.remove();
    } else {
      input.disabled = true;
    }
  }
}

function wrapRenderedTables(container: HTMLElement) {
  for (const table of container.querySelectorAll("table")) {
    if (table.parentElement?.classList.contains("md-table-wrapper")) continue;
    const wrapper = document.createElement("div");
    wrapper.className = "md-table-wrapper";
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", getMessages().common.tableAriaLabel);
    table.replaceWith(wrapper);
    wrapper.append(table);
  }
}

export async function safeRenderMarkdown(
  el: HTMLElement,
  markdown: string,
  isCancelled?: () => boolean,
): Promise<void> {
  const rawHtml = marked.parse(markdown, {
    gfm: true,
    breaks: false,
    async: false,
  }) as string;

  const tmp = document.createElement("div");

  if ("setHTML" in Element.prototype) {
    (
      tmp as unknown as {
        setHTML: (
          html: string,
          opts?: { sanitizer?: { elements: string[]; attributes: string[] } },
        ) => void;
      }
    ).setHTML(rawHtml, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRIBUTES,
      },
    });
  } else {
    const DOMPurify = await loadDomPurify();
    if (isCancelled?.()) return;
    tmp.innerHTML = DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS: [...ALLOWED_ELEMENTS, "#text"],
      ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      KEEP_CONTENT: false,
    });
  }

  if (isCancelled?.()) return;
  scrubRenderedLinksAndInputs(tmp);
  wrapRenderedTables(tmp);
  el.replaceChildren(...tmp.childNodes);
}
