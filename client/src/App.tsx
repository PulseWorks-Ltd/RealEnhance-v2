import React, { Suspense, lazy } from "react";
import { Routes, Route, Navigate, useLocation, Outlet } from "react-router-dom";
import { PublicLayout } from "@/components/layout/PublicLayout";
import { AppShell } from "@/components/layout/AppShell";
import { RequireAuth } from "@/components/RequireAuth";
import { RequireAgency } from "@/components/RequireAgency";
import { RequireSubscription } from "@/components/RequireSubscription";
import { Toaster } from "@/components/ui/toaster";
import AuthComplete from "@/pages/auth-complete";
import Landing from "@/pages/landing";
// The public marketing pages are built as ready-made HTML (see
// entry-server.tsx). They are loaded eagerly, like Landing, so the browser
// app can replace that HTML straight away instead of briefly showing the
// loading spinner while a lazy chunk downloads.
import TermsPage from "@/pages/terms";
import PrivacyPage from "@/pages/privacy";
import FaqPage from "@/pages/faq";
import ExamplesPage from "@/pages/examples";
import VirtualStagingPage from "@/pages/virtual-staging";
import RealEnhanceVsBoxBrowniePage from "@/pages/realenhance-vs-boxbrownie";
import BestVirtualStagingNzPage from "@/pages/best-virtual-staging-nz";
import RoomGptAlternativePage from "@/pages/roomgpt-alternative";
import RealEstatePhotoEditingPage from "@/pages/real-estate-photo-editing";
// Also eager: the server's 404 response is this page as ready-made HTML.
import NotFound from "@/pages/not-found";

// Helper to create retry-enabled lazy imports
function lazyWithRetry(componentImport: () => Promise<any>) {
  return lazy(async () => {
    try {
      return await componentImport();
    } catch (error) {
      console.error('[LazyLoad] Failed to load component:', error);
      // If chunk loading fails, reload the page to get fresh chunks
      if (error instanceof Error && 
          (error.message.includes('Failed to fetch') || 
           error.message.includes('Importing a module script failed'))) {
        console.warn('[LazyLoad] Chunk loading failed - triggering page reload');
        sessionStorage.setItem('vite-chunk-reload', window.location.href);
        window.location.reload();
        // Return a dummy component that will never render (reload happens first)
        return { default: () => null };
      }
      throw error;
    }
  });
}

// Match the filenames exactly (case sensitive on Linux)
const Login          = lazyWithRetry(() => import("@/pages/login"));
const Signup         = lazyWithRetry(() => import("@/pages/signup"));
const Home           = lazyWithRetry(() => import("@/pages/home"));
const Editor         = lazyWithRetry(() => import("@/pages/Editor"));
const Results        = lazyWithRetry(() => import("@/pages/Results"));
const RegionEditPage = lazyWithRetry(() => import("@/pages/RegionEditPage"));
const Agency         = lazyWithRetry(() => import("@/pages/agency"));
const AcceptInvite   = lazyWithRetry(() => import("@/pages/accept-invite"));
const EnhancedHistory = lazyWithRetry(() => import("@/pages/enhanced-history"));
const ForgotPassword = lazyWithRetry(() => import("@/pages/forgot-password"));
const ResetPassword = lazyWithRetry(() => import("@/pages/reset-password"));
const VerifyEmail = lazyWithRetry(() => import("@/pages/verify-email"));
const ProfileSettings = lazyWithRetry(() => import("@/pages/settings/profile"));
const SecuritySettings = lazyWithRetry(() => import("@/pages/settings/security"));
const BillingSettings = lazyWithRetry(() => import("@/pages/agency"));
const StartTrial     = lazyWithRetry(() => import("@/pages/start-trial"));
const AdminDashboard = lazyWithRetry(() => import("@/pages/admin"));
const AdminReview = lazyWithRetry(() => import("@/pages/admin-review"));

function LegacyMyPhotosRedirect() {
  const location = useLocation();
  const search = location.search || "";
  const hash = location.hash || "";

  return <Navigate to={`/enhanced-history${search}${hash}`} replace />;
}

// Loading fallback component
function LoadingFallback() {
  return (
    <div className="flex items-center justify-center min-h-screen">
      <div className="text-center space-y-4">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-gray-900 mx-auto"></div>
        <p className="text-sm text-muted-foreground">Loading...</p>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <>
      <Suspense fallback={<LoadingFallback />}>
        <Routes>
          {/* Public Routes with Header */}
          <Route element={<PublicLayout />}>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<Login />} />
            <Route path="/signup" element={<Signup />} />
            <Route path="/terms" element={<TermsPage />} />
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/faq" element={<FaqPage />} />
            <Route path="/examples" element={<ExamplesPage />} />
            <Route path="/virtual-staging" element={<VirtualStagingPage />} />
            <Route path="/real-estate-photo-editing" element={<RealEstatePhotoEditingPage />} />
            <Route path="/realenhance-vs-boxbrownie" element={<RealEnhanceVsBoxBrowniePage />} />
            <Route path="/best-virtual-staging-nz" element={<BestVirtualStagingNzPage />} />
            <Route path="/roomgpt-alternative" element={<RoomGptAlternativePage />} />
            <Route path="/accept-invite" element={<AcceptInvite />} />
            <Route path="/auth/complete" element={<AuthComplete />} />
            <Route path="/start-trial" element={<StartTrial />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/verify-email" element={<VerifyEmail />} />
            <Route path="*" element={<NotFound />} />
          </Route>

          {/* App Routes with Sidebar Shell */}
          {/* All routes require authentication via RequireAuth */}
          <Route element={<RequireAuth><Outlet /></RequireAuth>}>
            {/* Agency page: RequireAuth only (new users create agency here) */}
            <Route path="/agency" element={<AppShell><Agency /></AppShell>} />
            <Route path="/settings/billing" element={<AppShell><BillingSettings /></AppShell>} />
            <Route path="/billing" element={<Navigate to="/agency" replace />} />
            {/* Admin dashboard: RequireAuth only, page handles its own admin guard */}
            <Route path="/admin" element={<AppShell><AdminDashboard /></AppShell>} />
            <Route path="/admin/review" element={<AppShell><AdminReview /></AppShell>} />
            
            {/* Protected routes: RequireAuth + RequireAgency */}
            <Route element={<RequireAgency><Outlet /></RequireAgency>}>
              {/* Enhance page: Additional RequireSubscription guard */}
              <Route path="/home" element={<RequireSubscription><AppShell><Home /></AppShell></RequireSubscription>} />
              <Route path="/upload" element={<RequireSubscription><AppShell><Home /></AppShell></RequireSubscription>} />
              <Route path="/processing" element={<Navigate to="/home" replace />} />
              
              {/* Other app routes: RequireAuth + RequireAgency */}
              <Route element={<AppShell><Outlet /></AppShell>}>
                <Route path="/change-password" element={<Navigate to="/settings/security" replace />} />
                <Route path="/settings/profile" element={<ProfileSettings />} />
                <Route path="/settings/security" element={<SecuritySettings />} />
                <Route path="/editor" element={<Editor />} />
                <Route path="/results" element={<Results />} />
                <Route path="/my-photos" element={<LegacyMyPhotosRedirect />} />
                <Route path="/region-edit" element={<RegionEditPage />} />
                <Route path="/enhanced-history" element={<EnhancedHistory />} />
                <Route path="/dashboard" element={<Navigate to="/home" replace />} />
              </Route>
            </Route>
          </Route>
        </Routes>
      </Suspense>
      {/* Keep Toaster inside App so upstream providers receive a single child */}
      <Toaster />
    </>
  );
}
