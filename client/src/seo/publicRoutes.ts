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
 * Shared social-sharing image (site-relative path), or null while no approved
 * 1200x630 branded image exists. While null, og:image / twitter:image are
 * omitted rather than pointing at an unsuitable picture.
 */
export const DEFAULT_OG_IMAGE: string | null = "/og/realenhance-share-1200x630.jpg";

/** Open Graph object type used for every public page. */
export const OG_TYPE = "website";

/** Twitter/X card style for every public page. */
export const TWITTER_CARD = "summary_large_image";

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
      "Listing photo editing and virtual staging for New Zealand property managers and real estate offices. Keeps each room's true layout. Start free.",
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
    path: "/virtual-staging",
    title: "Virtual Staging NZ for Rentals & Sales | RealEnhance",
    description:
      "Furnish empty rooms in rental and sale listing photos for NZ property managers and agents. Keeps the true layout. Optional Virtually Staged label.",
    ogTitle: "Virtual Staging for New Zealand Property Listings | RealEnhance",
    robots: "index,follow",
    prerender: true,
    inSitemap: true,
  },
  {
    path: "/real-estate-photo-editing",
    title: "Real Estate Photo Editing NZ: Rentals & Sales | RealEnhance",
    description:
      "Fix lighting, tilt, clutter and grey skies in rental and sale photos for NZ property managers and agents. Keeps the true structure. Start free.",
    ogTitle: "Real Estate Photo Editing for New Zealand Agents | RealEnhance",
    robots: "index,follow",
    prerender: true,
    inSitemap: true,
  },
  {
    path: "/realenhance-vs-boxbrownie",
    title: "RealEnhance vs BoxBrownie: automated photo editing for NZ agents",
    description:
      "Comparing RealEnhance and BoxBrownie for New Zealand real estate offices and property managers: speed, pricing, staging rules and when each one is the better fit.",
    robots: "index,follow",
    prerender: true,
    inSitemap: true,
  },
  {
    path: "/best-virtual-staging-nz",
    title: "Best virtual staging tools for NZ agents and property managers (2027)",
    description:
      "An honest look at the main virtual staging and photo editing tools used in New Zealand, what their users say, and what to check under NZ rules.",
    robots: "index,follow",
    prerender: true,
    inSitemap: true,
  },
  {
    path: "/roomgpt-alternative",
    title: "RoomGPT alternative for selling or renting your NZ home",
    description:
      "Selling privately or renting out your place? RoomGPT apps redesign rooms. RealEnhance makes your real photos look their best for Trade Me and realestate.co.nz, from $19.",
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
  // not prerendered. They are "noindex": the server sends them with an
  // X-Robots-Tag: noindex header (see server.js and appRoutes.ts).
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
    robots: "noindex,follow",
    prerender: false,
    inSitemap: false,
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
  /** Absolute image URL, or null when no approved image is configured. */
  ogImage: string | null;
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
    ogImage: (() => {
      const img = route.ogImage ?? DEFAULT_OG_IMAGE;
      return img ? SITE_ORIGIN + img : null;
    })(),
    ogUrl: canonical,
    robots: route.robots,
  };
}

/** One social <meta> tag: Open Graph uses `property=`, Twitter/X uses `name=`. */
export interface SocialMetaTag {
  attr: "property" | "name";
  key: string;
  content: string;
}

/**
 * The Open Graph and Twitter/X tags for a page, in one list so the browser
 * and the build-time renderer emit exactly the same set.
 */
export function socialMetaTags(meta: ResolvedPageMeta): SocialMetaTag[] {
  const tags: SocialMetaTag[] = [
    { attr: "property", key: "og:title", content: meta.ogTitle },
    { attr: "property", key: "og:description", content: meta.ogDescription },
    { attr: "property", key: "og:url", content: meta.ogUrl },
    { attr: "property", key: "og:type", content: OG_TYPE },
    { attr: "property", key: "og:site_name", content: SITE_NAME },
    { attr: "name", key: "twitter:card", content: TWITTER_CARD },
    { attr: "name", key: "twitter:title", content: meta.ogTitle },
    { attr: "name", key: "twitter:description", content: meta.ogDescription },
  ];
  if (meta.ogImage) {
    tags.push(
      { attr: "property", key: "og:image", content: meta.ogImage },
      { attr: "name", key: "twitter:image", content: meta.ogImage },
    );
  }
  return tags;
}
