// Runs the real server.js against the built site twice — production mode (no
// SITE_INDEXING) and testing mode (SITE_INDEXING=off) — and checks what search
// engines would be told in each. Usage: build first, then
// `node scripts/verify-site-indexing.mjs`.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = "https://www.realenhance.co.nz";
const PUBLIC_PAGES = ["/", "/virtual-staging", "/real-estate-photo-editing", "/examples", "/faq", "/terms", "/privacy"];
const APP_PAGES = ["/login", "/signup", "/upload", "/settings/security", "/reset-password?token=x"];
const FILES = ["/favicon.png", "/og/realenhance-share-1200x630.jpg", "/Logo-dark-v2.webp"];
const robotsFile = fs.readFileSync(path.join(root, "public/robots.txt"));
const sitemapFile = fs.readFileSync(path.join(root, "public/sitemap.xml"));
const assetPath = "/assets/" + fs.readdirSync(path.join(root, "dist/assets")).find((f) => f.endsWith(".js"));

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) failures++; };

async function withServer(port, extraEnv, fn) {
  const { SITE_INDEXING: _ignored, ...env } = process.env;
  const server = spawn(process.execPath, ["server.js"], { cwd: root, env: { ...env, ...extraEnv, PORT: String(port) }, stdio: "ignore" });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 50; i++) {
      try { await fetch(`${base}/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    await fn(base);
  } finally {
    server.kill();
  }
}

const get = (base, p) => fetch(base + p, { redirect: "manual" });
const canonicalOf = (html) => (html.match(/<link rel="canonical" href="([^"]*)"/) || [])[1];

console.log("== Production mode (SITE_INDEXING not set)");
await withServer(8141, {}, async (base) => {
  for (const p of PUBLIC_PAGES) {
    const res = await get(base, p);
    const html = await res.text();
    check(res.status === 200 && res.headers.get("x-robots-tag") === null, `${p} ${res.status}, X-Robots-Tag: ${res.headers.get("x-robots-tag")}`);
    check(canonicalOf(html) === ORIGIN + p, `${p} canonical ${canonicalOf(html)}`);
    check(/<meta name="robots" content="index,follow"/.test(html), `${p} robots meta index,follow`);
  }
  for (const p of APP_PAGES) {
    const res = await get(base, p);
    check(res.status === 200 && res.headers.get("x-robots-tag") === "noindex", `${p} ${res.status}, X-Robots-Tag: ${res.headers.get("x-robots-tag")} (unchanged)`);
  }
  for (const p of [...FILES, assetPath]) {
    const res = await get(base, p);
    check(res.status === 200 && res.headers.get("x-robots-tag") === null, `${p} ${res.status}, X-Robots-Tag: ${res.headers.get("x-robots-tag")}`);
  }
  const nf = await get(base, "/does-not-exist");
  check(nf.status === 404 && nf.headers.get("x-robots-tag") === "noindex", `/does-not-exist ${nf.status}, X-Robots-Tag: ${nf.headers.get("x-robots-tag")} (unchanged)`);
  const redirect = await get(base, "/virtual-staging/");
  check(redirect.status === 301 && redirect.headers.get("x-robots-tag") === null, `/virtual-staging/ ${redirect.status}, X-Robots-Tag: ${redirect.headers.get("x-robots-tag")}`);
  const robots = await get(base, "/robots.txt");
  check(robots.status === 200 && Buffer.from(await robots.arrayBuffer()).equals(robotsFile) && robots.headers.get("x-robots-tag") === null, "robots.txt is byte-for-byte public/robots.txt");
  const sitemap = await get(base, "/sitemap.xml");
  check(sitemap.status === 200 && Buffer.from(await sitemap.arrayBuffer()).equals(sitemapFile) && sitemap.headers.get("x-robots-tag") === null, "sitemap.xml is byte-for-byte public/sitemap.xml");
});

console.log("\n== Testing mode (SITE_INDEXING=off)");
await withServer(8142, { SITE_INDEXING: "off" }, async (base) => {
  for (const p of PUBLIC_PAGES) {
    const res = await get(base, p);
    const html = await res.text();
    check(res.status === 200 && res.headers.get("x-robots-tag") === "noindex", `${p} ${res.status}, X-Robots-Tag: ${res.headers.get("x-robots-tag")}`);
    check(canonicalOf(html) === ORIGIN + p, `${p} canonical unchanged ${canonicalOf(html)}`);
  }
  for (const p of APP_PAGES) {
    const res = await get(base, p);
    const html = await res.text();
    check(res.status === 200 && res.headers.get("x-robots-tag") === "noindex" && /<div id="root"><\/div>/.test(html), `${p} ${res.status} app shell, X-Robots-Tag: ${res.headers.get("x-robots-tag")}`);
  }
  for (const p of [...FILES, assetPath, "/index.html"]) {
    const res = await get(base, p);
    check(res.status === 200 && res.headers.get("x-robots-tag") === "noindex", `${p} ${res.status}, X-Robots-Tag: ${res.headers.get("x-robots-tag")}`);
  }
  for (const p of ["/does-not-exist", "/prerendered/home.html", "/assets/missing-abc12345.js"]) {
    const res = await get(base, p);
    check(res.status === 404 && res.headers.get("x-robots-tag") === "noindex", `${p} ${res.status}, X-Robots-Tag: ${res.headers.get("x-robots-tag")}`);
  }
  const redirect = await get(base, "/virtual-staging/");
  check(redirect.status === 301 && redirect.headers.get("location") === "/virtual-staging" && redirect.headers.get("x-robots-tag") === "noindex", `/virtual-staging/ ${redirect.status} -> ${redirect.headers.get("location")}, X-Robots-Tag: ${redirect.headers.get("x-robots-tag")}`);
  const robots = await get(base, "/robots.txt");
  const robotsText = await robots.text();
  check(robots.status === 200 && robotsText === "User-agent: *\nAllow: /\n" && (robots.headers.get("content-type") || "").startsWith("text/plain"), `robots.txt ${robots.status}: ${JSON.stringify(robotsText)}`);
  check(!/sitemap/i.test(robotsText) && !/disallow/i.test(robotsText), "robots.txt has no Sitemap or Disallow line");
  const sitemap = await get(base, "/sitemap.xml");
  check(sitemap.status === 404 && sitemap.headers.get("x-robots-tag") === "noindex", `sitemap.xml ${sitemap.status}`);
  const health = await get(base, "/health");
  check(health.status === 200, `/health ${health.status} (Railway health check still works)`);
});

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
