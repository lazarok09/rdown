import DOMPurify from "dompurify";
import hljs from "highlight.js";
import { Marked, type Tokens } from "marked";

let mermaidPromise: Promise<typeof import("mermaid")> | null = null;
let mermaidCounter = 0;

export function slugify(text: string): string {
  let slug = "";
  let prevDash = false;
  for (const ch of text) {
    if (/[a-zA-Z0-9]/.test(ch)) {
      slug += ch.toLowerCase();
      prevDash = false;
    } else if (!prevDash && slug.length > 0) {
      slug += "-";
      prevDash = true;
    }
  }
  while (slug.endsWith("-")) {
    slug = slug.slice(0, -1);
  }
  return slug || "section";
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Renders Markdown to sanitized HTML with syntax-highlighted code blocks,
 * copy-code buttons, deterministic heading IDs (`<turnId>--<slug>`),
 * and deferred Mermaid diagram placeholders.
 */
export function renderMarkdownHtml(markdown: string, turnId: string): string {
  const slugCounts = new Map<string, number>();

  const marked = new Marked({
    gfm: true,
    breaks: false,
  });

  marked.use({
    renderer: {
      heading(token: Tokens.Heading) {
        const innerHtml = this.parser.parseInline(token.tokens);
        const plain = token.text.replace(/\*\*/g, "").replace(/`/g, "").trim();
        const base = slugify(plain);
        const count = slugCounts.get(base) ?? 0;
        const slug = count === 0 ? base : `${base}-${count}`;
        slugCounts.set(base, count + 1);
        const id = `${turnId}--${slug}`;
        return `<h${token.depth} id="${escapeHtml(id)}" data-heading-slug="${escapeHtml(slug)}">${innerHtml}</h${token.depth}>\n`;
      },
      code(token: Tokens.Code) {
        const lang = (token.lang || "").trim().toLowerCase();
        if (lang === "mermaid") {
          return `<div class="mermaid-block"><div class="code-header"><span class="code-lang">MERMAID</span><button type="button" class="copy-code-btn" data-copy-raw="${escapeHtml(token.text)}">Copy</button></div><div class="mermaid-diagram" data-mermaid-source="${escapeHtml(token.text)}"></div></div>\n`;
        }

        let highlighted: string;
        let displayLang = lang || "text";
        if (lang && hljs.getLanguage(lang)) {
          highlighted = hljs.highlight(token.text, { language: lang }).value;
        } else {
          const auto = hljs.highlightAuto(token.text);
          highlighted = auto.value;
          if (!lang && auto.language) {
            displayLang = auto.language;
          }
        }

        return `<div class="code-block"><div class="code-header"><span class="code-lang">${escapeHtml(displayLang.toUpperCase())}</span><button type="button" class="copy-code-btn" data-copy-raw="${escapeHtml(token.text)}">Copy</button></div><pre><code class="hljs language-${escapeHtml(displayLang)}">${highlighted}</code></pre></div>\n`;
      },
    },
  });

  const rawHtml = marked.parse(markdown, { async: false }) as string;
  return DOMPurify.sanitize(rawHtml, {
    ADD_ATTR: ["data-heading-slug", "data-copy-raw", "data-mermaid-source", "target", "rel"],
  });
}

/**
 * Hydrates copy-code buttons and lazily loads + renders Mermaid diagrams
 * ONLY when `.mermaid-diagram` nodes exist inside `container`.
 */
export async function enhanceRenderedMarkdown(container: HTMLElement): Promise<void> {
  const copyButtons = container.querySelectorAll<HTMLButtonElement>(".copy-code-btn");
  copyButtons.forEach((btn) => {
    if (btn.dataset.bound === "1") return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", async () => {
      const text = btn.dataset.copyRaw || "";
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = "Copied";
        btn.classList.add("copied");
        window.setTimeout(() => {
          btn.textContent = orig;
          btn.classList.remove("copied");
        }, 1400);
      } catch {
        btn.textContent = "Failed";
      }
    });
  });

  const mermaidNodes = Array.from(
    container.querySelectorAll<HTMLElement>(".mermaid-diagram:not([data-rendered='1'])")
  );
  if (mermaidNodes.length === 0) return;

  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => {
      mod.default.initialize({
        startOnLoad: false,
        theme: "dark",
        securityLevel: "strict",
        themeVariables: {
          background: "#0e1118",
          primaryColor: "#171b26",
          primaryBorderColor: "#22d3ee",
          primaryTextColor: "#eceef4",
          lineColor: "#22d3ee",
          secondaryColor: "#11141c",
          tertiaryColor: "#11141c",
          fontFamily: "JetBrains Mono, Cascadia Code, ui-monospace, monospace",
        },
      });
      return mod;
    });
  }

  const mermaid = (await mermaidPromise).default;
  for (const node of mermaidNodes) {
    const src = node.dataset.mermaidSource || "";
    node.dataset.rendered = "1";
    try {
      const id = `rdown-mermaid-${++mermaidCounter}`;
      const { svg } = await mermaid.render(id, src);
      node.innerHTML = svg;
    } catch (err) {
      node.innerHTML = `<pre class="mermaid-fallback"><code>${escapeHtml(src)}</code></pre><div class="mermaid-error">Diagram render warning: ${escapeHtml(String(err))}</div>`;
    }
  }
}
