// Build step: writes ready-made HTML for the public marketing pages.
//
// Runs after `vite build`. It bundles src/entry-server.tsx in Vite's SSR mode,
// renders each page marked `prerender` in src/seo/publicRoutes.ts, and writes
// dist/prerendered/<name>.html, a 404 page (404.html) and
// dist/prerendered/manifest.json. server.js uses the manifest to serve the
// ready-made pages, serve the app shell (noindex) for the app's own routes
// (src/seo/appRoutes.ts), and return a real 404 for anything else.
//
// Switch: set PRERENDER=off to skip this step; the site then builds and is
// served exactly as before (server.js finds no manifest).
import { build } from "vite";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(root, "dist");
const outDir = path.join(distDir, "prerendered");
const ssrDir = path.join(root, ".ssr-build");

if (String(process.env.PRERENDER || "").toLowerCase() === "off") {
  console.log("[prerender] PRERENDER=off - skipping; public pages will be served as the plain app shell.");
  await fs.rm(outDir, { recursive: true, force: true });
  process.exit(0);
}

await build({
  root,
  configFile: path.join(root, "vite.config.mts"),
  logLevel: "warn",
  build: {
    ssr: "src/entry-server.tsx",
    outDir: ssrDir,
    emptyOutDir: true,
    manifest: false,
    copyPublicDir: false,
  },
  // Bundle dependencies too, so Node never has to load them on its own.
  ssr: { noExternal: true },
});

try {
  const entry = await import(pathToFileURL(path.join(ssrDir, "entry-server.js")).href);
  const template = await fs.readFile(path.join(distDir, "index.html"), "utf8");
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  const pages = {};
  for (const route of entry.prerenderRoutes()) {
    const html = entry.renderDocument(template, route);
    const name = route.path === "/" ? "home" : route.path.slice(1).replace(/\//g, "__");
    const file = `${name}.html`;
    await fs.writeFile(path.join(outDir, file), html, "utf8");
    pages[route.path] = file;
    console.log(`[prerender] ${route.path} -> dist/prerendered/${file} (${Buffer.byteLength(html)} bytes)`);
  }
  const notFoundHtml = entry.renderNotFoundDocument(template);
  await fs.writeFile(path.join(outDir, "404.html"), notFoundHtml, "utf8");
  console.log(`[prerender] 404 page -> dist/prerendered/404.html (${Buffer.byteLength(notFoundHtml)} bytes)`);

  const manifest = { pages, notFound: "404.html", appRoutes: entry.appRoutePaths() };
  await fs.writeFile(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
} finally {
  await fs.rm(ssrDir, { recursive: true, force: true });
}
