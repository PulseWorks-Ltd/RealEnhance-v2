import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-ignore - plain JavaScript module used by server.js
import { siteIndexingDisabled, noindexEverything, NOINDEX_ROBOTS_TXT } from "../../siteIndexing.mjs";

test("no-index mode is on only for an explicit SITE_INDEXING=off", () => {
  assert.equal(siteIndexingDisabled({}), false);
  assert.equal(siteIndexingDisabled({ SITE_INDEXING: "" }), false);
  assert.equal(siteIndexingDisabled({ SITE_INDEXING: "on" }), false);
  assert.equal(siteIndexingDisabled({ SITE_INDEXING: "false" }), false);
  assert.equal(siteIndexingDisabled({ SITE_INDEXING: "0" }), false);
  assert.equal(siteIndexingDisabled({ RAILWAY_ENVIRONMENT_NAME: "testing" }), false);
  assert.equal(siteIndexingDisabled({ SITE_INDEXING: "off" }), true);
  assert.equal(siteIndexingDisabled({ SITE_INDEXING: " OFF " }), true);
});

test("the no-index robots.txt allows crawling and names no sitemap", () => {
  assert.equal(NOINDEX_ROBOTS_TXT, "User-agent: *\nAllow: /\n");
  assert.ok(!/sitemap/i.test(NOINDEX_ROBOTS_TXT));
  assert.ok(!/disallow/i.test(NOINDEX_ROBOTS_TXT));
});

function run(method: string, path: string) {
  const headers: Record<string, string> = {};
  const out = { status: 200, body: undefined as unknown, nextCalled: false, headers };
  const res: any = {
    setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; },
    status: (s: number) => { out.status = s; return res; },
    send: (b: unknown) => { out.body = b; return res; },
  };
  noindexEverything({ method, path } as any, res, () => { out.nextCalled = true; });
  return out;
}

test("every request gets the noindex header and carries on as normal", () => {
  for (const p of ["/", "/virtual-staging", "/login", "/assets/app-abc12345.js", "/favicon.png", "/nope"]) {
    const r = run("GET", p);
    assert.equal(r.headers["x-robots-tag"], "noindex", p);
    assert.equal(r.nextCalled, true, p);
  }
  const post = run("POST", "/robots.txt");
  assert.equal(post.headers["x-robots-tag"], "noindex");
  assert.equal(post.nextCalled, true);
});

test("robots.txt and sitemap.xml are answered directly in no-index mode", () => {
  const robots = run("GET", "/robots.txt");
  assert.equal(robots.status, 200);
  assert.equal(robots.body, NOINDEX_ROBOTS_TXT);
  assert.equal(robots.nextCalled, false);
  assert.equal(robots.headers["x-robots-tag"], "noindex");

  const sitemap = run("GET", "/sitemap.xml");
  assert.equal(sitemap.status, 404);
  assert.equal(sitemap.nextCalled, false);
  assert.equal(sitemap.headers["x-robots-tag"], "noindex");

  assert.equal(run("HEAD", "/sitemap.xml").status, 404);
});
