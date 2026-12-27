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
import VirtualStagingPage from "@/pages/virtual-staging";
import RealEstatePhotoEditingPage from "@/pages/real-estate-photo-editing";
import RealEnhanceVsBoxBrowniePage from "@/pages/realenhance-vs-boxbrownie";
import BestVirtualStagingNzPage from "@/pages/best-virtual-staging-nz";
import RoomGptAlternativePage from "@/pages/roomgpt-alternative";
import NotFound from "@/pages/not-found";
import { PUBLIC_ROUTES, type PublicRouteMeta } from "@/seo/publicRoutes";
import { APP_ROUTE_PATHS } from "@/seo/appRoutes";
import { injectNotFound, injectPage } from "@/seo/headTags";

/** App (non-public) routes, written into the build manifest for server.js. */
export const appRoutePaths = (): string[] => [...APP_ROUTE_PATHS];

const PAGES: Record<string, React.ComponentType> = {
  "/": Landing,
  "/examples": ExamplesPage,
  "/faq": FaqPage,
  "/privacy": PrivacyPage,
  "/terms": TermsPage,
  "/virtual-staging": VirtualStagingPage,
  "/real-estate-photo-editing": RealEstatePhotoEditingPage,
  "/realenhance-vs-boxbrownie": RealEnhanceVsBoxBrowniePage,
  "/best-virtual-staging-nz": BestVirtualStagingNzPage,
  "/roomgpt-alternative": RoomGptAlternativePage,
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
  return renderInLayout(path, path, Page);
}

function renderInLayout(location: string, routePath: string, Page: React.ComponentType): string {
  const queryClient = new QueryClient();
  return renderToString(
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <StaticRouter location={location}>
            <Routes>
              <Route element={<PublicLayout />}>
                <Route path={routePath} element={<Page />} />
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

/**
 * The 404 document: the app's existing not-found page inside the public
 * layout, rendered for an unknown address (as the browser app would show it).
 */
export function renderNotFoundDocument(template: string): string {
  return injectNotFound(template, renderInLayout("/page-not-found", "*", NotFound));
}
