import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { ORGANIZATION, buildHomeStructuredData, structuredDataJson } from "./structuredData";
import { SITE_ORIGIN } from "./publicRoutes";

const data = buildHomeStructuredData();
const [org, site] = data["@graph"] as Record<string, any>[];

test("homepage structured data has an Organization and a WebSite", () => {
  assert.equal(data["@context"], "https://schema.org");
  assert.equal(org["@type"], "Organization");
  assert.equal(site["@type"], "WebSite");
  assert.equal(site.publisher["@id"], org["@id"]);
});

test("uses only the confirmed business details", () => {
  assert.equal(org.name, "RealEnhance");
  assert.equal(org.legalName, "PulseWorks Limited");
  assert.equal(org.email, "hello@pulseworks.co.nz");
  assert.deepEqual(org.areaServed, { "@type": "Country", name: "New Zealand" });
  const json = JSON.stringify(data);
  for (const key of ["address", "telephone", "sameAs", "offers", "taxID", "vatID", "identifier", "aggregateRating", "review", "location"]) {
    assert.ok(!json.includes(`"${key}"`), `unconfirmed field present: ${key}`);
  }
});

test("all URLs are on the production domain", () => {
  for (const url of [org.url, org.logo, site.url, org["@id"], site["@id"]]) {
    assert.ok(String(url).startsWith(`${SITE_ORIGIN}/`), `not on production domain: ${url}`);
  }
});

test("the logo file exists in public/", () => {
  assert.ok(statSync(join(process.cwd(), "public", ORGANIZATION.logoPath)).isFile());
});

test("JSON output cannot close the script tag early", () => {
  assert.ok(!structuredDataJson({ x: "</script>" }).includes("</"));
  assert.deepEqual(JSON.parse(structuredDataJson(data)), data);
});
