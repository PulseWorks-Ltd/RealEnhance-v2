/**
 * Build-time renderer for the public marketing pages.
 *
 * Bundled by Vite in SSR mode and called by scripts/prerender.mjs. It renders
 * the same page components, layout and providers as the browser app (see
 * main.tsx and App.tsx), with no user signed in, so the output is the
 * logged-out public page. No API calls run: effects never execute here.
 */
import React from "react";
import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { Routes, Route } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider } from "@/context/AuthContext";
import { PublicLayout } from "@/components/layout/PublicLayout";
import Landing from "@/pages/landing";
import ExamplesPage from "@/pages/examples";
import FaqPage from "@/pages/faq";
import PrivacyPage from "@/pages/privacy";
import TermsPage from "@/pages/terms";
import { PUBLIC_ROUTES, type PublicRouteMeta } from "@/seo/publicRoutes";
import { injectPage } from "@/seo/headTags";

const PAGES: Record<string, React.ComponentType> = {
  "/": Landing,
  "/examples": ExamplesPage,
  "/faq": FaqPage,
  "/privacy": PrivacyPage,
  "/terms": TermsPage,
};

/** Routes marked `prerender` in the shared config; each must have a page here. */
export function prerenderRoutes(): PublicRouteMeta[] {
  const routes = PUBLIC_ROUTES.filter((r) => r.prerender);
  for (const r of routes) {
    if (!PAGES[r.path]) throw new Error(`No page component registered for prerender route ${r.path}`);
  }
  return routes;
}

export function renderPage(path: string): string {
  const Page = PAGES[path];
  if (!Page) throw new Error(`No page component for ${path}`);
  const queryClient = new QueryClient();
  return renderToString(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <StaticRouter location={path}>
            <Routes>
              <Route element={<PublicLayout />}>
                <Route path={path} element={<Page />} />
              </Route>
            </Routes>
          </StaticRouter>
        </AuthProvider>
      </QueryClientProvider>
    </React.StrictMode>,
  );
}

/** Full HTML document for one page, built from the client's index.html. */
export function renderDocument(template: string, route: PublicRouteMeta): string {
  return injectPage(template, route, renderPage(route.path));
}
