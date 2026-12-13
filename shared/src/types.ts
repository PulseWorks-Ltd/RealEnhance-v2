import type { EnhancedImageCompletionType } from "./completionTypes";
import type {
  EnhancedImageExecutionMode,
  EnhancedImagePersistenceStatus,
  EnhancedImageUserOutcome,
} from "./enhancedImageSemantics";

export interface ReinstateConfig {
  targetType: "window" | "doorway" | "opening" | "auto";
  geometry?: {
    bbox: { x: number; y: number; width: number; height: number };
    confidence?: number;
    openingId?: string;
  };
}

export interface RegionEditJobPayload {
  jobId: JobId;
  userId: UserId;
  imageId: ImageId;
  type: "region-edit";
  sourceJobId?: string;
  parentJobId?: string;
  listingId?: string; // Optional: group multiple images under one listing for usage tracking
  baseVersionId: string;
  sourceStage?: "stage1A" | "stage1B" | "stage2";
  baselineStage?: "stage1A" | "stage1B" | "stage2";
  executionSourceStage?: "original" | "1A" | "1B" | "2" | "retry" | "edit";
  stageUrls?: Record<string, string | null>;
  galleryParentImageId?: string | null;
  mode: "Add" | "Remove" | "Replace" | "Restore" | "Reinstate";
  editIntent?: "add" | "remove" | "replace" | "reinstate";
  editSourceStage?: "stage1A" | "stage1B" | "stage2";
  instruction?: string;
  currentImageUrl?: string;
  baseImageUrl?: string;
  restoreFromUrl?: string;
  reinstateConfig?: ReinstateConfig;
  mask: unknown;
  stage1AReferenceUrl?: string;
  createdAt: string;
}
export type UserId = string;
export type ImageId = string;
export type JobId = string;

export interface UserRecord {
  id: UserId;
  email: string;
  emailVerified?: boolean;
  name?: string; // Legacy full name (kept for backward compatibility)
  firstName?: string;
  lastName?: string;
  passwordHash?: string;  // Optional: undefined for OAuth-only users
  authProvider: "email" | "google" | "both";  // Track authentication method (both = email+password AND Google)
  googleId?: string;  // Optional: Google profile ID for account linking
  credits: number; // DEPRECATED: Kept for backward compatibility, not enforced
  imageIds: ImageId[];
  agencyId?: string | null; // Optional: links user to an agency for usage tracking
  role?: "owner" | "admin" | "member"; // Agency role, defaults to "member"
  isActive?: boolean; // Whether user can log in, defaults to true
  isSystemUser?: boolean;
  creditUsageCount?: number;
  hasSeenWelcome?: boolean;
  hasReceivedSignupCredits?: boolean;
  plan?: "free" | "individual" | "agency"; // Future: plan-based limits
  usageStats?: {
    monthlyImages: number;
    monthlyListings: number;
  };
  // Terms of Service acceptance, recorded when the account is created.
  // Absent for accounts created before acceptance was recorded.
  termsAcceptedVersion?: string;
  termsAcceptedAt?: string; // ISO timestamp
  termsAcceptanceMethod?: TermsAcceptanceMethod;
  createdAt: string;
  updatedAt: string;
}

export type TermsAcceptanceMethod =
  | "email_signup"   // ticked the Terms box on the sign-up form
  | "invite_signup"  // ticked the Terms box when accepting an agency invite
  | "trial_signup"   // ticked the Terms box on the start-trial form
  | "google_signup"; // new account via "Continue with Google", shown the Terms notice beside the button

export interface TermsAcceptance {
  version: string;
  acceptedAt: string; // ISO timestamp
  method: TermsAcceptanceMethod;
}

export interface ImageVersion {
  versionId: string;     // e.g. "v_<uuid>"
  stageLabel: string;    // "1A" | "1B" | "2" | "edit"
  filePath: string;      // where that version output is saved
  createdAt: string;
  note?: string;         // optional description, e.g. "virtual staged"
}

export interface ImageRecord {
  imageId: ImageId;
  ownerUserId: UserId;
  agencyId?: string;     // Agency that owns this image (for retention tracking)

  originalPath: string;  // uploaded source
  roomType?: string;     // "bedroom" | "kitchen" | ...
  sceneType?: string;    // "interior" | "exterior"

  history: ImageVersion[];     // chronological stack of versions
  currentVersionId: string;    // versionId of latest
  createdAt: string;
  updatedAt: string;
}

export type JobStatus = "queued" | "awaiting_payment" | "processing" | "complete" | "cancelled" | "error" | "failed";

/**
 * Declutter mode controls Stage 1B behavior:
 * - "light": Remove clutter/mess only, preserve all main furniture
 * - "stage-ready": Structured retain declutter (preserve anchors, remove secondary items)
 */
export type DeclutterMode = "light" | "stage-ready";

export type RoomType =
  | "bedroom"
  | "living_room"
  | "dining_room"
  | "kitchen"
  | "kitchen_dining"
  | "kitchen_living"
  | "living_dining"
  | "kitchen_living_dining"
  | "study"
  | "office"
  | "bathroom"
  | "bathroom_1"
  | "bathroom_2"
  | "laundry"
  | "garage"
  | "basement"
  | "attic"
  | "hallway"
  | "sunroom"
  | "staircase"
  | "entryway"
  | "closet"
  | "pantry"
  | "outdoor"
  | "other"
  | "unknown"
  | "auto";

export type SceneLabel =
  | "exterior"
  | "living_room"
  | "kitchen"
  | "bathroom"
  | "bedroom"
  | "dining"
  | "twilight"
  | "floorplan"
  | "hallway"
  | "garage"
  | "balcony"
  | "other";

export interface RetryExecutionPlan {
  runStage1A: boolean;
  runStage1B: boolean;
  runStage2: boolean;
  stage2Baseline?: "1A" | "1B" | "original_upload";
  baselineUrl?: string;
  sourceStage?: string;
}

export interface EnhanceJobPayload {
  jobId: JobId;
  userId: UserId;
  imageId: ImageId;
  type: "enhance";
  jobType?: "initial" | "retry" | "edit";
  agencyId?: string | null; // Optional: agency ID for usage billing
  propertyId?: string | null;
  listingId?: string; // Optional: group multiple images under one listing for usage tracking
  manualSceneOverride?: boolean;
  originalFilename?: string; // Human-readable uploaded filename, for forensic/summary logging
  batchTotalJobs?: number; // Total number of jobs in this upload batch (clientBatchId), known upfront at upload time — lets the worker's batch forensic summary wait for the whole batch instead of firing as soon as any one job's activeJobIds count happens to hit zero
  options: {
    declutter: boolean;
    virtualStage: boolean;
    stage2Only?: boolean;
    roomType: RoomType | string;
    sceneType: string | "auto";
    replaceSky?: boolean;  // Sky replacement toggle (auto-enabled for exterior)
    enhanceExteriorSky?: boolean;  // "Enhance Exterior Outlook" checkbox — brightens the exterior visible through windows/doors on interior shots (see stage1A.ts)
    enhanceExteriorDusk?: boolean;  // "Twilight / Dusk Photo" checkbox — converts an exterior daytime shot into a dusk/twilight marketing photo (exterior scenes only, see stage1A.ts)
    stagingStyle?: string;  // Staging style (defaults to standard_listing)
    declutterMode?: DeclutterMode;  // Light declutter or structured-retain declutter
    // Optional tuning controls
    sampling?: {
      temperature?: number;
      topP?: number;
      topK?: number;
    };
    declutterIntensity?: "light" | "standard" | "heavy";
    stagingPreference?: "refresh" | "full";
    manualSceneOverride?: boolean; // Per-image manual scene flag
    scenePrediction?: {  // Client-side scene prediction for SKY_SAFE forcing
      scene: string | null;
      confidence: number;
      reason?: string;
      features?: Record<string, number>;
      source?: string;
    };
  };
  // ✅ Smart Stage-2-only retry mode
  stage2OnlyMode?: {
    enabled: boolean;
    baseStage?: "1A" | "1B";
    base1BUrl?: string;  // URL of Stage-1B output to reuse
    base1AUrl?: string;  // URL of Stage-1A output to reuse when declutter baseline is not required
    sourceStage?: "1A" | "1B-light" | "1B-stage-ready";
    stage1BMode?: "light" | "stage-ready";
  };
  sourceStage?: "original" | "1A" | "1B" | "2" | "stage1A" | "stage1B" | "stage2";
  sourceUrl?: string | null;
  baselineStage?: "stage1A" | "stage1B" | "stage2";
  stageUrls?: Record<string, string | null>;
  executionPlan?: RetryExecutionPlan;
  remoteOriginalUrl?: string; // S3 URL of original if uploaded
  remoteOriginalKey?: string; // S3 key of original if uploaded
  retryType?: string;
  retryInstructions?: string | null;
  retryInstructionHash?: string | null;
  retrySourceStage?: string | null;
  retrySourceUrl?: string | null;
  retrySourceKey?: string | null;
  retryBaselineStage?: string | null;
  retryBaselineUrl?: string | null;
  retryRequestedStages?: Array<"1A" | "1B" | "2">;
  retryStagesToRun?: Array<"1A" | "1B" | "2">;
  retryParentImageId?: string | null;
  galleryParentImageId?: string | null;
  retryParentJobId?: string | null;
  retryClientBatchId?: string | null;
  createdAt: string;
}

export interface EditJobPayload {
  jobId: JobId;
  userId: UserId;
  imageId: ImageId;
  type: "edit";
  jobType?: "edit";
  listingId?: string; // Optional: group multiple images under one listing for usage tracking
  baseVersionId: string;
  mode: "Add" | "Remove" | "Replace" | "Restore" | "Reinstate";
  instruction: string;
  mask: unknown;
  allowStaging?: boolean;
  stagingStyle?: string;
  propertyId?: string;
  sourceImageId?: string;
  createdAt: string;
}

export type AnyJobPayload = EnhanceJobPayload | EditJobPayload | RegionEditJobPayload;

export interface JobRecord {
  jobId: JobId;
  userId: UserId;
  imageId: ImageId;
  type: "enhance" | "edit";
  status: JobStatus;
  errorMessage?: string;

  // Canonical pipeline tracking
  currentStage?: string;          // e.g., "upload-original" | "1A" | "1B" | "2" | "finalizing"
  finalStage?: string;            // stage that produced the final output ("1A" | "1B" | "2")
  resultStage?: string;           // alias for finalStage (legacy compatibility)
  resultUrl?: string | null;      // final public URL when complete
  originalUrl?: string | null;    // published original URL for before/after
  stageUrls?: Record<string, string | null>; // per-stage URLs surfaced mid-pipeline
  latestEditUrl?: string | null;
  editLatestUrl?: string | null;
  editLatestJobId?: string | null;
  latestRetryUrl?: string | null;
  retryLatestUrl?: string | null;
  retryLatestJobId?: string | null;
  editOutputs?: string[];
  retryOutputs?: string[];
  attempts?: { current?: number; max?: number };
  retryReason?: string | null;
  fallbackUsed?: string | null;   // e.g., "light_declutter_backstop"

  // Validation summary surfaced to UI (non-sensitive)
  validation?: {
    hardFail?: boolean;
    warnings?: string[];
    normalized?: boolean;
    modeConfigured?: string;
    modeEffective?: string;
    blockingEnabled?: boolean;
    blockedStage?: string;
    fallbackStage?: string | null;
    note?: string | null;
  };

  /** Which stage was blocked by validators (if any) */
  blockedStage?: string | null;
  /** Which stage we fell back to when a later stage was blocked */
  fallbackStage?: string | null;
  /** Human-friendly validation note for display */
  validationNote?: string | null;

  // enhancement results:
  stageOutputs?: {
    "1A"?: string;
    "1B"?: string;
    "2"?: string;
  };

  // edit results:
  resultVersionId?: string;

  // auxiliary metadata (e.g., scene classification)
  meta?: {
    scene?: { label: SceneLabel; confidence: number };
    /** Room type inferred by worker (model + heuristics). Never overwrites user choice. */
    roomTypeDetected?: string;
    /** User selected / requested room type (authoritative for prompts & staging). */
    roomType?: string;
    [k: string]: any;
  };

  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// ENHANCED IMAGES HISTORY - Quota-Bound Retention
// ============================================================================

/**
 * Enhancement attempt audit record (INTERNAL USE ONLY)
 * Provides full traceability from stored images back to validator decisions.
 * NEVER expose validator details to users.
 */
export interface EnhancementAttempt {
  attemptId: string; // UUID
  jobId: JobId;
  stage: 'stage12' | 'stage2' | 'edit' | 'region_edit';
  attemptNumber: number;

  // Model & prompt tracking
  modelUsed?: string; // e.g., "gemini-2.5-flash"
  promptVersion?: string; // e.g., "v2.1" or hash

  // Validator results (INTERNAL ONLY)
  validatorPassed?: boolean;
  validatorSummaryInternal?: Record<string, any>; // scores, warnings, structural checks

  // Traceability
  traceId: string; // correlates with worker logs

  createdAt: string;
}

/**
 * Enhanced image record with quota-bound retention
 * Retention window: up to 3 months of plan allowance (monthly_included_images * 3)
 * Oldest images expire first (FIFO)
 */
export interface EnhancedImage {
  id: string; // UUID

  // Ownership & scoping
  agencyId: string;
  userId: UserId;
  jobId: JobId;
  propertyId?: string | null;
  parentImageId?: string | null;
  source?: 'stage2' | 'region-edit' | 'adjust';

  // Stage completion tracking
  stagesCompleted: string[]; // e.g., ['1A', '1B', '2'] or ['1A', '2']
  completionType?: EnhancedImageCompletionType;
  userOutcome?: EnhancedImageUserOutcome;
  executionMode?: EnhancedImageExecutionMode;
  persistenceStatus?: EnhancedImagePersistenceStatus;

  // Storage
  storageKey: string; // S3 key
  publicUrl: string; // Full public URL
  thumbnailUrl?: string; // Optional thumbnail
  originalUrl?: string | null; // Signed original URL (nullable)
  originalS3Key?: string | null; // S3 key for original
  enhancedS3Key?: string | null; // S3 key for enhanced (final)
  thumbS3Key?: string | null; // S3 key for thumbnail

  // File metadata
  sizeBytes?: number;
  contentType?: string;

  // Retention & expiry
  isExpired: boolean;
  expiresAt?: string; // Computed based on retention policy

  // Audit & traceability (NEVER expose validator details to users)
  auditRef: string; // Short human-friendly reference (e.g., "RE-7F3K9Q")
  traceId: string; // Correlates with worker logs
  stage12AttemptId?: string; // UUID reference
  stage2AttemptId?: string; // UUID reference

  createdAt: string;
  updatedAt: string;
}

/**
 * Enhanced image list item (for API responses)
 * Excludes sensitive audit data
 */
export interface EnhancedImageListItem {
  id: string;
  jobId: string;
  thumbnailUrl: string;
  publicUrl: string;
  originalUrl?: string | null;
  stagesCompleted: string[];
  completionType?: EnhancedImageCompletionType;
  userOutcome?: EnhancedImageUserOutcome;
  executionMode?: EnhancedImageExecutionMode;
  persistenceStatus?: EnhancedImagePersistenceStatus;
  createdAt: string;
  auditRef: string; // May be shown to users as generic "Support reference"
  propertyId?: string | null;
  parentImageId?: string | null;
  source?: 'stage2' | 'region-edit' | 'adjust';
  versionCount?: number;
}

export interface PropertyFolder {
  id: string;
  address: string;
  normalizedAddress: string;
  images: EnhancedImageListItem[];
}

export interface EnhancedImageGalleryResponse {
  properties: PropertyFolder[];
  unassignedImages: EnhancedImageListItem[];
  total: number;
  images?: EnhancedImageListItem[];
}
