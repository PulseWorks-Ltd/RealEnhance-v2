// Checks the built site as a search engine sees it: raw HTML over HTTP, no
// JavaScript. Usage: build first, then `node scripts/verify-prerender.mjs`.
// Starts server.js on a spare port, runs the checks, then stops it.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.VERIFY_PORT || "8137";
const base = `http://127.0.0.1:${PORT}`;
const ORIGIN = "https://www.realenhance.co.nz";

const PAGES = {
  "/": { h1: "Professional real estate photos", text: ["Pricing", "Starter"] },
  "/examples": { h1: "See RealEnhance in action", text: ["before-and-after", "Sky Replacement", "Virtual Staging"] },
  "/faq": { h1: "Frequently Asked Questions", text: ["How does the free trial work?"] },
  "/privacy": { h1: "Privacy Policy", text: ["information"] },
  "/terms": { h1: "Terms of Service", text: ["Virtual Staging"] },
};
const REQUIRED_SOCIAL = [
  ["property", "og:title"], ["property", "og:description"], ["property", "og:url"],
  ["property", "og:type"], ["property", "og:image"], ["property", "og:site_name"],
  ["name", "twitter:card"], ["name", "twitter:title"], ["name", "twitter:description"],
  ["name", "twitter:image"],
];

const server = spawn(process.execPath, ["server.js"], { cwd: root, env: { ...process.env, PORT }, stdio: "ignore" });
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
    check(!seen.titles.has(title) && !seen.descriptions.has(desc) && !seen.bodies.has(body), `${p} title, description and content are unique`);
    seen.titles.add(title); seen.descriptions.add(desc); seen.bodies.add(body);
  }
  const img = await fetch(`${base}/og/realenhance-share-1200x630.jpg`);
  check(img.status === 200 && img.headers.get("content-type") === "image/jpeg", `social image status ${img.status}`);
  for (const p of ["/login", "/signup", "/home", "/settings/billing"]) {
    const res = await fetch(base + p);
    const html = await res.text();
    check(res.status === 200 && /<div id="root"><\/div>/.test(html), `${p} still served as the app shell (${res.status})`);
  }
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
