/**
 * Building blocks shared by the service landing pages (/virtual-staging and
 * /real-estate-photo-editing). Plain presentational components: no data
 * fetching, so they render the same at build time and in the browser.
 */
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ReactCompareSlider, ReactCompareSliderImage } from "react-compare-slider";
import { ArrowRight, CheckCircle, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Where "start free" buttons send a new visitor: the account sign-up page. */
export const SIGNUP_PATH = "/signup";

const sliderImageClassName = "h-full w-full object-contain object-center";

export interface BeforeAfterImages {
  beforeSrc: string;
  afterSrc: string;
  beforeAlt: string;
  afterAlt: string;
}

/** Before/after comparison slider in a fixed 4:3 frame (no layout shift). */
export function BeforeAfterSlider({
  images,
  eager = false,
  afterLabel = "Enhanced",
}: {
  images: BeforeAfterImages;
  eager?: boolean;
  afterLabel?: string;
}) {
  const loading = eager ? "eager" : "lazy";
  return (
    <div className="relative w-full aspect-[4/3] rounded-2xl border border-slate-200 bg-slate-100 shadow-sm overflow-hidden">
      <ReactCompareSlider
        className="h-full w-full"
        itemOne={<ReactCompareSliderImage loading={loading} src={images.beforeSrc} alt={images.beforeAlt} className={sliderImageClassName} />}
        itemTwo={<ReactCompareSliderImage loading={loading} src={images.afterSrc} alt={images.afterAlt} className={sliderImageClassName} />}
      />
      <span className="absolute top-3 left-3 bg-white/85 backdrop-blur px-3 py-1 text-xs font-medium rounded-full shadow-sm pointer-events-none z-10">
        Original
      </span>
      <span className="absolute top-3 right-3 bg-emerald-600 text-white px-3 py-1 text-xs font-medium rounded-full shadow-sm pointer-events-none z-10">
        {afterLabel}
      </span>
      <span className="absolute bottom-3 left-1/2 -translate-x-1/2 text-xs text-white/90 bg-black/45 px-2 py-1 rounded-md backdrop-blur pointer-events-none z-10">
        Drag to compare
      </span>
    </div>
  );
}

/** Visible breadcrumb; matches the BreadcrumbList structured data. */
export function Breadcrumb({ current }: { current: string }) {
  return (
    <nav aria-label="Breadcrumb" className="text-sm text-slate-500">
      <ol className="flex items-center gap-1.5">
        <li>
          <Link to="/" className="hover:text-emerald-700 transition-colors">Home</Link>
        </li>
        <li aria-hidden="true"><ChevronRight className="w-3.5 h-3.5" /></li>
        <li aria-current="page" className="text-slate-700 font-medium">{current}</li>
      </ol>
    </nav>
  );
}

/** Primary "start free" button plus the no-card reassurance line. */
export function StartFreeCta({ label = "Start free — 5 credits", align = "left" }: { label?: string; align?: "left" | "center" }) {
  const center = align === "center";
  return (
    <div className={`flex flex-col gap-3 ${center ? "items-center text-center" : "items-start"}`}>
      <div className={`flex flex-col sm:flex-row gap-3 ${center ? "sm:justify-center" : ""} w-full sm:w-auto`}>
        <Button asChild size="lg" className="bg-emerald-600 hover:bg-emerald-700 text-white px-8 h-12 text-base shadow-lg rounded-md">
          <Link to={SIGNUP_PATH} data-testid="cta-start-free">
            {label}
            <ArrowRight className="ml-2 w-5 h-5" />
          </Link>
        </Button>
        <Button asChild size="lg" variant="outline" className="h-12 px-6 text-base rounded-md border-slate-300 text-slate-800 bg-white hover:bg-slate-50">
          <a href="/#pricing">See pricing</a>
        </Button>
      </div>
      <p className="text-xs text-slate-500">
        No credit card required · 5 free credits after sign-up and email confirmation · Originals always kept
      </p>
      <p className="text-sm text-slate-500">
        Already have an account?{" "}
        <Link to="/login" className="font-medium text-emerald-700 hover:text-emerald-800">Log in</Link>
      </p>
    </div>
  );
}

export function SectionHeading({ eyebrow, title, intro, center = false }: { eyebrow?: string; title: string; intro?: ReactNode; center?: boolean }) {
  return (
    <div className={`max-w-2xl ${center ? "mx-auto text-center" : ""} mb-10`}>
      {eyebrow && <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700 mb-2">{eyebrow}</p>}
      <h2 className="text-2xl lg:text-3xl font-serif font-semibold text-slate-900">{title}</h2>
      {intro && <p className="mt-3 text-slate-600 leading-relaxed">{intro}</p>}
    </div>
  );
}

export function CheckList({ items, className = "" }: { items: readonly ReactNode[]; className?: string }) {
  return (
    <ul className={`space-y-2.5 ${className}`}>
      {items.map((item, i) => (
        <li key={i} className="flex items-start gap-2.5 text-slate-700">
          <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Current prices, matching the homepage pricing section and the billing
 * code (shared/src/plans.ts, server/src/routes/billing.ts). A test checks
 * these against the billing code. Amounts are NZD.
 */
export const PLAN_SUMMARY = [
  { name: "Starter", price: "$149", credits: 80, listings: "~10 listings" },
  { name: "Pro", price: "$249", credits: 160, listings: "~20 listings" },
  { name: "Agency", price: "$449", credits: 320, listings: "~40 listings" },
] as const;

export const PACK_SUMMARY = [
  { name: "Hero Pack", price: "$19", credits: 7 },
  { name: "Listing Pack", price: "$49", credits: 20 },
] as const;

/** Compact pricing block for a service page; full details live on the homepage. */
export function PricingSummary({ creditNote }: { creditNote: ReactNode }) {
  return (
    <div className="grid gap-6 lg:grid-cols-5">
      <div className="lg:col-span-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h3 className="text-lg font-semibold text-slate-900">Monthly plans</h3>
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          {PLAN_SUMMARY.map((plan) => (
            <div key={plan.name} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <p className="text-sm font-semibold text-slate-900">{plan.name}</p>
              <p className="mt-1">
                <span className="text-2xl font-bold text-slate-900">{plan.price}</span>
                <span className="text-sm text-slate-500"> /mo NZD</span>
              </p>
              <p className="mt-1 text-sm text-slate-600">{plan.credits} credits · {plan.listings}</p>
            </div>
          ))}
        </div>
        <p className="mt-4 text-sm text-slate-600">
          Every plan includes the same tools and unlimited users per agency. Plans differ only in the number of credits.
        </p>
      </div>
      <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h3 className="text-lg font-semibold text-slate-900">One-off packs</h3>
        <p className="mt-1 text-sm text-slate-500">No subscription needed.</p>
        <ul className="mt-4 space-y-3">
          {PACK_SUMMARY.map((pack) => (
            <li key={pack.name} className="flex items-baseline justify-between rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
              <span className="text-sm font-semibold text-slate-900">{pack.name} · {pack.credits} credits</span>
              <span className="text-xl font-bold text-slate-900">{pack.price}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="lg:col-span-5 text-sm text-slate-600 space-y-1">
        <p>{creditNote}</p>
        <p>
          Prices in NZD. <a href="/#pricing" className="font-medium text-emerald-700 hover:text-emerald-800">See full pricing</a>, including extra credit bundles for subscribers.
        </p>
      </div>
    </div>
  );
}

export interface FaqEntry {
  q: string;
  a: ReactNode;
}

/** Simple question list using native disclosure (works without JavaScript). */
export function FaqList({ items }: { items: readonly FaqEntry[] }) {
  return (
    <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white">
      {items.map((item) => (
        <details key={item.q} className="group p-5 sm:p-6">
          <summary className="flex cursor-pointer list-none items-start justify-between gap-4 text-left font-semibold text-slate-900">
            <h3 className="text-base">{item.q}</h3>
            <ChevronRight className="w-5 h-5 shrink-0 text-slate-400 transition-transform group-open:rotate-90" aria-hidden="true" />
          </summary>
          <div className="mt-3 text-slate-600 leading-relaxed">{item.a}</div>
        </details>
      ))}
    </div>
  );
}

/** Closing call to action band. */
export function FinalCta({ title, text }: { title: string; text: string }) {
  return (
    <section className="bg-slate-900 py-20 text-center">
      <div className="mx-auto max-w-3xl px-4 sm:px-6">
        <h2 className="text-3xl lg:text-4xl font-serif font-bold text-white leading-tight">{title}</h2>
        <p className="mt-4 text-lg text-slate-300">{text}</p>
        <div className="mt-8 flex flex-col items-center gap-3">
          <Button asChild size="lg" className="bg-emerald-600 hover:bg-emerald-700 text-white px-10 h-14 text-lg shadow-xl rounded-md">
            <Link to={SIGNUP_PATH}>
              Start free — 5 credits
              <ArrowRight className="ml-2 w-5 h-5" />
            </Link>
          </Button>
          <p className="text-sm text-slate-400">No credit card required · Originals always kept · Unlimited users per agency</p>
        </div>
      </div>
    </section>
  );
}
