import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Sun, Palette, Crop, Trash2, CloudSun, Moon, Sofa, Layers, Users, FileCheck, Clock } from "lucide-react";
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

const PATH = "/real-estate-photo-editing";

const STRUCTURED_DATA = structuredDataJson(
  buildServicePageStructuredData({
    path: PATH,
    breadcrumbName: "Real estate photo editing",
    serviceName: "Real estate photo editing",
    serviceType: "Real estate photo editing",
    description:
      "Online photo editing for New Zealand real estate listings: lighting and exposure, colour and image quality, straightening, decluttering, sky and exterior enhancement, twilight conversion and interior virtual staging.",
  }),
);

const HERO_EXAMPLE: BeforeAfterImages = {
  beforeSrc: "/landing-samples/messy-living-room.webp",
  afterSrc: "/landing-samples/messy-living-room-enhanced.webp",
  beforeAlt: "Cluttered living room photo with everyday objects and loose items",
  afterAlt: "The same living room after editing, decluttered and brighter",
};

const EXTERIOR_EXAMPLE: BeforeAfterImages = {
  beforeSrc: "/landing-samples/example-exterior-image-01.webp",
  afterSrc: "/landing-samples/example-exterior-image-01-enhanced.webp",
  beforeAlt: "House exterior photographed under a flat, overcast sky",
  afterAlt: "The same house exterior after editing, with a clear sky and balanced exposure",
};

type Feature = {
  id: string;
  icon: typeof Sun;
  title: string;
  text: ReactNode;
  points: string[];
  example?: BeforeAfterImages;
  exampleLabel?: string;
};

const FEATURES_WITH_EXAMPLES: Feature[] = [
  {
    id: "lighting",
    icon: Sun,
    title: "Lighting and exposure",
    text: "Dark rooms, blown-out windows and flat light are the most common problems in listing photos. RealEnhance brightens interiors, balances exposure across shadows and highlights, and brings back detail.",
    points: ["Brighten dim, underexposed rooms", "Balance harsh sunlight and bright windows", "Recover detail in shadows and highlights"],
    example: {
      beforeSrc: "/landing-samples/lounge-example-baseline.webp",
      afterSrc: "/landing-samples/lounge-example-enhanced.webp",
      beforeAlt: "Dim living room photo with flat lighting",
      afterAlt: "The same living room with brighter, balanced lighting and realistic staging added",
    },
    exampleLabel: "Example shown with virtual staging also applied.",
  },
  {
    id: "declutter",
    icon: Trash2,
    title: "Decluttering",
    text: "Lived-in homes rarely look their best on photo day. Decluttering removes loose items so buyers can focus on the space.",
    points: ["Remove dishes, cables, bins, toys and everyday clutter", "Cabinetry, benchtops, appliances and layout stay as they are", "Declutter a furnished room before virtual staging"],
    example: {
      beforeSrc: "/landing-samples/kaipuke-declutter-baseline.webp",
      afterSrc: "/landing-samples/kaipuke-declutter-enhanced.webp",
      beforeAlt: "Kitchen with an island bench covered in dishes, bottles and everyday items",
      afterAlt: "The same kitchen after decluttering, with a clear island bench and brighter image",
    },
  },
  {
    id: "exterior",
    icon: CloudSun,
    title: "Exterior enhancement and skies",
    text: "Photo day isn't always sunny. RealEnhance replaces flat, grey skies with clear conditions and balances exterior exposure, without changing the building or the section.",
    points: ["Replace overcast skies with clear, bright conditions", "Improve exterior brightness and colour", "Roofline, fencing, landscaping and building details stay as they are"],
    example: EXTERIOR_EXAMPLE,
  },
];

const MORE_FEATURES: Feature[] = [
  {
    id: "colour",
    icon: Palette,
    title: "Colour and image quality",
    text: "Improve colour, contrast, clarity and sharpness so every photo in the listing looks consistent and professionally finished.",
    points: [],
  },
  {
    id: "straighten",
    icon: Crop,
    title: "Straightening and corrections",
    text: "Correct tilted shots and vertical distortion so walls and door frames look straight and natural, without changing the room's true proportions.",
    points: [],
  },
  {
    id: "twilight",
    icon: Moon,
    title: "Twilight / dusk photos",
    text: "Turn a daytime exterior shot into a dusk-style twilight marketing photo, without a second evening photo shoot. As with any significant edit, consider making it clear to buyers that the image has been edited.",
    points: [],
  },
  {
    id: "virtual-staging",
    icon: Sofa,
    title: "Virtual staging (interiors)",
    text: (
      <>
        Furnish empty interior rooms with realistic furniture and styling, with an optional "Virtually Staged" label.{" "}
        <Link to="/virtual-staging" className="font-medium text-emerald-700 hover:text-emerald-800">Learn about virtual staging</Link>.
      </>
    ),
    points: [],
  },
];

const FAQ: FaqEntry[] = [
  {
    q: "Is this a manual editing service?",
    a: "No. RealEnhance is a self-serve, automated editing platform. You upload your photos, choose what you need, and edited images are usually ready within minutes, without sending files to an editor and waiting for them to come back. You review every image before you use it.",
  },
  {
    q: "Does it work on interior and exterior photos?",
    a: "Yes. Lighting, colour, straightening and decluttering work on interiors and exteriors. Sky replacement and twilight conversion are for exterior photos. Virtual staging is for interior rooms only.",
  },
  {
    q: "Do I have to choose every edit for every photo?",
    a: "No. Upload the whole listing and RealEnhance handles the standard corrections. You choose the extras, such as decluttering, staging or a twilight version, where you want them.",
  },
  {
    q: "Can I use the edited photos on Trade Me and realestate.co.nz?",
    a: "Yes. Edited images are delivered as files ready for listing portals such as Trade Me and realestate.co.nz, your agency website and social media. You remain responsible for making sure your listing photos accurately represent the property.",
  },
  {
    q: "Are some features only on certain plans?",
    a: "No. Every plan, and the free trial, uses the same tools. Plans differ only in how many credits you get each month.",
  },
];

function FeatureRow({ feature, reverse }: { feature: Feature; reverse: boolean }) {
  return (
    <div id={feature.id} className="scroll-mt-24 grid gap-8 lg:gap-12 lg:grid-cols-2 items-center">
      <div className={reverse ? "lg:order-2" : ""}>
        <div className="w-11 h-11 rounded-xl bg-emerald-50 flex items-center justify-center">
          <feature.icon className="w-5 h-5 text-emerald-600" aria-hidden="true" />
        </div>
        <h3 className="mt-4 text-2xl font-serif font-semibold text-slate-900">{feature.title}</h3>
        <p className="mt-3 text-slate-600 leading-relaxed">{feature.text}</p>
        {feature.points.length > 0 && <CheckList className="mt-5" items={feature.points} />}
      </div>
      {feature.example && (
        <figure className={reverse ? "lg:order-1" : ""}>
          <BeforeAfterSlider images={feature.example} />
          {feature.exampleLabel && <figcaption className="mt-2 text-xs text-slate-500">{feature.exampleLabel}</figcaption>}
        </figure>
      )}
    </div>
  );
}

export default function RealEstatePhotoEditingPage() {
  usePublicPageMeta("/real-estate-photo-editing");

  return (
    <div className="min-h-screen bg-white font-sans text-slate-600">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: STRUCTURED_DATA }} />

      {/* HERO */}
      <section className="bg-white pt-8 pb-14 lg:pt-10 lg:pb-20">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <Breadcrumb current="Real estate photo editing" />
          <div className="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-14 items-center">
            <div className="space-y-6">
              <h1 className="text-[2rem] sm:text-5xl font-serif font-bold text-slate-900 leading-tight">
                Real estate photo editing for New Zealand property managers and agents
              </h1>
              <p className="text-lg text-slate-600 leading-relaxed">
                Get every photo in a rental or sale listing ready in minutes. RealEnhance fixes lighting, colour, tilt,
                clutter and grey skies, and can add a twilight look to exteriors, while keeping the property's true
                structure. Your original photos are always kept.
              </p>
              <CheckList
                items={[
                  "Edit a whole listing in one batch",
                  "Your original photos are always kept",
                  "Clear NZD pricing, with unlimited users per agency",
                ]}
              />
              <StartFreeCta />
            </div>
            <BeforeAfterSlider images={HERO_EXAMPLE} eager />
          </div>
        </div>
      </section>

      {/* QUICK NAV */}
      <section className="bg-slate-50 py-10 border-y border-slate-200">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <h2 className="text-center text-lg font-semibold text-slate-900">What RealEnhance can fix</h2>
          <nav aria-label="Editing features" className="mt-5 flex flex-wrap justify-center gap-2">
            {[...FEATURES_WITH_EXAMPLES, ...MORE_FEATURES].map((f) => (
              <a
                key={f.id}
                href={`#${f.id}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-1.5 text-sm font-medium text-slate-700 hover:border-emerald-300 hover:text-emerald-700 transition-colors"
              >
                <f.icon className="w-3.5 h-3.5" aria-hidden="true" />
                {f.title}
              </a>
            ))}
          </nav>
        </div>
      </section>

      {/* FEATURES WITH EXAMPLES */}
      <section className="bg-white py-16 lg:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <SectionHeading
            eyebrow="Property photo enhancement"
            title="Editing built around listing photos"
            intro="RealEnhance focuses on the corrections real estate photos actually need. Each one improves how the photo looks, not what the property is."
          />
          <div className="space-y-16 lg:space-y-20">
            {FEATURES_WITH_EXAMPLES.map((f, i) => (
              <FeatureRow key={f.id} feature={f} reverse={i % 2 === 1} />
            ))}
          </div>
          <p className="mt-12 text-sm text-slate-600">
            <Link to="/examples" className="font-medium text-emerald-700 hover:text-emerald-800">See more before-and-after examples</Link>
          </p>
        </div>
      </section>

      {/* MORE FEATURES */}
      <section className="bg-slate-50 py-16 lg:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <SectionHeading eyebrow="Also included" title="More ways to improve a listing" />
          <div className="grid gap-6 sm:grid-cols-2">
            {MORE_FEATURES.map((f) => (
              <div key={f.id} id={f.id} className="scroll-mt-24 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <div className="w-11 h-11 rounded-xl bg-emerald-50 flex items-center justify-center">
                  <f.icon className="w-5 h-5 text-emerald-600" aria-hidden="true" />
                </div>
                <h3 className="mt-4 text-lg font-semibold text-slate-900">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{f.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* WHAT STAYS THE SAME */}
      <section className="bg-white py-16 lg:py-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 grid gap-10 lg:grid-cols-2">
          <div>
            <SectionHeading
              eyebrow="Accuracy"
              title="Better photos of the same property"
              intro="Buyers should recognise the home when they walk in. RealEnhance is designed to improve presentation without changing the property itself."
            />
            <CheckList
              items={[
                "Walls, windows, doors and room proportions are kept",
                "The building, section, fencing and landscaping are not altered",
                "Your original photos are never overwritten",
              ]}
            />
            <p className="mt-5 text-sm text-slate-500">
              Always review edited images before you use them. You remain responsible for making sure your listing
              marketing is accurate.
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-6 sm:p-8">
            <h2 className="text-2xl font-serif font-semibold text-slate-900">How it fits your workflow</h2>
            <ul className="mt-6 space-y-5">
              {[
                { icon: Layers, title: "One upload per listing", text: "Upload the whole set of photos and run them as a batch. A typical listing uses about 8 credits." },
                { icon: Clock, title: "Ready in minutes", text: "Most images are ready within minutes, so photos can be ready on the same day they're taken." },
                { icon: Users, title: "Unlimited users", text: "Add your whole agency to one account at no extra cost." },
                { icon: FileCheck, title: "Originals kept", text: "Edited versions are delivered as separate files next to your originals." },
              ].map((item) => (
                <li key={item.title} className="flex gap-4">
                  <div className="w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center shrink-0">
                    <item.icon className="w-5 h-5 text-emerald-600" aria-hidden="true" />
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">{item.title}</h3>
                    <p className="mt-1 text-sm text-slate-600">{item.text}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* PRICING */}
      <section className="bg-slate-50 py-16 lg:py-20" id="pricing">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
          <SectionHeading
            eyebrow="Pricing"
            title="Real estate photo editing pricing"
            intro="Start with 5 free credits after sign-up and email confirmation. No credit card required."
          />
          <PricingSummary creditNote="An enhanced, decluttered or exterior image uses 1 credit. A staged room uses 2 credits. A typical listing uses about 8 credits." />
        </div>
      </section>

      {/* FAQ */}
      <section className="bg-white py-16 lg:py-20">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
          <SectionHeading title="Photo editing questions" center />
          <FaqList items={FAQ} />
          <p className="mt-6 text-center text-sm text-slate-600">
            More questions? Read the <Link to="/faq" className="font-medium text-emerald-700 hover:text-emerald-800">full FAQ</Link>.
          </p>
        </div>
      </section>

      <FinalCta
        title="Get your next listing's photos ready"
        text="Try RealEnhance on your own listing photos with 5 free credits."
      />
    </div>
  );
}
