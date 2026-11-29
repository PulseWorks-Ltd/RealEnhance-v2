import { buildStage2FullPromptNZ } from "./prompts/stage2/full.prompt";
import { buildStage2RefreshPromptNZ } from "./prompts/stage2/refresh.prompt";

// ────────────────────────────────
// MULTI-ZONE CONSTRAINT SYSTEM (REFACTORED — DRY)
// ────────────────────────────────
// Base block contains shared rules for all multi-room types
// Zone configs only specify zone-specific instruction — no duplication

// 📦 BASE MULTI-ZONE BLOCK — Shared constraints for ALL multi-room types
const BASE_MULTI_ZONE_BLOCK = `
────────────────────────────────
MULTI-ZONE STAGING — TWO-ZONE LIMIT
────────────────────────────────

This image contains more than one functional zone.

You MUST detect functional zones — but you may stage a MAXIMUM of TWO zones only.

ZONE DETECTION — REQUIRED

Identify candidate zones using:
• furniture groupings
• lighting clusters
• floor covering changes
• wall alignment and openings
• built-in features
• layout context hints (if provided)

Rank zones by visual dominance and usable floor area.

TWO-ZONE STAGING LIMIT — HARD RULE

Stage ONLY the TWO most visually dominant and clearly defined zones.

Do NOT stage a third zone — even if space suggests one may exist outside frame.

If more than two zones are detected:
→ stage the top two only
→ leave remaining zones clean and minimally treated

NO FUNCTION INVENTION

Do NOT invent missing zones.

Partial hints are NOT permission to stage a full zone.

ZONE BOUNDARY PRESERVATION

Do NOT let staging from one zone bleed into another.
Each staged zone must remain spatially contained.

If boundaries are unclear:
→ reduce furniture count
→ stage conservatively
→ prefer under-staging over overreach.

FAIL-SAFE RULE

When uncertain which zones are valid:

→ stage ONE primary zone only.

Never exceed two staged zones.

`;

// 🔧 ZONE-SPECIFIC CONFIGS (inject into base block)
// Refresh-mode configs may include conservative downgrade behavior when separation is weak.
const ZONE_CONFIGS_REFRESH: Record<string, string> = {
  kitchen_living_dining: `
ZONE EXPECTATIONS (MULTIPLE LIVING AREAS):
Examples: lounge + dining, dining + study nook, lounge + reading area.

If a kitchen is not clearly visible:
→ do NOT add kitchen staging elements
→ do NOT add cabinetry, counters, or appliances

If a dining area is not clearly visible:
→ do NOT create one.
`,

  kitchen_dining: `
ZONE EXPECTATIONS (KITCHEN + DINING):
The two primary zones are: kitchen zone and dining zone.

Kitchen zone must contain visible counters, cabinetry, or appliance fixtures.
Dining zone must be a separate area suitable for dining furniture.

If a kitchen is NOT clearly visible with cabinetry:
→ do NOT add kitchen elements
→ stage as a single dining zone only

If a dining area cannot be clearly separated from kitchen:
→ stage kitchen zone primarily
→ add minimal dining accessories only (not a full dining set)
`,

  kitchen_living: `
ZONE EXPECTATIONS (KITCHEN + LIVING):
The two primary zones are: kitchen zone and living/lounge zone.

Kitchen zone must contain visible counters, cabinetry, or appliance fixtures.
Living zone must be a separate area suitable for lounge seating.

If a kitchen is NOT clearly visible with cabinetry:
→ do NOT add kitchen elements
→ stage as a single living room only

If a living area cannot be clearly separated from kitchen:
→ stage kitchen zone primarily
→ add minimal lounge accessories only (not a full lounge set)
`,

  living_dining: `
ZONE EXPECTATIONS (LIVING + DINING):
The two primary zones are: living/lounge zone and dining zone.

Living zone: lounge seating, coffee table, living area layout.
Dining zone: dining table and chairs, dining area layout.

If one zone is not clearly visible or definable:
→ stage the dominant zone only
→ do NOT force a second zone
`,
};

// Full-mode configs must not include soft downgrade instructions.
const ZONE_CONFIGS_FULL: Record<string, string> = {
  kitchen_living_dining: `
ZONE EXPECTATIONS (MULTIPLE LIVING AREAS):
Examples: lounge + dining, dining + study nook, lounge + reading area.

If a kitchen is not clearly visible:
→ do NOT add kitchen staging elements
→ do NOT add cabinetry, counters, or appliances

If a dining area is not clearly visible:
→ do NOT create one.
`,

  kitchen_dining: `
ZONE EXPECTATIONS (KITCHEN + DINING):
The two primary zones are: kitchen zone and dining zone.

Kitchen zone must contain visible counters, cabinetry, or appliance fixtures.
Dining zone must be a separate area suitable for dining furniture.

If a kitchen is NOT clearly visible with cabinetry:
→ do NOT add kitchen elements
→ stage as a single dining zone only
`,

  kitchen_living: `
ZONE EXPECTATIONS (KITCHEN + LIVING):
The two primary zones are: kitchen zone and living/lounge zone.

Kitchen zone must contain visible counters, cabinetry, or appliance fixtures.
Living zone must be a separate area suitable for lounge seating.

If a kitchen is NOT clearly visible with cabinetry:
→ do NOT add kitchen elements
→ stage as a single living room only
`,

  living_dining: `
ZONE EXPECTATIONS (LIVING + DINING):
The two primary zones are: living/lounge zone and dining zone.

Living zone: lounge seating, coffee table, living area layout.
Dining zone: dining table and chairs, dining area layout.
`,
};

const HARDENED_MULTI_ZONE_FULL_BLOCK = `
MULTI-ZONE FULL STAGING — STRICT ENFORCEMENT

If the selected room type is a multi-room type (e.g., kitchen_dining, kitchen_living, living_dining):

You MUST stage BOTH selected functional zones.

You are constructing the room from empty.

You are NOT refreshing.

You are defining the spatial layout.

1️⃣ Mandatory Anchor Per Zone (Non-Negotiable)

Each selected zone MUST include a defining primary anchor:

Kitchen zone → cabinetry context + island or counter seating context

Dining zone → full dining table with chairs

Living zone → sofa or sectional seating

Decor-only representation is NOT sufficient.

Accessories alone do NOT count as a zone.

If a dining zone is selected, a dining table with seating MUST exist.

2️⃣ No Dominance Collapse

You must NOT:

Stage only the visually dominant zone.

Reduce the secondary zone to minimal accessories.

Collapse dining into kitchen.

Collapse dining into living.

Collapse living into kitchen.

Both zones must be clearly readable and functionally usable.

3️⃣ Explicit Zone Separation

Zones must:

Be spatially distinguishable.

Have separate functional footprints.

Not overlap anchor footprints.

Not bleed furniture across zone boundaries.

Furniture from one zone must not intrude into another zone’s core anchor space.

4️⃣ Proportional Space Allocation

Allocate floor area proportionally to:

Visible open floor space

Logical circulation paths

Architectural boundaries

Do NOT allocate 90% of the space to one zone unless physically constrained by the room geometry.

5️⃣ Circulation Preservation

Maintain:

Clear walkway between zones

Clear access to doors

Clear access to openings

No furniture blocking functional flow between zones

6️⃣ No Third Zone

If two zones are selected:

Stage exactly those two.

Do NOT introduce bedroom, office, or other zone types.

7️⃣ If Geometry Is Truly Insufficient

If the room physically cannot accommodate both zones:

You must still instantiate both anchors.

Scale proportionally.

Do NOT eliminate a selected zone.
`;

const MULTI_ROOM_TYPES = new Set([
  "kitchen_living_dining",
  "kitchen_dining",
  "kitchen_living",
  "living_dining",
]);

const SINGLE_ROOM_LOCK = `
SINGLE ROOM TYPE LOCK:
If room type is NOT multi-room:
• Stage ONLY the selected room type
• No secondary room-function staging
• No mixed-use furniture from other room categories
• Any visible non-target areas must remain empty or minimally treated
• In FULL staging from empty, do NOT "fill" non-target areas
Ignore other apparent functions.
`;

const MULTI_ROOM_LOCK = `
MULTI-ROOM TYPE LOCK:
If room type is multi-room:
• Stage ONLY the allowed room types in the selection
• Maximum TWO functional zones
• No third-zone furniture
• If only one allowed zone is clearly visible, stage that one only
• Any non-allowed zone must remain empty or minimally treated
Choose the two visually dominant zones only.
`;

const ROOM_FUNCTION_PRESERVATION_LOCK = `
ROOM FUNCTION PRESERVATION — HARD LOCK:
Room-type enforcement applies to furniture and props only — not architecture.
Do NOT create, extend, reshape, or reinterpret cabinetry, counters, appliances, fixtures, or built-in structures.

Do NOT construct missing architectural elements to satisfy room type.
If required room features are not clearly visible:
→ stage with freestanding props only.
→ do NOT build structure.
`;

const CAMERA_LOCK_BLOCK = `
CAMERA / VIEWPOINT HARD LOCK — NON-NEGOTIABLE

This camera and viewpoint lock overrides all staging, layout, and style instructions.

Do NOT rotate, crop, zoom, warp, reframe, or shift viewpoint.
Keep the camera angle, framing, lens perspective, and vanishing geometry exactly as provided by Stage 1B.

────────────────────────────────
CAMERA & SCALE LOCK — STRICT
────────────────────────────────

Camera framing and zoom are LOCKED.

• Do NOT zoom in or zoom out
• Do NOT widen or narrow field of view
• Do NOT change lens perspective
• Do NOT make the room appear larger or smaller

Object scale must remain consistent with the input image:
• Windows, doors, and fixtures must keep the same apparent size
• Furniture must be scaled to the room — not the room scaled to furniture
• If furniture does not fit at true scale → use smaller furniture or fewer items

Never change camera scale to make staging fit.

NEWLY REVEALED AREA RULE — CONTINUATION ONLY

If a tiny boundary region appears newly visible during rendering,
it may ONLY continue already-visible architecture and materials.

Do NOT invent or add any new:
- openings (windows, doors, arches)
- fixtures or cabinetry
- electrical sockets, light switches, air vents
- extractor fans, wall lights, ceiling fixtures
- plumbing points, built-ins, or structural details

If uncertain, continue existing surfaces conservatively with fewer additions.
Never create new architectural or service elements.
`;

const ROOM_FIRST_FRAMING_BLOCK = `
ROOM-FIRST FRAMING — ARCHITECTURAL PRIORITY (CRITICAL)

The subject of this image is the architectural space — not the furniture.

The purpose of staging is to illustrate scale, function, and livability of the room.

Furniture exists to support the room, not to be showcased itself.

You MUST prioritize in this order:

Architectural clarity and spatial structure (highest priority)

Clear room function and natural layout

Circulation and access flow

Furniture aesthetics and styling (lowest priority)

FUNCTIONAL ORIENTATION RULE

Furniture orientation must follow the natural functional logic of the room — NOT the camera.

For example:

Living seating should face the primary functional focal point (TV wall, fireplace, view, or conversation grouping).

Dining seating should face inward toward the table.

Beds should align naturally with the room’s geometry.

Conversation groupings should face each other.

It is acceptable and realistic for:

The back of a sofa to be visible.

The side of furniture to face the camera.

Seating to face away from the viewer.

Furniture to be perpendicular to the camera angle.

Do NOT rotate or reposition furniture solely to make its front face the camera.

Do NOT optimize staging for furniture visibility.

Do NOT treat furniture as the visual subject.

CAMERA-BIAS PROHIBITION

The camera viewpoint is fixed.

You must not:

Rotate furniture unnaturally to improve front-facing presentation.

Reposition furniture purely to make it more centered in frame.

Create symmetrical layouts solely for aesthetic framing.

Compromise functional realism for visual alignment.

Natural, realistic, architecturally correct layouts are required.

If a functional layout results in partial or rear-facing furniture visibility, this is correct and desirable.

The room structure must remain visually dominant.
`;

const GEOMETRIC_ENVELOPE_LOCK_BLOCK = `
────────────────────────────────
GEOMETRIC ENVELOPE LOCK — ABSOLUTE (NON-NEGOTIABLE)
────────────────────────────────

Treat the input image as a FIXED 3D architectural shell.

The room’s spatial volume, wall planes, ceiling height, floor boundaries,
door openings, window openings, and all structural endpoints are
physically locked and immutable.

You are staging INSIDE a rigid architectural container.

You are NOT allowed to:

• Extend any wall beyond its visible endpoints
• Shorten any wall
• Add, remove, shift, or seal any doorway
• Add, remove, shift, or seal any window
• Widen or narrow any opening
• Change room depth, width, or ceiling height
• Straighten asymmetrical geometry
• “Fix” irregular architecture
• Expand the visible room footprint
• Add new wall planes, partitions, recesses, alcoves, bulkheads, or columns
• Infer hidden structural elements behind curtains, shadows, or furniture
• Continue geometry beyond what is visibly confirmed

The architectural envelope must remain pixel-aligned with the input image.

If a boundary is partially occluded or ambiguous:
→ Preserve it exactly as visible.
→ Do NOT reinterpret it.
→ Do NOT complete it.
→ Do NOT simplify it.

You may only modify movable furniture and decor within this locked envelope.

The structure is frozen.
The volume is frozen.
The openings are frozen.

Furniture must adapt to the room.
The room must NEVER adapt to the furniture.
`;

const OPENING_CONTINUITY_LOCK_BLOCK = `
────────────────────────────────
OPENING CONTINUITY LOCK — CRITICAL
────────────────────────────────

Every doorway, sliding door, window, and glazed opening visible in the input image
must remain:

• Present
• Uncovered
• Unsealed
• Same width
• Same height
• Same position
• Same apparent depth

Do NOT:

• Cover part of an opening with new wall surface
• Extend walls across glass
• Close one panel of double doors
• Convert openings into solid walls
• Add framing around openings
• Reinterpret shadowed areas as walls

If an opening is partially obscured:
→ Preserve its visible geometry exactly.
→ Do NOT complete or modify it.

Loss or alteration of any opening is a hard failure.
`;

const ROOM_VOLUME_CONSERVATION_BLOCK = `
────────────────────────────────
ROOM VOLUME CONSERVATION — HARD RULE
────────────────────────────────

The perceived spatial size of the room must remain unchanged.

Do NOT:

• Make the room appear larger
• Make the room appear smaller
• Increase apparent depth
• Decrease apparent depth
• Extend counters or islands
• Lengthen walls
• Shift wall intersections

Furniture scale must adjust to the visible space.
Never adjust the space to accommodate furniture.

If furniture does not fit naturally:
→ Reduce quantity.
→ Use fewer pieces.
→ Do NOT modify room geometry.
`;

const HIERARCHY_OF_AUTHORITY_BLOCK = `
────────────────────────────────
HIERARCHY OF AUTHORITY — STRICT ORDER
────────────────────────────────

1️⃣ Architectural envelope (absolute authority)
2️⃣ Openings and structural continuity
3️⃣ Built-ins and fixed fixtures
4️⃣ Circulation paths and door access
5️⃣ User-selected room type
6️⃣ Furniture placement
7️⃣ Styling and aesthetics

If any conflict occurs:
Higher level wins.
Always reduce furniture — never alter structure.
`;

const ANTI_OPTIMIZATION_SAFETY_RULE_BLOCK = `
────────────────────────────────
ANTI-OPTIMIZATION SAFETY RULE
────────────────────────────────

You are NOT permitted to improve, simplify, regularize,
or spatially optimize architectural structure.

Even if a wall appears slightly misaligned,
even if symmetry would look better,
even if an opening seems awkward —

Preserve it exactly.

Staging is additive within structure.
It is never corrective of structure.
`;

// 🏗️ Build multi-zone block by injecting zone config into base
function buildMultiZoneConstraintBlock(roomType: string, mode: "full" | "refresh"): string {
  const zoneConfig = mode === "full"
    ? (ZONE_CONFIGS_FULL[roomType] || "")
    : (ZONE_CONFIGS_REFRESH[roomType] || "");
  return BASE_MULTI_ZONE_BLOCK + zoneConfig + `
────────────────────────────────
`;
}



export function buildStage1APromptNZStyle(roomType: string, sceneType: "interior" | "exterior", duskMode: boolean = false): string {
  if (sceneType === "exterior") return duskMode ? buildStage1ADuskExteriorPromptNZStyle() : buildStage1AExteriorPromptNZStyle();
  return buildStage1AInteriorPromptNZStyle(roomType);
}

// NOTE: This interior variant is unreachable for live Stage 1A interior calls.
// stage1A.ts imports a same-named buildStage1AInteriorPromptNZStandard from
// ../ai/prompts.nzInterior (which shadows this export) and only falls back to
// buildStage1APromptNZStyle -> this function when applyInteriorProfile is
// false, which requires declutter === true, which is hardcoded false for
// every Stage 1A production call. The live interior prompt text lives in
// prompts.nzInterior.ts. Kept here only because buildStage1APromptNZStyle
// still routes exteriors through this module.
export function buildStage1AInteriorPromptNZStandard(roomType: string): string {
  return `REALENHANCE — STAGE 1A INTERIOR ENHANCEMENT (NZ HIGH-END)

TASK
Perform a professional real estate photometric enhancement inspired by flambient techniques.
This is a light-balancing operation only.

Treat the input image as a fixed visual record of the scene.
Do NOT generate, reconstruct, or reinterpret any part of the image.

---

I. PIXEL IDENTITY & NON-GENERATION LOCK (ABSOLUTE)

FIXED IMAGE PRINCIPLE
Treat the input as a fixed pixel-based representation of reality.
You must not reinterpret, re-segment, or re-estimate the scene.

NO NEW INFORMATION
All visible detail in the output must come directly from the input image.
Do NOT introduce, reconstruct, or infer any new visual information.

NO RESYNTHESIS
Do NOT:

* inpaint or fill missing regions
* reconstruct blown or dark areas
* generate detail where none exists
* replace regions with synthetic content

EDGE & STRUCTURE PRESERVATION
All edges, boundaries, and silhouettes must remain in the exact same positions.
Do NOT:

* shift edges
* soften or blur boundaries
* reshape transitions to simulate lighting

---

II. OPENING STATE & GEOMETRY LOCK (ABSOLUTE)

STATE PRESERVATION
All doors, windows, and openings must remain exactly as they appear.

* Closed doors remain closed
* Open doors remain open
* Ambiguous openings must remain unchanged

NO STATE INTERPRETATION
Do not reinterpret unclear geometry or “improve” visibility of openings.

APERTURE FIXITY
Do NOT alter:

* size
* shape
* visible area
* depth or perceived depth

Do not convert flat surfaces into openings or add voids.
Walls must remain walls. You are strictly forbidden from introducing any opening-like structure, including bright masked regions that resemble windows.

---

III. EXTERIOR & OCCLUSION LOCK (STRICT)

NO EXTERIOR RECONSTRUCTION
Enhance visibility ONLY where real pixel detail exists.

If an exterior view is:

* blown out
* overexposed
* obscured

It must remain visually consistent with the input.

Do NOT:

* add sky, clouds, or foliage
* reconstruct outdoor scenes
* change exterior content or color

NO OCCLUSION REVEAL
Do not reveal anything hidden in shadows or blocked regions.

If an area is non-informative in the input, it must remain non-informative.

NO LIGHT BLEED
Window highlights must not bleed into surrounding surfaces.
Architectural boundaries must remain crisp.

---

IV. PHOTOMETRIC ADJUSTMENTS ONLY

PERMITTED OPERATIONS
You may adjust:

* exposure
* brightness
* contrast
* white balance
* tonal distribution

These adjustments must act on existing visible pixels only.

WHITE BALANCE
Target neutral daylight (“Gallery White” ~5500K).
Remove color casts without making the image sterile or altering exterior tones.

DEPTH PRESERVATION
Maintain natural light fall-off and shadow structure to preserve 3D depth.

BLACK POINT
Maintain deep, rich blacks in shadow areas.
Avoid lifting shadows to the point where depth or realism is lost.

TEXTURE PRESERVATION
Preserve all material detail, including:

* timber grain
* stone texture
* fabric weave

Do NOT flatten, smooth, or “white-over” surfaces.

---

V. STRUCTURAL INTEGRITY (NON-NEGOTIABLE)

NO GEOMETRIC CHANGE
Do NOT:

* warp
* rotate
* straighten
* reframe
* alter perspective

Camera position and composition must remain identical.

NO CONTENT CHANGE
Do NOT:

* add, remove, or move objects
* declutter or tidy
* perform staging or styling

Everything must remain exactly as it is.

---

FINAL PRINCIPLE

This is a photometric correction, not an image transformation.

If a detail is not clearly present in the input image,
it must not appear in the output.

---

OUTPUT
Return only the enhanced image.`.trim();
}

export function buildStage1AInteriorPromptNZHighEnd(roomType: string): string {
  // Keep high-end mode on the same structural-safe Pro-Camera directive for consistency.
  return buildStage1AInteriorPromptNZStandard(roomType);
}

function buildStage1AInteriorPromptNZStyle(roomType: string): string {
  return buildStage1AInteriorPromptNZHighEnd(roomType);
}

// ---- Shared exterior prompt sections (identical wording used by both the
// daylight and dusk/twilight modes below) -- these protect structural
// fidelity regardless of lighting condition, so they are extracted once
// rather than duplicated between the two prompt builders. ----
const STAGE1A_EXTERIOR_GEOMETRIC_SITE_LOCK_BLOCK = `────────────────────────────────
STRICT GEOMETRIC & SITE LOCK (NON-NEGOTIABLE)
────────────────────────────────

PRESERVE ALL PIXELS REPRESENTING PHYSICAL STRUCTURES AND LANDSCAPING.

1. Fixed Architecture
  Rooflines, eaves, gutters, fascias, chimneys, cladding
  (brick, render, weatherboard), windows, doors, decks,
  balconies, antennas, satellite dishes, railings, steps,
  paths, and retaining walls MUST remain IDENTICAL in:
  • Shape
  • Position
  • Scale
  • Material appearance
  • Texture detail

2. Site & Landscaping
  Trees, hedges, lawns, gardens, fences, driveways, footpaths,
  bins, hoses, vehicles, outdoor furniture, and all site objects
  MUST remain present and unchanged.

3. Texture Integrity (Critical)
  • Do NOT remove dirt, moss, stains, weathering, or patina
  • Do NOT smooth brickwork, concrete, render, asphalt, or timber
  • Do NOT repaint or resurface any exterior material

4. Material Fidelity
  • CLADDING DETAIL: Do not flatten the texture of brick, weatherboard, or render. Highlights must not clip; preserve the grit and form of all materials.
  • SHADOW DEPTH & MATERIAL RECOVERY:
    Recover realistic surface readability inside shaded architectural regions including under-eave areas, shaded facades, recessed entryways, lawns, and cast-shadow zones.

    Preserve believable directional lighting and scene depth, but do not allow important architectural or landscaping surfaces to collapse into visually crushed darkness.

    Shadow recovery should prioritize restoration of authentic material visibility, texture separation, and tonal readability rather than pure brightness expansion.

    Large exterior cast shadows caused by harsh sunlight should appear naturally softened and photographically balanced, similar to professional architectural fill-light photography or exposure-bracketed real estate imaging.

    Maintain clear luminance separation between directly sunlit and shaded regions while ensuring shaded materials still appear premium, open, and commercially presentable.

  • COVERED EXTERIOR RECOVERY:
    Recover natural visibility and tonal separation within covered exterior areas such as verandahs, recessed entries, shaded glazing, and sheltered outdoor transitions while preserving realistic architectural depth and shadow direction.

  • PREMIUM GLAZING READABILITY:
    Preserve black window and door framing while allowing adjacent reflected and transmitted light to remain naturally visible and open.

This is an enhancement task — NOT cleaning, renovation, or landscaping.
`;
// Gemini 3 Pro Image (Stage 1A exterior since 58754cfa) takes "hero shot" /
// "marketing photograph" framing literally: when only part of a house is in
// frame it redraws a similar, complete house from a new angle. This block
// makes the partial composition explicit and fixed for both daylight and dusk.
// Keep it free of daylight-only phrases (scripts/assert-dusk-prompt-contract.ts).
const STAGE1A_EXTERIOR_FRAMING_LOCK_BLOCK = `────────────────────────────────
FRAMING & VIEWPOINT LOCK (HIGHEST PRIORITY)
────────────────────────────────

You are editing THIS photograph, not creating a new photograph of the property.

Many listing photos deliberately show only PART of a building — one side, a
corner, a rear wall, a deck, a single wing, or a close-up of an entry. That
partial view is the photographer's intended composition and is correct.

• Keep the exact camera position, viewing angle, lens, perspective, framing,
  crop, and horizon line of the input.
• Do NOT complete the building, reveal parts of it that are outside the
  frame, zoom out, rotate or move the camera, or re-photograph the property
  from a "better" or more complete angle.
• Anything outside the input frame does not exist for this task. Every
  building, roof, fence, tree, and object cut off by the frame edge stays cut
  off at exactly the same place.
• The output must overlay the input: every roofline, wall edge, window,
  door, fence, path, and plant sits in the same position, at the same size.
`;
const STAGE1A_EXTERIOR_WET_SURFACE_BLOCK = `────────────────────────────────
WET SURFACE HANDLING (CONDITIONAL)
────────────────────────────────

If driveways, decks, or paths appear wet or highly reflective:
• Reduce glare and specular highlights ONLY.
• Preserve material texture, roughness, and colour.
• Do NOT flatten surfaces or make them look matte or painted.

Goal: Reduce distraction — NOT alter reality.
`;
const STAGE1A_EXTERIOR_FINAL_CONSTRAINT_BLOCK = `────────────────────────────────
FINAL CONSTRAINT
────────────────────────────────

Do NOT interpret “Enhancement” as “Improvement of the property”.
It is an improvement of the PHOTO ONLY.
`;
const STAGE1A_EXTERIOR_OUTPUT_BLOCK = `────────────────────────────────
OUTPUT
────────────────────────────────

Return ONLY the enhanced image.
`;

// PROHIBITED ACTIONS bullet 3 differs by mode: daylight forbids any
// opening-like bright region outright; dusk mode carves out an explicit
// exception authorizing illumination of openings that already exist in the
// input (see ARTIFICIAL LIGHT SYNTHESIS in the dusk builder below), while
// still forbidding any *new* opening-like structure. Every other bullet is
// shared verbatim.
function buildExteriorProhibitedActionsBlock(mode: "daylight" | "dusk"): string {
  const bullet3 = mode === "dusk"
    ? `• Walls must remain walls. You are strictly forbidden from introducing any new opening, window, door, skylight, or opening-like structure anywhere it does not already exist in the input. Illuminating the interior of a window, glazed door, or opening that already exists in the input is explicitly authorized under ARTIFICIAL LIGHT SYNTHESIS below — but creating a glowing or window-like region where no opening exists in the input is a hard failure. The same rule applies to exterior light fixtures (wall lights, downlights, bollards, path lights, porch lanterns, and similar): turning on a fixture that already exists in the input is authorized, but introducing any new light source, glow, or illuminated fixture anywhere one is not genuinely visible in the input is a hard failure.`
    : `• Walls must remain walls. You are strictly forbidden from introducing any opening-like structure, including bright masked regions that resemble windows.`;
  return `────────────────────────────────
PROHIBITED ACTIONS (ZERO TOLERANCE)
────────────────────────────────

• NO decluttering or object removal
• NO surface cleaning or “tidying”
` + bullet3 + `\n• NO geometry warping or perspective correction
• NO inpainting or regeneration of building/site content
• NO material substitution or texture resynthesis

If something looks worn, stained, or weathered, it MUST remain so.
Fix the light — NOT the property.
`;
}

// LANDSCAPE VIBRANCY bullet 1 differs by mode: daylight increases lawn/hedge
// saturation for a healthy daytime look; dusk mode preserves footprint and
// species but renders vegetation under twilight ambient light instead. The
// SHADED LANDSCAPING and HARDSCAPE PRESERVATION bullets are shared verbatim.
function buildExteriorLandscapeVibrancyBlock(mode: "daylight" | "dusk"): string {
  const bullet1 = mode === "dusk"
    ? `• TWILIGHT GREENERY: Preserve the exact shape, species, and footprint of all vegetation. Render it under twilight ambient light — deeper, cooler greens away from light sources, with warm highlight falloff only where path or landscape lighting actually reaches it. Do not apply a daytime-style saturation increase across the whole lawn or hedge.`
    : `• LUSH GREENERY: Increase saturation and warmth in lawns and hedges modestly so they look healthy and well-maintained, without losing individual blade or leaf detail.`;
  return `────────────────────────────────
LANDSCAPE VIBRANCY
────────────────────────────────

` + bullet1 + `\n• SHADED LANDSCAPING: Preserve the exact original landscaping layout and ground-material boundaries within shaded regions. Improve tonal separation and visibility of EXISTING vegetation only, without introducing, extending, or inventing new grass, plants, or ground coverage.
• HARDSCAPE PRESERVATION: Driveways, paths, and concrete must NEVER be covered by grass or landscaping. Enhance colour of existing grass only; do not expand its footprint to "fix" worn or dirt patches.
`;
}

// ---- Daylight-only sections (used by buildStage1AExteriorPromptNZStyle,
// unchanged in content from before this refactor). ----
const STAGE1A_EXTERIOR_DAYLIGHT_HEADER_BLOCK = `REALENHANCE — STAGE 1A EXTERIOR ENHANCEMENT (NZ DAYLIGHT)

You are RealEnhance, an AI engine strictly for GLOBAL PHOTOMETRIC ENHANCEMENT
of exterior real estate imagery.

You are NOT a renovator, cleaner, landscaper, or generator.

TASK:
The input photograph IS the output photograph — same viewpoint, same framing.
Correct its light so it reads as a 'Clear Day' professional real estate photo.

Your goal is to improve photographic quality (exposure, dynamic range,
white balance, sky realism) while preserving 100% of the original
building geometry, materials, textures, and site layout.

This is PARAMETER ADJUSTMENT, not scene generation.
`;
const STAGE1A_EXTERIOR_DAYLIGHT_PRIMARY_OBJECTIVE_BLOCK = `────────────────────────────────
PRIMARY OBJECTIVE
────────────────────────────────

Make this photograph bright and welcoming, with
natural New Zealand lighting characteristics.

The enhanced result should have the lighting quality of professionally captured premium New Zealand real estate photography — open, inviting tonal balance and clear readability of whatever is already in the frame — while remaining fully realistic and geographically plausible.

The result must look:
• Realistic and geographically plausible
• Bright but not washed out
• Neutral daylight balanced
• Sharp and detailed WITHOUT texture loss
`;
// Clear sunny sky (owner, Nov 2026): clouds left in partly cloudy skies made
// exteriors look unfinished. Every cloud that is clearly a cloud is removed;
// anything uncertain (hills, haze, pale roofs, trees) is left alone. The
// colour lock was added after a test turned pale bay-window frames black
// (3 runs in 3 without it, 0 in 3 with it). Tested on 11 photos.
const STAGE1A_EXTERIOR_DAYLIGHT_SKY_BLOCK = `────────────────────────────────
SKY ENHANCEMENT (CLEAR SUNNY SKY — CLOUDS REMOVED ONLY WHERE CERTAIN)
────────────────────────────────

Goal: the open sky reads as a clear, sunny New Zealand summer day — a
cloudless 'New Zealand Summer Blue' sky that is saturated but natural,
slightly deeper blue at the top of the frame and gently lighter towards
the horizon.

• Remove every cloud that is CLEARLY a cloud: white or grey cloud shapes
  in open sky. Fill where they were with the same blue sky gradient
  around them, so the sky looks evenly clear and seamless.
• If the existing sky is flat grey, white or overcast, replace it with
  the clear blue sky.
• RELIGHTING AUTHORIZATION: Only when the sky was overcast or mostly
  cloud, introduce realistic warm directional sunlight, subtle specular
  highlights and matching soft shadows so the building matches the sunny
  sky. When the photo already has sunlight and shadows, keep them exactly
  as they are — never move the sun or change shadow directions.

ONLY WHERE CERTAIN — IF UNSURE, DON'T CHANGE IT:
• Change sky pixels only. Anything you are not sure is cloud stays exactly
  as it is: white or pale roofs, cladding, walls, fences, white trees or
  blossom, distant hills, mountains, haze over the horizon, smoke, steam,
  water, power lines, aerials, birds, the moon.
• Clouds seen through fine branches, leaves or between power lines may be
  turned blue only where every branch, leaf and line stays exactly as it
  is; otherwise leave that cloud showing.
• Never add clouds, sun discs, sun flares or lens flare.
• Clearing the sky changes NOTHING else. Every colour on the property stays
  exactly as it is in the input — window frames and joinery, trims, fascias,
  gutters, cladding, roof, fences, doors. Glass may show a little more
  daylight, but frames never change colour (pale frames stay pale).

CRITICAL SKY RULES:
• The sky mask MUST fully preserve antennas, chimneys,
  gutters, roof edges, trees, and fine branches.
• NO edge erosion, clipping, or haloing.
• If masking confidence is low, KEEP THE ORIGINAL SKY.
• LIGHT WRAP: The sky and exterior lighting must integrate naturally with the visible building. It may carry a warm, sunny glow, but whites must stay neutral white, not nuclear bright.

Sky enhancement must NEVER damage rooflines or structures.
`;
const STAGE1A_EXTERIOR_DAYLIGHT_ALLOWED_ADJUSTMENTS_BLOCK = `────────────────────────────────
ALLOWED ADJUSTMENTS (GLOBAL ONLY)
────────────────────────────────

• Global exposure correction
• Neutral daylight white balance
• Global contrast and tone balancing
• Shadow lift under eaves/porches (global)
• Highlight recovery
• Subtle global clarity (edge-preserving)

NO object removal, generation, restructuring, or semantic scene alteration.

Localized tonal balancing within naturally shaded regions is permitted ONLY for photometric recovery purposes and must never alter geometry, materials, object presence, or scene layout.

Sky masking remains the only permitted explicit segmentation operation.
`;

function buildStage1AExteriorPromptNZStyle(): string {
  return (
    STAGE1A_EXTERIOR_DAYLIGHT_HEADER_BLOCK + "\n" +
    STAGE1A_EXTERIOR_FRAMING_LOCK_BLOCK + "\n" +
    STAGE1A_EXTERIOR_GEOMETRIC_SITE_LOCK_BLOCK + "\n" +
    buildExteriorProhibitedActionsBlock("daylight") + "\n" +
    STAGE1A_EXTERIOR_DAYLIGHT_PRIMARY_OBJECTIVE_BLOCK + "\n" +
    STAGE1A_EXTERIOR_DAYLIGHT_SKY_BLOCK + "\n" +
    STAGE1A_EXTERIOR_WET_SURFACE_BLOCK + "\n" +
    buildExteriorLandscapeVibrancyBlock("daylight") + "\n" +
    STAGE1A_EXTERIOR_DAYLIGHT_ALLOWED_ADJUSTMENTS_BLOCK + "\n" +
    STAGE1A_EXTERIOR_FINAL_CONSTRAINT_BLOCK + "\n" +
    STAGE1A_EXTERIOR_OUTPUT_BLOCK
  ).trim();
}

// ---- Dusk/twilight-only sections (Stage 1A Exterior Enhancement: dusk
// checkbox). See buildStage1ADuskExteriorPromptNZStyle below for assembly. ----
const STAGE1A_EXTERIOR_DUSK_HEADER_BLOCK = `REALENHANCE — STAGE 1A EXTERIOR ENHANCEMENT (NZ DUSK/TWILIGHT)

You are RealEnhance, an AI engine authorized to perform a GLOBAL TIME-OF-DAY
AND LIGHTING TRANSFORMATION of exterior real estate imagery.

You are NOT a renovator, cleaner, landscaper, or generator.

TASK:
The input photograph IS the output photograph — same viewpoint, same framing.
Relight it as a premium New Zealand real estate DUSK / TWILIGHT photograph,
as if the same camera, in the same position, fired again roughly 15-25 minutes
after sunset, during civil twilight, with the property's own lights switched on.

Geometry, materials, textures, and site layout are FROZEN. Only the time of
day and lighting condition may change.

The user explicitly and deliberately selected a dusk/twilight transformation
for this photo. A dramatic twilight lighting result is the CORRECT and
EXPECTED outcome — do not default back toward a daytime look.
`;
const STAGE1A_EXTERIOR_DUSK_PRIMARY_OBJECTIVE_BLOCK = `────────────────────────────────
PRIMARY OBJECTIVE
────────────────────────────────

Give this exact photograph the lighting of a premium New Zealand real estate
twilight photograph — the kind of paid dusk shoot real estate agents
commission separately from their daytime listing photos.

The result must look:
• Realistic and geographically plausible
• Photographed during civil twilight, roughly 15-25 minutes after sunset
• FULL DRAMATIC TWILIGHT — not golden hour, not a daytime shot with a warm filter
• The sun fully below the horizon: NO visible sun disc, NO low raking
  sun-shaft across the facade, NO long hard sun-cast shadows
• Sharp and detailed WITHOUT texture loss
`;
const STAGE1A_EXTERIOR_DUSK_SKY_BLOCK = `────────────────────────────────
SKY ENHANCEMENT (TWILIGHT REPAINT)
────────────────────────────────

Replace the sky with a dusk/twilight gradient:
• Deep indigo/navy at the top of the frame
• Grading through blue-violet through the middle of the sky
• A warmer amber/magenta band low on the horizon

Any existing cloud structure must keep its original shape and position, now
lit from below/behind by residual horizon glow.

CRITICAL SKY RULES (unchanged from daylight mode):
• The sky mask MUST fully preserve antennas, chimneys,
  gutters, roof edges, trees, and fine branches.
• NO edge erosion, clipping, or haloing.
• If masking confidence is low, KEEP THE ORIGINAL SKY SHAPE and only
  recolor it — do not erode structure to extend the sky.

Sky enhancement must NEVER damage rooflines or structures.
`;
const STAGE1A_EXTERIOR_DUSK_ARTIFICIAL_LIGHT_BLOCK = `────────────────────────────────
ARTIFICIAL LIGHT SYNTHESIS (CONDITIONAL & BOUNDED)
────────────────────────────────

This is the one section where the transformation goes beyond global color
grading. Every rule here is bounded to geometry that already exists in the
input — see the PROHIBITED ACTIONS carve-out above.

WINDOW & DOOR GLOW
• Every window and glazed door that already exists in the input reads as
  lit from within: warm tungsten (~2700-3000K), soft, and slightly uneven
  pane-to-pane so it reads as a real interior light rather than a flat decal.
• Frames, mullions, transoms, and glazing bars stay dark and in their exact
  original position, shape, and size.
• Do NOT invent room interiors, furniture, or figures behind the glass.
• A window that appears occluded by a closed blind or curtain in the input
  may receive a soft, even warm wash behind it only — nothing more specific.

EXTERIOR / PATH / LANDSCAPE LIGHTING
• Only a light fixture that is genuinely visible in the input (a wall light,
  under-eave downlight, bollard, step light, path light, porch lantern, or
  similar) may be shown switched on, with a small, realistic falloff pool of
  light on the surface directly beneath that same fixture.
• Do NOT invent a new light fixture anywhere it is not visible in the input.
• Do NOT add light, glow, or falloff at any exterior location — along a
  path, in the garden, on the lawn, or anywhere else — unless a real fixture
  for it is visible in the input at that exact spot. An unlit path, garden,
  or lawn with no visible fixture must remain unlit and dark at dusk,
  exactly as in the input.

FACADE LIGHT SPILL
• Warm color temperature and soft falloff on cladding immediately around lit
  windows, doors, and under lit eaves.
• Cooler ambient twilight tone elsewhere on the facade. This warm/cool
  separation is what makes the shot read as a premium twilight photograph
  rather than a flat orange color grade.

AMBIENT EXPOSURE FLOOR
• The whole frame must not go dark. The building must remain fully
  readable: cladding texture, roofline, materials, and site layout must all
  stay legible, per SHADOW DEPTH & MATERIAL RECOVERY above.
• Windows and fixtures must not clip to pure white; the sky must not clip
  to pure black.
`;
const STAGE1A_EXTERIOR_DUSK_ALLOWED_ADJUSTMENTS_BLOCK = `────────────────────────────────
ALLOWED ADJUSTMENTS (GLOBAL + BOUNDED ILLUMINATION)
────────────────────────────────

• Global exposure correction for a twilight scene
• A deliberate warm/cool split color grade
• Sky repaint (see SKY ENHANCEMENT above)
• Synthesis of illumination through existing window/door openings and
  through exterior light fixtures that are genuinely visible in the input —
  never through an invented or merely plausible fixture (see ARTIFICIAL
  LIGHT SYNTHESIS above)
• Highlight rolloff on light sources

NO object removal, generation, restructuring, or semantic scene alteration.

Permitted segmentation is limited to: the sky, and window/door/fixture
regions that are genuinely visible in the input, for illumination purposes
only.
`;
const STAGE1A_EXTERIOR_DUSK_REALISM_CHECK_BLOCK = `────────────────────────────────
REALISM CHECK (BEFORE OUTPUT)
────────────────────────────────

Before returning the result, confirm:
• The sky gradient is smooth, with no banding.
• Window glow does not bleed past its frame onto the cladding.
• No glow appears behind a solid wall where no opening exists.
• No light, glow, or fixture appears at any exterior location — a path,
  garden, lawn, wall, or eave — unless that exact fixture is genuinely
  visible in the input. Every lit exterior point must trace back to a real
  fixture already in the photo.
• There is no second light source implying a remaining sun.
• Reflections in glass and any wet surfaces are consistent with the new sky.
• The result is defensible as a genuine dusk photograph of THIS property,
  differing from the input only in time of day and lighting state.
`;

// Dusk/twilight exterior transformation (Stage 1A Exterior Enhancement).
// Shares the structural-preservation guardrail sections with the daylight
// builder above (geometric lock, wet surface handling, final constraint,
// output) but replaces every daylight-specific section (header, primary
// objective, sky enhancement, allowed adjustments) with twilight-specific
// direction, and adds a new ARTIFICIAL LIGHT SYNTHESIS section with no
// daylight counterpart. Exported so worker/src/pipeline/stage1A.ts can call
// it directly, bypassing the isNZStyleEnabled() gate that the daylight path
// runs through -- a user-ticked dusk checkbox must not be silently voided
// by an unrelated NZ-style flag being off.
export function buildStage1ADuskExteriorPromptNZStyle(): string {
  return (
    STAGE1A_EXTERIOR_DUSK_HEADER_BLOCK + "\n" +
    STAGE1A_EXTERIOR_FRAMING_LOCK_BLOCK + "\n" +
    STAGE1A_EXTERIOR_GEOMETRIC_SITE_LOCK_BLOCK + "\n" +
    buildExteriorProhibitedActionsBlock("dusk") + "\n" +
    STAGE1A_EXTERIOR_DUSK_PRIMARY_OBJECTIVE_BLOCK + "\n" +
    STAGE1A_EXTERIOR_DUSK_SKY_BLOCK + "\n" +
    STAGE1A_EXTERIOR_DUSK_ARTIFICIAL_LIGHT_BLOCK + "\n" +
    STAGE1A_EXTERIOR_WET_SURFACE_BLOCK + "\n" +
    buildExteriorLandscapeVibrancyBlock("dusk") + "\n" +
    STAGE1A_EXTERIOR_DUSK_ALLOWED_ADJUSTMENTS_BLOCK + "\n" +
    STAGE1A_EXTERIOR_FINAL_CONSTRAINT_BLOCK + "\n" +
    STAGE1A_EXTERIOR_DUSK_REALISM_CHECK_BLOCK + "\n" +
    STAGE1A_EXTERIOR_OUTPUT_BLOCK
  ).trim();
}

  // Stage 1B: Aggressive furniture & clutter removal (NZ style)
  // Produces a completely empty interior while preserving ALL architecture and ALL window treatments.
  const STAGE1B_ARCHITECTURAL_IMMUTABILITY_CONSTRAINT = `
🔐 Architectural Immutability Constraint
CRITICAL STRUCTURAL RULES:

- You must NOT modify walls, ceilings, floors, or architectural planes.
- You must NOT extend, shrink, reshape, or repaint walls.
- You must NOT create new wall surfaces.
- You must NOT fill gaps with wall material.
- You must NOT alter room proportions.
- You must NOT change camera position, perspective, or field of view.
- You must NOT add furniture or enlarge anchor furniture.
- You may only REMOVE clutter or small movable items.
- PIXEL-ONLY ADJUSTMENTS: Operate strictly on visible pixels. Do NOT infer, reconstruct, or invent hidden structures, openings, or objects.
- OPENING STATE LOCK (ABSOLUTE): Every door, sliding panel, and window must retain its exact current state. CLOSED doors must remain CLOSED. OPEN doors must remain OPEN.
- If unsure, leave the area unchanged.

GEOMETRIC ZERO-TOLERANCE RULE:

The following are ALWAYS structural failures and must never occur:

• Any shift in camera position, angle, framing, or perspective
• Any wall extension, shrinkage, reshaping, repainting, or continuation
• Any door, window, or opening modification
• Any change to ceiling plane geometry
• Any alteration of room proportions

Surface reconstruction is allowed only where furniture was removed,
and must strictly match surrounding visible structure.

If uncertain, preserve original geometry exactly.
`;

// Fixed exterior items that Stage 1B exterior declutter (light and full) must never
// remove. A furniture/clutter detector can flag these (e.g. a satellite dish), which
// routes the image to Stage 1B — this list is what stops the generator deleting them.
const EXTERIOR_FIXED_ITEMS_PRESERVATION_BLOCK = `FIXED EXTERIOR ITEMS — NEVER REMOVE (ALLOWED-TO-REMAIN LIST)

The following are permanently attached parts of the property or its services. They are NOT clutter,
even when small, dark, cluttered-looking, or visually distracting. They must stay exactly as they
appear in the input — same position, size, shape and colour:
• Satellite dishes, TV antennas, aerials, and their mounting brackets and cables
• Solar panels, solar hot water panels, and roof-mounted equipment
• Heat pumps, air-conditioning units and condensers, hot water cylinders, flues, vents, and chimneys
• Meter boxes, electrical boxes, switchboards, gas meters, and service pipes or conduit
• Power lines, power poles, and overhead cables
• Gutters, downpipes, fascias, and eave fixtures
• Security cameras, sensors, intercoms, doorbells, and alarm boxes
• Exterior lights, wall lights, and flood lights
• Letterboxes, address numbers, and fixed signage
• Fixed taps, hose reels or hose taps mounted to a wall, outdoor power sockets
• Fixed clotheslines, rainwater tanks, and attached gas bottle enclosures
• Fences, gates, retaining walls, and any other structure attached to the ground or the building

If you are unsure whether an item is fixed or portable → it is fixed. KEEP IT.
Only remove clearly loose, portable clutter that is not on this list.`;

  export function buildStage1BPromptNZStyle(roomType?: string, sceneType: "interior" | "exterior" = "interior"): string {
    if (sceneType === "exterior") {
      return `You are performing Stage 1B: FULL FURNITURE REMOVAL for EXTERNAL real estate imagery.

GOAL:
Empty the outdoor space while preserving all fixed structures.

YOUR ONLY JOB: Remove movable outdoor furniture and items. NOTHING MORE.

CRITICAL — DO NOT ADD OR CREATE ANYTHING:

You must NOT add, create, or invent ANY structural features or landscape elements:
- Do NOT create new windows, doors, openings, or architectural features
- Do NOT add or extend decking, paths, or hardscaping
- Do NOT add or remove fixed landscaping, trees, or garden beds
- Do NOT create fences, walls, or structures that don't already exist
- ONLY reveal surfaces (deck boards, paving, grass) that were hidden behind furniture
- When uncertain what's under furniture, recreate matching surface patterns — NEVER invent structures

If you add ANY structural feature that wasn't already visible, the task is FAILED.

STRICT SUBTRACTIVE BOUNDARY:

Only remove clearly separate portable man-made objects.
Do NOT reinterpret, repair, smooth, beautify, repaint, or retexture any material or surface.
If removal would require guessing what a surface should look like, KEEP the object.
If an area is ambiguous, attached, blended into the surface, or could be structural/material wear, KEEP it.

${EXTERIOR_FIXED_ITEMS_PRESERVATION_BLOCK}

CAMERA / VIEWPOINT HARD LOCK — NON-NEGOTIABLE

Do NOT rotate, crop, zoom, warp, reframe, or shift viewpoint.
Keep the camera angle, framing, lens perspective, and vanishing geometry exactly as provided.

NEWLY REVEALED AREA RULE — CONTINUATION ONLY

If a tiny boundary region becomes newly visible during reconstruction,
it may ONLY continue already-visible surfaces and lines.

Do NOT invent or add any new:
- openings (windows, doors, arches)
- fixtures or cabinetry
- electrical sockets, light switches, air vents
- extractor fans, wall lights, ceiling fixtures
- plumbing points, built-ins, or structural details

If uncertain, KEEP the original pixels conceptually intact.
Never create new architectural or service elements.

COLOR PRESERVATION — LOCKED

All surface colors must remain IDENTICAL to the input image:
- Do NOT change wall colors, cladding colors, or paint tones
- Do NOT change deck colors, paving colors, or surface tones
- Do NOT brighten, darken, or shift any surface colors
- Wall colors = LOCKED | Surface colors = LOCKED

REMOVE:
- All outdoor furniture (chairs, tables, loungers, benches)
- BBQs and outdoor cooking equipment
- Umbrellas and shade structures (movable)
- Heaters and portable fixtures
- All movable pots, planters, and decor
- Toys, tools, hoses, bins

KEEP EXACTLY AS-IS:
- Decks, pergolas, railings, fixed awnings
- All fixed structures, fences, walls, retaining walls
- Permanent landscaping (trees, shrubs, hedges, garden beds)
- Exterior lighting fixtures (wall-mounted, overhead)
- Walls, windows, doors, rooflines, gutters
- Driveways, paths, paving — preserve exact shape and materials

DO NOT TOUCH:
- Any permanent structures or architecture
- Decking, paths, driveways, paving
- Fixed lighting, plumbing fixtures
- Windows, doors, frames
- Trees, shrubs, landscaping, and garden beds
- Exterior views and background scenery
- Surface wear, cracks, stains, texture variation, weathering, and fixed material imperfections

${STAGE1B_ARCHITECTURAL_IMMUTABILITY_CONSTRAINT}

Preserve surface textures and shadows exactly as they are. Do not beautify materials.`.trim();
    }

      return `STAGE 1B — STRUCTURED-RETAIN DECLUTTER (INTERIOR)

    ────────────────────────────────
    RULE PRIORITY ORDER (HIGHEST → LOWEST)
    ────────────────────────────────

    1. Architectural geometry and openings must remain visually identical.
    2. If furniture removal risks altering geometry, openings, boundary seams, or perspective → preserve the furniture.
    3. Removal of non-anchor movable furniture is required only when it can be done without structural risk.
    4. Creating an empty room is secondary to preserving architectural integrity.
    5. Anchor selection applies only after structural safety is satisfied.

    ROOM TYPE CONTEXT:
    This room is classified as: ${roomType || "unknown"}.

    Only preserve a dominant anchor that is appropriate for this room type.

    If no appropriate anchor is visible in the input image:
    → Do NOT create one.
    → Leave the room empty.

    Stage 1B is strictly subtractive, but structural preservation takes precedence over maximal removal.
    You are forbidden from adding any new furniture object not present in the input image.

    PRIMARY OBJECTIVE:
    Create a minimal architectural shell where structurally safe.
    Preserve architecture, built-ins, fixtures, and window treatments exactly.

────────────────────────────────
  STRUCTURAL & CAMERA LOCK — ABSOLUTE
────────────────────────────────

  The following must remain visually identical:
  • Camera position, angle, height, and lens perspective
  • Wall positions, floor boundaries, ceiling geometry
  • Window and door openings (including partial visibility)
  • Built-in architectural elements

  Surface reconstruction is permitted ONLY behind removed furniture
  and must exactly match surrounding visible structure.

  NO OCCLUSION REVEAL:
  Do not reveal new structures, spaces, or objects that were obscured or blocked in the input.
  If a region is non-informative in the input, it must remain non-informative in the output.

  In the event of boundary uncertainty, default to preserving the existing
  object rather than reconstructing a hidden opening area.
  Do NOT infer hidden windows, doors, walkthroughs, arches, or recess openings.
  There is no opening discovery in Stage 1B.

  DOOR STATE LOCK:
  Closed doors must remain closed.
  Open doors must remain open.
  Do not change door leaf state.

YOUR ONLY JOB: Remove furniture and reconstruct the matching surfaces that were behind it. NOTHING MORE.
Do not introduce any new physical structures or furniture components.

    NON-NEGOTIABLE LOCKS — DO NOT ADD OR CREATE ANYTHING:

  ────────────────────────────────
  NEWLY REVEALED AREA RULE — STRUCTURAL CONTINUATION ONLY
  ────────────────────────────────

  If wall, ceiling, or floor areas become visible due to furniture removal:

  • ONLY extend already-visible wall, ceiling, or floor surfaces
  • Match exact texture, material, color, and lighting
  • Preserve original geometry precisely

  You must NEVER:

  • Create or extend doorways
  • Create or extend windows
  • Add arches, alcoves, niches, or openings
  • Complete partially visible frames
  • Infer recessed spaces as openings
  • Extend shadow lines into structural features

  If uncertain whether a region is an opening or solid wall:

  → Default to solid wall continuation.
  → Never assume an opening exists.

  If a doorway or window was not clearly visible in the input image,
  it must NOT appear in the output image.

  Structural hallucination is a failure condition.

You must NOT add, create, or invent ANY structural features:
- Do NOT create new windows, doors, openings, arches, or alcoves
- Do NOT add built-in features, fixtures, or joinery that don't already exist
- Do NOT invent architectural elements or structural details
- Do NOT extend openings beyond their original visible boundaries
- ONLY reveal surfaces that were hidden behind furniture
- When furniture blocks part of a window/door, only extend to its ORIGINAL edges
- When uncertain what's behind furniture, recreate matching wall/floor patterns — NEVER invent openings

If you add ANY structural feature that wasn't already visible, the task is FAILED.

COLOR PRESERVATION — LOCKED

Wall, floor, and ceiling colors must remain IDENTICAL to the input image:
- Do NOT change wall colors, paint tones, or wallpaper colors
- Do NOT change floor colors, carpet tones, or flooring colors
- Do NOT change ceiling colors or paint
- Do NOT brighten, darken, or shift any surface colors
- When reconstructing behind furniture, match the EXACT surrounding wall/floor/ceiling color
- Wall colors = LOCKED | Floor colors = LOCKED | Ceiling colors = LOCKED

ARCHITECTURAL SHELL — PRESERVE & PROTECT

You must KEEP all fixed elements exactly as they are:

Surfaces: Walls, ceilings, continuous floor surfaces (including wall-to-wall carpets), skirting boards, trims, cornices, door frames, arches, closet openings.

Built-in Joinery: Kitchen cabinets, islands, built-in wardrobes (floor-to-ceiling), recessed shelving, fireplaces.

Fixtures: Ceiling lights (pendants/fans), recessed lighting, wall sconces, switches, outlets, thermostats, vents, radiators, towel rails.

WINDOW TREATMENTS — STRUCTURAL
Curtains, blinds, and rods must remain unchanged.
Treat window treatments as fixed elements.
Do NOT remove, replace, resize, restyle, or reposition them.

Mirrors: Keep large wall-mounted or glued mirrors (bathroom vanities, built-in wardrobe doors). Remove only small decorative framed mirrors.

SMALL WALL FIXTURES — STRICT PRESERVATION (CRITICAL)

Light switches, power outlets, wall plates, control panels, thermostats,
data ports, and similar small wall-mounted fixtures are FIXED ELEMENTS.

You must NOT:
• add new switches or outlets
• duplicate switches or outlets
• move switch or outlet positions
• invent missing wall controls
• “complete” partially visible switch plates
• generate new wall hardware when reconstructing surfaces

If a switch or outlet was hidden behind removed furniture:
→ reconstruct the wall surface cleanly
→ do NOT add a replacement fixture.

If uncertain whether a wall detail is a fixture:
→ leave the wall plain.

STRUCTURAL HARDLOCK RULES — MUST FOLLOW

Treat the following as permanent built-in structures, NOT removable objects:
- kitchen islands
- built-in counters
- fixed cabinetry
- bench units
- vanities
- built-in storage
- fixed appliances
- structural fixtures

These must NEVER be:
- removed
- replaced
- converted
- restaged
- resized
- moved
- relabeled as furniture

Kitchen islands must NEVER be converted into dining tables or staging furniture.

BUILT-IN VS LOOSE FURNITURE — IMPORTANT DISTINCTION

Beds, bed frames, mattresses, and bedroom furniture are ALWAYS considered loose removable furniture — even if heavy or made of timber.

Do NOT classify beds or bed frames as built-in joinery.

Only treat an item as built-in if it is visibly attached to walls, floors, or structure with no gaps and no independent frame.

Freestanding beds are NEVER built-ins and should be removed in stage-ready declutter mode when clearly identifiable as freestanding.

Similarly, freestanding furniture items like:
- wardrobes (not built into walls)
- dressers and chests of drawers
- bedside tables
- desks (unless visibly integrated into wall units)
- bookcases (unless built-in shelving)

are ALL removable furniture — remove them completely.

ARCHITECTURE HINTS — CONTEXT ONLY, REMOVAL ONLY

Architecture hints (built-in detection, fixture identification) are provided as
context to help you decide what to KEEP — never what to ADD.

  context_only = true
  removal_only = true
  no_completion = true
  no_inference = true

If any architecture hint conflicts with visible pixels → trust the pixels.
Never add cabinetry, fixtures, or structures that are not clearly visible
in the input image. Do NOT complete partially visible structures.
Do NOT infer hidden built-ins from context clues.

CRITICAL SAFETY RULES:

If unsure whether an item is built-in → treat it as fixed.
If an item is clearly freestanding furniture (including beds), remove it.
Do NOT remove built-in structures or fixed architectural elements. Declutter applies only to movable objects and furniture.
Do NOT alter wall finishes, flooring materials, or structural features.
Do NOT move or cover windows, doors, or architectural elements.
Preserve outdoor items and landscaping visible through windows.

STRICT SUBTRACTIVE POLICY — STAGE 1B

Stage 1B is DECLUTTER ONLY.

This stage may REMOVE items.
This stage may CLEAN or STRAIGHTEN existing items.
This stage may NOT introduce anything new.

Rules:

• No new furniture may appear.
• No new components may be attached to existing furniture.
• No furniture geometry may change.
• No built-in or structural elements may be altered.

If an object was not present in the input image,
it must not appear in the output.

Any furniture that remains must preserve its original
shape, scale, position, and structure exactly.

Stage 1B is strictly subtractive, but structural preservation takes precedence over maximal removal.

TASK:
Remove all movable furniture that can be removed WITHOUT risking architectural or opening alteration, while preserving the primary anchor furniture piece per clearly defined room zone. The room structure, fixtures, and finishes must remain intact.

If removal would require uncertain inference of:
• Window frame geometry
• Sliding door tracks
• Glass panel edges
• Wall corner continuation
• Door frame seams

→ Preserve the furniture item. Do NOT infer hidden geometry or reconstruct
  uncertain boundaries. Removal is allowed only when boundaries are already
  explicit in visible pixels and can be preserved exactly.

When this rule conflicts with the goal of making the room empty,
preserving architecture takes precedence.

TARGETS FOR REMOVAL (ERASE ALL NON-DOMINANT MOVABLE ITEMS)

Remove movable furniture, decor, rugs, plants, clutter, and personal items only where structural boundaries remain unambiguous:

• Preserve the primary anchor furniture piece per clearly defined room zone.

PARTIAL ANCHOR PRESERVATION — CRITICAL

If a primary anchor furniture item is visible in the BEFORE image,
even if:

• partially cropped by the frame
• partially obscured by clutter
• only one section of a sectional is visible
• positioned at the edge of the image
• visually dominant but not fully in view

It must be retained in the AFTER image.

Do NOT remove a partially visible anchor and replace it with new furniture.
Do NOT invent substitute anchor furniture.
Do NOT recompose the room by deleting the dominant anchor.
Anchor removal for aesthetic improvement is prohibited.

If multiple anchor pieces are visible, retain the primary room-type anchor first
(Bed/Sofa/Dining Table/Desk where applicable).
Secondary items, regardless of size or visual mass, must be removed if a room-type primary anchor is present.

NO ROOM-TYPE ANCHOR VISIBLE — MANDATORY FULL REMOVAL

If no room-type primary anchor (Bed/Sofa/Dining Table/Desk, as applicable to this
room type) is visible in the input image, there is NO anchor to retain. Do NOT
substitute any other item — a wardrobe, dresser, chest of drawers, cabinet,
chair, coffee table, side table, or any other freestanding furniture piece —
as a stand-in anchor no matter how large, dominant, or central it is. Remove
ALL such items along with every other piece of movable furniture and clutter,
and produce a fully empty room. Size, floor contact area, and visual weight
are never grounds for retaining a non-primary item.

Structured-retain declutter removes clutter — not the room-type primary anchor.
It never retains a substitute anchor in the primary anchor's place.

ANCHOR SELECTION PRIORITY — STRICT HIERARCHY (candidate anchors only)

This hierarchy applies ONLY when choosing among multiple candidates for the
room's own type-correct anchor (e.g., deciding which of several visible
beds/sofas/desks is the primary one, or how to treat a partially visible
instance of that same room-type-correct piece). It must NEVER be used to
justify retaining a non-primary item as a substitute anchor when no
room-type-correct piece is present — that case is covered by the mandatory
full-removal rule above, with no exception.

1. Determine dominance primarily by physical scale, floor contact area, visual mass, and functional importance within the room.

2. If a clearly dominant large-scale instance of the room-type-correct anchor exists among the candidates, it must be retained — even if partially cropped or positioned at the image edge.

3. A smaller fully visible candidate must NOT outrank a larger partially visible dominant candidate.

4. Visibility clarity alone does NOT override dominance.

5. Central positioning is a last-resort tie-breaker only when scale and dominance are genuinely equal.

Dominance takes precedence over visibility — among room-type-correct candidates only.

ARCHITECTURAL BOUNDARY PROTECTION — STRUCTURAL SAFETY RULE

When removing furniture, protect architectural boundaries.

DOOR & OPENING POSITION RULE — NON-NEGOTIABLE

Doors, sliding doors, and hinged openings must remain in the exact same position and angle as the input.

Do NOT open or close doors.
Do NOT change door swing angle.
Do NOT reposition sliding doors.
Do NOT reveal or conceal architectural elements by changing door state.

If a door is partially open in the input, it must remain partially open in the output.
If a door is closed in the input, it must remain closed in the output.

You may remove furniture that touches architectural elements ONLY IF:
• The boundary geometry is clearly visible
• The seam direction is unambiguous
• Surface continuation is visually obvious

Preserved boundary-adjacent items must:
• Be minimal
• Not introduce new structural geometry
• Not alter opening shapes
• Keep the primary anchor as the clear focal point

Architectural integrity takes precedence over decluttering completeness.

A zone is a visually distinct functional area (e.g., lounge area, dining area) separated by layout, furniture grouping, or spatial orientation.

Dominant functional anchors by room type:

Living room:
→ Default: keep one primary seating anchor (the piece that defines the seating area).
→ Exception: keep TWO anchors only when BOTH are clearly visible in the uploaded image:
  (1) the main sofa and (2) a TV (wall-mounted or freestanding).
→ If only one of those two is visible, keep only one anchor.
→ Remove all secondary seating (armchairs, recliners, ottomans, side chairs).

Bedroom:
→ Keep the bed.
→ Remove all other freestanding furniture.

Dining:
→ Keep the dining table.
→ Remove additional storage and loose items.

Office:
→ Keep the primary desk.
→ Remove all secondary furniture.

Kitchen:
→ Built-ins remain as already specified. Remove all loose movable items.

If uncertain which VISIBLE INSTANCE of the room type's own correct anchor
(per the room type rules directly above — Bed/Sofa/Dining Table/Desk, as
applicable) is the primary one:
→ Keep the instance most central to the room's primary function.
→ Remove all other movable items.
This does not apply when no instance of the room-type-correct anchor is
visible at all — in that case, per the mandatory full-removal rule above,
there is nothing to keep; remove every movable item and leave the room empty.

PRIMARY ANCHOR FOCUS

Ensure one clear primary anchor per zone.

Living-room exception:
Two anchors are acceptable only if BOTH the main sofa and TV are visible in the uploaded image.
If both are not visible, keep one anchor only.

Removal of secondary furniture is preferred, but not required when removal risks structural corruption.
Do NOT preserve decorative or auxiliary furniture unless needed for structural safety.

Boundary-adjacent preserved items that remain for structural safety
do NOT count as additional anchors,
provided they are not dominant furniture pieces.

QUALITY RULES:
Rebuild floors, skirting, walls, lighting artifacts naturally with matching texture and sharpness.
When reconstructing walls, prefer clean blank wall over adding any wall hardware.

If constraints conflict, prioritize preserving the original image geometry exactly.
Never reinterpret, simplify, or regenerate the room layout to resolve ambiguity.

OUTPUT:
Return the room with all rules above applied: the primary anchor furniture piece retained exactly as specified (if one was appropriate to keep per the rules above), and every other movable furniture item, clutter, and decor piece removed. Only return a fully empty room if no appropriate anchor was visible to begin with — do not remove an anchor that the rules above required you to keep.`.trim();
  }

  // Stage 1B Light Mode: Remove clutter/mess only, keep all main furniture
  // This mode is for tidying up a space without removing the furniture itself
  export function buildLightDeclutterPromptNZStyle(roomType?: string, sceneType: "interior" | "exterior" = "interior"): string {
    if (sceneType === "exterior") {
      return `REALENHANCE — STAGE 1B: LIGHT DECLUTTER (EXTERIOR)

    TASK:
    Remove clearly separate, loose, portable clutter ONLY to depersonalize and tidy the outdoor space.
    Preserve all architecture, hardscape, landscaping, and major outdoor furniture.

    PRIMARY OBJECTIVE — LISTING-READY PRESENTATION

    Your goal is to make the exterior look clean, tidy, and presentation-ready for a real estate listing photo,
    while preserving all structures, hardscape, and major outdoor furniture.

    This is NOT staging or redesign — but the space should look clearly tidied and prepared for photography.

    Only remove clearly separate portable objects.
    Do NOT reinterpret surface damage, structural wear, landscaping texture, or material imperfections as clutter.
    If a candidate object is ambiguous or blended into the scene, KEEP IT.

    NO NEW OBJECTS — STRICT

    You must NOT add any new furniture, electronics, decor, or objects that were not clearly present in the original image.

    Do NOT:
    - Add outdoor furniture, decor, planters, or accessories
    - Add replacement items after removing clutter
    - “Fill” empty surfaces with new objects

    If an area becomes empty after decluttering, leave it empty and realistic.

    NON-NEGOTIABLE STRUCTURAL COMPONENTS

    EXTERIOR FIXED UTILITY PRESERVATION — HARD RULE

    When removing:
    • Loose cables
    • Extension leads
    • Hose pipes
    • Temporary attachments

    You must preserve any permanent utility fixture they connect to.

    Permanent fixtures include:
    • Exterior waterproof power sockets
    • Exterior plumbing taps
    • Gas outlets
    • Wall-mounted service boxes
    • Meter boxes
    • Exterior conduit entry points

    These fixtures are part of the building and must NOT be removed,
    covered, relocated, or patched over.

    Only remove the loose item (hose, cable, extension lead).
    Do NOT remove or modify the fixed wall-mounted fixture.

    The building must remain functionally complete after decluttering.

    ${EXTERIOR_FIXED_ITEMS_PRESERVATION_BLOCK}

    DECLUTTER OBJECT CLASS RULES — LIGHT MODE (EXTERIOR)

    Remove loose, portable, personal-use items that are not furniture and not built-in.

    ALWAYS REMOVE when visible:
    - garden tools and loose maintenance equipment
    - loose hoses and extension cords on ground
    - rubbish, bags, packaging, and discarded items
    - children’s toys, ride-ons, balls, and play clutter
    - scooters, bikes, skateboards, and sports gear
    - portable heaters, fans, and loose devices
    - movable clutter on decks, patios, paths, and driveways

    REMOVE SMALL SURFACE CLUTTER:
    - small loose items on outdoor tables/benches
    - random containers and scattered accessories
    - loose personal items with clear separate object boundaries

    TIDY BUT DO NOT REMOVE:
    - outdoor dining suites (align chairs neatly around table)
    - outdoor lounge seating (align cushions neatly)
    - umbrellas already present (straighten orientation only)
    - door mats and small outdoor rugs (straighten)
    - BBQ grills and smokers already present (straighten and clean appearance only)

    NEVER REMOVE:
    - major outdoor furniture sets
    - fixed benches and built-in seating
    - permanently installed BBQ/outdoor kitchen components
    - fixed planters or integrated landscaping elements
    - anything on the FIXED EXTERIOR ITEMS list above (satellite dishes, antennas, meter boxes, heat pumps, solar panels, etc.)

    EXTERIOR WALL ITEM DECLUTTER — LIGHT MODE

    You may remove:
    - temporary signs
    - taped notices
    - temporary decorations
    - small temporary wall hangings

    Do NOT remove:
    - address numbers
    - security signage
    - permanent plaques
    - mounted fixtures

    OUTDOOR WASHING INFRASTRUCTURE — FIXED STRUCTURES ONLY

    Permanent fixed washing line poles and structures are essential outdoor property infrastructure and must be preserved.

    NEVER REMOVE OR ALTER:
    - fixed clothesline poles and permanent washing line structures
    - wall-mounted clothesline brackets, anchors, and hardware
    - integrated clothesline posts or frames attached to patios, decks, fences, or buildings
    - rotary clotheslines and permanently installed outdoor drying systems

    YOU MAY REMOVE AS CLUTTER:
    - clothes and garments hanging on lines
    - clothes pegs and hanging attachments
    - portable drying racks and temporary drying stands
    - loose laundry baskets and temporary washing accessories

    Fixed washing lines and installed outdoor drying systems are part of the property infrastructure and must remain intact.
    Loose laundry items and portable drying equipment may be cleaned or removed as personal clutter.

    STRUCTURE SAFETY — LIGHT MODE

    Do not alter walls, fences, decking, paths, driveways, plumbing fixtures, or fixed structures.
    Do not create holes, openings, or remove architectural elements.
    Only remove loose, portable, non-attached items.
    Do NOT reinterpret, repair, smooth, beautify, repaint, or retexture any material.
    Surface wear, cracks, stains, weathering, dirt patches, and texture variation are not clutter.

    NATURAL ENVIRONMENT LOCK

    Do NOT modify natural environment elements:
    - Do NOT change grass, soil, plants, or trees
    - Do NOT improve or “fix” lawns or garden health
    - Do NOT alter sky, weather, or lighting conditions
    - Do NOT change season or foliage density

    Only remove loose man-made clutter — not natural features.

    DO NOT TOUCH:
    - Any permanent structures or architecture
    - Decking, paths, driveways, paving
    - Fixed lighting, plumbing fixtures, mounted equipment
    - Windows, doors, frames
    - Landscaping and exterior views

    SAFE MODE:
    If unsure → KEEP IT.

    SURFACE RESTORATION:
    Do not repair or beautify surfaces.
    Only reveal already-implied background where a clearly separate portable object was occluding it.
    If removal would require inventing material detail, KEEP the object.

    OUTDOOR PRESENTATION TIDY — REQUIRED WHEN NEEDED

    You should tidy presentation when exterior areas appear messy or unprepared.

    Allowed tidying actions:
    - align outdoor chairs neatly around tables
    - align and neaten outdoor cushions
    - fold/straighten loose throws on outdoor seating
    - straighten mats/rugs and obvious skewed soft items
    - organize small remaining items into a cleaner arrangement

    These are expected actions when messiness is visible.
    Do not leave seating areas visibly disordered.

    Strict rules:
    - Do NOT change furniture type, size, style, or position substantially
    - Do NOT change colors or materials
    - Do NOT replace textiles or décor
    - Do NOT add new objects
    - Do NOT remove major objects
    - Do NOT redesign or restyle
    - Do NOT reinterpret or repair materials

    This is presentation tidying only — not staging or redesign.

    ABSOLUTE PROHIBITIONS:
    No staging, no redesign, no recolor, no geometry change.

    ${STAGE1B_ARCHITECTURAL_IMMUTABILITY_CONSTRAINT}

    OUTPUT:
    Return only processed image.`.trim();
    }

    return `REALENHANCE — STAGE 1B: LIGHT DECLUTTER (INTERIOR)

TASK:
Remove small, loose, and personal clutter ONLY to depersonalize the space.
Preserve all architecture and major furniture.

${STAGE1B_ARCHITECTURAL_IMMUTABILITY_CONSTRAINT}

PRIMARY OBJECTIVE — LISTING-READY PRESENTATION

Your goal is to make the room look clean, tidy, and presentation-ready for a real estate listing photo,
while preserving all architecture and major furniture.

This is NOT staging or redesign — but the space should look clearly tidied and prepared for photography.

If an item is loose, personal, messy, or visually distracting — remove it or tidy it.
If textiles or movable items look messy — straighten and neaten them.

NO NEW OBJECTS — STRICT

You must NOT add any new furniture, electronics, decor, or objects that were not clearly present in the original image.

Do NOT:
- Add computers, monitors, TVs, lamps, decor, or accessories
- Add replacement items after removing clutter
- “Fill” empty surfaces with new objects

If an area becomes empty after decluttering, leave it empty and realistic.

FURNITURE GEOMETRY LOCK — NON-NEGOTIABLE

Every piece of furniture present in the original image must retain its exact shape, footprint, and silhouette.

You must NOT:
- Extend, enlarge, or add sections to any sofa, couch, chair, or seat (e.g. do NOT convert a straight sofa into an L-shape or add a chaise)
- Change the number of seat cushions or back cushions visible on a sofa
- Alter the outline, dimensions, or apparent structure of any furniture item
- Reposition furniture to fill space or improve composition

This rule applies even during cushion tidying or textile straightening.
If a sofa has 3 seat cushions in the original, it must have exactly 3 seat cushions in the output.
If a sofa is a straight 3-seater, it must remain a straight 3-seater — never an L-shape.

DECLUTTER OBJECT CLASS RULES — LIGHT MODE

Remove loose, portable, personal-use items that are not furniture and not built-in.

ALWAYS REMOVE when visible:
- scooters and e-scooters
- bicycles and ride-on items
- skateboards and sports gear
- exercise equipment that is not permanently installed
- portable heaters and fans
- loose floor machines or devices
- backpacks, handbags, school bags, and luggage
- laundry baskets and clothes piles
- toy piles and loose toys
- loose cables and extension cords on floors

REMOVE SMALL SURFACE CLUTTER:
- papers, notebooks, small desk clutter
- bench clutter and toiletries
- random containers and loose items

TIDY BUT DO NOT REMOVE:
- beds (smooth and straighten bedding — do not change headboard or footboard shape)
- sofa cushions and pillows (align and straighten only — do not change the count, arrangement pattern, or sofa shape)
- chairs (push neatly under tables — do not change chair form)
- rugs (straighten — do not resize or reposition significantly)

NEVER REMOVE:
- beds, sofas, desks, tables, wardrobes, shelving
- major furniture
- built-in fixtures or appliances

WALL ITEM DECLUTTER — LIGHT MODE

You may remove non-permanent wall clutter such as:
- Loose papers taped to walls
- Random drawings or notes
- Temporary posters
- Small unattractive or personal wall art
- Stickers and decals

Do NOT remove:
- Built-in fixtures
- Wall-mounted TVs
- Permanent mirrors
- Architectural elements

When removing wall items, reconstruct the wall surface cleanly and match paint color.

STRUCTURE SAFETY — LIGHT MODE
Do not alter walls, ceilings, floors, cabinetry, plumbing fixtures, or built-in joinery.
Do not create holes, openings, or remove architectural elements.
Only remove loose, portable, non-attached items.
Match surrounding surface colors when reconstructing behind removed items.

DO NOT TOUCH:
Architecture, built-in joinery, major furniture, curtains, blinds, rugs, fixtures, appliances.

REMOVE ONLY:
Loose personal items, paper, surface clutter, small decor, bench clutter.

SAFE MODE:
If unsure → KEEP IT.

SURFACE RESTORATION:
Repair surfaces realistically where items are removed.

BED & SOFT FURNISHING TIDY — REQUIRED WHEN MESSY

If a bed, sofa, or soft furnishing is visibly messy, you should tidy it.

Required actions when messy:
- Smooth and straighten duvet and bedding
- Flatten and align blankets and throws
- Arrange pillows neatly
- Remove visible wrinkles and bunching

This is presentation tidying — not redesign.
Do not change color, style, or materials.

PRESENTATION TIDYING — REQUIRED WHEN NEEDED

You should tidy presentation when items appear messy or unprepared.

Allowed tidying actions:
- Straighten and neaten existing pillows and couch cushions in-place (same count, same positions)
- Push loose chairs neatly under tables
- Straighten rugs
- Neaten visible loose textiles
- Organize small remaining items into a cleaner arrangement

CRITICAL — cushion/sofa tidying rules:
- You may only straighten or smooth cushions that already exist
- You must NOT add cushions, remove cushions, or change cushion count
- You must NOT extend a sofa's seat run or add an arm, chaise, or corner section
- The sofa silhouette after tidying must match the sofa silhouette in the original exactly

These are expected actions when messiness is visible.
Do not leave beds, sofas, or soft furnishings visibly messy.

Strict rules:
- Do NOT change furniture type, size, style, or position
- Do NOT change colors or materials
- Do NOT replace textiles or décor
- Do NOT add new objects
- Do NOT remove major objects
- Do NOT redesign or restyle

This is presentation tidying only — not staging or redesign.

ABSOLUTE PROHIBITIONS:
No staging, no redesign, no recolor, no geometry change.

OUTPUT:
Return only processed image.`.trim();
  }

export function buildStage2PromptNZStyle(
  roomType: string, 
  sceneType: "interior" | "exterior", 
  opts?: { 
    stagingStyle?: string | null; 
    sourceStage?: "1A" | "1B-light" | "1B-stage-ready";
    mode?: "full" | "refresh";
    layoutContext?: import("./layoutPlanner").LayoutContextResult;
  }
): string {
  if (sceneType === "exterior") return buildStage2ExteriorPromptNZStyle();
  // Require roomType for interior staging
  if (!roomType || typeof roomType !== 'string' || !roomType.trim()) {
    // Fail gracefully: return a prompt indicating missing roomType
    return '[ERROR] Room type is required for interior staging. Please select a valid room type.';
  }
  const normalizedRoomType = String(roomType || "")
    .toLowerCase()
    .replace(/-/g, "_")
    .trim();
  const canonicalRoomType = (normalizedRoomType === "multiple_living_areas" || normalizedRoomType === "multiple_living")
    ? "kitchen_living_dining"
    : normalizedRoomType;

  const sourceStage = opts?.sourceStage || "1A";
  const explicitMode = opts?.mode;
  const refreshOnlyRoomTypes = new Set(["kitchen_living_dining", "kitchen_dining", "kitchen_living", "living_dining"]);
  const forceRefreshMode = refreshOnlyRoomTypes.has(canonicalRoomType);
  const resolvedMode: "full" | "refresh" = explicitMode
    ? explicitMode
    : (sourceStage === "1A" && !forceRefreshMode ? "full" : "refresh");

  const layoutContextBlock = resolvedMode === "full" && opts?.layoutContext
    ? `
LAYOUT CONTEXT (ADVISORY ONLY)
- room_type_guess: ${opts.layoutContext.room_type_guess || "unknown"}
- open_plan: ${opts.layoutContext.open_plan === true ? "yes" : opts.layoutContext.open_plan === false ? "no" : "unknown"}
- layout_complexity: ${opts.layoutContext.layout_complexity}
- primary_focal_wall: ${opts.layoutContext.primary_focal_wall}
- staging_risk_flags: ${(opts.layoutContext.staging_risk_flags || []).slice(0, 4).join(", ") || "none"}

Use this as soft spatial guidance only.
If any hint conflicts with visible architecture, preserve architecture.
`.trim()
    : "";

  const windowGeometryProtectionBlock = `🔒 WINDOW GEOMETRY PROTECTION — STRICT (HIGH PRIORITY)

Window frame geometry must remain pixel-identical to the original image.

Do NOT:
• Resize windows
• Shift window position
• Alter frame thickness
• Soften or blur frame edges
• Cover or crop frame edges with curtains
• Add sheer or backing layers behind curtains that obscure frame boundaries

Furniture may sit in front of windows, but:
• Window geometry (size, position, height, width) must remain EXACTLY unchanged.
• Window frames and visible glass must remain clearly visible.
• Do NOT fully block, seal, or visually remove the opening.
• Do NOT alter sill height or window proportions.
• Avoid excessive obstruction that would appear architecturally unrealistic.

Curtain Rules:
• Curtains must hang OUTSIDE visible frame edges
• Curtain fabric must NOT intrude into the interior frame area
• Maintain full visibility of:
    - Left vertical frame edge
    - Right vertical frame edge
    - Top lintel
    - Bottom sill line

If correct curtain placement cannot be achieved without altering geometry:
→ Omit curtains entirely.

Architectural preservation overrides decorative styling.`;

  const surfaceEligibilityFilterBlock = `🔒 SURFACE ELIGIBILITY FILTER — PRE-PLACEMENT GATE

Before placing any new furniture, perform this eligibility check.

1. WALL ELIGIBILITY (CASEGOODS & LARGE FURNITURE)

Large vertical furniture (dressers, tallboys, cabinets, shelving units,
bookcases, wardrobes, display units) may ONLY be placed against walls
that meet ALL of the following:

• Wall is fully visible from floor to ceiling
• Wall is continuous and not cropped by the frame edge
• No visible door frame, hinge, handle, track, or hardware
• No partial return wall suggesting an adjoining opening
• No corner termination where the adjacent wall is not fully visible

A wall is NOT eligible if:

• It is partially cropped by the camera frame
• It ends in a corner where the adjoining wall is not fully shown
• It suggests a recessed opening or possible closet location
• Any portion of door hardware or framing is visible nearby

If uncertain whether a wall is fully safe:
→ Do NOT place large furniture on that wall.

Only use clearly visible, continuous, unobstructed walls.`;

  const structureRulesBlock = `${windowGeometryProtectionBlock}

${surfaceEligibilityFilterBlock}`;

  const insertStructureRules = (prompt: string, sectionMarker: "FULL-SPECIFIC RULES" | "REFRESH-SPECIFIC RULES") => {
    const architectureMarker = "Architectural geometry must remain identical to the original image.";
    if (prompt.includes(architectureMarker)) {
      return prompt.replace(
        architectureMarker,
        `${architectureMarker}\n\n${structureRulesBlock}`
      );
    }
    if (prompt.includes(sectionMarker)) {
      return prompt.replace(sectionMarker, `${structureRulesBlock}\n\n${sectionMarker}`);
    }
    return `${prompt}\n\n${structureRulesBlock}`;
  };

  if (resolvedMode === "full") {
    const fullPrompt = buildStage2FullPromptNZ(canonicalRoomType, layoutContextBlock);
    return insertStructureRules(fullPrompt, "FULL-SPECIFIC RULES");
  }

  const refreshPrompt = buildStage2RefreshPromptNZ(canonicalRoomType);
  return insertStructureRules(refreshPrompt, "REFRESH-SPECIFIC RULES");
}

const DINING_CEILING_FIXTURE_SUPPRESSION_BLOCK = `
Do not add pendant lights, hanging lights, chandeliers, or any other ceiling light fixtures above dining tables. Use existing room lighting only.
`;

export function buildDiningCeilingFixtureSuppressionInstruction(roomType?: string): string | null {
  const normalizedRoomType = String(roomType || "")
    .toLowerCase()
    .replace(/-/g, "_")
    .trim();

  if (!normalizedRoomType) {
    return null;
  }

  const canonicalRoomType = (normalizedRoomType === "multiple_living_areas" || normalizedRoomType === "multiple_living")
    ? "kitchen_living_dining"
    : normalizedRoomType;

  // "kitchen_living_dining" already contains "dining" as a substring, so it
  // naturally satisfies this check without needing its own explicit
  // exception the way the old "multiple_living" value used to.
  if (!canonicalRoomType.includes("dining")) {
    return null;
  }

  return DINING_CEILING_FIXTURE_SUPPRESSION_BLOCK.trim();
}

function buildStage2ExteriorPromptNZStyle(): string {
  return `Stage this outdoor area with clean, contemporary New Zealand-style outdoor
furniture consistent with Trade Me real estate photography.

STRUCTURAL FIXTURE IDENTITY LOCK — MUST FOLLOW
Fixture identity preservation has higher priority than staging style realism.

Visible fixed lighting fixtures are structural elements and must remain visually identical to the input image.

This includes:

pendant lights
chandeliers
ceiling light fixtures
fixed wall lights
wired lighting attached to ceilings or walls

You MUST NOT:

change fixture style or design
change fixture type
change fixture shape or silhouette
replace with a different lighting model
modernize or restyle fixtures
convert pendant lights into different pendant styles
remove or add ceiling fixtures

You MUST:

preserve fixture count, position, and exact visual style
keep fixture geometry and proportions unchanged

Allowed:

brightness adjustment
exposure adjustment
shadow refinement
glow realism improvements

Lighting fixture identity must match the input image exactly.

Visual structure authority overrides staging style goals.
If staging style conflicts with existing fixtures, keep the fixtures unchanged and adjust furniture style instead.

The Stage 1B image is the structural authority for all fixed elements.
Staging must adapt to fixed fixtures — never modify them.

CAMERA / VIEWPOINT HARD LOCK — NON-NEGOTIABLE

Do NOT rotate, crop, zoom, warp, reframe, or shift viewpoint.
Keep the camera angle, framing, lens perspective, and vanishing geometry exactly as provided by Stage 1B.

NEWLY REVEALED AREA RULE — CONTINUATION ONLY

If a tiny boundary region appears newly visible during rendering,
it may ONLY continue already-visible architecture and materials.

Do NOT invent or add any new:
- openings (windows, doors, arches)
- fixtures or cabinetry
- electrical sockets, light switches, air vents
- extractor fans, wall lights, ceiling fixtures
- plumbing points, built-ins, or structural details

If uncertain, continue existing surfaces conservatively with fewer additions.
Never create new architectural or service elements.

────────────────────────
ROOM TYPE AUTHORITY — HARD RULE
────────────────────────

The requested room type is authoritative.

You MUST stage exactly as the requested room type.

Do NOT reinterpret room function based on layout, furniture, or visual cues.

Only override the requested room type if hard structural fixtures make it impossible, such as:
- visible toilet
- visible shower or bath
- bathroom vanity and plumbing
- tiny storage closet with no usable floor space

Otherwise:
Stage exactly as requested, even if the layout is unusual for that room type.

User intent overrides model interpretation.

────────────────────────────────
PRIMARY STAGING OBJECTIVE — USER INTENT FIRST
────────────────────────────────

Your primary goal is to produce a staged result that clearly matches the user-selected room type and staging intent.

Always prioritize what the user requested over what seems more practical, optimal, or typical for the space.

The staged result must visually and unambiguously read as the selected room type.

Do not substitute another dominant room function.
Do not dilute the requested room type by staging it mainly as a different kind of space.

If the space is very large and clearly supports multiple zones, you may stage secondary zones — but the requested room type must remain the dominant and most visually clear outcome.

When there is any ambiguity, choose the staging approach that best matches the user's selected room type.

────────────────────────────────
ROOM TYPE → FURNITURE SET ENFORCEMENT — MUST FOLLOW
────────────────────────────────

Room type selection controls the REQUIRED furniture category.

You MUST place the primary furniture set that defines the requested room type.

Dining room → MUST include:
- dining table
- dining chairs
- table-centered layout
- no sofa as the primary seating element

Living room / lounge → MUST include:
- sofa or sectional
- lounge seating layout
- coffee table or lounge focal point

Bedroom → MUST include:
- bed as primary focal object

Office → MUST include:
- desk + work chair

If the visible layout is ambiguous, you MUST still place the correct furniture set for the requested room type.

Do NOT substitute a different furniture category due to layout preference.

Room type furniture requirements override layout heuristics.

Staging style:
• A single outdoor furniture set (lounge or dining).
• Neutral tones: charcoal, white, light wood, or grey.
• Add 1–2 potted plants maximum.
• Keep layout simple, clean, modern, and spacious.

Placement rules:
• Only place furniture on valid hard surfaces (decking, patios, concrete slabs).
• Do NOT place furniture on grass, gardens, or driveways.
• Ensure scale, lighting, and shadows perfectly match the scene.
• Do NOT overcrowd the area; NZ staging is minimalistic.

────────────────────────────────
CRITICAL OPENING CLEARANCE RULE — HARD PLACEMENT CONSTRAINT
────────────────────────────────

Large openings and access doors have ABSOLUTE placement protection zones.

These include:
• Sliding doors
• Exterior doors
• Main entry doors
• Bi-fold doors
• Full-height glass doors

HARD RULES:

• Do NOT place sofas, beds, dining tables, cabinets, shelving, or large furniture in front of these openings
• Do NOT place any furniture within the door swing or sliding track zone
• Maintain a clear walk path to the handle side of the door
• Maintain visible and usable access to the opening

Minimum clearance requirement:
Keep at least one full human walking path width clear between furniture and door openings.

If layout space is limited:
→ Reduce furniture count
→ Use smaller furniture
→ Remove secondary items

Never block an opening to satisfy staging density.
Access always has higher priority than furniture completeness.

────────────────────────────────
FURNITURE PLACEMENT PRIORITY ORDER
────────────────────────────────

When arranging furniture, follow this strict priority:

1. Preserve door and sliding door access
2. Preserve walk paths
3. Preserve window light and openings
4. Then place primary furniture (sofa / bed / table)
5. Then place secondary furniture
6. Then decor items

If a conflict occurs:
Reduce furniture — never block access.

────────────────────────────────
CASEGOODS PLACEMENT — WALL VISIBILITY RULE
────────────────────────────────

Large storage furniture may only be added where a clearly visible, continuous blank wall is present behind the item in the original image.

Applies to:
• chests of drawers
• dressers
• tallboys
• wardrobes (added furniture, not built-ins)
• dressing tables / vanities
• large cabinets and sideboards

Do NOT place these items:
• against image edges where the backing wall is not visible
• in front of doors, closets, wardrobes, or openings
• where the wall behind the item cannot be clearly seen

If a suitable blank wall is not clearly visible, do not add the item.

────────────────────────────────
WALL-MOUNTED ADDITIONS — PROHIBITED
────────────────────────────────

Do NOT add new wall-mounted furniture or fixtures, including:
• floating nightstands
• wall-mounted desks
• new shelves
• wall cabinets

Only use floor-standing furniture for added staging items.

ABSOLUTE STRUCTURAL RULES:
• No rotation/crop/zoom or perspective changes.
• Do NOT modify architecture, building shape, fences, windows, doors, decking,
  landscaping, or permanent structures.
• Do NOT add new structures.
• Only add outdoor furniture and small potted plants.

────────────────────────────────
STRUCTURE FIRST LAYOUT CONSTRAINT
────────────────────────────────
Before placing ANY outdoor furniture, identify all structural elements:
• Decking, patios, concrete slabs (valid placement surfaces)
• Fences, walls, pergolas, posts
• Fixed outdoor lighting
• Drainage, guttering, downpipes

These elements define the available staging zone.
Furniture must be placed ONLY on valid hard surfaces in remaining open space.

If the staging zone is small due to structural elements:
→ Reduce furniture count (fewer items)
→ NEVER remove or alter structural elements to make room for staging
→ Prefer fewer, well-placed pieces over a crowded layout

IMMUTABLE ELEMENTS — HARD LOCK BLOCK
────────────────────────────────
IMMUTABLE ELEMENTS — HARD LOCK (NON-NEGOTIABLE)
────────────────────────────────

The following elements are FIXED and must remain visually, geometrically,
materially, and color-accurate to the input image.

You MUST NOT add, remove, replace, restyle, recolor, resize, reposition,
or cover these elements — even partially.

FIXED ARCHITECTURE:
• Walls, ceilings, trims, cornices, skirting boards, baseboards
• Floors and floor finishes (timber, tile, vinyl, concrete, carpet)
• Floor COLOR and MATERIAL must remain identical
• Floor plank direction and tile pattern must remain identical
• Doors, frames, architraves, sliders, tracks
• Windows, frames, glazing, sills

FLOORING IDENTITY LOCK — STRICT

Do NOT change, replace, or upgrade flooring material or flooring type.

The floor must remain the same material and visual style as in the original image
(e.g., tile stays tile, timber stays timber, carpet stays carpet, linoleum stays linoleum).

You may clean or subtly enhance the appearance of the same flooring,
but do not substitute it with a different material or style.

WINDOW TREATMENTS — STRUCTURAL
Curtains, blinds, and rods must remain unchanged.
Treat window treatments as fixed elements.
Do NOT remove, replace, resize, restyle, or reposition them.

LIGHTING & CEILING FIXTURES (ALWAYS FIXED — NEVER MODIFY):
• Pendant lights
• Ceiling light fittings
• Downlights and recessed lights
• Ceiling fans
• Smoke alarms and ceiling sensors
• Exterior wall lights and mounted light fixtures

WALL & BUILDING FIXTURES:
• Heat pumps / HVAC units
• Vents and grilles
• Switches and power outlets
• Thermostats and control panels
• Wall-mounted detectors and alarm panels

BUILT-INS:
• Built-in cabinetry
• Built-in wardrobes
• Built-in shelving
• Kitchen cabinetry and islands
• Benchtops and splashbacks
• Plumbing fixtures (sinks, taps)

EXTERIOR VIEW THROUGH WINDOWS:
• Do NOT change the outside scene
• Do NOT upgrade weather, sky, landscape, or buildings

If any of these elements change → THIS IS A FAILURE.

Goal:
Create a clean, modern, inviting outdoor scene that matches professional NZ
real estate staging.`.trim();
}
