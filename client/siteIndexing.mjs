// Keeps a non-production copy of the site (e.g. testing.realenhance.co.nz)
// out of search engines. Switched on only by the explicit setting
// SITE_INDEXING=off on that environment's client service. Without it, nothing
// here runs and the site behaves exactly as production always has.
// Deliberately NOT based on the domain name or Railway's environment name, so
// production can never be hidden by accident.

/** Sent instead of the normal robots.txt: crawling allowed (so search engines
 * can see the noindex header), and no sitemap advertised. */
export const NOINDEX_ROBOTS_TXT = "User-agent: *\nAllow: /\n";

/** True only when SITE_INDEXING is "off" (any letter case, spaces ignored). */
export function siteIndexingDisabled(env = process.env) {
  return String(env.SITE_INDEXING ?? "").trim().toLowerCase() === "off";
}

/** Express middleware for the no-index mode. Must run before anything else. */
export function noindexEverything(req, res, next) {
  // Every response: pages, app routes, files, redirects and 404s.
  res.setHeader("X-Robots-Tag", "noindex");

  if (req.method === "GET" || req.method === "HEAD") {
    if (req.path === "/robots.txt") {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      return res.status(200).send(NOINDEX_ROBOTS_TXT);
    }
    if (req.path === "/sitemap.xml") {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return res.status(404).send("Not found\n");
    }
  }
  next();
}
