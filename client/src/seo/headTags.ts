/**
 * Builds the <head> markup for a ready-made (prerendered) public page from
 * the shared route config. Pure string code: used at build time only.
 */
import { resolvePageMeta, socialMetaTags, type PublicRouteMeta } from "./publicRoutes";

/** Marks head tags written at build time so the browser app can tidy them up. */
export const PRERENDER_ATTR = "data-prerender";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Title text plus the extra tags (canonical, robots, social) for one page. */
export function buildHeadParts(route: PublicRouteMeta): { title: string; description: string; extraTags: string } {
  const meta = resolvePageMeta(route);
  const lines = [
    `<link rel="canonical" href="${escapeHtml(meta.canonical)}" ${PRERENDER_ATTR} />`,
    `<meta name="robots" content="${escapeHtml(meta.robots)}" ${PRERENDER_ATTR} />`,
    ...socialMetaTags(meta).map(
      (t) => `<meta ${t.attr}="${escapeHtml(t.key)}" content="${escapeHtml(t.content)}" ${PRERENDER_ATTR} />`,
    ),
  ];
  return { title: meta.title, description: meta.description, extraTags: lines.join("\n    ") };
}

/**
 * Puts a page's head tags and body markup into the built index.html.
 * Throws if the template does not have the expected spots, so a template
 * change can never silently produce pages without metadata.
 */
export function injectPage(template: string, route: PublicRouteMeta, appHtml: string): string {
  const { title, description, extraTags } = buildHeadParts(route);
  const steps: Array<[RegExp, string, string]> = [
    [/<title>[\s\S]*?<\/title>/, `<title>${escapeHtml(title)}</title>`, "<title>"],
    [
      /<meta name="description" content="[^"]*" \/>/,
      `<meta name="description" content="${escapeHtml(description)}" />\n    ${extraTags}`,
      "meta description",
    ],
    [/<div id="root"><\/div>/, `<div id="root">${appHtml}</div>`, '<div id="root">'],
  ];
  let html = template;
  for (const [pattern, replacement, label] of steps) {
    if (!pattern.test(html)) throw new Error(`index.html template is missing ${label}`);
    html = html.replace(pattern, () => replacement);
  }
  return html;
}

/** Title used on the "page not found" response. */
export const NOT_FOUND_TITLE = "Page not found | RealEnhance";

/**
 * The 404 page: the not-found markup in the built index.html, with a
 * not-found title and a noindex tag (no canonical or social tags).
 */
export function injectNotFound(template: string, appHtml: string): string {
  const steps: Array<[RegExp, (match: string) => string, string]> = [
    [/<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml(NOT_FOUND_TITLE)}</title>`, "<title>"],
    [
      /<meta name="description" content="[^"]*" \/>/,
      (m) => `${m}\n    <meta name="robots" content="noindex" ${PRERENDER_ATTR} />`,
      "meta description",
    ],
    [/<div id="root"><\/div>/, () => `<div id="root">${appHtml}</div>`, '<div id="root">'],
  ];
  let html = template;
  for (const [pattern, replacement, label] of steps) {
    if (!pattern.test(html)) throw new Error(`index.html template is missing ${label}`);
    html = html.replace(pattern, replacement);
  }
  return html;
}
