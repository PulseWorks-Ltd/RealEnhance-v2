// Express server for the built Vite app: ready-made public pages, the app
// shell for the app's own routes, and real 404s for unknown URLs.
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { siteIndexingDisabled, noindexEverything } from './siteIndexing.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 8080;

// ============================================================================
// NON-PRODUCTION COPIES: KEEP OUT OF SEARCH ENGINES
// ============================================================================
// Only when SITE_INDEXING=off is set (testing environment). Production never
// sets it, so this block does nothing there. See siteIndexing.mjs.
if (siteIndexingDisabled()) {
  app.use(noindexEverything);
  console.log('SITE_INDEXING=off: every response sent with "X-Robots-Tag: noindex"; robots.txt has no sitemap; /sitemap.xml returns 404');
}

// ============================================================================
// CACHE CONTROL MIDDLEWARE
// ============================================================================
// Apply proper caching strategy to prevent chunk loading errors after deployment
app.use((req, res, next) => {
  const url = req.url;
  
  // Don't cache index.html (or any HTML files)
  // This ensures users always get the latest version with correct chunk references
  if (url.endsWith('.html') || url === '/' || !url.includes('.')) {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  } 
  // Aggressively cache static assets with hash in filename
  // These are immutable and safe to cache long-term
  else if (url.match(/\.(js|css|woff2?|ttf|eot|svg|png|jpg|jpeg|gif|webp|ico)$/)) {
    // If file has hash in name (e.g., app-abc123.js), cache for 1 year
    if (url.match(/\.[a-f0-9]{8,}\./)) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } 
    // Otherwise cache for 1 hour (for assets without hashes)
    else {
      res.setHeader('Cache-Control', 'public, max-age=3600');
    }
  }
  
  next();
});

// ============================================================================
// ROUTING: READY-MADE PAGES, APP ROUTES AND REAL 404s
// ============================================================================
// The build (scripts/prerender.mjs) writes dist/prerendered/manifest.json:
//   pages     - public URL -> ready-made HTML file (indexable)
//   appRoutes - every other URL the browser app handles (src/seo/appRoutes.ts);
//               served the app shell with "X-Robots-Tag: noindex"
//   notFound  - the 404 page, sent with status 404 for anything else
// Trailing-slash or different-case versions of a known URL (e.g. /faq/ or
// /FAQ) are permanently redirected to the exact URL, query string kept.
// If the manifest is missing (e.g. built with PRERENDER=off) the server
// behaves exactly as it did before: the app shell for every URL.
const distDir = path.join(__dirname, 'dist');
const prerenderDir = path.join(distDir, 'prerendered');
let manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(prerenderDir, 'manifest.json'), 'utf8'));
  if (!manifest || typeof manifest.pages !== 'object' || !Array.isArray(manifest.appRoutes) || !manifest.notFound) {
    throw new Error('unexpected manifest format');
  }
  console.log(`Ready-made public pages: ${Object.keys(manifest.pages).join(', ')}`);
  console.log(`App routes (noindex): ${manifest.appRoutes.length}; unknown URLs return 404`);
} catch (err) {
  manifest = null;
  console.log(`No ready-made pages manifest (${err.message}); serving the app shell for all pages.`);
}

const pageFiles = manifest ? manifest.pages : {};
const appRoutes = new Set(manifest ? manifest.appRoutes : []);
const knownPaths = new Map(
  [...Object.keys(pageFiles), ...appRoutes].map((p) => [p.toLowerCase(), p]),
);

function setNoCache(res) {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
}

function sendNotFound(res) {
  setNoCache(res);
  res.setHeader('X-Robots-Tag', 'noindex');
  res.status(404).sendFile(path.join(prerenderDir, manifest.notFound));
}

if (manifest) {
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const urlPath = req.path;

    if (Object.prototype.hasOwnProperty.call(pageFiles, urlPath)) {
      setNoCache(res);
      return res.sendFile(path.join(prerenderDir, pageFiles[urlPath]));
    }

    if (appRoutes.has(urlPath)) {
      setNoCache(res);
      res.setHeader('X-Robots-Tag', 'noindex');
      return res.sendFile(path.join(distDir, 'index.html'));
    }

    // The raw app shell file is reachable as /index.html; keep it out of search.
    if (urlPath === '/index.html') res.setHeader('X-Robots-Tag', 'noindex');

    const trimmed = urlPath.length > 1 ? urlPath.replace(/\/+$/, '') || '/' : urlPath;
    const canonical = knownPaths.get(trimmed.toLowerCase());
    if (canonical && canonical !== urlPath) {
      const q = req.originalUrl.indexOf('?');
      return res.redirect(301, canonical + (q >= 0 ? req.originalUrl.slice(q) : ''));
    }

    next();
  });

  // The build-time files themselves are not public URLs.
  app.use('/prerendered', (_req, res) => sendNotFound(res));
}

// Serve static files from the dist directory
app.use(express.static(path.join(__dirname, 'dist')));

app.get('/health', (_req, res) => {
  res.status(200).json({ ok: true, service: 'client' });
});

// Anything not matched above. With the build manifest: a real 404 page.
// Without it (PRERENDER=off build): the previous behaviour, the app shell.
app.get('*', (req, res) => {
  if (manifest) return sendNotFound(res);
  setNoCache(res);
  res.sendFile(path.join(distDir, 'index.html'));
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Client server listening on port ${PORT}`);
  console.log(`Cache control: HTML files = no-cache, Static assets = long-term cache`);
});

const shutdown = (signal) => {
  console.log(`Received ${signal}, closing client server...`);
  server.close(() => {
    console.log('Client server closed');
    process.exit(0);
  });

  setTimeout(() => {
    process.exit(1);
  }, 10000).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
