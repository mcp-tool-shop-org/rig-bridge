// WCAG 2.2 accessibility & theme-contract tests for site/ (landing page + Starlight handbook).

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SITE_ROOT = resolve(REPO_ROOT, "site");

function readSiteFile(relPath: string): string {
  return readFileSync(resolve(SITE_ROOT, relPath), "utf8");
}

function relativeLuminance(hex: string): number {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  }
  const channels = [0, 2, 4].map((i) => {
    const v = parseInt(clean.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!match || match[1] === undefined) {
    throw new Error(`Missing CSS block for selector: ${selector}`);
  }
  return match[1];
}

function parseCustomProps(block: string): Record<string, string> {
  const props: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    props[match[1]!.trim()] = match[2]!.trim();
  }
  return props;
}

describe("site/ accessibility & theme contracts", () => {
  it("pins @mcptoolshop/site-theme to ^2.4.2 in site/package.json", () => {
    const pkg = JSON.parse(readSiteFile("package.json")) as {
      dependencies?: Record<string, string>;
    };
    const version = pkg.dependencies?.["@mcptoolshop/site-theme"];
    expect(version).toBeDefined();
    expect(version).toMatch(/^\^2\.([4-9]|\d{2,})\./);
    expect(version).toBe("^2.4.2");
  });

  it("scopes Starlight dark tokens and defines WCAG AA light-mode contrast tokens", () => {
    const css = readSiteFile("src/styles/starlight-custom.css");

    // Must not apply bare unscoped :root dark overrides
    expect(css).not.toMatch(/(^|\n)\s*:root\s*\{/);
    expect(css).toContain(":root:not([data-theme='light'])");

    const darkTokens = parseCustomProps(extractCssBlock(css, ":root:not([data-theme='light'])"));
    const lightTokens = parseCustomProps(extractCssBlock(css, ":root[data-theme='light']"));

    // Dark mode interactive border >= 3:1 (SC 1.4.11) & text >= 4.5:1 (SC 1.4.3)
    expect(contrastRatio(darkTokens["--sl-color-border-interactive"]!, darkTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(darkTokens["--sl-color-gray-5"]!, darkTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(darkTokens["--sl-color-hairline"]!, darkTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(darkTokens["--sl-color-text"]!, darkTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkTokens["--sl-color-text"]!, darkTokens["--sl-color-bg-inline-code"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkTokens["--sl-color-text-accent"]!, darkTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(4.5);

    // Light mode normal text tokens >= 4.5:1 (SC 1.4.3)
    expect(contrastRatio(lightTokens["--sl-color-text"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-white"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-gray-1"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-gray-2"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-gray-3"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-gray-4"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-text-accent"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-text-accent"]!, lightTokens["--sl-color-bg-nav"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-accent-high"]!, lightTokens["--sl-color-accent-low"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-text-invert"]!, lightTokens["--sl-color-bg-accent"]!)).toBeGreaterThanOrEqual(4.5);

    // Light mode interactive border >= 3:1 (SC 1.4.11)
    expect(contrastRatio(lightTokens["--sl-color-gray-5"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(lightTokens["--sl-color-hairline"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(lightTokens["--sl-color-border-interactive"]!, lightTokens["--sl-color-bg"]!)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(lightTokens["--sl-color-border-interactive"]!, lightTokens["--sl-color-bg-nav"]!)).toBeGreaterThanOrEqual(3);

    // Starlight control border contrast (05c70fca) & handbook skip link clearance (1d63aa68)
    expect(css).toContain("mobile-starlight-toc summary");
    expect(css).toContain(".pagination-links a");
    expect(css).toContain(".pagefind-ui__search-input");
    expect(css).toContain(".sl-skip-link:focus");
    expect(css).toContain("var(--sl-nav-height");

    // Light-mode linked inline code >= 4.5:1 (SC 1.4.3)
    expect(contrastRatio(lightTokens["--sl-color-accent-high"]!, lightTokens["--sl-color-bg-inline-code"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightTokens["--sl-color-white"]!, "#d4d4d8")).toBeGreaterThanOrEqual(4.5);
    expect(css).toContain(":root[data-theme='light'] .sl-markdown-content a code:not(:where(.not-content *))");
    expect(css).toContain("site-search button[data-open-modal] > kbd");

    // Visible focus outlines for scrollable regions & table reset
    expect(css).toContain(".st-table-wrap:focus-visible");
    expect(css).toContain("display: table;");
    expect(css).toContain("overflow: visible;");
    expect(css).toContain("margin-top: 0;");
    expect(css).toContain("pre[tabindex='0']:focus-visible");
  });

  it("enforces border contrast, 24px target size, and 320px reflow guards in global.css", () => {
    const css = readSiteFile("src/styles/global.css");
    const themeTokens = parseCustomProps(extractCssBlock(css, "@theme"));

    // SC 1.4.11: >= 3:1 border contrast against #09090b surface and #18181b raised surface
    expect(themeTokens["--color-edge"]).toBeDefined();
    expect(themeTokens["--color-edge-interactive"]).toBeDefined();
    expect(contrastRatio(themeTokens["--color-edge"]!, "#09090b")).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(themeTokens["--color-edge"]!, "#18181b")).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(themeTokens["--color-edge-interactive"]!, "#09090b")).toBeGreaterThanOrEqual(3);

    // SC 2.5.8: minimum 24px target height on nav/footer links and buttons
    expect(css).toMatch(/header\s+nav\s+a/);
    expect(css).toMatch(/footer\s+nav\s+a/);
    expect(css).toMatch(/min-height:\s*24px/);

    // SC 2.5.8 (55c7d7df): focused landing skip link in normal flow above header
    expect(css).toContain('body > a[href="#main"]:focus');
    expect(css).toContain("position: static !important");
    expect(css).toContain("min-height: 44px");

    // SC 1.4.10: 320px reflow & horizontal scroll wrappers
    expect(css).toMatch(/\.grid\s*>\s*\*[\s\S]*min-width:\s*0/);
    expect(css).toMatch(/div:has\(>\s*table\)[\s\S]*overflow-x:\s*auto/);
    expect(css).toMatch(/main\s+pre[\s\S]*overflow-x:\s*auto/);
  });

  it("wires Label-in-Name Search.astro override and keyboard-scrollable Markdown tables/code blocks", () => {
    const astroConfig = readSiteFile("astro.config.mjs");
    expect(existsSync(resolve(SITE_ROOT, "src/components/Search.astro"))).toBe(true);
    expect(existsSync(resolve(SITE_ROOT, "src/components/MarkdownContent.astro"))).toBe(true);

    expect(astroConfig).toContain("Search: './src/components/Search.astro'");
    expect(astroConfig).toContain("MarkdownContent: './src/components/MarkdownContent.astro'");
    expect(astroConfig).toContain("tabIndex = 0");
    expect(astroConfig).toContain("accessibleCodeBlocksPlugin");

    // SC 2.5.3 & SC 3.3.2 (1468907c): Search override removes shortcut <kbd> and mounts visible label
    const searchAstro = readSiteFile("src/components/Search.astro");
    expect(searchAstro).toContain("@astrojs/starlight/components/Search.astro");
    expect(searchAstro).toContain("shortcut.remove()");
    expect(searchAstro).toContain("display: none !important;");
    expect(searchAstro).toContain("data-st-search-label");
    expect(searchAstro).toContain("Search documentation");
    expect(searchAstro).toContain("data-st-search-status");

    // SC 2.1.1 & SC 1.3.1 (08216a37): Starlight handbook tables wrapped & code region labels deduped
    const mdContent = readSiteFile("src/components/MarkdownContent.astro");
    expect(mdContent).toContain("@mcptoolshop/site-theme/accessible-tables");
    expect(mdContent).toContain("wrapAccessibleTablesHtml");
    expect(mdContent).toContain("dedupeCodeRegionLabels");

    // SC 2.1.1 & SC 1.3.1 (08216a37): Landing page marks overflowing code blocks & tables with unique labels
    const indexAstro = readSiteFile("src/pages/index.astro");
    expect(indexAstro).toContain("setAttribute('tabindex', '0')");
    expect(indexAstro).toContain("setAttribute('role', 'region')");
    expect(indexAstro).toContain("labelCounts");
    expect(indexAstro).toContain("main pre");
    expect(indexAstro).toContain("main div:has(> table)");
  });
});
