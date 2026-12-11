/**
 * Single source of truth for the search/social metadata of public pages.
 *
 * Plain data only: no React, no DOM, no browser globals. That keeps it safe
 * to import from the browser (usePageMeta), from vite.config.mts (index.html
 * defaults) and from the build-time page renderer added in a later milestone.
 *
 * To add a future public page: add one entry here, then call
 * `usePublicPageMeta("/your-path")` from the page component.
 */

/** The one public address search engines should list pages under. */
export const SITE_ORIGIN = "https://www.realenhance.co.nz";

/** Customer-facing brand name. The legal entity (PulseWorks Limited) is not the brand. */
export const SITE_NAME = "RealEnhance";

/**
 * Interim social-sharing image (an existing published example). A purpose-made
 * 1200x630 image is planned for the image/social milestones.
 */
export const DEFAULT_OG_IMAGE = "/landing-samples/lounge-example-enhanced.jpg";

export type RobotsSetting = "index,follow" | "noindex,follow";

export interface PublicRouteMeta {
  /** URL path, leading slash, no trailing slash (except the homepage "/"). */
  path: string;
  /** <title>. Aim for roughly 30–60 characters. */
  title: string;
  /** Meta description. Aim for roughly 70–160 characters. */
  description: string;
  /** Social (Open Graph / X) title; defaults to `title`. */
  ogTitle?: string;
  /** Social description; defaults to `description`. */
  ogDescription?: string;
  /** Site-relative social image path; defaults to DEFAULT_OG_IMAGE. */
  ogImage?: string;
  /** Whether search engines may list the page. */
  robots: RobotsSetting;
  /** Whether the build should produce a ready-made HTML file for this page. */
  prerender: boolean;
  /** Whether the page belongs in sitemap.xml. */
  inSitemap: boolean;
}

export const PUBLIC_ROUTES: readonly PublicRouteMeta[] = [
  {
    path: "/",
    title: "Real Estate Photo Editing & Virtual Staging NZ | RealEnhance",
    description:
      "Enhance, declutter and virtually stage real estate listing photos while keeping each room's true structure. Built for New Zealand agents. Start free.",
    ogTitle: "RealEnhance – Real Estate Photo Editing & Virtual Staging for NZ Agents",
    robots: "index,follow",
    prerender: true,
    inSitemap: true,
  },
  {
    path: "/examples",
    title: "Before & After Real Estate Photo Examples | RealEnhance",
    description:
      "Before-and-after examples of real estate photo enhancement, sky replacement, decluttering and virtual staging, with each property's true structure kept.",
    robots: "index,follow",
    prerender: true,
    inSitemap: true,
  },
  {
    path: "/faq",
    title: "Real Estate Photo Enhancement FAQ (NZ) | RealEnhance",
    description:
      "Answers for New Zealand real estate agents: how RealEnhance works, the free trial, plans and credits, listing photo rules and how your photos are handled.",
    robots: "index,follow",
    prerender: true,
    inSitemap: true,
  },
  {
    path: "/privacy",
    title: "Privacy Policy | RealEnhance",
    description:
      "How RealEnhance collects, uses and protects your information and the listing photos you upload.",
    robots: "index,follow",
    prerender: true,
    inSitemap: true,
  },
  {
    path: "/terms",
    title: "Terms of Service | RealEnhance",
    description:
      "The terms that apply when you use RealEnhance, the New Zealand real estate photo enhancement and virtual staging platform.",
    robots: "index,follow",
    prerender: true,
    inSitemap: true,
  },
  // Account pages: metadata lives here so it is in one place, but they are
  // not prerendered. Their robots value is recorded now and applied when the
  // server routing milestone (1C) is approved; until then behaviour is unchanged.
  {
    path: "/login",
    title: "Log In | RealEnhance",
    description:
      "Log in to RealEnhance to enhance, declutter and virtually stage your real estate listing photos.",
    robots: "noindex,follow",
    prerender: false,
    inSitemap: false,
  },
  {
    path: "/signup",
    title: "Start Free | RealEnhance Real Estate Photo Enhancement NZ",
    description:
      "Create your RealEnhance account to enhance, declutter and virtually stage your listing photos. No credit card required.",
    robots: "index,follow",
    prerender: false,
    inSitemap: true,
  },
];

export function getPublicRoute(path: string): PublicRouteMeta | undefined {
  return PUBLIC_ROUTES.find((r) => r.path === path);
}

/** Like getPublicRoute, but throws for an unknown path (programming error). */
export function requirePublicRoute(path: string): PublicRouteMeta {
  const route = getPublicRoute(path);
  if (!route) throw new Error(`No public route metadata for "${path}"`);
  return route;
}

export function canonicalUrl(path: string): string {
  return SITE_ORIGIN + path;
}

/** Fully resolved values, ready for a <head>: defaults filled, URLs absolute. */
export interface ResolvedPageMeta {
  title: string;
  description: string;
  canonical: string;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  ogUrl: string;
  robots: RobotsSetting;
}

export function resolvePageMeta(route: PublicRouteMeta): ResolvedPageMeta {
  const canonical = canonicalUrl(route.path);
  return {
    title: route.title,
    description: route.description,
    canonical,
    ogTitle: route.ogTitle ?? route.title,
    ogDescription: route.ogDescription ?? route.description,
    ogImage: SITE_ORIGIN + (route.ogImage ?? DEFAULT_OG_IMAGE),
    ogUrl: canonical,
    robots: route.robots,
  };
}
