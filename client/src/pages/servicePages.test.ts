/**
 * Content guards for the service landing pages (/virtual-staging and
 * /real-estate-photo-editing): wording rules, sign-up links, real images and
 * prices that match the billing code.
 */
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { PACK_SUMMARY, PLAN_SUMMARY, SIGNUP_PATH } from "../components/marketing/ServicePageParts";

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const PAGES = ["src/pages/virtual-staging.tsx", "src/pages/real-estate-photo-editing.tsx"];
const PARTS = "src/components/marketing/ServicePageParts.tsx";

test("no banned wording: AI, compliance claims, guarantees, GST", () => {
  for (const f of [...PAGES, PARTS]) {
    const src = read(f);
    assert.doesNotMatch(src, /\bAI\b/, `${f} uses "AI"`);
    assert.doesNotMatch(src, /complian(t|ce)|guarantee|\bGST\b/i, `${f} has a compliance, guarantee or GST claim`);
  }
});

test("start-free buttons go to the sign-up page", () => {
  assert.equal(SIGNUP_PATH, "/signup");
  for (const f of PAGES) assert.match(read(f), /<StartFreeCta \/>/, `${f} has no hero call to action`);
});

test("every image used exists in public/", () => {
  for (const f of PAGES) {
    for (const m of read(f).matchAll(/"(\/landing-samples\/[^"]+)"/g)) {
      assert.ok(statSync(join(root, "public", m[1])).isFile(), `${f}: missing image ${m[1]}`);
      assert.match(m[1], /\.webp$/, `${f}: use the compressed .webp version of ${m[1]}`);
    }
  }
});

test("plan and pack prices match the billing code", () => {
  const plans = read("../shared/src/plans.ts");
  const expectPrice = (tier: string, price: string) =>
    assert.match(plans, new RegExp(`${tier}: \\{[^}]*price: ${price.replace("$", "")}`), `${tier} price`);
  const [starter, pro, agency] = PLAN_SUMMARY;
  expectPrice("starter", starter.price);
  expectPrice("pro", pro.price);
  expectPrice("agency", agency.price);
  assert.match(plans, new RegExp(`INITIAL_FREE_CREDITS, ${starter.credits}\\)`));
  assert.match(plans, new RegExp(`PRO_MAIN_ALLOWANCE, ${pro.credits}\\)`));
  assert.match(plans, new RegExp(`AGENCY_MAIN_ALLOWANCE,\\s*${agency.credits}\\s*\\)`));

  const billing = read("../server/src/routes/billing.ts");
  const [hero, listing] = PACK_SUMMARY;
  assert.match(billing, new RegExp(`HERO_PACK_CREDITS = ${hero.credits};`));
  assert.match(billing, new RegExp(`HERO_PACK_PRICE_NZD = ${Number(hero.price.slice(1)) * 100};`));
  assert.match(billing, new RegExp(`LISTING_PACK_CREDITS = ${listing.credits};`));
  assert.match(billing, new RegExp(`LISTING_PACK_PRICE_NZD = ${Number(listing.price.slice(1)) * 100};`));
});

test("the homepage shows the same prices", () => {
  const home = read("src/pages/landing.tsx");
  for (const p of PLAN_SUMMARY) assert.ok(home.includes(`price: '${p.price}'`) && home.includes(`(${p.credits} credits)`), `homepage ${p.name}`);
  for (const p of PACK_SUMMARY) assert.ok(home.includes(`images: '${p.credits} credits', price: '${p.price} NZD'`), `homepage ${p.name}`);
});

test("each page has one H1 and embeds structured data", () => {
  for (const f of PAGES) {
    const src = read(f);
    assert.equal((src.match(/<h1[\s>]/g) || []).length, 1, `${f} H1 count`);
    assert.match(src, /buildServicePageStructuredData/);
    assert.match(src, /usePublicPageMeta\("\/[a-z-]+"\)/);
  }
});
