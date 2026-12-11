import { Outlet } from "react-router-dom";
import { Header } from "@/components/Header";
import { SiteFooter } from "@/components/SiteFooter";

/**
 * Header + page + footer wrapper for the public pages. Shared by the browser
 * app (App.tsx) and the build-time page renderer (entry-server.tsx) so both
 * produce the same markup.
 */
export function PublicLayout() {
  return (
    <div className="min-h-screen bg-slate-50">
      <Header />
      <Outlet />
      <SiteFooter />
    </div>
  );
}
