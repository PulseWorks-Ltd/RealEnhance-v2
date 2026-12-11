import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { APP_ROUTE_PATHS } from "./appRoutes";
import { PUBLIC_ROUTES } from "./publicRoutes";

const appSource = readFileSync(join(process.cwd(), "src", "App.tsx"), "utf8");
const routerPaths = [...appSource.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]);
const prerendered = PUBLIC_ROUTES.filter((r) => r.prerender).map((r) => r.path);

test("App.tsx routes are all accounted for (ready-made page or app route)", () => {
  assert.ok(routerPaths.length > 20, "expected to find the router's routes");
  for (const p of routerPaths) {
    if (p === "*") continue;
    assert.ok(
      prerendered.includes(p) || APP_ROUTE_PATHS.includes(p),
      `${p} is in App.tsx but would get a 404 from the server - add it to APP_ROUTE_PATHS`,
    );
  }
});

test("every listed app route really exists in App.tsx", () => {
  for (const p of APP_ROUTE_PATHS) assert.ok(routerPaths.includes(p), `${p} is not a route in App.tsx`);
});

test("app routes and ready-made pages do not overlap and are unique", () => {
  assert.equal(new Set(APP_ROUTE_PATHS).size, APP_ROUTE_PATHS.length);
  for (const p of APP_ROUTE_PATHS) assert.ok(!prerendered.includes(p), `${p} is both`);
});

test("routes are simple fixed paths the server can match exactly", () => {
  for (const p of APP_ROUTE_PATHS) assert.match(p, /^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/, p);
});

test("account pages configured in publicRoutes are noindex and out of the sitemap", () => {
  for (const r of PUBLIC_ROUTES.filter((x) => APP_ROUTE_PATHS.includes(x.path))) {
    assert.equal(r.robots, "noindex,follow", `${r.path} should be noindex`);
    assert.equal(r.inSitemap, false, `${r.path} should not be in the sitemap`);
  }
});
