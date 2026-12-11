import assert from "node:assert/strict";
import test from "node:test";

import { buildHeadParts, escapeHtml, injectNotFound, injectPage, NOT_FOUND_TITLE, PRERENDER_ATTR } from "./headTags";
import { requirePublicRoute } from "./publicRoutes";

const TEMPLATE = `<!DOCTYPE html><html><head>
    <title>%DEFAULT%</title>
    <meta name="description" content="default" />
  </head><body><div id="root"></div></body></html>`;

test("escapes characters that would break HTML attributes", () => {
  assert.equal(escapeHtml(`a & "b" <c> 'd'`), "a &amp; &quot;b&quot; &lt;c&gt; &#39;d&#39;");
});

test("injectPage writes the page's title, description, canonical, social tags and body", () => {
  const route = requirePublicRoute("/faq");
  const html = injectPage(TEMPLATE, route, "<main><h1>FAQ</h1></main>");
  assert.ok(html.includes("<title>Real Estate Photo Enhancement FAQ (NZ) | RealEnhance</title>"));
  assert.ok(!html.includes("%DEFAULT%"));
  assert.equal(html.match(/<meta name="description"/g)?.length, 1);
  assert.equal(html.match(/rel="canonical"/g)?.length, 1);
  assert.ok(html.includes(`<link rel="canonical" href="https://www.realenhance.co.nz/faq" ${PRERENDER_ATTR} />`));
  assert.ok(html.includes('<meta property="og:url" content="https://www.realenhance.co.nz/faq"'));
  assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image"'));
  assert.ok(html.includes('<div id="root"><main><h1>FAQ</h1></main></div>'));
});

test("body markup containing $ patterns is inserted literally", () => {
  const html = injectPage(TEMPLATE, requirePublicRoute("/"), "<p>$149 $& $1</p>");
  assert.ok(html.includes("<p>$149 $& $1</p>"));
});

test("a template without the expected spots fails loudly", () => {
  assert.throws(() => injectPage("<html></html>", requirePublicRoute("/"), "x"), /missing/);
});

test("every head tag is marked so the browser app can tidy it up", () => {
  const { extraTags } = buildHeadParts(requirePublicRoute("/"));
  for (const line of extraTags.split("\n")) assert.ok(line.includes(PRERENDER_ATTR), line);
});

test("injectNotFound writes a not-found title, a noindex tag and no canonical or social tags", () => {
  const html = injectNotFound(TEMPLATE, "<main><h1>404 Page Not Found</h1></main>");
  assert.ok(html.includes(`<title>${NOT_FOUND_TITLE}</title>`));
  assert.ok(html.includes(`<meta name="robots" content="noindex" ${PRERENDER_ATTR} />`));
  assert.ok(!html.includes('rel="canonical"'));
  assert.ok(!html.includes("og:"));
  assert.ok(html.includes('<div id="root"><main><h1>404 Page Not Found</h1></main></div>'));
  assert.throws(() => injectNotFound("<html></html>", "x"), /missing/);
});
