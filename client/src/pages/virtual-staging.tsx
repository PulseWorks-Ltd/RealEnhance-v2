import { Link } from "react-router-dom";
import { Upload, LayoutGrid, Download, Sofa, Tag, Clock, Truck, Palette, Home } from "lucide-react";
import { usePublicPageMeta } from "@/hooks/usePageMeta";
import { buildServicePageStructuredData, structuredDataJson } from "@/seo/structuredData";
import {
  BeforeAfterSlider,
  Breadcrumb,
  CheckList,
  FaqList,
  FinalCta,
  PricingSummary,
  SectionHeading,
  StartFreeCta,
  type BeforeAfterImages,
  type FaqEntry,
} from "@/components/marketing/ServicePageParts";

const PATH = "/virtual-staging";

const STRUCTURED_DATA = structuredDataJson(
  buildServicePageStructuredData({
    path: PATH,
    breadcrumbName: "Virtual staging",
    serviceName: "Virtual staging for real estate listings",
    serviceType: "Virtual staging",
    description:
      "Online virtual staging for New Zealand real estate listing photos: empty interior rooms are furnished with realistic furniture and styling while walls, windows and layout stay as they are.",
  }),
);

const HERO_EXAMPLE: BeforeAfterImages = {
  beforeSrc: "/landing-samples/openplan-staging-baseline.webp",
  afterSrc: "/landing-samples/openplan-staging-enhanced.webp",
  beforeAlt: "Empty open-plan living, dining and kitchen area before virtual staging",
  afterAlt: "The same open-plan space after virtual staging, with a sofa, armchair, dining table and styling added",
};

const GALLERY: { title: string; text: string; images: BeforeAfterImages }[] = [
  {
    title: "Bedroom",
    text: "Bed, bedside tables and styling added to scale. Windows and doors are left exactly where they are.",
    images: {
      beforeSrc: "/landing-samples/bedroom-example-baseline.webp",
      afterSrc: "/landing-samples/bedroom-example-enhanced.webp",
      beforeAlt: "Empty bedroom before virtual staging",
      afterAlt: "The same bedroom after virtual staging with a bed, bedside tables and styling",
    },
  },
  {
    title: "Bedroom with window coverings",
    text: "The bed is placed clear of the window, and the blinds and curtains stay as they were photographed.",
    images: {
      beforeSrc: "/landing-samples/bedroom2-staging-baseline.webp",
      afterSrc: "/landing-samples/bedroom2-staging-enhanced.webp",
      beforeAlt: "Empty bedroom with roller blinds and curtains before virtual staging",
      afterAlt: "The same bedroom after virtual staging with a bed, bedside tables, lamps, a rug and artwork",
    },
  },
];

const STAGING_STYLES = [
  "Standard Listing",
  "Family Home",
  "Urban Apartment",
  "High-End Luxury",
  "Country / Lifestyle",
  "Lived-In / Rental",
] as const;

const FAQ: FaqEntry[] = [
  {
    q: "Can you virtually stage outdoor areas or exteriors?",
    a: "No. Virtual staging is for interior rooms only. Exterior photos can still be enhanced, for example with better lighting, a clearer sky or a twilight version — see real estate photo editing.",
  },
  {
    q: "Can I stage a room that still has furniture in it?",
    a: "Yes. RealEnhance can declutter the room first and then stage it. Decluttering before staging is included in the 2 credits for a staged room.",
  },
  {
    q: "Do I need to tell buyers an image is virtually staged?",
    a: "We can't give legal advice, and you remain responsible for making sure your listing marketing is accurate and not misleading. Many agents label staged images so buyers know what they're looking at. RealEnhance can add a small \"Virtually Staged\" label to staged images for you, and your unstaged original is always kept so you can show both.",
  },
  {
    q: "How long does virtual staging take?",
    a: "Most images are ready within minutes. You can stage several rooms and enhance the rest of the listing in the same batch.",
  },
  {
    q: "What happens if staging can't be completed?",
    a: "If a room can't be staged, the staging credit is refunded, and you can try that room again.",
  },
];

export default function VirtualStagingPage() {
  usePublicPageMeta("/virtual-staging");

  return (
    <div className="min-h-screen bg-white font-sans text-slate-600">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: STRUCTURED_DATA }} />

      {/* HERO */}
      <section className="bg-white pt-8 pb-14 lg:pt-10 lg:pb-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <Breadcrumb current="Virtual staging" />
          <div className="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-14 items-center">
            <div className="space-y-6">
              <h1 className="text-[2rem] sm:text-5xl font-serif font-bold text-slate-900 leading-tight">
                Virtual staging for New Zealand rental and sale listings
              </h1>
              <p className="text-lg text-slate-600 leading-relaxed">
                Empty rooms are hard to picture. RealEnhance adds realistic furniture to your interior photos, including a
                Lived-In / Rental style, while keeping walls, windows and layout as they really are. Turn on the optional
                &quot;Virtually Staged&quot; label so buyers and tenants know what they&apos;re looking at.
              </p>
              <CheckList
                items={[
                  "Furnish empty interiors without hiring or moving furniture",
                  "Your original photo is always kept",
                  "Optional \"Virtually Staged\" label on downloads",
                ]}
              />
              <StartFreeCta />
            </div>
            <BeforeAfterSlider images={HERO_EXAMPLE} eager afterLabel="Staged" />
          </div>
        </div>
      </section>

      {/* HOW IT WORKS */}
      <section className="bg-slate-50 py-16 lg:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <SectionHeading
            eyebrow="How it works"
            title="How virtual staging works"
            intro="Virtual staging adds furniture and décor to a photo of an empty room, so buyers can picture how the space could be used. With RealEnhance it fits into the same upload you already use for the rest of the listing."
            center
          />
          <ol className="grid gap-6 md:grid-cols-3">
            {[
              { icon: Upload, title: "1. Upload your listing photos", text: "Add the empty rooms along with the rest of the listing. Staging is for interior rooms only." },
              { icon: LayoutGrid, title: "2. Choose the room type and style", text: `Pick what each room is and a staging style: ${STAGING_STYLES.join(", ")}.` },
              { icon: Download, title: "3. Review and download", text: "Staged images are usually ready in minutes. Download them alongside your original, unstaged photos." },
            ].map((step) => (
              <li key={step.title} className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <div className="w-11 h-11 rounded-xl bg-emerald-50 flex items-center justify-center">
                  <step.icon className="w-5 h-5 text-emerald-600" aria-hidden="true" />
                </div>
                <h3 className="mt-4 text-base font-semibold text-slate-900">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{step.text}</p>
              </li>
            ))}
          </ol>
          <p className="mt-8 text-center text-sm text-slate-600">
            Room still has furniture or clutter in it? RealEnhance can{" "}
            <Link to="/real-estate-photo-editing#declutter" className="font-medium text-emerald-700 hover:text-emerald-800">declutter the room</Link>{" "}
            first, then stage it.
          </p>
        </div>
      </section>

      {/* GALLERY */}
      <section className="bg-white py-16 lg:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <SectionHeading
            eyebrow="Examples"
            title="From empty room to furnished space"
            intro="Real before-and-after examples. Drag the slider to compare the original photo with the staged version."
          />
          <div className="grid gap-10 md:grid-cols-2">
            {GALLERY.map((item) => (
              <figure key={item.title}>
                <BeforeAfterSlider images={item.images} afterLabel="Staged" />
                <figcaption className="mt-4">
                  <h3 className="text-base font-semibold text-slate-900">{item.title}</h3>
                  <p className="mt-1 text-sm text-slate-600">{item.text}</p>
                </figcaption>
              </figure>
            ))}
          </div>
          <p className="mt-8 text-sm text-slate-600">
            <Link to="/examples#staging" className="font-medium text-emerald-700 hover:text-emerald-800">See more virtual staging examples</Link>
          </p>
        </div>
      </section>

      {/* WHAT STAYS THE SAME + DISCLOSURE */}
      <section className="bg-slate-50 py-16 lg:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 grid gap-8 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm">
            <div className="w-11 h-11 rounded-xl bg-emerald-50 flex items-center justify-center">
              <Home className="w-5 h-5 text-emerald-600" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-2xl font-serif font-semibold text-slate-900">The room stays the room</h2>
            <p className="mt-3 text-slate-600 leading-relaxed">
              Staging adds furniture and styling. It is designed not to change the property itself:
            </p>
            <CheckList
              className="mt-4"
              items={[
                "Walls, windows and doors stay where they are",
                "Room size, proportions and floor plan are kept",
                "Fixed features such as joinery, kitchens and window coverings are left as photographed",
                "Your original, unstaged photo is always kept as a separate file",
              ]}
            />
            <p className="mt-4 text-sm text-slate-500">
              Always check staged images before you use them. You remain responsible for your listing marketing.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm">
            <div className="w-11 h-11 rounded-xl bg-emerald-50 flex items-center justify-center">
              <Tag className="w-5 h-5 text-emerald-600" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-2xl font-serif font-semibold text-slate-900">Label staged images clearly</h2>
            <p className="mt-3 text-slate-600 leading-relaxed">
              Buyers should know when furniture in a photo isn't really there. Turn on the optional "Virtually Staged"
              label in your settings, and RealEnhance adds a small label to the bottom-left corner of every staged
              image you download.
            </p>
            <CheckList
              className="mt-4"
              items={[
                "Switched on once in your agency settings, it applies across your agency",
                "Only staged images are labelled; enhanced and decluttered images are not",
                "Keep the unstaged original to show alongside the staged version",
              ]}
            />
          </div>
        </div>
      </section>

      {/* VIRTUAL VS PHYSICAL */}
      <section className="bg-white py-16 lg:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <SectionHeading
            eyebrow="Compared with physical staging"
            title="Virtual staging or physical staging?"
            intro="Both have a place. Physical staging furnishes the home itself, so buyers see it furnished at open homes. Virtual staging only changes the photos — but it is far quicker and simpler to arrange."
          />
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: Truck, title: "No furniture logistics", text: "No hire, delivery, set-up or collection, and nothing to arrange around the vendor." },
              { icon: Clock, title: "Ready in minutes", text: "Stage rooms after the photos are taken, without booking a stylist or reshooting." },
              { icon: Palette, title: "Choose the style", text: "Match the staging to the likely buyer, from family home to urban apartment." },
              { icon: Sofa, title: "Stage just the rooms you need", text: "Pay per room in credits, rather than furnishing the whole house." },
            ].map((item) => (
              <div key={item.title} className="rounded-2xl border border-slate-200 bg-slate-50 p-6">
                <item.icon className="w-6 h-6 text-emerald-600" aria-hidden="true" />
                <h3 className="mt-3 text-base font-semibold text-slate-900">{item.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{item.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* WORKFLOW */}
      <section className="bg-slate-50 py-16 lg:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 grid gap-10 lg:grid-cols-2 items-center">
          <div>
            <SectionHeading
              eyebrow="Your workflow"
              title="Part of the whole listing, not a separate job"
              intro="Staging sits alongside the rest of your photo preparation, so one upload covers the listing."
            />
            <CheckList
              items={[
                <>Enhance lighting, skies and exteriors in the same batch with <Link to="/real-estate-photo-editing" className="font-medium text-emerald-700 hover:text-emerald-800">real estate photo editing</Link></>,
                "Unlimited users per agency, so the whole team can use one account",
                "Originals are never overwritten",
                "Staged images are ready for your listing on Trade Me, realestate.co.nz, your agency website and social media",
              ]}
            />
          </div>
          <BeforeAfterSlider
            images={{
              beforeSrc: "/landing-samples/lounge-example-baseline.webp",
              afterSrc: "/landing-samples/lounge-example-enhanced.webp",
              beforeAlt: "Dim, sparsely furnished living room before enhancement",
              afterAlt: "The same living room brightened and furnished with realistic staging",
            }}
            afterLabel="Enhanced + staged"
          />
        </div>
      </section>

      {/* PRICING */}
      <section className="bg-white py-16 lg:py-20" id="pricing">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <SectionHeading
            eyebrow="Pricing"
            title="Virtual staging pricing"
            intro="Start with 5 free credits after sign-up and email confirmation — enough to try two staged rooms. No credit card required."
          />
          <PricingSummary creditNote="A staged room uses 2 credits, including any decluttering before staging. Enhanced and decluttered images use 1 credit." />
        </div>
      </section>

      {/* FAQ */}
      <section className="bg-slate-50 py-16 lg:py-20">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
          <SectionHeading title="Virtual staging questions" center />
          <FaqList items={FAQ} />
          <p className="mt-6 text-center text-sm text-slate-600">
            More questions? Read the <Link to="/faq" className="font-medium text-emerald-700 hover:text-emerald-800">full FAQ</Link>.
          </p>
        </div>
      </section>

      <FinalCta
        title="Stage your next empty listing"
        text="Try virtual staging on your own photos with 5 free credits."
      />
    </div>
  );
}
