import { usePublicPageMeta } from "@/hooks/usePageMeta";
import { buildArticlePageStructuredData, structuredDataJson } from "@/seo/structuredData";
import { ArticleLayout, plainText, type ArticleFaq } from "@/components/marketing/ArticleParts";
import { SIGNUP_PATH } from "@/components/marketing/ServicePageParts";

const PATH = "/roomgpt-alternative";
const BREADCRUMB = "RoomGPT alternative";

const TITLE = "Selling or renting your own home? Here's a RoomGPT alternative built for listings";

const INTRO =
  "RoomGPT apps are great for dreaming up a new look for your lounge. But when you're selling your home privately or renting it out yourself, you need something different. Your photos have to look their best while still showing the place as it really is, and you don't want a weekly subscription for a one-off job.";

const BODY = `
## Why RoomGPT isn't made for listing photos

Several unrelated apps on Google Play and the App Store use the RoomGPT name. Most are built for redesigning a room: pick a style, and the app reimagines the space, sometimes down to the floors and walls. That's fun for ideas, but a listing photo has to match what buyers or tenants see when they walk in.

Reviewers of these apps also mention:

- Being charged a weekly subscription when a short free trial ended.
- A trial that allows only one edit before a weekly limit kicks in.
- The app timing out without producing a result.

## What a private seller or landlord actually needs

- **Photos that look professional:** bright rooms, straight lines, no clutter, blue skies.
- **The real home, not a redesign:** walls, windows, doors and room size kept as they are, so nobody turns up to a viewing feeling misled.
- **Empty rooms that feel like home:** furniture added to bare rooms so people can picture living there.
- **Pay once, no subscription:** a one-off price for the photos in one listing.

## How RealEnhance helps

RealEnhance is built in New Zealand for property listings on Trade Me, realestate.co.nz and private sale sites.

- **Enhancement:** lighting, exposure, sharpness and colour corrected.
- **Straightening:** tilted shots and leaning walls fixed.
- **Decluttering:** cables, bins, mess and personal items removed.
- **Virtual staging:** empty rooms furnished in one of six styles, including family home and lived-in rental.
- **Sky replacement:** grey skies swapped for blue, with the house itself left unchanged.

Walls, windows, doors, fixed features such as kitchens and joinery, and the floor plan stay as they are. Your original photos are always kept, and staged photos can carry a "Virtually Staged" label.

## One-off packs, no subscription

| Pack | Price (NZD) | Credits | What that covers, for example |
|---|---|---|---|
| Hero Pack | $19 | 7 | 7 enhanced photos, or 3 staged rooms plus 1 enhanced photo |
| Listing Pack | $49 | 20 | 12 enhanced photos plus 4 staged rooms |

An enhanced or decluttered photo uses 1 credit and a staged room uses 2. Each image includes a free retry and free edits. You can start with 5 free credits and no credit card.

## RoomGPT apps vs RealEnhance

| | RoomGPT-style apps | RealEnhance |
|---|---|---|
| Made for | Redesigning your own room | Selling or renting a property |
| What it changes | Can restyle the whole room | Adds furniture and fixes photos; keeps the structure |
| Pricing | Weekly or yearly app subscription in USD | One-off packs from $19 NZD |
| Free trial | Short trial, then a weekly charge | 5 free credits, no card needed |
| Listing tools | Not the focus | Declutter, straighten, sky, staging label |

## Try it on your own photos

Upload a few photos of your place and see the difference before you list. [Sign up for 5 free credits](${SIGNUP_PATH}), with no credit card needed.

**Related:** [RealEnhance vs BoxBrownie](/realenhance-vs-boxbrownie) · [Best virtual staging tools NZ](/best-virtual-staging-nz)
`;

const FAQ: ArticleFaq[] = [
  {
    q: "Can I use RealEnhance if I'm not a real estate agent?",
    a: "Yes. Homeowners and interior decorators can buy the Hero and Listing Packs as one-off purchases to stage rooms, declutter, improve image quality and enhance exterior shots, with no subscription.",
  },
  {
    q: "Will buyers or tenants be able to tell the photos were edited?",
    a: "The aim is photos that look like a well-lit, tidy version of your real home. It's still good practice to label staged photos as virtually staged and to keep your originals.",
  },
  {
    q: "Can RealEnhance redesign my kitchen or change the flooring?",
    a: "No. RealEnhance doesn't change fixed features, because a listing photo should show what's really there. If you want renovation ideas, a design app like RoomGPT is the better fit.",
  },
];

const STRUCTURED_DATA = structuredDataJson(
  buildArticlePageStructuredData({
    path: PATH,
    breadcrumbName: BREADCRUMB,
    faq: FAQ.map((f) => ({ q: f.q, a: plainText(f.a) })),
  }),
);

export default function RoomGptAlternativePage() {
  usePublicPageMeta("/roomgpt-alternative");
  return <ArticleLayout breadcrumb={BREADCRUMB} title={TITLE} intro={INTRO} body={BODY} faq={FAQ} structuredData={STRUCTURED_DATA} />;
}
