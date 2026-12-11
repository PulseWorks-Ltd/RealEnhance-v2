/**
 * Every URL the browser app handles that is NOT one of the ready-made public
 * pages (see publicRoutes.ts, `prerender: true`). The web server serves the
 * app for exactly these paths, marked "noindex", and returns a real 404 for
 * anything that is neither here nor a ready-made page.
 *
 * Must match the <Route path="..."> entries in App.tsx; a test enforces this,
 * so adding a route to App.tsx without listing it here fails the tests.
 */
export const APP_ROUTE_PATHS: readonly string[] = [
  // Account pages (public layout, not for search results)
  "/login",
  "/signup",
  "/accept-invite",
  "/auth/complete",
  "/start-trial",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  // Signed-in app
  "/agency",
  "/settings/billing",
  "/billing",
  "/admin",
  "/admin/review",
  "/home",
  "/upload",
  "/processing",
  "/change-password",
  "/settings/profile",
  "/settings/security",
  "/editor",
  "/results",
  "/my-photos",
  "/region-edit",
  "/enhanced-history",
  "/dashboard",
];
