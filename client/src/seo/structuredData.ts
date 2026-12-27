import { SITE_NAME, SITE_ORIGIN } from "./publicRoutes";

/**
 * Business details for the homepage structured data (schema.org JSON-LD).
 * Only details Shaun has confirmed belong here. Deliberately left out until
 * confirmed: NZBN, street address or city, phone number, social profiles
 * (sameAs) and pricing (offers).
 */
export const ORGANIZATION = {
  name: SITE_NAME,
  legalName: "PulseWorks Limited",
  email: "hello@pulseworks.co.nz",
  logoPath: "/Logo-dark-v2.webp",
  areaServed: "New Zealand",
} as const;

const ORGANIZATION_ID = `${SITE_ORIGIN}/#organization`;
const WEBSITE_ID = `${SITE_ORIGIN}/#website`;

/** Organization + WebSite data, shown on the homepage only. */
export function buildHomeStructuredData() {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": ORGANIZATION_ID,
        name: ORGANIZATION.name,
        legalName: ORGANIZATION.legalName,
        url: `${SITE_ORIGIN}/`,
        logo: `${SITE_ORIGIN}${ORGANIZATION.logoPath}`,
        email: ORGANIZATION.email,
        areaServed: { "@type": "Country", name: ORGANIZATION.areaServed },
      },
      {
        "@type": "WebSite",
        "@id": WEBSITE_ID,
        name: SITE_NAME,
        url: `${SITE_ORIGIN}/`,
        inLanguage: "en-NZ",
        publisher: { "@id": ORGANIZATION_ID },
      },
    ],
  };
}

export interface ServicePageInfo {
  /** Page path, e.g. "/virtual-staging". */
  path: string;
  /** Short page name shown in the visible breadcrumb, e.g. "Virtual staging". */
  breadcrumbName: string;
  /** Service name. */
  serviceName: string;
  /** schema.org serviceType text. */
  serviceType: string;
  /** Plain, factual description of the service. */
  description: string;
}

/**
 * BreadcrumbList + Service data for a service landing page. Factual only:
 * no prices, ratings or reviews (pricing structured data waits for a
 * dedicated pricing page).
 */
export function buildServicePageStructuredData(page: ServicePageInfo) {
  const url = `${SITE_ORIGIN}${page.path}`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        "@id": `${url}#breadcrumb`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_ORIGIN}/` },
          { "@type": "ListItem", position: 2, name: page.breadcrumbName, item: url },
        ],
      },
      {
        "@type": "Service",
        "@id": `${url}#service`,
        name: page.serviceName,
        serviceType: page.serviceType,
        description: page.description,
        url,
        areaServed: { "@type": "Country", name: ORGANIZATION.areaServed },
        provider: {
          "@type": "Organization",
          "@id": ORGANIZATION_ID,
          name: ORGANIZATION.name,
          url: `${SITE_ORIGIN}/`,
        },
      },
    ],
  };
}

/** JSON for a <script type="application/ld+json">, safe to place in HTML. */
export function structuredDataJson(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

export interface ArticlePageInfo {
  /** Page path, e.g. "/roomgpt-alternative". */
  path: string;
  /** Short page name shown in the visible breadcrumb. */
  breadcrumbName: string;
  /** The page's "Common questions", as plain text (FAQPage), if it has any. */
  faq?: readonly { q: string; a: string }[];
}

/**
 * BreadcrumbList (+ FAQPage when the article has questions) for a comparison
 * article. Factual only: no prices, ratings or reviews.
 */
export function buildArticlePageStructuredData(page: ArticlePageInfo) {
  const url = `${SITE_ORIGIN}${page.path}`;
  const graph: Record<string, unknown>[] = [
    {
      "@type": "BreadcrumbList",
      "@id": `${url}#breadcrumb`,
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: `${SITE_ORIGIN}/` },
        { "@type": "ListItem", position: 2, name: page.breadcrumbName, item: url },
      ],
    },
  ];
  if (page.faq && page.faq.length > 0) {
    graph.push({
      "@type": "FAQPage",
      "@id": `${url}#faq`,
      mainEntity: page.faq.map((f) => ({
        "@type": "Question",
        name: f.q,
        acceptedAnswer: { "@type": "Answer", text: f.a },
      })),
    });
  }
  return { "@context": "https://schema.org", "@graph": graph };
}
