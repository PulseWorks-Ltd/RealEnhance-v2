import { useEffect } from "react";
import { Outlet, useLocation, useNavigationType } from "react-router-dom";
import { Header } from "@/components/Header";
import { SiteFooter } from "@/components/SiteFooter";

/**
 * Start each newly opened public page at the top. Switching pages with the
 * site's own links doesn't reload the page, so without this the browser
 * keeps the previous page's scroll position. Links to a section (#...) and
 * Back/Forward (POP, which also covers the first page load) are left to the
 * browser so they keep landing where they should.
 */
function ScrollToTopOnNavigate() {
  const { pathname, hash } = useLocation();
  const navigationType = useNavigationType();
  useEffect(() => {
    if (navigationType !== "POP" && !hash) window.scrollTo(0, 0);
  }, [pathname, hash, navigationType]);
  return null;
}

/**
 * Header + page + footer wrapper for the public pages. Shared by the browser
 * app (App.tsx) and the build-time page renderer (entry-server.tsx) so both
 * produce the same markup.
 */
export function PublicLayout() {
  return (
    <div className="min-h-screen bg-slate-50">
      <ScrollToTopOnNavigate />
      <Header />
      <Outlet />
      <SiteFooter />
    </div>
  );
}
