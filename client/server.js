// Simple Express server to serve the built Vite app with SPA fallback
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 8080;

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
// READY-MADE PUBLIC PAGES
// ============================================================================
// The build (scripts/prerender.mjs) writes ready-made HTML for the public
// marketing pages and a manifest mapping each URL to its file. Those exact
// URLs get their own page; everything else is served as before. If the
// manifest is missing (e.g. built with PRERENDER=off) nothing changes.
const prerenderDir = path.join(__dirname, 'dist', 'prerendered');
let prerenderedPages = {};
try {
  prerenderedPages = JSON.parse(fs.readFileSync(path.join(prerenderDir, 'manifest.json'), 'utf8'));
  console.log(`Ready-made public pages: ${Object.keys(prerenderedPages).join(', ')}`);
} catch {
  console.log('No ready-made public pages found; serving the app shell for all pages.');
}

app.get('*', (req, res, next) => {
  const file = Object.prototype.hasOwnProperty.call(prerenderedPages, req.path)
    ? prerenderedPages[req.path]
    : null;
  if (!file) return next();
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(prerenderDir, file));
});

// The build-time files themselves are not public URLs.
app.use('/prerendered', (_req, res) => res.status(404).end());

// Serve static files from the dist directory
app.use(express.static(path.join(__dirname, 'dist')));

app.get('/health', (_req, res) => {
  res.status(200).json({ ok: true, service: 'client' });
});

// SPA fallback - serve index.html for all non-file routes
app.get('*', (req, res) => {
  // Ensure index.html is never cached
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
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
