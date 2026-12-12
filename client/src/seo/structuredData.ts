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

/** JSON for a <script type="application/ld+json">, safe to place in HTML. */
export function structuredDataJson(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
