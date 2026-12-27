// Checks the built site as a search engine sees it: raw HTML and status
// codes over HTTP, no JavaScript. Usage: build first, then `node scripts/verify-prerender.mjs`.
// Starts server.js on a spare port, runs the checks, then stops it.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.VERIFY_PORT || "8137";
const base = `http://127.0.0.1:${PORT}`;
const ORIGIN = "https://www.realenhance.co.nz";

const PAGES = {
  "/": { h1: "Better listing photos for rentals and sales across New Zealand", text: ["Pricing", "Starter"] },
  "/examples": { h1: "See RealEnhance in action", text: ["before-and-after", "Sky Replacement", "Virtual Staging"] },
  "/faq": { h1: "Frequently Asked Questions", text: ["How does the free trial work?"] },
  "/privacy": { h1: "Privacy Policy", text: ["information"] },
  "/terms": { h1: "Terms of Service", text: ["Virtual Staging"] },
  "/virtual-staging": { h1: "Virtual staging for New Zealand rental and sale listings", text: ["How virtual staging works", "Virtually Staged", "$149", "Virtual staging questions"], jsonLd: ["BreadcrumbList", "Service"], links: ["/signup", "/real-estate-photo-editing"] },
  "/real-estate-photo-editing": { h1: "Real estate photo editing for New Zealand property managers and agents", text: ["Lighting and exposure", "Decluttering", "Twilight", "Straightening", "$149"], jsonLd: ["BreadcrumbList", "Service"], links: ["/signup", "/virtual-staging"] },
  "/realenhance-vs-boxbrownie": { h1: "RealEnhance vs BoxBrownie: which suits NZ property managers and agents", text: ["Side by side", "Common questions", "Related:"], jsonLd: ["BreadcrumbList", "FAQPage"], links: ["/signup", "/best-virtual-staging-nz", "/roomgpt-alternative"] },
  "/best-virtual-staging-nz": { h1: "Best virtual staging tools for NZ agents and property managers", text: ["Quick comparison", "Our view", "Related:"], jsonLd: ["BreadcrumbList"], links: ["/signup", "/realenhance-vs-boxbrownie", "/roomgpt-alternative"] },
  "/roomgpt-alternative": { h1: "a RoomGPT alternative built for listings", text: ["One-off packs, no subscription", "Common questions", "Related:"], jsonLd: ["BreadcrumbList", "FAQPage"], links: ["/signup", "/realenhance-vs-boxbrownie", "/best-virtual-staging-nz"] },
};
const REQUIRED_SOCIAL = [
  ["property", "og:title"], ["property", "og:description"], ["property", "og:url"],
  ["property", "og:type"], ["property", "og:image"], ["property", "og:site_name"],
  ["name", "twitter:card"], ["name", "twitter:title"], ["name", "twitter:description"],
  ["name", "twitter:image"],
];

// Always checks the production behaviour, even if SITE_INDEXING is set locally.
const { SITE_INDEXING: _ignored, ...prodEnv } = process.env;
const server = spawn(process.execPath, ["server.js"], { cwd: root, env: { ...prodEnv, PORT }, stdio: "ignore" });
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) failures++; };
const attr = (html, a, key) => html.match(new RegExp(`<meta ${a}="${key}" content="([^"]*)"`, "g")) || [];

try {
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${base}/health`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  const seen = { titles: new Set(), descriptions: new Set(), bodies: new Set() };
  for (const [p, want] of Object.entries(PAGES)) {
    const res = await fetch(base + p);
    const html = await res.text();
    const body = (html.match(/<div id="root">([\s\S]*)<\/div>\s*<\/body>/) || [])[1] || "";
    const text = body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const title = (html.match(/<title>([^<]*)<\/title>/) || [])[1];
    const desc = (html.match(/<meta name="description" content="([^"]*)"/) || [])[1];
    const canon = html.match(/<link rel="canonical" href="([^"]*)"/g) || [];
    check(res.status === 200, `${p} status ${res.status}`);
    check(text.length > 500, `${p} has ${text.length} characters of visible text before JavaScript`);
    check(new RegExp(`<h1[^>]*>[^<]*${want.h1}`).test(body), `${p} H1 contains "${want.h1}"`);
    for (const t of want.text) check(text.includes(t), `${p} body mentions "${t}"`);
    check((html.match(/<title>/g) || []).length === 1 && !!title, `${p} one title: ${title}`);
    check((html.match(/<meta name="description"/g) || []).length === 1 && !!desc, `${p} one description`);
    check(canon.length === 1 && canon[0].includes(`"${ORIGIN}${p}"`), `${p} one canonical -> ${ORIGIN}${p}`);
    for (const [a, key] of REQUIRED_SOCIAL) check(attr(html, a, key).length === 1, `${p} exactly one ${key}`);
    check(attr(html, "property", "og:url")[0]?.includes(`"${ORIGIN}${p}"`), `${p} og:url matches canonical`);
    check(/href="\/faq"/.test(body) && /href="\/privacy"/.test(body), `${p} has internal links in the HTML`);
    for (const type of want.jsonLd || []) check(html.includes(`"@type":"${type}"`), `${p} structured data includes ${type}`);
    for (const href of want.links || []) check(body.includes(`href="${href}"`), `${p} links to ${href}`);
    check((body.match(/<h1[\s>]/g) || []).length === 1, `${p} has exactly one H1`);
    check(!seen.titles.has(title) && !seen.descriptions.has(desc) && !seen.bodies.has(body), `${p} title, description and content are unique`);
    seen.titles.add(title); seen.descriptions.add(desc); seen.bodies.add(body);
  }
  const img = await fetch(`${base}/og/realenhance-share-1200x630.jpg`);
  check(img.status === 200 && img.headers.get("content-type") === "image/jpeg", `social image status ${img.status}`);
  for (const p of Object.keys(PAGES)) {
    const res = await fetch(base + p);
    check(res.headers.get("x-robots-tag") === null, `${p} has no X-Robots-Tag (indexable)`);
    check((res.headers.get("content-type") || "").startsWith("text/html"), `${p} content-type ${res.headers.get("content-type")}`);
    check(/<meta name="robots" content="index,follow"/.test(await res.text()), `${p} robots meta index,follow`);
  }

  // App routes: the app shell, status 200, noindex header.
  const APP = [
    "/login", "/signup", "/start-trial", "/accept-invite", "/auth/complete", "/forgot-password",
    "/reset-password", "/verify-email", "/agency", "/settings/billing", "/billing", "/admin",
    "/admin/review", "/home", "/upload", "/processing", "/change-password", "/settings/profile",
    "/settings/security", "/editor", "/results", "/my-photos", "/region-edit", "/enhanced-history",
    "/dashboard", "/verify-email?token=abc", "/agency?subscription=success",
  ];
  for (const p of APP) {
    const res = await fetch(base + p, { redirect: "manual" });
    const html = await res.text();
    check(
      res.status === 200 && /<div id="root"><\/div>/.test(html) && res.headers.get("x-robots-tag") === "noindex",
      `${p} app shell ${res.status}, X-Robots-Tag: ${res.headers.get("x-robots-tag")}`,
    );
  }

  // Unknown URLs: real 404 with the not-found page, noindex.
  for (const p of ["/this-page-does-not-exist", "/random-test-url", "/examples/not-a-real-page", "/login/extra", "/prerendered/home.html", "/index.php", "/assets/missing-abc12345.js"]) {
    const res = await fetch(base + p, { redirect: "manual" });
    const html = await res.text();
    check(
      res.status === 404 && res.headers.get("x-robots-tag") === "noindex" && /<h1[^>]*>Page not found<\/h1>/.test(html) && /This page doesn&#x27;t exist or may have moved\./.test(html) && /<a href="\/"[^>]*>Go to homepage<\/a>/.test(html)
        && !/rel="canonical"/.test(html) && /<title>Page not found \| RealEnhance<\/title>/.test(html),
      `${p} -> ${res.status}, X-Robots-Tag: ${res.headers.get("x-robots-tag")}, not-found page`,
    );
  }

  // Trailing slash / letter case: permanent redirect to the exact URL, query kept.
  for (const [from, to] of [["/faq/", "/faq"], ["/FAQ", "/faq"], ["/Examples/", "/examples"], ["/login/", "/login"], ["/verify-email/?token=x", "/verify-email?token=x"], ["/SETTINGS/Billing", "/settings/billing"]]) {
    const res = await fetch(base + from, { redirect: "manual" });
    check(res.status === 301 && res.headers.get("location") === to, `${from} -> ${res.status} ${res.headers.get("location")}`);
  }

  // Files and the health check are unaffected.
  for (const [p, type] of [["/robots.txt", "text/plain"], ["/sitemap.xml", "application/xml"], ["/favicon.png", "image/png"], ["/health", "application/json"]]) {
    const res = await fetch(base + p);
    check(res.status === 200 && (res.headers.get("content-type") || "").startsWith(type), `${p} ${res.status} ${res.headers.get("content-type")}`);
  }
  const shell = await fetch(base + "/index.html");
  check(shell.status === 200 && shell.headers.get("x-robots-tag") === "noindex", `/index.html ${shell.status} X-Robots-Tag: ${shell.headers.get("x-robots-tag")}`);
  const sitemap = await (await fetch(base + "/sitemap.xml")).text();
  check(!sitemap.includes("/signup"), "sitemap does not list /signup (noindex)");
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
