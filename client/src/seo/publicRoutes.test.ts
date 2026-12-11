import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  PUBLIC_ROUTES,
  SITE_ORIGIN,
  getPublicRoute,
  requirePublicRoute,
  resolvePageMeta,
} from "./publicRoutes";

const EXPECTED_PRERENDERED = ["/", "/examples", "/faq", "/privacy", "/terms"];

test("the five existing public pages are configured and prerendered", () => {
  const prerendered = PUBLIC_ROUTES.filter((r) => r.prerender).map((r) => r.path);
  assert.deepEqual([...prerendered].sort(), [...EXPECTED_PRERENDERED].sort());
});

test("paths are unique and well formed", () => {
  const paths = PUBLIC_ROUTES.map((r) => r.path);
  assert.equal(new Set(paths).size, paths.length, "duplicate path");
  for (const p of paths) {
    assert.match(p, /^\/([a-z0-9-]+(\/[a-z0-9-]+)*)?$/, `bad path ${p}`);
  }
});

test("titles and descriptions suit search results and are unique", () => {
  const titles = new Set<string>();
  const descriptions = new Set<string>();
  for (const r of PUBLIC_ROUTES) {
    assert.ok(r.title.length >= 15 && r.title.length <= 60, `${r.path} title length ${r.title.length}`);
    assert.ok(
      r.description.length >= 70 && r.description.length <= 160,
      `${r.path} description length ${r.description.length}`,
    );
    assert.ok(r.title.includes("RealEnhance"), `${r.path} title should name the brand`);
    assert.ok(!titles.has(r.title), `duplicate title ${r.title}`);
    assert.ok(!descriptions.has(r.description), `duplicate description on ${r.path}`);
    titles.add(r.title);
    descriptions.add(r.description);
  }
});

test("metadata avoids banned wording", () => {
  for (const r of PUBLIC_ROUTES) {
    const m = resolvePageMeta(r);
    const text = [m.title, m.description, m.ogTitle, m.ogDescription].join(" ");
    assert.doesNotMatch(text, /\bAI\b/, `${r.path} uses "AI"`);
    assert.doesNotMatch(text, /complian(t|ce)|guarantee/i, `${r.path} makes a compliance/guarantee claim`);
  }
});

test("resolved metadata uses the www origin and fills defaults", () => {
  const home = resolvePageMeta(requirePublicRoute("/"));
  assert.equal(home.canonical, `${SITE_ORIGIN}/`);
  assert.equal(SITE_ORIGIN, "https://www.realenhance.co.nz");
  const faq = resolvePageMeta(requirePublicRoute("/faq"));
  assert.equal(faq.canonical, "https://www.realenhance.co.nz/faq");
  assert.equal(faq.ogTitle, faq.title);
  assert.equal(faq.ogDescription, faq.description);
  assert.ok(faq.ogImage.startsWith(SITE_ORIGIN + "/"));
  for (const r of PUBLIC_ROUTES) {
    const m = resolvePageMeta(r);
    assert.ok(m.ogTitle.length <= 90, `${r.path} og title too long`);
  }
});

test("og images point at files that exist in public/", () => {
  for (const r of PUBLIC_ROUTES) {
    const rel = new URL(resolvePageMeta(r).ogImage).pathname;
    assert.ok(statSync(join(process.cwd(), "public", rel)).isFile(), `${r.path} og image missing: ${rel}`);
  }
});

test("prerendered pages are indexable and in the sitemap", () => {
  for (const r of PUBLIC_ROUTES.filter((x) => x.prerender)) {
    assert.equal(r.robots, "index,follow");
    assert.equal(r.inSitemap, true);
  }
  for (const r of PUBLIC_ROUTES.filter((x) => x.robots !== "index,follow")) {
    assert.equal(r.inSitemap, false, `${r.path} is noindex but in sitemap`);
  }
});

test("unknown paths are reported, not silently accepted", () => {
  assert.equal(getPublicRoute("/does-not-exist"), undefined);
  assert.throws(() => requirePublicRoute("/does-not-exist"));
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name: string) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

test("every usePublicPageMeta call names a configured route, and no page keeps its own title", () => {
  const files = walk(join(process.cwd(), "src")).filter((f) => f.endsWith(".tsx"));
  const used: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/usePublicPageMeta\("([^"]*)"\)/g)) used.push(m[1]);
    assert.doesNotMatch(src, /usePageMeta\(PAGE_TITLE/, `${f} still defines its own page title`);
  }
  for (const p of used) assert.ok(getPublicRoute(p), `usePublicPageMeta("${p}") has no config`);
  for (const p of EXPECTED_PRERENDERED) assert.ok(used.includes(p), `${p} page does not use the shared config`);
});
