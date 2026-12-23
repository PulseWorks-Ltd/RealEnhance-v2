// Must stay first: puts every log message on one line, drops routine detail
// and masks secrets, to stay inside the log host's rate limit (see logTrim.ts).
import "./utils/logTrim";
import { GEMINI_STRONG_TEXT_MODEL, auditModelEnvVars } from "./ai/modelDefaults";
import type { ComplianceVerdict } from "./ai/compliance";
import { Worker, Job } from "bullmq";
import { Queue, QueueEvents } from "bullmq";
import * as BullMQ from "bullmq";
import { JOB_QUEUE_NAME } from "@realenhance/shared/constants";
import { ENHANCED_IMAGE_COMPLETION_TYPES } from "@realenhance/shared/completionTypes";
import {
  ENHANCED_IMAGE_EXECUTION_MODES,
  ENHANCED_IMAGE_PERSISTENCE_STATUSES,
  ENHANCED_IMAGE_USER_OUTCOMES,
} from "@realenhance/shared/enhancedImageSemantics";
import {
  AnyJobPayload,
  EnhanceJobPayload,
  EditJobPayload,
  RegionEditJobPayload
} from "@realenhance/shared/types";
import { deliveredImageCharge, evaluateFairShare, markJobFinished, markJobStarted } from "@realenhance/shared";

import fs from "fs";
import path from "path";
import sharp from "sharp";
import { randomUUID, createHash } from "crypto";

import { runStage1A } from "./pipeline/stage1A";
import type { Stage1AAnalysis } from "./pipeline/stage1A";
import { runStage1B } from "./pipeline/stage1B";
import { planStage2Layout, type Stage2LayoutPlan } from "./pipeline/layoutPlanner";
import { clearWallVisibilityCacheForJob, shouldUseAnchorLockedLayoutPlanning } from "./pipeline/anchorLockedStaging";
import { evaluateStage1BSourceStageInvariant } from "./pipeline/routingInvariants";
import {
  isStage2RetryableGenerationError,
  runGeminiStructuralReviewPro,
  resolveStage2MaxAttempts,
  resolveStage2Model,
  runStage2,
  runStage2GenerationAttempt,
  roomBriefStyleFor,
} from "./pipeline/stage2";
import { classifyStructuralFailure, type StructuralFailureType } from "./pipeline/structuralRetryHelpers";
import {
  isOpeningEscalationCandidate as isOpeningEscalationCandidateShared,
  shouldApplyOpeningOcclusionGuard as shouldApplyOpeningOcclusionGuardShared,
  isEligibleForOpeningOcclusionDowngrade,
} from "./validators/openingOcclusionGuard";
import { classifyStructuralConsensusCase } from "./pipeline/stage2StructuralConsensusBackstop";
import { computeStructuralEdgeMask } from "./validators/structuralMask";
import { applyEdit } from "./pipeline/editApply";
import type { EditContext } from "./pipeline/prompts";
import { preprocessToCanonical } from "./pipeline/preprocess";

import {
  detectSceneFromImage,
  determineSkyMode,
  logSceneOnnxStartupStatus,
  type SkyModeResult,
} from "./ai/scene-detector";
import {
  analyzeExteriorEnvironment,
  determineLightingDecision,
  type GeminiEnvironmentResult,
  type LightingDecision,
} from "./ai/exteriorEnvironmentAnalyzer";
import { applyExteriorRelighting } from "./ai/exteriorRelighting";
import { applyExteriorColourFinish, exteriorColourFinishEnabled } from "./ai/exteriorColourFinish";
import { detectRoomType } from "./ai/room-detector";
import { classifyScene } from "./validators/scene-classifier";
import {
  detectFurniture,
  type FurnitureDetectionResult,
  deriveRoomState,
  isFurnitureDetectionSuccess,
  resolveFurnishedGateDecision,
} from "./ai/furnitureDetector";
import { runFurnitureDetectionSafe } from "./ai/runFurnitureDetectionSafe";
import { isRoomEmpty } from "./vision/isRoomEmpty";
import { startFurniturePrecheckWorker } from "./precheck/furniturePrecheck";
import { buildLayoutContext, type LayoutContextResult } from "./ai/layoutPlanner";
import { roomBriefEnabled, startRoomBriefPrefetch, roomGetsNoStaging, noStagingMessage } from "./pipeline/roomBrief";

import {
  updateJob,
  getJob,
  pushImageVersion,
  readImageRecord,
  getVersionPath,
  getOriginalPath
} from "./utils/persist";
import { setVersionPublicUrl } from "./utils/persist";
import { recordEnhancedImage } from "../../shared/src/imageHistory";
import { recordEnhancedImageRedis } from "@realenhance/shared";
import { resolveStageUrl, mergeStageUrls, normalizeStageUrls } from "@realenhance/shared/stageUrlResolver";
import { getJobMetadata, saveJobMetadata, JOB_META_TTL_PROCESSING_SECONDS, JOB_META_TTL_HISTORY_SECONDS, computeFallbackVersionKey } from "@realenhance/shared/imageStore";
import { getRedis } from "@realenhance/shared/redisClient.js";
import type { JobOwnershipMetadata } from "@realenhance/shared";
import { acquireJobProcessingLock, releaseJobProcessingLock } from "./utils/jobProcessingLock";
import { getGeminiClient } from "./ai/gemini";
import { checkCompliance } from "./ai/compliance";
import { logEvent as logPipelineContextEvent, logGeminiUsage } from "./ai/usageTelemetry";
import { toBase64, siblingOutPath, logImageContentHash } from "./utils/images";
import { isCancelled } from "./utils/cancel";
import { getStagingProfile } from "./utils/groups";
import { publishImage, publishThumbnailVariant, type PublishResult } from "./utils/publish";
import { createDebugSignedUrl, isDebugImageUrlLoggingEnabled, logBaselineImageUrl, trackDebugUpload, flushDebugUploads, maskedDebugSaver, readMaskedDebugText } from "./utils/debugImageUrls";
import { loadReusablePlan, lessonsFromFailedJob } from "./pipeline/roomBriefReuse";
import {
  runMaskedStage2Job,
  doorsFromStructuralBaseline,
  maskedStage2Enabled,
  maskedStage2DebugUploadEnabled,
} from "./pipeline/stage2Masked/pipeline";
import { MAX_RESTAGES as MASKED_STAGE2_MAX_RESTAGES } from "./pipeline/stage2Masked/core";
import { EXTRA_RESTAGES as MASKED_STAGE2_EXTRA_RESTAGES, REPLAN_ON_REPEAT } from "./pipeline/stage2Masked/pipeline";
import { remapBaselineForCrop } from "./pipeline/stage2Masked/nearWallStrip";
import { downloadToTemp } from "./utils/remote";
import { isTerminalStatus, safeWriteJobStatus } from "./utils/statusUtils";
import { canMarkJobComplete, logCompletionGuard } from "./utils/completionGuard";
import { checkStageOutput } from "./utils/stageOutputGuard";
import { runStructuralCheck } from "./validators/structureValidatorClient";
import { getLocalValidatorMode, getGeminiValidatorMode, isGeminiBlockingEnabled, logValidationModes } from "./validators/validationModes";
import { validateStage1BStructure } from "./validators/geminiSemanticValidator";
import {
  runUnifiedValidation,
  logUnifiedValidationCompact,
  shouldInjectEvidence,
  type UnifiedValidationResult,
  type AdvisoryObservation,
} from "./validators/runValidation";
import { runStage1BUnifiedGate } from "./validators/stage1BUnifiedGate";
import { getStage2ValidationModeFromPromptMode } from "./validators/stage2ValidationMode";
import { shouldRetry as evidenceShouldRetry, classifyRisk, type ValidationEvidence } from "./validators/validationEvidence";
import { isEvidenceGatingEnabledForJob } from "./validators/evidenceGating";
import { isJobFailedFinal } from "./validators/stageRetryManager";
import {
  STAGE1B_OPENING_DELTA_STRUCTURAL_THRESHOLD,
  STAGE1B_NEW_WALL_RATIO_STRUCTURAL_THRESHOLD,
  hasStage1BStructuralSignal,
  isStage1BMinorReconstructionSignal,
} from "./validators/stageAwareConfig";
import { computeOpeningGeometrySignal } from "./validators/signalMetrics";
import { runSemanticStructureValidator } from "./validators/semanticStructureValidator";
import { runMaskedEdgeValidator } from "./validators/maskedEdgeValidator";
import { runUnifiedValidator, type Stage2LocalSignals } from "./validators/unifiedValidator";
import { detectCurtainRail } from "./validators/curtainRailDetector";
import {
  detectRelocation,
  extractStructuralBaseline,
  validateOpeningPreservation,
  type StructuralBaseline,
} from "./validators/openingPreservationValidator";
import { runEditOpeningsValidator } from "./validators/editOpeningsValidator";
import { pool as workerDbPool } from "./db/index";
import {
  classifyIssueTier,
  CRITICAL_ISSUES,
  ISSUE_TYPES,
  normalizeReason,
  type StructuredIssue,
  type ValidationIssueTier,
  type ValidationIssueType,
} from "./validators/issueTypes";
const STAGE1B_MAX_ATTEMPTS = Math.max(1, Number(process.env.STAGE1B_MAX_ATTEMPTS || 2));
const POST_1B_TIMEOUT_MS = 3000;
const GEMINI_CONFIRM_MAX_RETRIES = Math.max(0, Number(process.env.GEMINI_CONFIRM_MAX_RETRIES || 2));
const MAX_STAGE_RUNTIME_MS = Number(process.env.MAX_STAGE_RUNTIME_MS || 300000);
const SIGN_ALL_STAGE_OUTPUTS_ENABLED = isDebugImageUrlLoggingEnabled();
const STAGE_OUTPUT_SIGNED_URL_TTL_SECONDS = Math.max(
  1,
  Number(process.env.STAGE_OUTPUT_SIGNED_URL_TTL_SECONDS || 86400)
);
const VALIDATOR_LOGS_FOCUS = process.env.VALIDATOR_LOGS_FOCUS === "1";
const PRODUCTION_LOG_MODE = process.env.PRODUCTION_LOG_MODE === "true";
const VALIDATOR_AUDIT_ENABLED = process.env.VALIDATOR_AUDIT === "1";
const STAGE2_ANCHOR_PLANNER_ENABLED = String(process.env.STAGE2_ANCHOR_PLANNER_ENABLED || "1") !== "0";
const STAGE2_ANCHOR_MIN_CONFIDENCE = Number(process.env.STAGE2_ANCHOR_MIN_CONFIDENCE || 0.7);
const DELIVERY_EXPORT_UPSCALE_ENABLED = String(process.env.DELIVERY_EXPORT_UPSCALE_ENABLED ?? "true").toLowerCase() !== "false";
const DELIVERY_EXPORT_ENHANCE_ENABLED = String(process.env.DELIVERY_EXPORT_ENHANCE_ENABLED ?? "true").toLowerCase() !== "false";
const DELIVERY_EXPORT_MIN_LONG_SIDE = Math.max(1024, Number(process.env.DELIVERY_EXPORT_MIN_LONG_SIDE || 2048));
const DELIVERY_EXPORT_JPEG_QUALITY = Math.max(85, Math.min(95, Number(process.env.DELIVERY_EXPORT_JPEG_QUALITY || 95)));
const DELIVERY_EXPORT_SHARPEN_STRENGTH = Math.max(0.4, Math.min(2.0, Number(process.env.DELIVERY_EXPORT_SHARPEN_STRENGTH || 1.04)));
const DELIVERY_EXPORT_GAMMA = Math.max(0.95, Math.min(1.1, Number(process.env.DELIVERY_EXPORT_GAMMA || 1.03)));
// Image-quality fix (2026-09-18): read fresh per call (not module-level, unlike
// the DELIVERY_EXPORT_* consts above) purely so a same-process verification
// script can compare variants without respawning — production behavior is
// identical either way since these env vars don't change at runtime.
function getDeliveryExportSharpenTuning() {
  return {
    sharpenM2Upscaled: Math.max(0.2, Math.min(2.0, Number(process.env.DELIVERY_EXPORT_SHARPEN_M2_UPSCALED || 0.8))),
    sharpenM2Native: Math.max(0.2, Math.min(2.0, Number(process.env.DELIVERY_EXPORT_SHARPEN_M2_NATIVE || 2.0))),
    preResizeDenoiseEnabled: String(process.env.DELIVERY_EXPORT_PRE_RESIZE_DENOISE_ENABLED ?? "true").toLowerCase() !== "false",
  };
}
const STRUCTURAL_INVARIANT_MODEL = String(process.env.STRUCTURAL_INVARIANT_MODEL || GEMINI_STRONG_TEXT_MODEL);
// SINGLE-AUTHORITY: composite local validator always blocks
const COMPOSITE_LOCAL_VALIDATOR_FAIL_MODE: "log" | "block" = "block";
// This flag now governs ONLY the Stage 1B pre-flight use of
// runGeminiStructuralReviewPro (evaluateStage1BLightPolicy) — a genuinely
// non-redundant check: is Stage 1B's own output (the image Stage 2 is
// about to use as its input) structurally sound, BEFORE Stage 2 spends a
// generation attempt on a possibly-corrupted base image. Default restored
// to "true" (2026-08-28) for that reason.
//
// The SEPARATE end-of-Stage-2 use of this same underlying function —
// re-checking the final staged output for structural identity AFTER the
// split/specialist validators already passed it — was removed entirely,
// not just flag-gated (see the Stage 2 final-pre-publish-gate block further
// down, now a permanent pass-through). That one was a single, holistic
// Gemini PASS/FAIL judgment with no structured describe-then-classify step
// — architecturally the same "v1" pattern occlusionVsRemovalCheck.ts's own
// header documents as unstable and was specifically rebuilt away from —
// and its entire checklist (wall positions, room proportions, opening
// count/placement, closets, built-ins, camera viewpoint) duplicated what
// the split validators already check, more granularly and more reliably,
// against the same original baseline. It also failed CLOSED on any JSON
// parse error, meaning a response hiccup unrelated to the actual image
// could present as a structural violation. Real confirmed case: a job's
// attempt 1 was rejected in production while every split validator AND a
// fresh re-run of this exact gate both passed cleanly against the same
// images — redundant risk at that specific point, with no unique
// protective value there. The Stage 1B pre-flight use above doesn't share
// that redundancy (nothing else validates 1B's output before Stage 2 uses
// it), which is why it's kept.
const ENABLE_FINAL_STRUCTURAL_REVIEW = String(process.env.ENABLE_FINAL_STRUCTURAL_REVIEW ?? "true").toLowerCase() !== "false";
const STAGE1B_BLANK_STDDEV_MAX = Math.max(
  0.01,
  Number(process.env.STAGE1B_BLANK_STDDEV_MAX || 0.35)
);
const STAGE1B_BLANK_RANGE_MAX = Math.max(
  0,
  Number(process.env.STAGE1B_BLANK_RANGE_MAX || 4)
);
const EXTERIOR_DECLUTTER_CONFIDENCE_THRESHOLD = Math.max(
  0,
  Math.min(1, Number(process.env.EXTERIOR_DECLUTTER_CONFIDENCE_THRESHOLD || 0.75))
);
const EXTERIOR_DECLUTTER_ITEM_CONFIDENCE_MIN = Math.max(
  0,
  Math.min(1, Number(process.env.EXTERIOR_DECLUTTER_ITEM_CONFIDENCE_MIN || 0.6))
);
const EXTERIOR_DECLUTTER_FALLBACK_OBJECT_COUNT_THRESHOLD = Math.max(
  1,
  Math.floor(Number(process.env.EXTERIOR_DECLUTTER_FALLBACK_OBJECT_COUNT_THRESHOLD || 14))
);
const EXTERIOR_DECLUTTER_FALLBACK_EDGE_DENSITY_THRESHOLD = Math.max(
  0,
  Math.min(1, Number(process.env.EXTERIOR_DECLUTTER_FALLBACK_EDGE_DENSITY_THRESHOLD || 0.58))
);
const EXTERIOR_DECLUTTER_FALLBACK_COLOR_VARIANCE_THRESHOLD = Math.max(
  0,
  Math.min(1, Number(process.env.EXTERIOR_DECLUTTER_FALLBACK_COLOR_VARIANCE_THRESHOLD || 0.62))
);
const INTERIOR_SKIP_STAGE1B_MAX_EXCESS_FURNITURE = (() => {
  const configured = Number(process.env.INTERIOR_SKIP_STAGE1B_MAX_EXCESS_FURNITURE || 1);
  return Number.isFinite(configured) ? Math.max(0, Math.floor(configured)) : 1;
})();
const ALLOWED_EXTERIOR_DECLUTTER_TYPES = new Set([
  "bicycle",
  "scooter",
  "ladder",
  "tools",
  "wheelbarrow",
  "hose",
  "sprinkler",
  "extension_cord",
  "bucket",
  "bin",
  "trash",
  "loose_chair",
  "loose_table",
  "building_material",
  "debris",
]);
import { analyzeEnvelopeOpeningRelation } from "./validators/envelopeArbitration";
import type { StructuralSignal } from "./validators/structuralSignal";
import { deduplicateSignals } from "./validators/structuralSignal";
import { canStage, logStagingBlocked, type SceneType } from "../../shared/staging-guard";
import type { StructuralInvariantViolationType } from "./validators/structuralInvariantDecision";
import { vLog, nLog, vDetailLog, isValidationFocusMode, logIfNotFocusMode } from "./logger";
import {
  VALIDATOR_FOCUS,
  STRUCTURAL_SIGNALS_MODE,
  STRUCTURAL_SIGNALS_ACTIVE,
  STAGE2_ENABLE_ISSUETYPE_HARDFAIL,
  LOCAL_VALIDATOR_TIER,
  LocalValidatorTier,
} from "./config";
import { createTempTracker, type TempTracker } from "./utils/tempTracker";
import { cleanupTempFiles } from "./utils/sharp-utils";
import { recordEnhanceBundleUsage, recordEditUsage, recordRegionEditUsage } from "./utils/usageTracking";
import { finalizeReservationFromWorker, startStaleCommittedReservationSweepLoop } from "./utils/reservations.js";
import { recordEnhancedImage as recordEnhancedImageHistory } from "./db/enhancedImages.js";
import { generateAuditRef, generateTraceId } from "./utils/audit.js";
import {
  startMemoryTracking,
  endMemoryTracking,
  updatePeakMemory,
  isMemoryCritical,
  forceGC,
  beginMemoryPhase,
  endMemoryPhase,
  markMemoryPhasePeak,
  trackJobImage,
  getJobResourceSnapshot,
} from "./utils/memory-monitor.js";
import { VALIDATION_FOCUS_MODE } from "./utils/logFocus";
import { buildRetryMeta, type RetryMeta } from "./utils/retryMeta";
import { finalizeImageChargeFromWorker, startBillingFinalizationRetryLoop } from "./utils/billingFinalization.js";
import { applyFinalBlackEdgeGuard, assertNoDarkBorder, detectBlackCornerArtifact } from "./utils/finalBlackEdgeGuard";
import { buildStructuralConstraintBlock } from "./utils/structuralConstraintBuilder";
import { normalizeMaskBase64, normalizeMaskBufferToPng } from "./utils/mask";

type CachedFurnitureDetectionResult = FurnitureDetectionResult | null;

function getFurnitureDetectionCacheKey(params: {
  imagePath: string;
  sceneType?: "interior" | "exterior";
}): string {
  return `${path.resolve(params.imagePath)}::${params.sceneType === "exterior" ? "exterior" : "interior"}`;
}

async function runFurnitureDetectionOnce(params: {
  payload: EnhanceJobPayload;
  imagePath: string;
  detectorCache: Map<string, CachedFurnitureDetectionResult>;
  detectorCacheStats: { requests: number; hits: number };
  sceneType?: "interior" | "exterior";
  timeoutMs?: number;
  startedEvent: string;
  startedFields?: Record<string, any>;
}): Promise<CachedFurnitureDetectionResult> {
  const detectorStartedAtMs = Date.now();
  params.detectorCacheStats.requests += 1;
  const cacheKey = getFurnitureDetectionCacheKey({
    imagePath: params.imagePath,
    sceneType: params.sceneType,
  });
  const cached = params.detectorCache.get(cacheKey);
  if (cached !== undefined) {
    params.detectorCacheStats.hits += 1;
    logger.info("DETECTOR_CACHE_HIT", jobLogContext(params.payload, {
      event: "DETECTOR_CACHE_HIT",
      detector: "furniture",
      sceneType: params.sceneType === "exterior" ? "exterior" : "interior",
      sourceEvent: params.startedEvent,
      imagePath: path.basename(params.imagePath),
    }));
    return cached;
  }

  const response = await runFurnitureDetectionSafe({
    imagePath: params.imagePath,
    sceneType: params.sceneType,
    timeoutMs: params.timeoutMs,
    logContext: {
      jobId: String(params.payload.jobId || ""),
      imageId: String(params.payload.imageId || ""),
      sourceEvent: params.startedEvent,
      startedFields: {
        detector: "furniture",
        sceneType: params.sceneType === "exterior" ? "exterior" : "interior",
        ...(params.startedFields || {}),
      },
      extra: {
        detector: "furniture",
        sourceEvent: params.startedEvent,
      },
    },
  });

  if (response.source === "cache_hit" || response.source === "inflight_join") {
    params.detectorCacheStats.hits += 1;
  }

  const detectorLatencyMs = Math.max(0, Date.now() - detectorStartedAtMs);
  const resultWithMeta = response.result && typeof response.result === "object"
    ? ({ ...response.result, detectorLatencyMs } as FurnitureDetectionResult)
    : response.result;

  if (response.result?.status === "success") {
    const detectorConfidence = typeof response.result.confidence === "number"
      ? response.result.confidence
      : null;
    if (detectorConfidence !== null && detectorConfidence < 0.65) {
      logger.warn("FURNITURE_DETECTOR_LOW_CONFIDENCE", jobLogContext(params.payload, {
        event: "FURNITURE_DETECTOR_LOW_CONFIDENCE",
        detector: "furniture",
        detectorLatencyMs,
        detectorConfidence,
        fallbackReason: "low_confidence",
        fallbackSource: "detector_runtime",
        stage1BForcedByFallback: null,
      }));
    }
  }

  params.detectorCache.set(cacheKey, resultWithMeta);
  return resultWithMeta;
}

const FINAL_BLACK_EDGE_GUARD_ENABLED = String(process.env.FINAL_BLACK_EDGE_GUARD || "").toLowerCase() === "true";
const STAGE1A_MAX_ATTEMPTS = Math.max(1, Number(process.env.STAGE1A_MAX_ATTEMPTS || 3));
const FREE_RETRY_LIMIT = Math.max(0, Number(process.env.FREE_RETRY_LIMIT || 1));
const FREE_COUNTER_TTL_SECONDS = Math.max(24 * 60 * 60, Number(process.env.FREE_COUNTER_TTL_SECONDS || 180 * 24 * 60 * 60));
const LOCAL_VALIDATORS_FULL = LOCAL_VALIDATOR_TIER === LocalValidatorTier.FULL;
// Temporary hard-disable until fairness flow is redesigned for BullMQ active-claim semantics.
const FAIR_SCHEDULER_ENABLED = false;
const logger = console;

const FINAL_POLISH_BLUR_EDGE_THRESHOLD = 15;

function clampFinalPolish(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

async function computeFinalPolishEdgeDensity(input: Buffer): Promise<number> {
  const kernel = {
    width: 3,
    height: 3,
    kernel: [
      0, 1, 0,
      1, -4, 1,
      0, 1, 0,
    ],
  };

  const { data } = await sharp(input)
    .rotate()
    .removeAlpha()
    .greyscale()
    .resize(512, 512, { fit: "inside", withoutEnlargement: true })
    .convolve(kernel)
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (!data.length) {
    return 0;
  }

  let mean = 0;
  for (let index = 0; index < data.length; index += 1) {
    mean += data[index] ?? 0;
  }
  mean /= data.length;

  let variance = 0;
  for (let index = 0; index < data.length; index += 1) {
    const diff = (data[index] ?? 0) - mean;
    variance += diff * diff;
  }
  variance /= data.length;

  return Number(variance.toFixed(3));
}

async function inferFinalPolishSceneType(input: Buffer): Promise<"interior" | "exterior"> {
  const { data, info } = await sharp(input)
    .rotate()
    .removeAlpha()
    .resize(256, 256, { fit: "inside", withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width || 0;
  const height = info.height || 0;
  const channels = info.channels || 3;
  if (!width || !height || channels < 3) {
    return "interior";
  }

  const pixelCount = width * height;
  let skyLike = 0;
  let greenLike = 0;

  for (let pixelIndex = 0; pixelIndex < pixelCount; pixelIndex += 1) {
    const channelIndex = pixelIndex * channels;
    const red = data[channelIndex] ?? 0;
    const green = data[channelIndex + 1] ?? 0;
    const blue = data[channelIndex + 2] ?? 0;
    const luma = (red + green + blue) / 3;

    if (luma > 110 && blue > green + 10 && blue > red + 18) {
      skyLike += 1;
    }
    if (green > 72 && green > red + 10 && green > blue + 8) {
      greenLike += 1;
    }
  }

  const exteriorSignal = (skyLike + greenLike) / Math.max(1, pixelCount);
  return exteriorSignal >= 0.16 ? "exterior" : "interior";
}

async function analyzeFinalPresentationPolish(input: Buffer): Promise<Stage1AAnalysis> {
  const image = sharp(input).rotate().removeAlpha();
  const stats = await image.clone().greyscale().stats();
  const lumMean = Number((stats.channels[0]?.mean || 0).toFixed(2));
  const lumStdev = Number((stats.channels[0]?.stdev || 0).toFixed(2));
  const edgeDensity = await computeFinalPolishEdgeDensity(input);
  const sceneType = await inferFinalPolishSceneType(input);
  const isExterior = sceneType === "exterior";
  const isBlurry = edgeDensity < FINAL_POLISH_BLUR_EDGE_THRESHOLD;

  return {
    lumMean,
    lumStdev,
    edgeDensity,
    isExterior,
    isBlurry,
    sceneType,
  };
}

async function applyFinalPresentationPolish(buffer: Buffer, analysis: Stage1AAnalysis): Promise<Buffer> {
  const luminanceMean = analysis.lumMean;
  const luminanceStdev = analysis.lumStdev;
  const isExterior = analysis.isExterior;

  let brightnessLift = luminanceMean < 110
    ? clampFinalPolish((110 - luminanceMean) / 110, 0, 0.35)
    : 0;

  if (luminanceMean > 200) {
    brightnessLift = 0;
  }

  let contrastBoost = luminanceStdev < 55
    ? clampFinalPolish((55 - luminanceStdev) / 55, 0, 0.25)
    : 0;

  if (analysis.edgeDensity < FINAL_POLISH_BLUR_EDGE_THRESHOLD && luminanceStdev < 35) {
    contrastBoost *= 0.5;
  }

  const saturationBoost = isExterior ? 0.08 : 0.04;

  nLog("[Stage2 Polish]", {
    luminanceMean,
    luminanceStdev,
    brightnessLift,
    contrastBoost,
    saturationBoost,
    isExterior,
  });

  let pipeline = sharp(buffer).rotate();

  if (brightnessLift > 0.05) {
    pipeline = pipeline.gamma(1 + brightnessLift * 0.4);
  }

  if (contrastBoost > 0.05) {
    const scale = 1 + (contrastBoost * 0.2);
    const offset = -(128 * (scale - 1));
    pipeline = pipeline.linear(scale, offset);
  }

  pipeline = pipeline.modulate({
    saturation: 1 + (isExterior ? saturationBoost + 0.03 : saturationBoost),
  });

  return pipeline.withMetadata().jpeg({
    quality: DELIVERY_EXPORT_JPEG_QUALITY,
    chromaSubsampling: "4:4:4",
    mozjpeg: true,
  }).toBuffer();
}

function jobLogContext(job: any, extra: Record<string, any> = {}) {
  const source = (job && typeof job === "object" && "data" in job ? (job as any).data : job) || {};
  const fallbackImageName =
    source?.fileName ||
    source?.name ||
    source?.label ||
    source?.originalFilename ||
    source?.imageId ||
    "unknown";

  return {
    jobId: String(source?.jobId || (job as any)?.id || "unknown"),
    imageName: source?.input?.fileName || source?.input?.name || fallbackImageName,
    stage: source?.stage || source?.currentStage || "unknown",
    ...extra,
  };
}

function logJobErrorAndThrow(job: any, reason: string, extra: Record<string, any> = {}): never {
  logger.error("JOB_ERROR", jobLogContext(job, {
    event: "JOB_ERROR",
    reason,
    ...extra,
  }));
  throw new Error(reason);
}

function shouldLog(eventType?: string): boolean {
  // This allowlist is the "key information and summaries" tier — enforced
  // only under PRODUCTION_LOG_MODE=true (the top verbosity tier).
  // VALIDATOR_LOGS_FOCUS (the middle tier) suppresses specialist-validator
  // detail elsewhere (nLog/vDetailLog) but leaves these lifecycle/summary
  // events alone.
  if (!PRODUCTION_LOG_MODE) return true;

  const allowedEvents = new Set([
    "SYSTEM_START",
    "SYSTEM_ERROR",
    "UNHANDLED_EXCEPTION",
    "PIPELINE_START",
    "SOURCE_RESOLVED",
    "AWS_S3_FAILURE",
    "MODEL_FAILURE",
    "FATAL_RETRY_EXHAUSTION",
    "STAGE_OUTPUT_SIGNED",
    "VALIDATION_RESULT",
    "STAGE_RETRY",
    "JOB_ATTEMPT_SUMMARY",
  ]);

  return eventType ? allowedEvents.has(eventType) : false;
}

function logEvent(eventType: string, payload: Record<string, any> = {}) {
  if (!shouldLog(eventType)) return;
  console.log(JSON.stringify({ event: eventType, ...payload }));
}

function logStructured(event: string, payload: Record<string, any>) {
  try {
    logEvent(event, payload);
  } catch (err) {
    if (!PRODUCTION_LOG_MODE) {
      nLog("[STRUCTURED_LOG_ERROR]", {
        event,
        error: (err as any)?.message || String(err),
      });
    }
    console.error("[SYSTEM_ERROR] structured log failure", err);
  }
}

type ForensicAttemptEntry = {
  attemptNumber: number;
  pipelineStage: "1A" | "2";
  model: string;
  retryReason: string;
  retryTrigger: string;
  validatorWarnings: string[];
  decisionSource: "local" | "gemini" | "consensus" | "specialist";
  compositeDecision: string;
  geminiConfirmation: boolean;
  geminiResult: "pass" | "fail";
  candidateUrl: string | null;
  outputUrl: string | null;
  artifactUrls: string[];
};

type ForensicJobEntry = {
  jobId: string;
  imageName: string;
  stagingStyle: string;
  uploadUrl: string | null;
  stage1AUrl: string | null;
  attempts: ForensicAttemptEntry[];
  finalStatus: string;
  warningsCount: number;
  hardFail: boolean;
  completionGuard: string;
  finalOutputUrl: string | null;
};

type ForensicBatchState = {
  batchId: string;
  jobs: Map<string, ForensicJobEntry>;
  activeJobIds: Set<string>;
  // Total jobs expected in this batch, known upfront from the upload
  // request (payload.batchTotalJobs — stamped server-side, since the
  // upload handler knows exactly how many files were submitted together).
  // Real production incident (2026-08-24): without this, activeJobIds
  // grows lazily as each job happens to START processing rather than all
  // at once when the batch is known, so a fast job could drop the active
  // count to zero and fire the summary before slower jobs in the SAME
  // batch had even registered — one real 6-job batch produced 4 separate,
  // partial summaries instead of one complete one. null when unknown
  // (e.g. legacy/manual-retry jobs with no batch context) — falls back to
  // the original activeJobIds-only completion check in that case.
  expectedTotal: number | null;
  // Grace-window timer used when expectedTotal is known but not yet fully
  // registered (batch.jobs.size < expectedTotal) at the moment
  // activeJobIds drains to zero — e.g. under WORKER_CONCURRENCY < batch
  // size, later jobs haven't started yet, or (rarer) a job never reached
  // the worker at all. Cleared/reset on every finalize; null when no
  // timer is pending.
  finalizeGraceTimer: NodeJS.Timeout | null;
};

const FORENSIC_BATCH_FINALIZE_GRACE_MS = 60_000;

const batchForensicCollectors = new Map<string, ForensicBatchState>();
const forensicJobBatchIndex = new Map<string, string>();

const DEFAULT_STAGING_STYLE = "standard_listing";

const regionEditRolloutTelemetry = {
  total: 0,
  openingsPass: 0,
  openingsFail: 0,
  retries: 0,
};

function classifyOutsideLeakPct(pct: number | null): "none" | "soft_anomaly" | "real_leak" | "unknown" {
  if (!Number.isFinite(pct as number)) return "unknown";
  const value = Number(pct);
  if (value <= 0.2) return "none";
  if (value <= 1) return "soft_anomaly";
  return "real_leak";
}

function normalizeSharpResizePosition(position: unknown): any {
  const original = position;
  if (position && typeof position === "object" && !Array.isArray(position)) {
    return position;
  }

  if (typeof position === "string") {
    const canonical = position.trim().toLowerCase().replace(/[_-]+/g, " ");
    if (canonical === "top left") {
      const normalized = "left top";
      nLog("[EDIT_POSITION_NORMALIZED]", { original, normalized });
      return normalized;
    }
    return position;
  }

  const fallback = "left top";
  nLog("[EDIT_POSITION_NORMALIZED]", { original, normalized: fallback });
  return fallback;
}

async function consumeFreeRetryOnGeminiOutput(params: {
  parentJobId: string;
  userId?: string;
}): Promise<{ allowed: boolean; count: number; limit: number }> {
  const parentJobId = String(params.parentJobId || "").trim();
  const userId = String(params.userId || "").trim();
  if (!parentJobId) return { allowed: false, count: 0, limit: FREE_RETRY_LIMIT };

  const key = `usage:free-retry:${userId || "anon"}:${parentJobId}`;
  const redis = getRedis();
  const redisAny = redis as any;

  if (typeof redisAny.eval !== "function") {
    const current = Number((await redis.get(key)) || 0);
    if (current >= FREE_RETRY_LIMIT) {
      return { allowed: false, count: current, limit: FREE_RETRY_LIMIT };
    }
    const next = current + 1;
    await redis.set(key, String(next));
    if (next === 1 && typeof redisAny.expire === "function") {
      await redisAny.expire(key, FREE_COUNTER_TTL_SECONDS);
    }
    return { allowed: true, count: next, limit: FREE_RETRY_LIMIT };
  }

  const script = `
    local key = KEYS[1]
    local limit = tonumber(ARGV[1])
    local ttl = tonumber(ARGV[2])
    local value = redis.call('INCR', key)
    if ttl > 0 and value == 1 then
      redis.call('EXPIRE', key, ttl)
    end
    if value > limit then
      redis.call('DECR', key)
      return {0, value - 1}
    end
    return {1, value}
  `;

  const evalRes = await redisAny.eval(script, {
    keys: [key],
    arguments: [String(FREE_RETRY_LIMIT), String(FREE_COUNTER_TTL_SECONDS)],
  });

  const arr = Array.isArray(evalRes) ? evalRes : [0, 0];
  const allowed = Number(arr[0] || 0) === 1;
  const count = Math.max(0, Number(arr[1] || 0));
  return { allowed, count, limit: FREE_RETRY_LIMIT };
}

async function computeOutsideMaskChangedPct(opts: {
  baseImagePath: string;
  editedImagePath: string;
  mask: Buffer;
}): Promise<number | null> {
  try {
    const projectionDilatePx = (width: number, height: number): number => {
      const scaled = Math.round(Math.max(width, height) * 0.006);
      return Math.max(3, Math.min(12, scaled || 5));
    };

    const baseRaw = await sharp(opts.baseImagePath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const editedRaw = await sharp(opts.editedImagePath)
      .resize(baseRaw.info.width, baseRaw.info.height, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const allowedMaskArtifactPath = `${opts.editedImagePath}.allowed-mask.png`;
    const hasAllowedMaskArtifact = fs.existsSync(allowedMaskArtifactPath);
    const allowedMaskSource = hasAllowedMaskArtifact
      ? await fs.promises.readFile(allowedMaskArtifactPath)
      : opts.mask;

    let allowedMaskPipeline = sharp(allowedMaskSource)
      .removeAlpha()
      .grayscale()
      .resize(baseRaw.info.width, baseRaw.info.height, {
        fit: "contain",
        position: normalizeSharpResizePosition("top-left"),
        background: { r: 0, g: 0, b: 0, alpha: 1 },
        kernel: sharp.kernel.nearest,
      })
      .threshold(127, { grayscale: true });

    if (!hasAllowedMaskArtifact) {
      allowedMaskPipeline = allowedMaskPipeline.dilate(projectionDilatePx(baseRaw.info.width, baseRaw.info.height));
    }

    const allowedMaskRaw = await allowedMaskPipeline
      .raw()
      .toBuffer({ resolveWithObject: true });

    const pixels = baseRaw.info.width * baseRaw.info.height;
    if (pixels === 0) return null;

    let outsideCount = 0;
    let outsideChanged = 0;
    const changeThreshold = 14;
    for (let i = 0; i < pixels; i += 1) {
      const allowedValue = allowedMaskRaw.data[i] ?? 0;
      if (allowedValue > 127) continue;
      outsideCount += 1;

      const idx = i * 3;
      const dr = Math.abs((baseRaw.data[idx] ?? 0) - (editedRaw.data[idx] ?? 0));
      const dg = Math.abs((baseRaw.data[idx + 1] ?? 0) - (editedRaw.data[idx + 1] ?? 0));
      const db = Math.abs((baseRaw.data[idx + 2] ?? 0) - (editedRaw.data[idx + 2] ?? 0));
      if (dr + dg + db >= changeThreshold) {
        outsideChanged += 1;
      }
    }

    if (outsideCount === 0) return 0;
    return Number(((outsideChanged / outsideCount) * 100).toFixed(3));
  } catch (err) {
    nLog("[region-edit-telemetry] outside-mask delta calc failed:", (err as any)?.message || err);
    return null;
  }
}

function normalizeForensicStagingStyle(raw: unknown): string {
  const base = String(raw ?? "").trim().toLowerCase();
  if (!base) return DEFAULT_STAGING_STYLE;

  const aliases: Record<string, string> = {
    standard_listing: "standard_listing",
    standard: "standard_listing",
    "standard listing": "standard_listing",
    family_home: "family_home",
    "family home": "family_home",
    urban_apartment: "urban_apartment",
    "urban apartment": "urban_apartment",
    high_end_luxury: "high_end_luxury",
    "high end luxury": "high_end_luxury",
    "high-end luxury": "high_end_luxury",
    country_lifestyle: "country_lifestyle",
    "country lifestyle": "country_lifestyle",
    "country / lifestyle": "country_lifestyle",
    lived_in_rental: "lived_in_rental",
    "lived in rental": "lived_in_rental",
    "lived-in rental": "lived_in_rental",
  };

  return aliases[base] || DEFAULT_STAGING_STYLE;
}

function humanizeEditContextPhrase(value: unknown): string {
  return String(value ?? "")
    .trim()
    .replace(/[\r\n]+/g, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

function uniqueEditContextItems(items: Array<string | null | undefined>, limit = 5): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of items) {
    const normalized = humanizeEditContextPhrase(item);
    if (!normalized) continue;
    const dedupeKey = normalized.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(normalized);
    if (result.length >= limit) break;
  }

  return result;
}

function isPersistableStage2LayoutPlan(value: any): value is Stage2LayoutPlan {
  return !!(
    value &&
    typeof value === "object" &&
    typeof value.room_type === "string" &&
    Array.isArray(value.layout) &&
    Array.isArray(value.avoid_zones)
  );
}

function pickRegionEditLayoutPlan(jobState: any): Stage2LayoutPlan | null {
  const persistedLayoutPlans =
    jobState?.meta?.stage2LayoutPlans ||
    jobState?.metadata?.stage2LayoutPlans;
  if (!persistedLayoutPlans || typeof persistedLayoutPlans !== "object") return null;

  const plans = Object.entries(persistedLayoutPlans as Record<string, any>)
    .filter((entry): entry is [string, Stage2LayoutPlan] => isPersistableStage2LayoutPlan(entry[1]))
    .sort((left, right) => {
      const leftScore = left[0].includes("|full|") ? 2 : left[0].includes("|refresh|") ? 1 : 0;
      const rightScore = right[0].includes("|full|") ? 2 : right[0].includes("|refresh|") ? 1 : 0;
      return rightScore - leftScore;
    });

  return plans[0]?.[1] || null;
}

function mapLayoutPlanToHints(layoutPlan: Stage2LayoutPlan | null | undefined): string[] {
  if (!layoutPlan) return [];

  const hints = (layoutPlan.layout || []).map((entry) => {
    const item = humanizeEditContextPhrase(entry?.item);
    const placement = humanizeEditContextPhrase(entry?.placement);
    if (item && placement) return `${item} ${placement}`;
    return item || placement;
  });

  return uniqueEditContextItems(hints, 5);
}

function mapAnchorsToConstraints(
  layoutPlan: Stage2LayoutPlan | null | undefined,
  structuralBaseline: StructuralBaseline | null | undefined,
): string[] {
  const constraints: Array<string | null | undefined> = [];

  if (layoutPlan?.anchorConstraints?.avoidCoveringWindows) {
    constraints.push("do not block windows");
  }
  if (layoutPlan?.anchorConstraints?.avoidAboveWindow) {
    constraints.push("do not place items above windows");
  }
  if (layoutPlan?.anchorConstraints?.mountMode === "console_only") {
    constraints.push("use console-based placement instead of wall mounting");
  }
  if (layoutPlan?.anchorConstraints?.mountMode === "wall_mount") {
    constraints.push("keep wall-mounted pieces aligned to a clear wall zone");
  }

  constraints.push(...(layoutPlan?.anchorConstraints?.rules || []));
  constraints.push(...(layoutPlan?.avoid_zones || []).map((zone) => `keep ${humanizeEditContextPhrase(zone)} clear`));
  constraints.push(...(layoutPlan?.decorRestrictions || []).map((restriction) => restriction?.rule));
  constraints.push(...(layoutPlan?.furnitureVisibilityRules?.rules || []));

  const openings = structuralBaseline?.openings || [];
  if (openings.some((opening) => opening.type === "window")) {
    constraints.push("do not block windows");
  }
  if (openings.some((opening) => opening.type === "door" || opening.type === "walkthrough")) {
    constraints.push("keep doorways clear");
  }

  return uniqueEditContextItems(constraints, 5);
}

function resolveRegionEditContext(params: {
  regionPayload: any;
  parentJob: any;
  fallbackRoomType?: string;
}): EditContext {
  const { regionPayload, parentJob, fallbackRoomType } = params;
  const parentPayload = (parentJob?.payload || {}) as any;
  const parentOptions = (parentPayload?.options || {}) as any;
  const parentMeta = ((parentJob?.meta || parentJob?.metadata || {})) as any;
  const layoutPlan = pickRegionEditLayoutPlan(parentJob);
  const structuralBaseline = (parentJob?.structuralBaseline || parentMeta?.structuralBaseline || null) as StructuralBaseline | null;

  const roomType = humanizeEditContextPhrase(
    regionPayload?.roomType ||
    fallbackRoomType ||
    parentOptions?.roomType ||
    parentPayload?.roomType ||
    parentMeta?.roomType ||
    parentMeta?.roomTypeDetected ||
    layoutPlan?.room_type ||
    "",
  ) || undefined;

  const rawStagingStyle =
    regionPayload?.stagingStyle ||
    parentOptions?.stagingStyle ||
    parentPayload?.stagingStyle ||
    parentMeta?.stagingStyle;
  const stagingStyle = rawStagingStyle
    ? normalizeForensicStagingStyle(rawStagingStyle)
    : undefined;

  return {
    roomType,
    stagingStyle,
    layoutHints: mapLayoutPlanToHints(layoutPlan),
    anchorConstraints: mapAnchorsToConstraints(layoutPlan, structuralBaseline),
  };
}

function normalizeWorkerUrl(urlValue?: string | null): string {
  if (!urlValue) return "";
  try {
    const parsed = new URL(urlValue);
    ["v", "t", "ts", "cb", "cacheBust"].forEach((key) => parsed.searchParams.delete(key));
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return String(urlValue);
  }
}

function resolveStage1AFromWorkerJob(jobRec: any): string | undefined {
  const stageUrls = (jobRec?.stageUrls || {}) as Record<string, string | null | undefined>;
  const candidates = [stageUrls.stage1A, stageUrls["1A"], stageUrls["1"]]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  if (candidates.length > 0) return candidates[0];
  return undefined;
}

function inferForensicBatchId(payload: any): string {
  const fromPayload =
    payload?.retryClientBatchId || payload?.clientBatchId || payload?.batchId || payload?.listingId;
  if (fromPayload) return String(fromPayload);

  const jobId = String(payload?.jobId || "");
  const batchPrefix = jobId.match(/^(batch_[^_]+_[^_]+)/)?.[1];
  if (batchPrefix) return batchPrefix;

  return `single_${jobId || Date.now()}`;
}

function beginBatchForensicForJob(payload: any) {
  const jobId = String(payload?.jobId || "");
  if (!jobId) return;
  const batchId = inferForensicBatchId(payload);
  let batch = batchForensicCollectors.get(batchId);
  if (!batch) {
    batch = {
      batchId,
      jobs: new Map<string, ForensicJobEntry>(),
      activeJobIds: new Set<string>(),
      expectedTotal: null,
      finalizeGraceTimer: null,
    };
    batchForensicCollectors.set(batchId, batch);
  }

  // Every job in the same real upload batch carries the same
  // batchTotalJobs value (stamped once, server-side, at upload time) — set
  // it from whichever job happens to register first; a defensive re-check
  // in case an earlier-registering job's payload didn't carry it for some
  // reason (e.g. a mixed batch with one legacy client).
  if (batch.expectedTotal === null) {
    const total = Number(payload?.batchTotalJobs);
    if (Number.isFinite(total) && total > 0) {
      batch.expectedTotal = total;
    }
  }

  if (!batch.jobs.has(jobId)) {
    batch.jobs.set(jobId, {
      jobId,
      imageName: String(payload?.label || payload?.originalFilename || payload?.imageId || "unknown"),
      stagingStyle: normalizeForensicStagingStyle(payload?.options?.stagingStyle),
      uploadUrl: payload?.remoteOriginalUrl || null,
      stage1AUrl: null,
      attempts: [],
      finalStatus: "processing",
      warningsCount: 0,
      hardFail: false,
      completionGuard: "unknown",
      finalOutputUrl: null,
    });
  }

  batch.activeJobIds.add(jobId);
  forensicJobBatchIndex.set(jobId, batchId);
}

function upsertForensicJobSnapshot(jobId: string, patch: Partial<ForensicJobEntry>) {
  const batchId = forensicJobBatchIndex.get(jobId);
  if (!batchId) return;
  const batch = batchForensicCollectors.get(batchId);
  if (!batch) return;

  const current = batch.jobs.get(jobId) || {
    jobId,
    imageName: "unknown",
    stagingStyle: DEFAULT_STAGING_STYLE,
    uploadUrl: null,
    stage1AUrl: null,
    attempts: [],
    finalStatus: "processing",
    warningsCount: 0,
    hardFail: false,
    completionGuard: "unknown",
    finalOutputUrl: null,
  };

  const next: ForensicJobEntry = {
    ...current,
    ...patch,
    attempts: patch.attempts ?? current.attempts,
  };
  batch.jobs.set(jobId, next);
}

function emitBatchForensicSummary(batch: ForensicBatchState) {
  const jobs = [...batch.jobs.values()].sort((a, b) => a.jobId.localeCompare(b.jobId));
  const safeStyle = (style: unknown) => normalizeForensicStagingStyle(style);
  const jobsTotal = jobs.length;
  const jobsCompleted = jobs.filter((j) => {
    const status = String(j.finalStatus).toLowerCase();
    return status === "complete" || status === "completed";
  }).length;
  const jobsFailed = jobs.filter((j) => String(j.finalStatus).toLowerCase() === "failed").length;
  const avgStage2Attempts =
    jobsTotal > 0
      ? jobs.reduce((sum, job) => sum + (job.attempts?.length || 0), 0) / jobsTotal
      : 0;

  const styleDistribution = jobs.reduce<Record<string, number>>((acc, job) => {
    const style = safeStyle(job.stagingStyle);
    acc[style] = (acc[style] || 0) + 1;
    return acc;
  }, {});

  // Built as one string and emitted via a single write below — the
  // previous version made dozens of separate nLog() calls (one per field
  // per attempt per job), and under real concurrency other jobs' unrelated
  // log output interleaved between them, corrupting the summary in exactly
  // the way this session's manual log analysis fought all night. A single
  // atomic write is immune to that.
  const lines: string[] = [];
  lines.push("[BATCH_FORENSIC_SUMMARY]");
  lines.push(`batch=${batch.batchId}`);
  lines.push(`jobs=${jobsTotal}`);
  lines.push(`expected_total=${batch.expectedTotal ?? "unknown"}`);
  lines.push(`completed=${jobsCompleted}`);
  lines.push(`failed=${jobsFailed}`);
  lines.push(`avg_attempts=${avgStage2Attempts.toFixed(2)}`);

  lines.push("STAGING STYLE DISTRIBUTION");
  for (const [style, count] of Object.entries(styleDistribution).sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(`${style}: ${count}`);
  }

  for (const job of jobs) {
    lines.push(`JOB ${job.jobId}`);
    lines.push(`image=${job.imageName || "unknown"}`);
    lines.push(`stagingStyle=${safeStyle(job.stagingStyle)}`);
    lines.push(`upload=${job.uploadUrl || ""}`);
    lines.push(`stage1A=${job.stage1AUrl || ""}`);

    const attempts = [...(job.attempts || [])].sort((a, b) => a.attemptNumber - b.attemptNumber);
    for (const attempt of attempts) {
      lines.push(`ATTEMPT ${attempt.attemptNumber}`);
      lines.push(`stagingStyle=${safeStyle(job.stagingStyle)}`);
      lines.push(`stage=${attempt.pipelineStage}`);
      lines.push(`model=${attempt.model}`);
      lines.push(`retry_reason=${attempt.retryReason}`);
      lines.push(`retry_trigger=${attempt.retryTrigger}`);
      lines.push(`validator_warnings=${attempt.validatorWarnings.join("|")}`);
      lines.push(`decision_source=${attempt.decisionSource}`);
      lines.push(`composite=${attempt.compositeDecision}`);
      lines.push(`gemini_confirmation=${attempt.geminiConfirmation}`);
      lines.push(`gemini_result=${attempt.geminiResult}`);
      lines.push(`candidate=${attempt.candidateUrl || ""}`);
      lines.push(`output=${attempt.outputUrl || ""}`);
      lines.push(`artifact_urls=${(attempt.artifactUrls || []).join(",")}`);
    }

    lines.push("FINAL");
    lines.push(`status=${job.finalStatus}`);
    lines.push(`warnings=${job.warningsCount}`);
    lines.push(`completion_guard=${job.completionGuard}`);
    lines.push(`output=${job.finalOutputUrl || ""}`);
  }

  // Deliberately bypasses nLog: this summary must survive every log
  // verbosity tier (VALIDATOR_LOGS_FOCUS, PRODUCTION_LOG_MODE) — it's the
  // one thing meant to be kept regardless of how quiet the rest of the
  // logs are.
  console.log(lines.join("\n"));
}

async function finalizeBatchForensicForJob(jobId: string, payload: any) {
  const batchId = forensicJobBatchIndex.get(jobId);
  if (!batchId) return;
  const batch = batchForensicCollectors.get(batchId);
  if (!batch) return;

  try {
    const current = await getJob(jobId);
    const status = String((current as any)?.status || "unknown").toLowerCase();
    const stageUrls = ((current as any)?.stageUrls || {}) as Record<string, string | null | undefined>;
    const validation = ((current as any)?.validation || {}) as any;
    const errorMessage = String((current as any)?.errorMessage || "");

    const warnings = Array.isArray(validation?.warnings) ? validation.warnings : [];
    const completionGuard = errorMessage.includes("completion_guard_block")
      ? "blocked"
      : (status === "complete" ? "passed" : "unknown");

    upsertForensicJobSnapshot(jobId, {
      uploadUrl: (current as any)?.originalUrl || payload?.remoteOriginalUrl || null,
      stage1AUrl: stageUrls["1A"] || stageUrls["stage1a"] || null,
      finalStatus: status,
      warningsCount: warnings.length,
      hardFail: validation?.hardFail === true || status === "failed",
      completionGuard,
      finalOutputUrl: (current as any)?.finalOutputUrl || (current as any)?.resultUrl || (current as any)?.imageUrl || null,
    });
  } catch {
    // Non-blocking forensic path.
  }

  batch.activeJobIds.delete(jobId);

  if (batch.finalizeGraceTimer) {
    clearTimeout(batch.finalizeGraceTimer);
    batch.finalizeGraceTimer = null;
  }

  const finalizeNow = () => {
    try {
      emitBatchForensicSummary(batch);
    } catch (err) {
      console.warn("[FORENSIC_SUMMARY_ERROR]", err);
    }
    batchForensicCollectors.delete(batchId);
    for (const key of batch.jobs.keys()) {
      forensicJobBatchIndex.delete(key);
    }
  };

  if (batch.activeJobIds.size !== 0) return;

  const allJobsRegistered = batch.expectedTotal === null || batch.jobs.size >= batch.expectedTotal;
  if (allJobsRegistered) {
    finalizeNow();
    return;
  }

  // expectedTotal is known but not every job in the batch has registered
  // yet (still queued behind WORKER_CONCURRENCY, or — rarer — one never
  // reached the worker at all, e.g. a payment/upload failure). Wait a
  // grace window rather than firing immediately (would reintroduce the
  // premature-fragmentation bug this fix targets) or waiting forever
  // (would silently lose the summary for an otherwise-complete batch).
  batch.finalizeGraceTimer = setTimeout(() => {
    const stillPending = batchForensicCollectors.get(batchId);
    if (!stillPending || stillPending.activeJobIds.size !== 0) return;
    finalizeNow();
  }, FORENSIC_BATCH_FINALIZE_GRACE_MS);
}

async function signS3Object(params: { bucket: string; key: string; expiresIn: number }): Promise<string> {
  const rawRegion = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";
  const region = rawRegion.match(/([a-z]{2}-[a-z0-9-]+-\d)/i)?.[1]?.toLowerCase() ?? rawRegion.toLowerCase();
  const importer: any = new Function("p", "return import(p)");
  const s3Mod: any = await importer("@aws-sdk/client-s3");
  const presignMod: any = await importer("@aws-sdk/s3-request-presigner");
  const { S3Client, GetObjectCommand } = s3Mod;
  const { getSignedUrl } = presignMod;
  const clientConfig: any = { region };
  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    clientConfig.credentials = {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    };
  }
  const s3 = new S3Client(clientConfig);
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: params.bucket, Key: params.key }), {
    expiresIn: params.expiresIn,
  });
}

type Stage1BClutterHeuristicResult = {
  score: number;
  level: "low" | "medium" | "high";
};

type Stage1BWallDeltaResult = {
  hardFail: boolean;
  violationType?: "wall_plane_expansion";
  baselineArea: number;
  candidateArea: number;
  deltaRatio: number;
  newWallRatio: number;
  planeExpansionRatio: number;
};

type CompositeLocalMetrics = {
  structuralDeviationDeg: number | null;
  maskedDriftPct: number;
  semanticWallDriftPct: number;
  semanticOpeningsDeltaTotal: number;
  maskedOpeningsDeltaTotal: number;
};

type CompositeLocalEvaluation = {
  failed: boolean;
  maskedHigh: boolean;
  semanticHigh: boolean;
  openingsChanged: boolean;
  reason: string;
  structDegMissing: boolean;
};

type Stage2StructuralDegreeMetric = {
  valueDeg: number | null;
  source: "line_edge_evidence" | "unified_drift_evidence" | "opencv_deviation_score" | "none";
  available: boolean;
  reasonIfUnavailable: string | null;
};

type StructuralTopologyCheckResult = {
  result: "PASS" | "FAIL";
  explanation: string;
  rawText: string;
};

type OpeningProfile = "declutter_to_stage" | "empty_to_stage";

type OpeningPolicySignals = {
  structuralDegree: number;
  maskedDriftPct: number;
  semanticWallDriftPct: number;
  structuralMaskFailure: boolean;
  geminiStructuredHighConfidence: boolean;
  windowsBefore: number;
  windowsAfter: number;
  doorsBefore: number;
  doorsAfter: number;
};

function determineOpeningProfile(payload: EnhanceJobPayload): OpeningProfile {
  const declutterSelected = payload.options?.declutter === true;
  const declutterMode = String((payload.options as any)?.declutterMode || "").toLowerCase();
  const stage2SourceStage = String((payload.options as any)?.sourceStage || "").toLowerCase();
  const stage2Variant = String((payload.options as any)?.stage2Variant || "").toLowerCase();

  const cameFromStage1B =
    declutterSelected ||
    declutterMode === "light" ||
    declutterMode === "stage-ready" ||
    stage2SourceStage.startsWith("1b") ||
    stage2Variant === "2a";

  return cameFromStage1B ? "declutter_to_stage" : "empty_to_stage";
}

function applyDeclutterOpeningPolicy(signals: OpeningPolicySignals): { hardFail: boolean; reasons: string[] } {
  const openingDelta =
    signals.windowsBefore !== signals.windowsAfter ||
    signals.doorsBefore !== signals.doorsAfter;

  if (signals.structuralDegree >= 90) {
    return { hardFail: true, reasons: ["declutter_extreme_structural_destruction"] };
  }

  if (signals.structuralMaskFailure && signals.maskedDriftPct >= 75) {
    return { hardFail: true, reasons: ["declutter_structural_mask_collapse"] };
  }

  if (openingDelta) {
    return { hardFail: false, reasons: ["opening_count_drop_detected"] };
  }

  return { hardFail: false, reasons: [] };
}

function applyEmptyOpeningPolicy(signals: OpeningPolicySignals): { hardFail: boolean; reasons: string[] } {
  const openingDelta =
    signals.windowsBefore !== signals.windowsAfter ||
    signals.doorsBefore !== signals.doorsAfter;

  if (signals.structuralDegree >= 35) {
    return { hardFail: true, reasons: ["empty_moderate_structural_deviation"] };
  }

  if (signals.maskedDriftPct >= 45 && signals.structuralMaskFailure) {
    return { hardFail: true, reasons: ["empty_structural_mask_degradation"] };
  }

  if (openingDelta) {
    return { hardFail: false, reasons: ["opening_count_drop_detected"] };
  }

  if (signals.maskedDriftPct >= 45 && signals.structuralDegree >= 25) {
    return { hardFail: true, reasons: ["empty_combined_drift_rule"] };
  }

  return { hardFail: false, reasons: [] };
}

async function runStructuralTopologyCheck(opts: {
  stage1APath: string;
  stage2Path: string;
  model: string;
  jobId?: string;
  imageId?: string;
  attempt?: number;
}): Promise<StructuralTopologyCheckResult> {
  const prompt = `You are performing a structural topology verification.

Compare the ORIGINAL image (Stage 1A) and the STAGED image (Stage 2).

You must ignore furniture, decor, lighting, styling, rugs, and props.

If furniture overlaps walls, assume the wall behind remains unchanged unless there is clear visible architectural alteration.

Evaluate ONLY architectural structure that is visible in both images.

Check for clear, unambiguous structural changes:

1. Recess depth preservation  
   - Has a recessed wall been flattened or pushed back?

2. Column or return wall projection  
   - Has a projecting column or wall return disappeared or been made flush?

3. Plane adjacency relationships  
   - Has a wall plane extended into previously open space?

4. Built-in spatial integrity  
   - Has a kitchen island shifted relative to floor tile grid, ceiling fixtures, or surrounding walls?

5. Corner topology  
   - Have inside or outside corners changed position or depth?

Only return FAIL if architectural change is clearly visible and cannot be explained by furniture placement.

Do NOT fail if:
- Furniture sits near a corner
- Furniture partially obscures a recess
- Decor visually bridges a wall edge
- Minor perspective compression occurs

If uncertain, return PASS.

Return ONLY:
PASS or FAIL
plus one short explanation sentence.`;

  const ai = getGeminiClient();
  const before = toBase64(opts.stage1APath).data;
  const after = toBase64(opts.stage2Path).data;

  const requestStartedAt = Date.now();
  const response = await (ai as any).models.generateContent({
    model: opts.model,
    contents: [
      {
        role: "user",
        parts: [
          { text: prompt },
          { text: "IMAGE_BEFORE:" },
          { inlineData: { mimeType: "image/webp", data: before } },
          { text: "IMAGE_AFTER:" },
          { inlineData: { mimeType: "image/webp", data: after } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      topP: 0.5,
      maxOutputTokens: 512,
    },
  } as any);
  logGeminiUsage({
    ctx: {
      jobId: opts.jobId || "",
      imageId: opts.imageId || "",
      stage: "validator",
      attempt: Number.isFinite(opts.attempt) ? Number(opts.attempt) : 1,
    },
    model: opts.model,
    callType: "validator",
    response,
    latencyMs: Date.now() - requestStartedAt,
  });

  const textParts = (response as any)?.candidates?.[0]?.content?.parts || [];
  const rawText = textParts.map((p: any) => p?.text || "").join(" ").trim();
  const normalized = rawText.replace(/\s+/g, " ").trim();
  const firstToken = (normalized.match(/^\s*(PASS|FAIL)\b/i)?.[1] || "PASS").toUpperCase();
  const result: "PASS" | "FAIL" = firstToken === "FAIL" ? "FAIL" : "PASS";
  const explanation = normalized
    .replace(/^\s*(PASS|FAIL)\s*[:\-]?\s*/i, "")
    .trim() || (result === "PASS" ? "No clear structural topology change detected." : "Structural topology change detected.");

  return {
    result,
    explanation,
    rawText,
  };
}

function evaluateCompositeLocalValidator(metrics: CompositeLocalMetrics): CompositeLocalEvaluation {
  const maskedHigh = metrics.maskedDriftPct > 85;
  const semanticHigh = metrics.semanticWallDriftPct > 50;
  const maskedArchitecturalDriftPct = metrics.maskedDriftPct;
  const semanticWallDriftPct = metrics.semanticWallDriftPct;
  const openingsChanged =
    metrics.semanticOpeningsDeltaTotal !== 0 ||
    metrics.maskedOpeningsDeltaTotal !== 0;

  const structDegMissing = metrics.structuralDeviationDeg === null || !Number.isFinite(metrics.structuralDeviationDeg);
  const moderateDrift = maskedArchitecturalDriftPct >= 60 || semanticWallDriftPct >= 60;
  const reason = openingsChanged
    ? "opening_delta_detected"
    : moderateDrift
      ? "moderate_wall_drift"
      : "none";

  return {
    failed: false,
    maskedHigh,
    semanticHigh,
    openingsChanged,
    reason,
    structDegMissing,
  };
}

function resolveStage2StructuralDegree(unifiedValidation: any): Stage2StructuralDegreeMetric {
  const rawLineEdge = unifiedValidation?.raw?.lineEdge?.details;
  const lineVertical = rawLineEdge?.verticalDeviation;
  const lineHorizontal = rawLineEdge?.horizontalDeviation;
  const hasLineVertical = typeof lineVertical === "number" && Number.isFinite(lineVertical);
  const hasLineHorizontal = typeof lineHorizontal === "number" && Number.isFinite(lineHorizontal);

  const lineEdgeAngleDeg = (hasLineVertical || hasLineHorizontal)
    ? Math.max(
        hasLineVertical ? Number(lineVertical) : 0,
        hasLineHorizontal ? Number(lineHorizontal) : 0,
      )
    : null;

  const unifiedDriftAngleRaw =
    unifiedValidation?.evidence?.drift?.angleDegrees ??
    unifiedValidation?.evidence?.drift?.angleDeg;
  const unifiedDriftAngleDeg =
    typeof unifiedDriftAngleRaw === "number" && Number.isFinite(unifiedDriftAngleRaw)
      ? Number(unifiedDriftAngleRaw)
      : null;

  const opencvDeviationRaw =
    unifiedValidation?.raw?.structureValidator?.details?.deviationScore ??
    unifiedValidation?.raw?.structure?.details?.deviationScore ??
    unifiedValidation?.raw?.opencvStructure?.details?.deviationScore;
  const opencvDeviationDeg =
    typeof opencvDeviationRaw === "number" && Number.isFinite(opencvDeviationRaw)
      ? Number(opencvDeviationRaw)
      : null;

  const logResolverInputs = (
    selectedSource: Stage2StructuralDegreeMetric["source"],
    valueDeg: number | null
  ) => {
    nLog("[STAGE2_STRUCTURAL_DEGREE_RESOLVER_INPUTS]", {
      lineEdgeAngleDeg,
      unifiedDriftAngleDeg,
      opencvDeviationDeg,
      selectedSource,
      valueDeg,
    });
  };

  if ((hasLineVertical || hasLineHorizontal) && lineEdgeAngleDeg !== null && lineEdgeAngleDeg > 0) {
    const valueDeg = lineEdgeAngleDeg;
    logResolverInputs("line_edge_evidence", valueDeg);
    return {
      valueDeg,
      source: "line_edge_evidence",
      available: true,
      reasonIfUnavailable: null,
    };
  }

  if (unifiedDriftAngleDeg !== null && unifiedDriftAngleDeg > 0) {
    logResolverInputs("unified_drift_evidence", unifiedDriftAngleDeg);
    return {
      valueDeg: unifiedDriftAngleDeg,
      source: "unified_drift_evidence",
      available: true,
      reasonIfUnavailable: null,
    };
  }

  if (opencvDeviationDeg !== null) {
    logResolverInputs("opencv_deviation_score", opencvDeviationDeg);
    return {
      valueDeg: opencvDeviationDeg,
      source: "opencv_deviation_score",
      available: true,
      reasonIfUnavailable: null,
    };
  }

  logResolverInputs("none", null);

  return {
    valueDeg: null,
    source: "none",
    available: false,
    reasonIfUnavailable: "no_structural_signal",
  };
}

// --- STAGE 2 STRUCTURAL ESCALATION GATE ---
// Deterministic invariant-based escalation to Gemini structural review
function shouldEscalateToGeminiStructuralReview(params: {
  windowsBefore?: number | null;
  windowsAfter?: number | null;
  doorsBefore?: number | null;
  doorsAfter?: number | null;
  closetDoorsBefore?: number | null;
  closetDoorsAfter?: number | null;
  builtInRemovalDetected?: boolean;
  wallDriftPct?: number | null;
  maskedEdgeDriftPct?: number | null;
}): boolean {
  const {
    windowsBefore,
    windowsAfter,
    doorsBefore,
    doorsAfter,
    closetDoorsBefore,
    closetDoorsAfter,
    builtInRemovalDetected,
    wallDriftPct,
    maskedEdgeDriftPct,
  } = params;

  const normalizeCount = (value?: number | null) =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;

  const hasOpeningCountSignal =
    typeof windowsBefore === "number" ||
    typeof windowsAfter === "number" ||
    typeof doorsBefore === "number" ||
    typeof doorsAfter === "number" ||
    typeof closetDoorsBefore === "number" ||
    typeof closetDoorsAfter === "number";

  const totalOpeningsBefore =
    normalizeCount(windowsBefore) +
    normalizeCount(doorsBefore) +
    normalizeCount(closetDoorsBefore);

  const totalOpeningsAfter =
    normalizeCount(windowsAfter) +
    normalizeCount(doorsAfter) +
    normalizeCount(closetDoorsAfter);

  const openingCountDecrease =
    hasOpeningCountSignal && totalOpeningsAfter < totalOpeningsBefore;

  const extremeEnvelopeContraction =
    typeof wallDriftPct === "number" &&
    typeof maskedEdgeDriftPct === "number" &&
    wallDriftPct >= 70 &&
    maskedEdgeDriftPct >= 40;

  return (
    openingCountDecrease ||
    builtInRemovalDetected === true ||
    extremeEnvelopeContraction
  );
}

type Stage1BGeminiResult = Awaited<ReturnType<typeof validateStage1BStructure>>;
type GeminiVoteDecision = "pass" | "fail";
type Stage1BPolicyMode = "DECLUTTER" | "FULL_FURNITURE_REMOVAL";

type Stage1BPolicyDecision = {
  effectiveHardFail: boolean;
  effectiveViolationType?: string;
  effectiveReasons: string[];
  openingSignal?: boolean;
  layoutRisk?: boolean;
  openingViolationType?: "door_state_changed" | "opening_aperture_expanded" | null;
};

type Stage1BFullGeminiValidationResult = {
  passed: boolean;
  failReasons: string[];
  confidence: number;
  notes: string;
};

const STAGE1B_FULL_FURNITURE_VALIDATOR_PROMPT = `You are validating Stage 1B FULL_FURNITURE_REMOVAL output against Stage 1A baseline.

You will receive two images:
- IMAGE_STAGE1A_BASELINE: original enhanced image (before full furniture removal)
- IMAGE_STAGE1B_RESULT: full furniture removal result

Validation scope:
1) Structural identity
- Same room layout and envelope
- No wall additions/removals/reshaping
- No camera/viewpoint shift that changes room identity

CRITICAL VALIDATION CRITERION: Would a buyer who has physically walked through this property recognize the resulting image as the exact same room? If the proportions, window sizes, or architectural layout have been altered such that the room feels "different" or "enhanced" rather than just "emptied," you must return a FAIL.

2) Openings integrity
- Openings must still exist (windows, doors, walk-throughs)
- Ignore occlusion by generated content
- Fail if an opening appears or expands beyond the confidently visible boundary in the input
- Any opening not 100% identifiable in the input is hallucination in this stage
- Closed doors must remain closed; open doors must remain open
- If an existing opening's visible aperture increases materially, return FAIL

3) Fixture preservation
- Fixed fixtures/built-ins should remain (lights, vents, fixed joinery)

4) Catastrophic reconstruction
- Output must still be clearly the same physical room

Return JSON only with exactly:
{
  "passed": boolean,
  "failReasons": string[],
  "confidence": number,
  "notes": string
}

Guidance:
- Use confidence from 0 to 1.
- Keep failReasons concise machine-friendly tokens.
- If opening-boundary evidence is ambiguous, return passed=false with failReasons including "ambiguous_opening_change".
- Recommended failReasons when applicable: "opening_hallucination", "opening_aperture_expanded", "door_state_changed", "ambiguous_opening_change".`;

async function runStage1BFullFurnitureGeminiValidation(opts: {
  stage1APath: string;
  stage1BPath: string;
  jobId?: string;
  imageId?: string;
  attempt?: number;
  promptAppend?: string;
  modelOverride?: string;
}): Promise<Stage1BFullGeminiValidationResult> {
  const ai = getGeminiClient();
  const existingModelSelection =
    process.env.GEMINI_STAGE1B_FULL_VALIDATOR_MODEL ||
    process.env.GEMINI_VALIDATOR_MODEL_STRONG ||
    GEMINI_STRONG_TEXT_MODEL;
  const model = opts.modelOverride || existingModelSelection;
  const stage1A = toBase64(opts.stage1APath).data;
  const stage1B = toBase64(opts.stage1BPath).data;
  const validationPrompt = opts.promptAppend
    ? `${STAGE1B_FULL_FURNITURE_VALIDATOR_PROMPT}\n\n${opts.promptAppend}`
    : STAGE1B_FULL_FURNITURE_VALIDATOR_PROMPT;

  try {
    const requestStartedAt = Date.now();
    const response = await (ai as any).models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            { text: validationPrompt },
            { text: "IMAGE_STAGE1A_BASELINE:" },
            { inlineData: { mimeType: "image/webp", data: stage1A } },
            { text: "IMAGE_STAGE1B_RESULT:" },
            { inlineData: { mimeType: "image/webp", data: stage1B } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        topP: 1,
        maxOutputTokens: 512,
        responseMimeType: "application/json",
      },
    } as any);
    logGeminiUsage({
      ctx: {
        jobId: opts.jobId || "",
        imageId: opts.imageId || "",
        stage: "validator",
        attempt: Number.isFinite(opts.attempt) ? Number(opts.attempt) : 1,
      },
      model,
      callType: "validator",
      response,
      latencyMs: Date.now() - requestStartedAt,
    });

    const textParts = (response as any)?.candidates?.[0]?.content?.parts || [];
    const rawText = textParts.map((p: any) => p?.text || "").join("\n").trim();
    const cleaned = rawText.replace(/```json|```/gi, "").trim();
    const jsonCandidate = cleaned.match(/\{[\s\S]*\}/)?.[0] || cleaned;
    const parsed = JSON.parse(jsonCandidate);

    const passed = parsed?.passed === true;
    const failReasons = Array.isArray(parsed?.failReasons)
      ? parsed.failReasons.map((r: any) => String(r)).filter((r: string) => r.length > 0)
      : [];
    const rawConfidence = Number(parsed?.confidence ?? 0);
    const confidence = Number.isFinite(rawConfidence)
      ? (rawConfidence > 1 ? Math.max(0, Math.min(1, rawConfidence / 100)) : Math.max(0, Math.min(1, rawConfidence)))
      : 0;
    const notes = typeof parsed?.notes === "string" ? parsed.notes : "";

    return {
      passed,
      failReasons,
      confidence,
      notes,
    };
  } catch (err: any) {
    return {
      passed: false,
      failReasons: ["full_validator_invalid_response"],
      confidence: 0,
      notes: err?.message || "invalid validator response",
    };
  }
}

async function evaluateStage1BLightPolicy(input: {
  jobId: string;
  imageId: string;
  attemptNo: number;
  path1A: string;
  candidate: string;
  stage1BStructuralDeviationDeg: number;
  structureResult: Awaited<ReturnType<typeof validateStage1BStructure>>;
  wallDelta: { deltaRatio: number; newWallRatio: number; hardFail: boolean; planeExpansionRatio: number };
  openingCountDelta: number;
  suspiciousWallExpansion: boolean;
  stage1BSemanticWallDriftPct: number;
  stage1BMaskedDriftPct: number;
  stage1BConsensusClassification: { mode: string; derivedWarnings: number };
  stage1BMinorReconstructionSignal: boolean;
}): Promise<Stage1BPolicyDecision> {
  const beforeOpeningCount = input.structureResult?.beforeOpeningCount;
  const afterOpeningCount = input.structureResult?.afterOpeningCount;

  const openingRemovalDetected =
    typeof beforeOpeningCount === "number" &&
    typeof afterOpeningCount === "number" &&
    afterOpeningCount < beforeOpeningCount;

  const openingChangeSignificant = input.structureResult?.openingChangeSignificant !== false;
  const openingMinorDriftTolerated =
    (input.structureResult?.openingToleranceReason === "opening_minor_drift") ||
    (!openingChangeSignificant && (input.structureResult?.violationType === "opening_change" || openingRemovalDetected));

  const openingRemovalHardFail = openingRemovalDetected && openingChangeSignificant;

  if (openingRemovalHardFail) {
    nLog("[STAGE1B_OPENING_REMOVAL_DETECTED]", {
      beforeOpeningCount,
      afterOpeningCount,
    });
  }

  if (openingMinorDriftTolerated) {
    nLog("[STAGE1B_OPENING_TOLERATED_DRIFT]", {
      beforeOpeningCount,
      afterOpeningCount,
      openingDriftMetrics: input.structureResult?.openingDriftMetrics || null,
      reason: "opening_minor_drift",
    });
  }

  if (input.suspiciousWallExpansion) {
    nLog("[STAGE1B_SUSPICIOUS_WALL_EXPANSION]", {
      ratio: input.wallDelta.planeExpansionRatio,
    });
  }

  const stage1BCalibratedStructuralHardFail = hasStage1BStructuralSignal({
    newWallRatio: input.wallDelta.newWallRatio,
    suspiciousWallExpansion: input.suspiciousWallExpansion,
    openingCountDelta: input.openingCountDelta,
  });
  const stage1BIsExtremeDeviation =
    Number.isFinite(input.stage1BStructuralDeviationDeg) && input.stage1BStructuralDeviationDeg >= 90;
  const stage1BIsExtremeMaskCollapse =
    input.stage1BMaskedDriftPct >= 95 && input.stage1BSemanticWallDriftPct >= 95;
  const stage1BCatastrophicConsensusBackstop =
    input.stage1BConsensusClassification.mode === "CATASTROPHIC_BACKSTOP";

  const stage1BHeuristicSignals: Stage2LocalSignals = {
    structuralDegreeChange: Math.max(0, Math.min(1, Math.max(input.stage1BMaskedDriftPct, input.stage1BSemanticWallDriftPct) / 100)),
    wallDrift: Math.max(0, Math.min(1, input.stage1BSemanticWallDriftPct / 100)),
    maskedEdgeDrift: Math.max(0, Math.min(1, input.stage1BMaskedDriftPct / 100)),
    edgeOpeningRisk: 0,
    openingCountMismatch: input.openingCountDelta !== 0 ? 1 : 0,
    floorPlaneShift: 0,
    fixtureMismatch: 0,
    islandDetectionDrift: 0,
  };

  const stage1BHeuristicPrecheckResult = LOCAL_VALIDATORS_FULL
    ? runUnifiedValidator(stage1BHeuristicSignals)
    : {
        decision: "PROCEED_TO_GEMINI" as const,
        severity: "LOW" as const,
        score: 0,
        warnings: [],
      };
  const stage1BIsCatastrophicHeuristicFail = stage1BHeuristicPrecheckResult.severity === "CATASTROPHIC";

  const stage1BExtremeHardFail =
    stage1BIsExtremeDeviation ||
    stage1BIsExtremeMaskCollapse ||
    stage1BCatastrophicConsensusBackstop ||
    stage1BIsCatastrophicHeuristicFail;

  nLog("[STAGE1B_EXTREME_GATE]", {
    jobId: input.jobId,
    attempt: input.attemptNo,
    structuralDeviationDeg: input.stage1BStructuralDeviationDeg,
    maskedDriftPct: input.stage1BMaskedDriftPct,
    semanticWallDriftPct: input.stage1BSemanticWallDriftPct,
    isExtremeDeviation: stage1BIsExtremeDeviation,
    isExtremeMaskCollapse: stage1BIsExtremeMaskCollapse,
    isCatastrophicHeuristicFail: stage1BIsCatastrophicHeuristicFail,
    consensusDerivedWarnings: input.stage1BConsensusClassification.derivedWarnings,
    consensusMode: input.stage1BConsensusClassification.mode,
    catastrophicConsensusBackstop: stage1BCatastrophicConsensusBackstop,
    policyMode: "DECLUTTER",
  });

  const originalHardFail =
    !input.stage1BMinorReconstructionSignal &&
    (input.structureResult.hardFail || stage1BCalibratedStructuralHardFail || openingRemovalHardFail);
  let effectiveHardFail = originalHardFail || stage1BExtremeHardFail;
  let effectiveViolationType =
    stage1BCatastrophicConsensusBackstop
      ? "structural_consensus"
      : stage1BIsExtremeDeviation || stage1BIsExtremeMaskCollapse || stage1BIsCatastrophicHeuristicFail
        ? "extreme_structural_violation"
        : input.structureResult.violationType;
  const effectiveReasons = [
    ...((Array.isArray(input.structureResult.reasons) ? input.structureResult.reasons : []) as string[]),
    ...(stage1BIsExtremeDeviation ? [`extreme_deviation:deg=${input.stage1BStructuralDeviationDeg}`] : []),
    ...(stage1BIsExtremeMaskCollapse
      ? [
          `extreme_mask_collapse:maskedDriftPct=${input.stage1BMaskedDriftPct.toFixed(2)}`,
          `extreme_mask_collapse:semanticWallDriftPct=${input.stage1BSemanticWallDriftPct.toFixed(2)}`,
        ]
      : []),
    ...(stage1BCatastrophicConsensusBackstop
      ? [`consensus_derived_warnings=${input.stage1BConsensusClassification.derivedWarnings}`]
      : []),
    ...(openingRemovalHardFail
      ? [
          `opening_count_removed:before=${beforeOpeningCount}`,
          `opening_count_removed:after=${afterOpeningCount}`,
        ]
      : []),
    ...(openingMinorDriftTolerated ? ["opening_minor_drift"] : []),
    ...(input.suspiciousWallExpansion
      ? [`suspicious_wall_expansion:planeExpansionRatio=${input.wallDelta.planeExpansionRatio.toFixed(4)}`]
      : []),
    ...(input.wallDelta.hardFail
      ? [
          `wall_plane_expansion:newWallRatio=${input.wallDelta.newWallRatio.toFixed(4)}`,
          `wall_plane_expansion:deltaRatio=${input.wallDelta.deltaRatio.toFixed(4)}`,
        ]
      : []),
  ];

  if (!effectiveHardFail && ENABLE_FINAL_STRUCTURAL_REVIEW) {
    if (input.stage1BSemanticWallDriftPct >= 60 || input.stage1BMaskedDriftPct >= 60) {
      effectiveHardFail = true;
      effectiveViolationType = "extreme_drift_pre_review";
      effectiveReasons.push(
        `extreme_drift_pre_review:semantic=${input.stage1BSemanticWallDriftPct.toFixed(2)},masked=${input.stage1BMaskedDriftPct.toFixed(2)}`
      );
      nLog("[STAGE1B_DRIFT_GATE_FAIL]", {
        jobId: input.jobId,
        attempt: input.attemptNo,
        semanticDrift: input.stage1BSemanticWallDriftPct,
        maskedDrift: input.stage1BMaskedDriftPct,
        policyMode: "DECLUTTER",
      });
    } else {
      const structuralReview = await runGeminiStructuralReviewPro(input.path1A, input.candidate, {
        jobId: input.jobId,
        imageId: input.imageId,
        attempt: input.attemptNo,
      });
      if (structuralReview.result === "FAIL") {
        effectiveHardFail = true;
        effectiveViolationType = "final_structural_review";
        const reviewReason = structuralReview.explanation || "stage1b_structural_review_failed";
        effectiveReasons.push(`final_review:${reviewReason}`);
        nLog("[STAGE1B_FINAL_REVIEW_FAIL]", {
          jobId: input.jobId,
          attempt: input.attemptNo,
          reason: reviewReason,
          policyMode: "DECLUTTER",
        });
      }
    }
  }

  return {
    effectiveHardFail,
    effectiveViolationType,
    effectiveReasons,
  };
}

async function evaluateStage1BFullPolicy(input: {
  jobId: string;
  imageId: string;
  attemptNo: number;
  path1A: string;
  candidate: string;
  structuralBaseline?: StructuralBaseline | null;
  stage1BStructuralDeviationDeg: number;
  openingCountDelta: number;
  stage1BSemanticWallDriftPct: number;
  stage1BMaskedDriftPct: number;
  stage1BConsensusClassification: { mode: string; derivedWarnings: number };
  outputCorrupt: boolean;
}): Promise<Stage1BPolicyDecision> {
  nLog("[STAGE1B_POLICY]", {
    mode: "FULL_FURNITURE_REMOVAL",
    heuristicValidators: "LOG_ONLY",
    decisionSource: "GEMINI_ONLY",
    attempt: input.attemptNo,
    jobId: input.jobId,
  });

  const stage1BIsExtremeDeviation =
    Number.isFinite(input.stage1BStructuralDeviationDeg) && input.stage1BStructuralDeviationDeg >= 90;
  const stage1BIsExtremeMaskCollapse =
    input.stage1BMaskedDriftPct >= 95 && input.stage1BSemanticWallDriftPct >= 95;
  const stage1BCatastrophicConsensusBackstop =
    input.stage1BConsensusClassification.mode === "CATASTROPHIC_BACKSTOP";

  const stage1BHeuristicSignals: Stage2LocalSignals = {
    structuralDegreeChange: Math.max(0, Math.min(1, Math.max(input.stage1BMaskedDriftPct, input.stage1BSemanticWallDriftPct) / 100)),
    wallDrift: Math.max(0, Math.min(1, input.stage1BSemanticWallDriftPct / 100)),
    maskedEdgeDrift: Math.max(0, Math.min(1, input.stage1BMaskedDriftPct / 100)),
    edgeOpeningRisk: 0,
    openingCountMismatch: input.openingCountDelta !== 0 ? 1 : 0,
    floorPlaneShift: 0,
    fixtureMismatch: 0,
    islandDetectionDrift: 0,
  };

  const stage1BIsCatastrophicHeuristicFail =
    input.outputCorrupt === true;
  let openingSignal = false;
  let openingAreaDelta = 0;
  let openingStateChanged = false;
  let openingApertureExpanded = false;
  let openingViolationType: "door_state_changed" | "opening_aperture_expanded" | null = null;

  nLog("[STAGE1B_EXTREME_GATE]", {
    jobId: input.jobId,
    attempt: input.attemptNo,
    structuralDeviationDeg: input.stage1BStructuralDeviationDeg,
    maskedDriftPct: input.stage1BMaskedDriftPct,
    semanticWallDriftPct: input.stage1BSemanticWallDriftPct,
    isExtremeDeviation: stage1BIsExtremeDeviation,
    isExtremeMaskCollapse: stage1BIsExtremeMaskCollapse,
    isCatastrophicHeuristicFail: stage1BIsCatastrophicHeuristicFail,
    consensusDerivedWarnings: input.stage1BConsensusClassification.derivedWarnings,
    consensusMode: input.stage1BConsensusClassification.mode,
    catastrophicConsensusBackstop: stage1BCatastrophicConsensusBackstop,
    policyMode: "FULL_FURNITURE_REMOVAL",
  });

  if (input.outputCorrupt) {
    nLog("[STAGE1B_FULL_GEMINI_DECISION]", {
      passed: false,
      failReasons: ["invalid_output_corrupt"],
      confidence: 0,
      source: "HEURISTIC_CATASTROPHIC",
      jobId: input.jobId,
      attempt: input.attemptNo,
    });
    return {
      effectiveHardFail: true,
      effectiveViolationType: "invalid_output_corrupt",
      effectiveReasons: ["invalid_output_corrupt"],
      openingSignal,
      openingViolationType,
    };
  }

  if (input.structuralBaseline && input.structuralBaseline.openings.length > 0) {
    try {
      const openingValidation = await validateOpeningPreservation(input.structuralBaseline, input.candidate, {
        mode: "default",
        jobId: input.jobId,
        imageId: input.imageId,
        attempt: input.attemptNo,
      });

      openingStateChanged = openingValidation.summary.openingStateChanged === true;
      openingApertureExpanded = openingValidation.summary.openingApertureExpanded === true;
      openingSignal = openingStateChanged || openingApertureExpanded;
      openingViolationType = openingStateChanged
        ? "door_state_changed"
        : openingApertureExpanded
          ? "opening_aperture_expanded"
          : null;

      logger.info("STAGE1B_OPENING_SIGNAL", {
        jobId: input.jobId,
        openingSignal,
        openingStateChanged,
        openingApertureExpanded,
      });

      if (openingSignal) {
        nLog("[STAGE1B_FULL_OPENING_VETO]", {
          jobId: input.jobId,
          attempt: input.attemptNo,
          openingStateChanged,
          openingApertureExpanded,
          confidence: openingValidation.summary.confidence,
          openingCount: openingValidation.summary.openingCount,
        });
      }
    } catch (openingErr: any) {
      nLog("[STAGE1B_FULL_OPENING_VETO_ERROR]", {
        jobId: input.jobId,
        attempt: input.attemptNo,
        error: openingErr?.message || String(openingErr),
      });
    }
  }

  try {
    const stage1ABase64 = toBase64(input.path1A).data;
    const stage1BCandidateBase64 = toBase64(input.candidate).data;
    const openingGeometrySignal = await computeOpeningGeometrySignal(stage1ABase64, stage1BCandidateBase64);
    openingAreaDelta = Math.max(0, Math.min(1, Number(openingGeometrySignal?.openingAreaDelta ?? 0)));
  } catch {
    openingAreaDelta = 0;
  }

  const heuristicSignals: Stage2LocalSignals & { openingAreaDelta?: number } = {
    ...stage1BHeuristicSignals,
    openingAreaDelta,
  };

  let layoutScore = 0;

  if ((heuristicSignals?.structuralDegreeChange ?? 0) > 0.12) layoutScore++;
  if ((heuristicSignals?.wallDrift ?? 0) > 0.10) layoutScore++;
  if ((heuristicSignals?.maskedEdgeDrift ?? 0) > 0.10) layoutScore++;
  if ((heuristicSignals?.openingAreaDelta ?? 0) > 0.15) layoutScore++;

  const layoutRisk = layoutScore >= 2;
  const layoutSevere = layoutScore >= 3;

  logger.info("STAGE1B_LAYOUT_SIGNAL", {
    jobId: input.jobId,
    layoutRisk,
    layoutScore,
    structuralDegreeChange: heuristicSignals?.structuralDegreeChange,
    wallDrift: heuristicSignals?.wallDrift,
    maskedEdgeDrift: heuristicSignals?.maskedEdgeDrift,
    openingAreaDelta: heuristicSignals?.openingAreaDelta,
  });

  const openingSignalPromptAppend = openingSignal
    ? `STRUCTURAL ATTENTION SIGNAL:

Heuristic analysis detected a potential change in opening state or geometry.

Focus specifically on:
- whether any doors have changed open/closed state
- whether any openings (windows, sliding doors) have changed size, shape, or visible area
- whether wall surfaces have expanded into former openings

If any such change is present:
→ return passed=false
→ failReasons=["opening_state_or_geometry_changed"]`
    : undefined;

  const layoutRiskPromptAppend = layoutRisk
    ? `${layoutSevere ? "HIGH CONFIDENCE STRUCTURAL DRIFT DETECTED.\n\n" : ""}LAYOUT PRESERVATION CHECK (CRITICAL)

You are NOT evaluating general similarity.

You must determine whether the spatial layout and camera framing are IDENTICAL to the input image.

FAIL if ANY of the following occurred:

* The apparent size, depth, or proportions of the room have changed
* Large empty regions appear where structure or furniture previously defined space
* The camera viewpoint appears shifted, widened, or reinterpreted
* Walls, floors, or open space appear expanded, reconstructed, or repositioned

IMPORTANT:
A room that "looks similar" is NOT sufficient.

The question is:
Does this appear to be the EXACT SAME photograph with objects removed?

If layout has changed in any way → hardFail = true`
    : undefined;

  const promptAppend = [openingSignalPromptAppend, layoutRiskPromptAppend]
    .filter((value): value is string => Boolean(value))
    .join("\n\n") || undefined;

  const modelToUse = layoutRisk
    ? GEMINI_STRONG_TEXT_MODEL
    : undefined;

  const geminiResult = await runStage1BFullFurnitureGeminiValidation({
    stage1APath: input.path1A,
    stage1BPath: input.candidate,
    jobId: input.jobId,
    imageId: input.imageId,
    attempt: input.attemptNo,
    promptAppend,
    modelOverride: modelToUse,
  });

  nLog("[STAGE1B_FULL_GEMINI_RESULT]", {
    jobId: input.jobId,
    attempt: input.attemptNo,
    policyMode: "FULL_FURNITURE_REMOVAL",
    passed: geminiResult.passed,
    failReasons: geminiResult.failReasons,
    confidence: geminiResult.confidence,
    notes: geminiResult.notes,
  });

  nLog("[STAGE1B_FULL_GEMINI_DECISION]", {
    passed: geminiResult.passed,
    failReasons: geminiResult.failReasons,
    confidence: geminiResult.confidence,
    source: "GEMINI",
    jobId: input.jobId,
    attempt: input.attemptNo,
  });

  if (geminiResult.passed) {
    return {
      effectiveHardFail: false,
      effectiveViolationType: "accept",
      effectiveReasons: [],
      openingSignal,
      layoutRisk,
      openingViolationType,
    };
  }

  return {
    effectiveHardFail: true,
    effectiveViolationType: "full_gemini_validation_failed",
    effectiveReasons: geminiResult.failReasons.length > 0
      ? geminiResult.failReasons.map((reason) => `full_gemini:${reason}`)
      : ["full_gemini:failed_without_reason"],
    openingSignal,
    layoutRisk,
    openingViolationType,
  };
}

function toGeminiVoteDecision(result: Stage1BGeminiResult): GeminiVoteDecision {
  return result?.hardFail === true ? "fail" : "pass";
}

function pickStage1BConsensusResult(
  results: Stage1BGeminiResult[],
  targetDecision: GeminiVoteDecision
): Stage1BGeminiResult {
  const matches = results.filter((result) => toGeminiVoteDecision(result) === targetDecision);
  if (matches.length === 0) return results[0];

  return matches.reduce((best, candidate) => {
    const bestConfidence = Number.isFinite(best.confidence) ? best.confidence : 0;
    const candidateConfidence = Number.isFinite(candidate.confidence) ? candidate.confidence : 0;
    return candidateConfidence > bestConfidence ? candidate : best;
  }, matches[0]);
}

async function runStage1BGeminiConsensus(params: {
  beforeImage: string;
  afterImage: string;
  evidence: ValidationEvidence;
  derivedWarnings: number;
  imageId: string;
  attempt: number;
}): Promise<{
  result: Stage1BGeminiResult;
  validatorResults: { v1: GeminiVoteDecision; v2?: GeminiVoteDecision; v3?: GeminiVoteDecision };
  consensusEnabled: boolean;
  validatorConfidence: number;
  derivedWarnings: number;
}> {
  const resultA = await validateStage1BStructure(params.beforeImage, params.afterImage, params.evidence, {
    imageId: params.imageId,
    attempt: params.attempt,
  });
  const validatorResults: { v1: GeminiVoteDecision; v2?: GeminiVoteDecision; v3?: GeminiVoteDecision } = {
    v1: toGeminiVoteDecision(resultA),
  };

  const validatorConfidence = Number.isFinite(resultA.confidence) ? resultA.confidence : 0;
  const consensusEnabled = params.derivedWarnings >= 3 || validatorConfidence < 0.7;
  if (!consensusEnabled) {
    return {
      result: resultA,
      validatorResults,
      consensusEnabled,
      validatorConfidence,
      derivedWarnings: params.derivedWarnings,
    };
  }

  let resultB: Stage1BGeminiResult;
  try {
    resultB = await validateStage1BStructure(params.beforeImage, params.afterImage, params.evidence, {
      imageId: params.imageId,
      attempt: params.attempt,
    });
  } catch (err) {
    console.warn("[worker] Stage1B Gemini consensus second call failed; falling back to first call", err);
    return {
      result: resultA,
      validatorResults,
      consensusEnabled,
      validatorConfidence,
      derivedWarnings: params.derivedWarnings,
    };
  }
  validatorResults.v2 = toGeminiVoteDecision(resultB);

  if (validatorResults.v1 === validatorResults.v2) {
    return {
      result: pickStage1BConsensusResult([resultA, resultB], validatorResults.v1),
      validatorResults,
      consensusEnabled,
      validatorConfidence,
      derivedWarnings: params.derivedWarnings,
    };
  }

  let resultC: Stage1BGeminiResult;
  try {
    resultC = await validateStage1BStructure(params.beforeImage, params.afterImage, params.evidence, {
      imageId: params.imageId,
      attempt: params.attempt,
    });
  } catch (err) {
    console.warn("[worker] Stage1B Gemini consensus tie-breaker failed; falling back to first call", err);
    return {
      result: resultA,
      validatorResults,
      consensusEnabled,
      validatorConfidence,
      derivedWarnings: params.derivedWarnings,
    };
  }
  validatorResults.v3 = toGeminiVoteDecision(resultC);
  const failVotes = [resultA, resultB, resultC].filter((result) => result.hardFail).length;
  const finalDecision: GeminiVoteDecision = failVotes >= 2 ? "fail" : "pass";

  return {
    result: pickStage1BConsensusResult([resultA, resultB, resultC], finalDecision),
    validatorResults,
    consensusEnabled,
    validatorConfidence,
    derivedWarnings: params.derivedWarnings,
  };
}

function detectBuiltInRemoval(localReasons: string[] | undefined): boolean {
  if (!Array.isArray(localReasons)) return false;

  const text = localReasons.join(" ").toLowerCase();

  const builtInKeywords = [
    "built-in",
    "built in",
    "built-in wardrobe",
    "built-in cabinet",
    "fixed cabinetry",
    "closet system",
    "wall-integrated shelving",
  ];

  const removalKeywords = [
    "removed",
    "replaced",
    "deleted",
    "walled over",
  ];

  const hasBuiltInRef = builtInKeywords.some((k) => text.includes(k));
  const hasRemovalRef = removalKeywords.some((k) => text.includes(k));

  return hasBuiltInRef && hasRemovalRef;
}

function detectFurnitureAgainstWallSignal(input: {
  localReasons?: string[];
  warnings?: string[];
  geminiDetails?: any;
}): boolean {
  const details = input.geminiDetails && typeof input.geminiDetails === "object"
    ? input.geminiDetails
    : {};

  const explicitFlag =
    details.bedAgainstWall === true ||
    details.sofaAgainstWall === true ||
    details.cabinetAgainstWall === true ||
    details.furnitureAgainstWall === true;

  if (explicitFlag) return true;

  const textParts: string[] = [];
  if (Array.isArray(input.localReasons)) textParts.push(...input.localReasons);
  if (Array.isArray(input.warnings)) textParts.push(...input.warnings);
  textParts.push(
    String(details.reason ?? ""),
    String(details.explanation ?? ""),
    String(details.summary ?? ""),
    String(details.message ?? "")
  );

  const text = textParts.join(" ").toLowerCase();
  const hasLargeFurniture = /(bed|sofa|couch|cabinet|wardrobe|dresser)/.test(text);
  const hasWallContact = /(against\s+wall|flush\s+against\s+wall|touch(ing)?\s+wall|wall\s+plane)/.test(text);

  return hasLargeFurniture && hasWallContact;
}

type ClosetRegionDescriptor = {
  id: string;
  wallPosition: string;
  horizontalBand: string;
  verticalBand: string;
  bboxText?: string;
};

function normalizeOpeningTypeForComparison(type: unknown): string {
  const raw = String(type || "").trim().toLowerCase();
  if (!raw) return "unknown";
  if (raw === "closet" || raw === "closet_door" || raw === "closet door" || raw === "wardrobe sliding door" || raw === "wardrobe_door") {
    return "closet_door";
  }
  if (raw === "archway" || raw === "walk-through" || raw === "walkthrough" || raw === "walk_through" || raw === "passthrough" || raw === "pass_through") {
    return "walkthrough";
  }
  return raw;
}

type DecorObjectCandidate = {
  type: string;
  bbox?: [number, number, number, number] | null;
};

type GrayFrame = {
  data: Uint8Array;
  width: number;
  height: number;
};

type FloorlineBreakSignal = {
  detected: boolean;
  floorY: number | null;
  baselineMaxGapPx: number;
  candidateMaxGapPx: number;
  gapDeltaPx: number;
  openingBbox: [number, number, number, number] | null;
};

type CornerRectangleSignal = {
  lost: boolean;
  baselineRectangles: number;
  candidateRectangles: number;
  representativeBbox: [number, number, number, number] | null;
};

function normalizeDecorObjectType(type: unknown): string {
  const raw = String(type || "").trim().toLowerCase();
  if (!raw) return "";
  if (raw === "wall art" || raw === "wall-art") return "wall_art";
  if (raw === "wall decor" || raw === "wall-decoration" || raw === "wall decoration") return "wall_decor";
  if (raw === "picture frame" || raw === "framed art" || raw === "framed_art") return "picture_frame";
  return raw.replace(/\s+/g, "_");
}

function normalizeBboxCandidate(input: any): [number, number, number, number] | null {
  if (!Array.isArray(input) || input.length !== 4) return null;
  const nums = input.map((v: any) => Number(v));
  if (nums.some((v: number) => !Number.isFinite(v))) return null;
  let [x1, y1, x2, y2] = nums;
  const maybePixel = Math.max(Math.abs(x1), Math.abs(y1), Math.abs(x2), Math.abs(y2)) > 1.5;
  if (maybePixel) return null;
  x1 = Math.max(0, Math.min(1, x1));
  y1 = Math.max(0, Math.min(1, y1));
  x2 = Math.max(0, Math.min(1, x2));
  y2 = Math.max(0, Math.min(1, y2));
  if (x2 < x1) [x1, x2] = [x2, x1];
  if (y2 < y1) [y1, y2] = [y2, y1];
  if (x2 - x1 < 0.01 || y2 - y1 < 0.01) return null;
  return [x1, y1, x2, y2];
}

function bboxOverlapRatio(a: [number, number, number, number], b: [number, number, number, number]): number {
  const ix1 = Math.max(a[0], b[0]);
  const iy1 = Math.max(a[1], b[1]);
  const ix2 = Math.min(a[2], b[2]);
  const iy2 = Math.min(a[3], b[3]);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const interArea = iw * ih;
  if (interArea <= 0) return 0;
  const aArea = Math.max(0.0001, (a[2] - a[0]) * (a[3] - a[1]));
  return interArea / aArea;
}

function extractDecorObjectCandidates(geminiDetails: any): DecorObjectCandidate[] {
  if (!geminiDetails || typeof geminiDetails !== "object") return [];

  const buckets = [
    geminiDetails.detectedObjects,
    geminiDetails.objects,
    geminiDetails.wallObjects,
    geminiDetails.decorObjects,
  ];

  const fromArrays: DecorObjectCandidate[] = [];
  for (const bucket of buckets) {
    if (!Array.isArray(bucket)) continue;
    for (const item of bucket) {
      if (!item || typeof item !== "object") continue;
      const type = normalizeDecorObjectType(item.type || item.label || item.name || item.objectType);
      if (!type) continue;
      const bbox = normalizeBboxCandidate(item.bbox || item.box || item.region || item.bounds);
      fromArrays.push({ type, bbox });
    }
  }

  const summaryText = [
    String(geminiDetails.reason ?? ""),
    String(geminiDetails.explanation ?? ""),
    String(geminiDetails.summary ?? ""),
    String(geminiDetails.message ?? ""),
  ].join(" ").toLowerCase();

  const textHits: DecorObjectCandidate[] = [];
  if (/mirror/.test(summaryText)) textHits.push({ type: "mirror", bbox: null });
  if (/painting/.test(summaryText)) textHits.push({ type: "painting", bbox: null });
  if (/artwork|wall\s*art/.test(summaryText)) textHits.push({ type: "artwork", bbox: null });
  if (/wall\s*decor|wall\s*decoration/.test(summaryText)) textHits.push({ type: "wall_decor", bbox: null });
  if (/picture\s*frame|framed\s*art/.test(summaryText)) textHits.push({ type: "picture_frame", bbox: null });

  return [...fromArrays, ...textHits];
}

async function loadGrayFrame(imagePath: string, maxDim = 512): Promise<GrayFrame> {
  const meta = await sharp(imagePath).metadata();
  const srcW = meta.width || 0;
  const srcH = meta.height || 0;
  if (!srcW || !srcH) {
    return { data: new Uint8Array(0), width: 0, height: 0 };
  }

  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const width = Math.max(96, Math.round(srcW * scale));
  const height = Math.max(96, Math.round(srcH * scale));
  const { data } = await sharp(imagePath)
    .rotate()
    .resize(width, height, { fit: "fill" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return {
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    width,
    height,
  };
}

function sobelEdgeMap(gray: Uint8Array, width: number, height: number, threshold: number): Uint8Array {
  const out = new Uint8Array(width * height);
  if (!width || !height || gray.length !== width * height) return out;

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const idx = y * width + x;
      const gx =
        gray[idx - width - 1] + 2 * gray[idx - 1] + gray[idx + width - 1] -
        gray[idx - width + 1] - 2 * gray[idx + 1] - gray[idx + width + 1];
      const gy =
        gray[idx - width - 1] + 2 * gray[idx - width] + gray[idx - width + 1] -
        gray[idx + width - 1] - 2 * gray[idx + width] - gray[idx + width + 1];
      const mag = Math.sqrt(gx * gx + gy * gy);
      if (mag >= threshold) out[idx] = 1;
    }
  }

  return out;
}

function findDominantFloorlineY(edges: Uint8Array, width: number, height: number): number | null {
  if (!width || !height || edges.length !== width * height) return null;
  const yStart = Math.max(0, Math.floor(height * 0.55));
  const yEnd = Math.max(yStart + 1, Math.floor(height * 0.95));

  let bestY = -1;
  let bestScore = -1;

  for (let y = yStart; y < yEnd; y += 1) {
    const rowOffset = y * width;
    let rowEdges = 0;
    for (let x = 0; x < width; x += 1) {
      if (edges[rowOffset + x]) rowEdges += 1;
    }

    const prev = y > 0 ? y - 1 : y;
    const next = y < height - 1 ? y + 1 : y;
    const neighborBoost = (() => {
      let count = 0;
      for (const yy of [prev, next]) {
        const off = yy * width;
        for (let x = 0; x < width; x += 1) {
          if (edges[off + x]) count += 1;
        }
      }
      return count * 0.25;
    })();

    const score = rowEdges + neighborBoost;
    if (score > bestScore) {
      bestScore = score;
      bestY = y;
    }
  }

  if (bestY < 0) return null;
  if (bestScore < Math.max(12, width * 0.05)) return null;
  return bestY;
}

function rowSegments(edges: Uint8Array, width: number, y: number, minLen: number): Array<{ start: number; end: number }> {
  const segments: Array<{ start: number; end: number }> = [];
  if (y < 0) return segments;
  const off = y * width;
  let start = -1;

  for (let x = 0; x < width; x += 1) {
    const on = edges[off + x] === 1;
    if (on && start < 0) start = x;
    if (!on && start >= 0) {
      const end = x - 1;
      if (end - start + 1 >= minLen) segments.push({ start, end });
      start = -1;
    }
  }

  if (start >= 0) {
    const end = width - 1;
    if (end - start + 1 >= minLen) segments.push({ start, end });
  }

  return segments;
}

function maxSegmentGap(
  segments: Array<{ start: number; end: number }>,
  width: number
): { maxGap: number; gapStart: number; gapEnd: number } {
  if (!segments.length) {
    return { maxGap: width, gapStart: 0, gapEnd: Math.max(0, width - 1) };
  }

  let maxGap = 0;
  let gapStart = 0;
  let gapEnd = 0;

  for (let i = 0; i < segments.length - 1; i += 1) {
    const start = segments[i].end + 1;
    const end = segments[i + 1].start - 1;
    const gap = Math.max(0, end - start + 1);
    if (gap > maxGap) {
      maxGap = gap;
      gapStart = start;
      gapEnd = end;
    }
  }

  return { maxGap, gapStart, gapEnd };
}

async function detectFloorlineBreakSignal(
  baselinePath: string,
  candidatePath: string
): Promise<FloorlineBreakSignal> {
  const [baseline, candidate] = await Promise.all([
    loadGrayFrame(baselinePath, 512),
    loadGrayFrame(candidatePath, 512),
  ]);

  if (!baseline.width || !candidate.width || baseline.width !== candidate.width || baseline.height !== candidate.height) {
    return {
      detected: false,
      floorY: null,
      baselineMaxGapPx: 0,
      candidateMaxGapPx: 0,
      gapDeltaPx: 0,
      openingBbox: null,
    };
  }

  const width = baseline.width;
  const height = baseline.height;
  const baseEdges = sobelEdgeMap(baseline.data, width, height, 48);
  const candEdges = sobelEdgeMap(candidate.data, width, height, 48);

  const floorY = findDominantFloorlineY(baseEdges, width, height);
  if (floorY === null) {
    return {
      detected: false,
      floorY: null,
      baselineMaxGapPx: 0,
      candidateMaxGapPx: 0,
      gapDeltaPx: 0,
      openingBbox: null,
    };
  }

  const minLen = Math.max(6, Math.floor(width * 0.03));
  const baselineSegments = rowSegments(baseEdges, width, floorY, minLen);
  const candidateSegments = rowSegments(candEdges, width, floorY, minLen);

  const baselineGap = maxSegmentGap(baselineSegments, width);
  const candidateGap = maxSegmentGap(candidateSegments, width);
  const gapDeltaPx = candidateGap.maxGap - baselineGap.maxGap;
  const minGapThresholdPx = Math.max(40, Math.floor(width * 0.08));
  const detected = candidateGap.maxGap > minGapThresholdPx && gapDeltaPx > Math.max(8, Math.floor(width * 0.02));

  const openingBbox: [number, number, number, number] | null = detected
    ? [
        Math.max(0, Math.min(1, candidateGap.gapStart / width)),
        Math.max(0, Math.min(1, (floorY - Math.max(10, Math.floor(height * 0.12))) / height)),
        Math.max(0, Math.min(1, candidateGap.gapEnd / width)),
        Math.max(0, Math.min(1, Math.min(height - 1, floorY + Math.max(8, Math.floor(height * 0.04))) / height)),
      ]
    : null;

  return {
    detected,
    floorY,
    baselineMaxGapPx: baselineGap.maxGap,
    candidateMaxGapPx: candidateGap.maxGap,
    gapDeltaPx,
    openingBbox,
  };
}

function connectedComponents(
  map: Uint8Array,
  width: number,
  height: number,
  minPixels: number
): Array<{ points: number; bbox: { x1: number; y1: number; x2: number; y2: number } }> {
  const visited = new Uint8Array(map.length);
  const out: Array<{ points: number; bbox: { x1: number; y1: number; x2: number; y2: number } }> = [];
  const neighbors = [
    -width - 1, -width, -width + 1,
    -1, 1,
    width - 1, width, width + 1,
  ];

  for (let i = 0; i < map.length; i += 1) {
    if (!map[i] || visited[i]) continue;
    const stack = [i];
    visited[i] = 1;

    let points = 0;
    let x1 = width;
    let y1 = height;
    let x2 = 0;
    let y2 = 0;

    while (stack.length > 0) {
      const idx = stack.pop() as number;
      points += 1;
      const y = Math.floor(idx / width);
      const x = idx - y * width;
      if (x < x1) x1 = x;
      if (y < y1) y1 = y;
      if (x > x2) x2 = x;
      if (y > y2) y2 = y;

      for (const offset of neighbors) {
        const next = idx + offset;
        if (next < 0 || next >= map.length) continue;
        if (!map[next] || visited[next]) continue;
        const ny = Math.floor(next / width);
        const nx = next - ny * width;
        if (Math.abs(nx - x) > 1 || Math.abs(ny - y) > 1) continue;
        visited[next] = 1;
        stack.push(next);
      }
    }

    if (points >= minPixels) {
      out.push({ points, bbox: { x1, y1, x2, y2 } });
    }
  }

  return out;
}

function detectCornerRectangles(frame: GrayFrame): Array<[number, number, number, number]> {
  const { data, width, height } = frame;
  if (!width || !height || data.length !== width * height) return [];

  const cornerMap = new Uint8Array(width * height);
  const gxThreshold = 28;
  const gyThreshold = 28;
  const yStart = Math.floor(height * 0.12);
  const yEnd = Math.floor(height * 0.92);

  for (let y = Math.max(1, yStart); y < Math.min(height - 1, yEnd); y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const idx = y * width + x;
      const gx = Math.abs(data[idx + 1] - data[idx - 1]);
      const gy = Math.abs(data[idx + width] - data[idx - width]);
      if (gx >= gxThreshold && gy >= gyThreshold) {
        cornerMap[idx] = 1;
      }
    }
  }

  const comps = connectedComponents(cornerMap, width, height, Math.max(8, Math.floor(width * height * 0.00005)));
  const rectangles: Array<[number, number, number, number]> = [];

  for (const comp of comps) {
    const bw = comp.bbox.x2 - comp.bbox.x1 + 1;
    const bh = comp.bbox.y2 - comp.bbox.y1 + 1;
    if (bw < width * 0.06 || bh < height * 0.10) continue;

    const aspect = bw / Math.max(1, bh);
    if (aspect < 0.35 || aspect > 3.2) continue;

    const area = bw * bh;
    const density = comp.points / Math.max(1, area);
    if (density > 0.30) continue;

    rectangles.push([
      comp.bbox.x1 / width,
      comp.bbox.y1 / height,
      comp.bbox.x2 / width,
      comp.bbox.y2 / height,
    ]);
  }

  return rectangles;
}

async function detectCornerRectangleLossSignal(
  baselinePath: string,
  candidatePath: string
): Promise<CornerRectangleSignal> {
  const [baseline, candidate] = await Promise.all([
    loadGrayFrame(baselinePath, 512),
    loadGrayFrame(candidatePath, 512),
  ]);

  if (!baseline.width || !candidate.width || baseline.width !== candidate.width || baseline.height !== candidate.height) {
    return {
      lost: false,
      baselineRectangles: 0,
      candidateRectangles: 0,
      representativeBbox: null,
    };
  }

  const baselineRects = detectCornerRectangles(baseline);
  const candidateRects = detectCornerRectangles(candidate);
  const lost = baselineRects.length > 0 && candidateRects.length < baselineRects.length;

  return {
    lost,
    baselineRectangles: baselineRects.length,
    candidateRectangles: candidateRects.length,
    representativeBbox: lost ? baselineRects[0] ?? null : null,
  };
}

function collectClosetRegionDescriptors(baseline: StructuralBaseline | null | undefined): ClosetRegionDescriptor[] {
  if (!baseline || !Array.isArray(baseline.openings)) return [];

  return baseline.openings
    .filter((opening) => normalizeOpeningTypeForComparison((opening as any)?.type) === "closet_door")
    .map((opening) => {
      const maybeBbox = (opening as any)?.bbox;
      const bboxText = Array.isArray(maybeBbox) && maybeBbox.length === 4
        ? `bbox=[${maybeBbox.map((value: any) => Number(value)).join(",")}]`
        : undefined;
      return {
        id: String(opening.id || "closet"),
        wallPosition: String(opening.wallPosition || opening.wallIndex || "unknown"),
        horizontalBand: String(opening.horizontalBand || opening.relativeHorizontalPosition || "unknown"),
        verticalBand: String(opening.verticalBand || "unknown"),
        bboxText,
      };
    });
}

function buildClosetSurfaceExclusionConstraintBlock(
  baseline: StructuralBaseline | null | undefined,
  mode: "soft" | "hard"
): { block: string; regionCount: number } {
  const regions = collectClosetRegionDescriptors(baseline);
  if (!regions.length) return { block: "", regionCount: 0 };

  const regionLines = regions.map((region) => {
    const bboxSuffix = region.bboxText ? `, ${region.bboxText}` : "";
    return `- ${region.id}: wall=${region.wallPosition}, horizontal=${region.horizontalBand}, vertical=${region.verticalBand}${bboxSuffix}`;
  });

  const modeRules = mode === "soft"
    ? [
        "Treat these closet-door wall bands as no-go placement surfaces for large furniture.",
        "Do not place beds, sofas, wardrobes, or cabinets directly in front of these regions.",
        "Preserve closet-door visibility and operability.",
      ]
    : [
        "You MUST treat these closet-door regions as strict no-placement surfaces.",
        "Do not place or align large furniture against these regions.",
        "Keep closet-door openings visibly intact and operable.",
      ];

  const block = `
================ CLOSET PRESERVATION SURFACE EXCLUSION ================
Closet door regions detected from structural baseline:

${regionLines.join("\n")}

${modeRules.join("\n")}
=======================================================================
`;

  return { block, regionCount: regions.length };
}

function buildInvariantHints(localSignals: {
  windowsBefore?: number | null;
  windowsAfter?: number | null;
  doorsBefore?: number | null;
  doorsAfter?: number | null;
  closetDoorsBefore?: number | null;
  closetDoorsAfter?: number | null;
  builtInRemovalDetected?: boolean;
  wallDriftPct?: number | null;
  maskedEdgeDriftPct?: number | null;
}): string[] {
  const hints: string[] = [];

  const normalizeCount = (value?: number | null) =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;

  const hasOpeningCountSignal =
    typeof localSignals.windowsBefore === "number" ||
    typeof localSignals.windowsAfter === "number" ||
    typeof localSignals.doorsBefore === "number" ||
    typeof localSignals.doorsAfter === "number" ||
    typeof localSignals.closetDoorsBefore === "number" ||
    typeof localSignals.closetDoorsAfter === "number";

  const totalOpeningsBefore =
    normalizeCount(localSignals.windowsBefore) +
    normalizeCount(localSignals.doorsBefore) +
    normalizeCount(localSignals.closetDoorsBefore);

  const totalOpeningsAfter =
    normalizeCount(localSignals.windowsAfter) +
    normalizeCount(localSignals.doorsAfter) +
    normalizeCount(localSignals.closetDoorsAfter);

  const openingCountDecrease =
    hasOpeningCountSignal && totalOpeningsAfter < totalOpeningsBefore;

  const builtInRemovalDetected = localSignals.builtInRemovalDetected === true;
  const wallDriftHigh =
    typeof localSignals.wallDriftPct === "number" &&
    localSignals.wallDriftPct >= 35;
  const maskedEdgeDriftHigh =
    typeof localSignals.maskedEdgeDriftPct === "number" &&
    localSignals.maskedEdgeDriftPct >= 35;

  const wallDriftLow =
    typeof localSignals.wallDriftPct !== "number" ||
    localSignals.wallDriftPct < 20;
  const maskedEdgeDriftLow =
    typeof localSignals.maskedEdgeDriftPct !== "number" ||
    localSignals.maskedEdgeDriftPct < 20;

  const suspectOpeningAlteration =
    openingCountDecrease ||
    builtInRemovalDetected ||
    wallDriftHigh ||
    maskedEdgeDriftHigh;

  if (suspectOpeningAlteration) {
    hints.push(
      "Local structural signals indicate a potential change to a wall opening or built-in element. Carefully verify whether any doors, windows, or closet openings have been removed, reduced, relocated, or infilled. Do not assume occlusion — confirm visually whether the wall plane has become continuous where an opening previously existed."
    );
  } else if (!openingCountDecrease && !builtInRemovalDetected && wallDriftLow && maskedEdgeDriftLow) {
    hints.push("Local structural signals do not indicate a clear opening identity issue, but still verify wall-plane continuity and opening identity visually between BEFORE and AFTER.");
  }

  return hints;
}

const STRUCTURAL_INVARIANT_BASE_PROMPT = `
You are a structural architectural validator.

Your task is to detect removal, infill, relocation, or structural alteration
of wall openings between BEFORE and AFTER images.

A wall opening is defined as:

Any framed, recessed, or penetrative void through a wall plane.
This includes (but is not limited to):
- windows
- doors
- sliding doors
- closet doors
- internal pass-throughs
- recessed cavities
- any visible framed penetration of a wall surface

OPENING SIZE INVARIANT

For each wall opening identified in BEFORE, the corresponding opening in AFTER
must remain approximately the same perceptual width and height relative to the wall.

An opening is considered structurally altered if:

- its width appears noticeably wider or narrower than in BEFORE
- its height appears noticeably taller or shorter than in BEFORE
- the width-to-height proportion of the opening changes
- the opening occupies a significantly larger or smaller portion of the wall

Minor perspective normalization, lighting adjustments, or camera correction
are acceptable and should NOT be considered resizing.

Curtains, blinds, furniture, or decor may partially occlude an opening,
but they must NOT alter the perceived structural size of the opening frame.

If the opening frame is still present but appears noticeably resized,
treat this as a structural alteration.

Large architectural openings such as sliding glass doors or wide windows
are structural anchors and must remain identical in perceptual size
and position relative to the wall.

GLOBAL LIGHT ANCHOR (MANDATORY)

Identify the primary external light-source opening in BEFORE
(for example: a large sliding door or dominant exterior-facing window).

If that light-source opening in AFTER is no longer a penetrative opening
and appears replaced by continuous wall surface, decor, or an artificial
light source (such as a lamp), classify this as infill/removal.

Do NOT classify as valid occlusion when the wall plane behind furniture
becomes continuous and opaque across the previous opening region.

Occlusion by furniture, window treatments (curtains, blinds, drapes, shutters),
or temporary movable objects is NOT removal ONLY IF ALL of the following remain true:

- The structural frame edges are still visibly present,
- The depth void or light cavity of the opening remains visible,
- The wall plane does NOT become continuous across the prior opening boundary.

Translucent or sheer window treatments that allow light through and clearly
maintain the silhouette of the opening should be treated as occlusion,
not removal.

If any of the above conditions are not satisfied, treat it as structural removal.

Replacement of an opening with continuous wall surface IS removal.
Loss of visible frame continuity IS removal.
Loss of depth void/light cavity IS removal.
Expansion of wall plane into a former opening cavity IS removal.

You must:

1) Count total structural wall openings in BEFORE.
2) Count total structural wall openings in AFTER.
3) Compare approximate wall locations of each opening.
4) Determine whether any opening present in BEFORE is:
   - missing in AFTER
   - replaced by continuous wall
   - relocated
  - structurally resized
   - merely occluded (meeting ALL occlusion conditions above)
5) Detect if any wall plane expanded into a previous opening cavity.

IMPORTANT:
If opening count decreases, you must assume removal UNLESS you can clearly
verify preserved frame continuity AND preserved depth void.

If an opening is partially obscured by a new object (e.g., a tall plant or a lamp),
but the wall boundary behind it is logically intact, do NOT flag as removal.

Do not speculate. If uncertain between occlusion and removal, prefer removal.

Return STRICT JSON only. No prose outside JSON.

Required JSON format:

{
  "openingRemoved": boolean,
  "openingRelocated": boolean,
  "openingInfilled": boolean,
  "openingResized": boolean,
  "analysis": string,
  "confidence": number
}

Set openingRelocated=true if the opening appears moved to a different wall location.
Set openingInfilled=true if a former opening area is now continuous wall.
Set openingRemoved=true if an opening present in BEFORE is absent in AFTER.
Set openingResized=true if the opening frame remains present but its width, height, or proportions differ noticeably from BEFORE.
Set analysis to a short reason (<= 140 chars) naming the key opening decision.
Set confidence to a number between 0 and 1.
`;

async function runStructuralInvariantGeminiCheck(
  beforeImageUrl: string,
  afterImageUrl: string,
  hintFlags: string[] = [],
  options?: { jobId?: string; imageId?: string; attempt?: number }
): Promise<{
  fail: boolean;
  confidence: number;
  reason: string;
  openingViolationDetected: boolean;
  violationType?: StructuralInvariantViolationType;
  raw: any;
}> {
  const hintBlock =
    hintFlags.length > 0
      ? `\n\nLocal structural review note (informative only, not authoritative):\n- ${hintFlags.join("\n- ")}`
      : "";
  const prompt = `${STRUCTURAL_INVARIANT_BASE_PROMPT}${hintBlock}`;

  logger.info(
    `[STRUCTURAL_INVARIANT_PROMPT] model=${STRUCTURAL_INVARIANT_MODEL} hints=${JSON.stringify(hintFlags)} promptChars=${prompt.length}`
  );

  const ai = getGeminiClient();
  const before = toBase64(beforeImageUrl).data;
  const after = toBase64(afterImageUrl).data;

  const requestStartedAt = Date.now();
  const response = await (ai as any).models.generateContent({
    model: STRUCTURAL_INVARIANT_MODEL,
    contents: [
      {
        role: "user",
        parts: [
          {
            text: prompt,
          },
          {
            text: "IMAGE_BEFORE:",
          },
          { inlineData: { mimeType: "image/webp", data: before } },
          {
            text: "IMAGE_AFTER:",
          },
          { inlineData: { mimeType: "image/webp", data: after } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      topP: 1,
      maxOutputTokens: 256,
      responseMimeType: "application/json",
    },
  } as any);
  logGeminiUsage({
    ctx: {
      jobId: options?.jobId || "",
      imageId: options?.imageId || "",
      stage: "validator",
      attempt: Number.isFinite(options?.attempt) ? Number(options?.attempt) : 1,
    },
    model: STRUCTURAL_INVARIANT_MODEL,
    callType: "validator",
    response,
    latencyMs: Date.now() - requestStartedAt,
  });

  const textParts = (response as any)?.candidates?.[0]?.content?.parts || [];
  const rawText = textParts.map((p: any) => p?.text || "").join("\n").trim();

  const failClosed = (reason: string, raw: any) => ({
    fail: true,
    confidence: 0,
    reason,
    openingViolationDetected: false,
    violationType: "other" as const,
    raw,
  });

  const extractJsonCandidate = (text: string): string => {
    if (!text) return "";
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
    if (fenced) return fenced;

    let start = -1;
    let depth = 0;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (char === "{") {
        if (start === -1) start = index;
        depth += 1;
      } else if (char === "}" && start !== -1) {
        depth -= 1;
        if (depth === 0) {
          return text.slice(start, index + 1);
        }
      }
    }

    return text.trim();
  };

  const jsonCandidate = extractJsonCandidate(rawText);

  let parsed: any = {};
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch {
    logger.error(`[STRUCTURAL_INVARIANT_PARSE_ERROR] rawText=${rawText}`);
    return failClosed("Invariant JSON parsing failed", {
      parse_error: true,
      rawText,
      jsonCandidate,
    });
  }

  const requiredKeys = [
    "openingRemoved",
    "openingRelocated",
    "openingInfilled",
    "openingResized",
    "confidence",
  ];

  for (const key of requiredKeys) {
    if (!(key in parsed)) {
      logger.error("[STRUCTURAL_INVARIANT_SCHEMA_ERROR]", { missingKey: key });
      return {
        fail: true,
        confidence: 0,
        reason: "Invariant schema invalid",
        openingViolationDetected: false,
        violationType: "other",
        raw: parsed,
      };
    }
  }

  const openingRemoved = parsed.openingRemoved === true;
  const openingRelocated = parsed.openingRelocated === true;
  const openingInfilled = parsed.openingInfilled === true;
  const openingResized = parsed.openingResized === true;
  const confidence =
    typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
      ? Math.max(0, Math.min(1, parsed.confidence))
      : 0;
  const analysis = typeof parsed.analysis === "string"
    ? parsed.analysis.trim().slice(0, 140)
    : "";
  const fail = openingRemoved || openingRelocated || openingInfilled || openingResized;
  const violationType: StructuralInvariantViolationType = openingRemoved
    ? "opening_removed"
    : openingRelocated
      ? "opening_relocated"
      : openingInfilled
        ? "opening_infilled"
        : openingResized
          ? "opening_resized"
        : "other";
  const reason = openingRemoved
    ? "openingRemoved=true"
    : openingRelocated
      ? "openingRelocated=true"
      : openingInfilled
        ? "openingInfilled=true"
        : openingResized
          ? "openingResized=true"
        : "no_opening_change";

  const normalizedParsed = {
    openingRemoved,
    openingRelocated,
    openingInfilled,
    openingResized,
    analysis,
    confidence,
    reason,
    violationType,
  };

  return {
    fail,
    confidence,
    reason,
    openingViolationDetected: fail,
    violationType,
    raw: normalizedParsed,
  };
}

async function debugRunInvariantReplay() {
  const cases = [
    {
      name: "job_362_attempt1",
      originalPath:
        "https://realenhance-bucket.s3.ap-southeast-2.amazonaws.com/realenhance/outputs/1772346967215-realenhance-job_362deb34-ecc6-4b40-9191-e116791e41d1-1772346955084-0kxwsaeturoh-canonical-1A.webp",
      generatedPath:
        "https://realenhance-bucket.s3.ap-southeast-2.amazonaws.com/realenhance/outputs/1772346982136-realenhance-job_362deb34-ecc6-4b40-9191-e116791e41d1-1772346955084-0kxwsaeturoh-canonical-1A-2.webp",
    },
    {
      name: "job_362_retry1",
      originalPath:
        "https://realenhance-bucket.s3.ap-southeast-2.amazonaws.com/realenhance/outputs/1772346967215-realenhance-job_362deb34-ecc6-4b40-9191-e116791e41d1-1772346955084-0kxwsaeturoh-canonical-1A.webp",
      generatedPath:
        "https://realenhance-bucket.s3.ap-southeast-2.amazonaws.com/realenhance/outputs/1772347011051-realenhance-job_362deb34-ecc6-4b40-9191-e116791e41d1-1772346955084-0kxwsaeturoh-canonical-1A-2-retry1.webp",
    },
    {
      name: "job_362_retry2",
      originalPath:
        "https://realenhance-bucket.s3.ap-southeast-2.amazonaws.com/realenhance/outputs/1772346967215-realenhance-job_362deb34-ecc6-4b40-9191-e116791e41d1-1772346955084-0kxwsaeturoh-canonical-1A.webp",
      generatedPath:
        "https://realenhance-bucket.s3.ap-southeast-2.amazonaws.com/realenhance/outputs/1772347039436-realenhance-job_362deb34-ecc6-4b40-9191-e116791e41d1-1772346955084-0kxwsaeturoh-canonical-1A-2-retry2.webp",
    },
  ];

  for (const c of cases) {
    console.log(`\n=== INVARIANT REPLAY: ${c.name} ===`);

    const result = await runStructuralInvariantGeminiCheck(
      c.originalPath,
      c.generatedPath,
      ["debug_replay"]
    );

    console.log("Raw Result:", result.raw);
    console.log("opening_removed:", result.raw?.opening_removed);
    console.log("wall_plane_continuity:", result.raw?.wall_plane_continuity);
    console.log("opening_occluded:", result.raw?.opening_occluded);
    console.log(
      "frame_continuity_preserved:",
      result.raw?.frame_continuity_preserved
    );
    console.log("confidence:", result.confidence);
    console.log("computed_fail:", result.fail);
  }
}

async function estimateClutterHeuristic(imagePath: string): Promise<Stage1BClutterHeuristicResult> {
  const { data, info } = await sharp(imagePath)
    .rotate()
    .resize(128, 128, { fit: "inside" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  if (!width || !height || data.length === 0) {
    return { score: 0, level: "low" };
  }

  let deltaSum = 0;
  let comparisons = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const center = data[idx];
      if (x + 1 < width) {
        deltaSum += Math.abs(center - data[idx + 1]);
        comparisons += 1;
      }
      if (y + 1 < height) {
        deltaSum += Math.abs(center - data[idx + width]);
        comparisons += 1;
      }
    }
  }

  const avgDelta = comparisons > 0 ? deltaSum / comparisons : 0;
  const score = Math.max(0, Math.min(1, avgDelta / 255));
  const roundedScore = Number(score.toFixed(3));
  const level: Stage1BClutterHeuristicResult["level"] =
    roundedScore >= 0.60 ? "high" : roundedScore >= 0.35 ? "medium" : "low";

  return { score: roundedScore, level };
}

function computeLaplacianMap(luma: Float32Array, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      const center = luma[index];
      const left = luma[index - 1];
      const right = luma[index + 1];
      const up = luma[index - width];
      const down = luma[index + width];
      out[index] = Math.abs(4 * center - left - right - up - down);
    }
  }
  return out;
}

function runKMeansLab(
  lab: Float32Array,
  width: number,
  height: number,
  clusterCount: number,
  maxIterations = 8
): Uint8Array {
  const pixelCount = width * height;
  const labels = new Uint8Array(pixelCount);
  const centers = new Float32Array(clusterCount * 3);

  for (let clusterIndex = 0; clusterIndex < clusterCount; clusterIndex += 1) {
    const sampleIndex = Math.min(
      pixelCount - 1,
      Math.floor(((clusterIndex + 1) / (clusterCount + 1)) * pixelCount)
    );
    const pixelOffset = sampleIndex * 3;
    const centerOffset = clusterIndex * 3;
    centers[centerOffset] = lab[pixelOffset];
    centers[centerOffset + 1] = lab[pixelOffset + 1];
    centers[centerOffset + 2] = lab[pixelOffset + 2];
  }

  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    const sums = new Float64Array(clusterCount * 3);
    const counts = new Uint32Array(clusterCount);

    for (let pixelIndex = 0; pixelIndex < pixelCount; pixelIndex += 1) {
      const pixelOffset = pixelIndex * 3;
      const l = lab[pixelOffset];
      const a = lab[pixelOffset + 1];
      const b = lab[pixelOffset + 2];

      let bestCluster = 0;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (let clusterIndex = 0; clusterIndex < clusterCount; clusterIndex += 1) {
        const centerOffset = clusterIndex * 3;
        const dl = l - centers[centerOffset];
        const da = a - centers[centerOffset + 1];
        const db = b - centers[centerOffset + 2];
        const distance = dl * dl + da * da + db * db;
        if (distance < bestDistance) {
          bestDistance = distance;
          bestCluster = clusterIndex;
        }
      }

      labels[pixelIndex] = bestCluster;
      counts[bestCluster] += 1;
      const sumOffset = bestCluster * 3;
      sums[sumOffset] += l;
      sums[sumOffset + 1] += a;
      sums[sumOffset + 2] += b;
    }

    for (let clusterIndex = 0; clusterIndex < clusterCount; clusterIndex += 1) {
      const count = counts[clusterIndex];
      if (count === 0) {
        continue;
      }
      const centerOffset = clusterIndex * 3;
      const sumOffset = clusterIndex * 3;
      centers[centerOffset] = sums[sumOffset] / count;
      centers[centerOffset + 1] = sums[sumOffset + 1] / count;
      centers[centerOffset + 2] = sums[sumOffset + 2] / count;
    }
  }

  return labels;
}

function countMask(mask: Uint8Array): number {
  let count = 0;
  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index]) {
      count += 1;
    }
  }
  return count;
}

function filterMaskComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  minAreaRatio: number,
  requireVerticalDominance: boolean
): Uint8Array {
  const filtered = new Uint8Array(mask.length);
  const visited = new Uint8Array(mask.length);
  const minArea = Math.max(1, Math.floor(width * height * minAreaRatio));

  for (let startIndex = 0; startIndex < mask.length; startIndex += 1) {
    if (!mask[startIndex] || visited[startIndex]) {
      continue;
    }

    const queue: number[] = [startIndex];
    const component: number[] = [];
    visited[startIndex] = 1;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;

    while (queue.length > 0) {
      const index = queue.pop()!;
      component.push(index);
      const x = index % width;
      const y = Math.floor(index / width);

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      const left = x > 0 ? index - 1 : -1;
      const right = x + 1 < width ? index + 1 : -1;
      const up = y > 0 ? index - width : -1;
      const down = y + 1 < height ? index + width : -1;

      if (left >= 0 && mask[left] && !visited[left]) {
        visited[left] = 1;
        queue.push(left);
      }
      if (right >= 0 && mask[right] && !visited[right]) {
        visited[right] = 1;
        queue.push(right);
      }
      if (up >= 0 && mask[up] && !visited[up]) {
        visited[up] = 1;
        queue.push(up);
      }
      if (down >= 0 && mask[down] && !visited[down]) {
        visited[down] = 1;
        queue.push(down);
      }
    }

    const componentArea = component.length;
    const componentWidth = Math.max(1, maxX - minX + 1);
    const componentHeight = Math.max(1, maxY - minY + 1);
    const verticalDominance = componentHeight / componentWidth;
    const keep =
      componentArea >= minArea &&
      (!requireVerticalDominance || verticalDominance > 1.05);

    if (keep) {
      for (const index of component) {
        filtered[index] = 1;
      }
    }
  }

  return filtered;
}

function buildWallMaskFromLab(
  lab: Float32Array,
  luma: Float32Array,
  width: number,
  height: number,
  clusterCount = 5
): Uint8Array {
  const labels = runKMeansLab(lab, width, height, clusterCount);
  const laplacian = computeLaplacianMap(luma, width, height);
  const pixelCount = width * height;

  const stats = new Array(clusterCount).fill(0).map(() => ({
    area: 0,
    sumLap: 0,
    sumLapSq: 0,
    minX: width,
    maxX: 0,
    minY: height,
    maxY: 0,
  }));

  let globalLapSum = 0;
  let globalLapSq = 0;

  for (let index = 0; index < pixelCount; index += 1) {
    const cluster = labels[index];
    const x = index % width;
    const y = Math.floor(index / width);
    const lap = laplacian[index];

    const stat = stats[cluster];
    stat.area += 1;
    stat.sumLap += lap;
    stat.sumLapSq += lap * lap;
    if (x < stat.minX) stat.minX = x;
    if (x > stat.maxX) stat.maxX = x;
    if (y < stat.minY) stat.minY = y;
    if (y > stat.maxY) stat.maxY = y;

    globalLapSum += lap;
    globalLapSq += lap * lap;
  }

  const globalLapMean = globalLapSum / Math.max(1, pixelCount);
  const globalLapVariance =
    globalLapSq / Math.max(1, pixelCount) - globalLapMean * globalLapMean;
  const maxClusterLapVariance = Math.max(120, globalLapVariance * 0.65);

  const eligibleClusters = new Set<number>();
  for (let cluster = 0; cluster < clusterCount; cluster += 1) {
    const stat = stats[cluster];
    if (stat.area <= 0) {
      continue;
    }

    const areaRatio = stat.area / pixelCount;
    if (areaRatio <= 0.15) {
      continue;
    }

    const meanLap = stat.sumLap / stat.area;
    const varianceLap = stat.sumLapSq / stat.area - meanLap * meanLap;
    const bboxWidth = Math.max(1, stat.maxX - stat.minX + 1);
    const bboxHeight = Math.max(1, stat.maxY - stat.minY + 1);
    const verticalDominance = bboxHeight / bboxWidth;

    if (varianceLap <= maxClusterLapVariance && verticalDominance > 1.05) {
      eligibleClusters.add(cluster);
    }
  }

  const rawMask = new Uint8Array(pixelCount);
  for (let index = 0; index < pixelCount; index += 1) {
    if (eligibleClusters.has(labels[index])) {
      rawMask[index] = 1;
    }
  }

  return filterMaskComponents(rawMask, width, height, 0.01, true);
}

async function loadLabFeatureMap(
  imagePath: string,
  width: number,
  height: number
): Promise<{ lab: Float32Array; luma: Float32Array; width: number; height: number }> {
  const { data, info } = await sharp(imagePath)
    .rotate()
    .resize(width, height, { fit: "fill" })
    .removeAlpha()
    .toColorspace("lab")
    .raw()
    .toBuffer({ resolveWithObject: true });

  const channels = info.channels || 3;
  const pixelCount = info.width * info.height;
  const lab = new Float32Array(pixelCount * 3);
  const luma = new Float32Array(pixelCount);

  for (let index = 0; index < pixelCount; index += 1) {
    const srcOffset = index * channels;
    const dstOffset = index * 3;
    const l = data[srcOffset] ?? 0;
    const a = data[srcOffset + 1] ?? 0;
    const b = data[srcOffset + 2] ?? 0;
    lab[dstOffset] = l;
    lab[dstOffset + 1] = a;
    lab[dstOffset + 2] = b;
    luma[index] = l;
  }

  return { lab, luma, width: info.width, height: info.height };
}

async function detectWallPlaneExpansion(
  baselinePath: string,
  candidatePath: string
): Promise<Stage1BWallDeltaResult> {
  const baselineMeta = await sharp(baselinePath).metadata();
  const baselineWidth = baselineMeta.width || 0;
  const baselineHeight = baselineMeta.height || 0;
  if (!baselineWidth || !baselineHeight) {
    return {
      hardFail: false,
      baselineArea: 0,
      candidateArea: 0,
      deltaRatio: 0,
      newWallRatio: 0,
      planeExpansionRatio: 0,
    };
  }

  const maxDimension = 640;
  const scale = Math.min(1, maxDimension / Math.max(baselineWidth, baselineHeight));
  const analysisWidth = Math.max(96, Math.round(baselineWidth * scale));
  const analysisHeight = Math.max(96, Math.round(baselineHeight * scale));

  const baseline = await loadLabFeatureMap(baselinePath, analysisWidth, analysisHeight);
  const candidate = await loadLabFeatureMap(candidatePath, analysisWidth, analysisHeight);

  const baselineMask = buildWallMaskFromLab(
    baseline.lab,
    baseline.luma,
    baseline.width,
    baseline.height,
    5
  );
  const candidateMask = buildWallMaskFromLab(
    candidate.lab,
    candidate.luma,
    candidate.width,
    candidate.height,
    5
  );

  const baselineArea = countMask(baselineMask);
  const candidateArea = countMask(candidateMask);

  const newWallMask = new Uint8Array(candidateMask.length);
  for (let index = 0; index < candidateMask.length; index += 1) {
    newWallMask[index] = candidateMask[index] && !baselineMask[index] ? 1 : 0;
  }

  const filteredNewWallMask = filterMaskComponents(
    newWallMask,
    analysisWidth,
    analysisHeight,
    0.002,
    false
  );
  const newWallArea = countMask(filteredNewWallMask);
  const baselineSafeArea = Math.max(1, baselineArea);
  const deltaRatio = (candidateArea - baselineArea) / baselineSafeArea;
  const newWallRatio = newWallArea / baselineSafeArea;
  const hardFail = newWallRatio > 0.03;

  return {
    hardFail,
    violationType: hardFail ? "wall_plane_expansion" : undefined,
    baselineArea,
    candidateArea,
    deltaRatio,
    newWallRatio,
    planeExpansionRatio: newWallRatio,
  };
}

async function publishWithOptionalBlackEdgeGuard(localPath: string, stageLabel: string) {
  if (FINAL_BLACK_EDGE_GUARD_ENABLED) {
    const guard = await applyFinalBlackEdgeGuard(localPath);
    if (guard.changed) {
      nLog(`[BLACK_EDGE_GUARD] stage=${stageLabel} action=cropped reason=${guard.reason}`);
    } else if (guard.reason !== "not_detected") {
      nLog(`[BLACK_EDGE_GUARD] stage=${stageLabel} action=skipped reason=${guard.reason}`);
    }
  }

  const deliveryPath = await prepareDeliveryExport(localPath, stageLabel);

  // Removed assertNoDarkBorder as per user request
  return publishImage(deliveryPath);
}

function extractStorageKeyFromUrl(url?: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.pathname.startsWith('/') ? u.pathname.slice(1) : u.pathname;
  } catch {
    return null;
  }
}

async function resolveGalleryThumbnailDerivative(params: {
  sourcePath: string;
  published: PublishResult;
  context: string;
}): Promise<{ thumbnailUrl: string; thumbS3Key: string | null }> {
  try {
    const thumb = await publishThumbnailVariant(params.sourcePath, {
      baseKeyHint: params.published.key,
    });
    return {
      thumbnailUrl: thumb.url,
      thumbS3Key: thumb.key || extractStorageKeyFromUrl(thumb.url),
    };
  } catch (err: any) {
    nLog(`[thumb-derivative] fallback_to_full context=${params.context} reason=${err?.message || err}`);
    return {
      thumbnailUrl: params.published.url,
      thumbS3Key: params.published.key || extractStorageKeyFromUrl(params.published.url),
    };
  }
}

function isStage2DeliveryStage(stageLabel: string): boolean {
  const normalizedStageLabel = String(stageLabel || "").trim().toLowerCase();
  return normalizedStageLabel === "2"
    || normalizedStageLabel.startsWith("2-")
    || normalizedStageLabel.endsWith("-2")
    || normalizedStageLabel.includes("stage2")
    || normalizedStageLabel.includes("partial-2");
}

async function upscaleAndEnhanceForDelivery(
  inputBuffer: Buffer,
  stageLabel: string,
  targetLongSide = DELIVERY_EXPORT_MIN_LONG_SIDE
): Promise<Buffer> {
  const baseImage = sharp(inputBuffer).rotate();
  const metadata = await baseImage.metadata();
  const width = metadata.width || 0;
  const height = metadata.height || 0;
  if (!width || !height) {
    throw new Error("Invalid image metadata for delivery export");
  }

  const currentLongSide = Math.max(width, height);
  const shouldResize = DELIVERY_EXPORT_UPSCALE_ENABLED && currentLongSide < targetLongSide;
  const resizeOptions = width >= height
    ? { width: targetLongSide }
    : { height: targetLongSide };
  const isStage2 = isStage2DeliveryStage(stageLabel);
  const enhancementsApplied = DELIVERY_EXPORT_ENHANCE_ENABLED && !isStage2;
  const shouldApplyStage2Polish = isStage2;

  const deliverySharpenTuning = getDeliveryExportSharpenTuning();
  let pipeline = baseImage.clone();

  if (shouldResize) {
    // Image-quality fix (2026-09-18): denoise the small native source BEFORE
    // the Lanczos upscale amplifies its JPEG/compression noise into grain
    // that the sharpen below would then amplify a second time. Only runs
    // when an actual interpolation upscale is happening (shouldResize) —
    // once Stage 1A exterior lands natively at 2K via Gemini 3 Pro, this
    // branch is skipped entirely and today's behavior is preserved exactly.
    if (deliverySharpenTuning.preResizeDenoiseEnabled) {
      pipeline = pipeline.median(3);
    }
    pipeline = pipeline.resize({
      ...resizeOptions,
      fit: "inside",
      kernel: sharp.kernel.lanczos3,
      withoutEnlargement: false,
    });
  }

  if (enhancementsApplied) {
    // Softened sharpen (was a flat m2:2.0) only when this image actually went
    // through the interpolation upscale above — that's the case a strong
    // unsharp mask amplifies noise/haloing instead of restoring real detail.
    // An image already at/above the target resolution (native Gemini-3-Pro
    // exterior output, or any already-large source) keeps the original,
    // stronger m2:2.0 pass since there's no upscale softness to compensate for.
    const deliverySharpenM2 = shouldResize
      ? deliverySharpenTuning.sharpenM2Upscaled
      : deliverySharpenTuning.sharpenM2Native;
    pipeline = pipeline
      .gamma(DELIVERY_EXPORT_GAMMA)
      .sharpen({
        sigma: DELIVERY_EXPORT_SHARPEN_STRENGTH,
        m1: 1.0,
        m2: deliverySharpenM2,
        x1: 2.0,
        y2: 10.0,
        y3: 20.0,
      })
      .modulate({ saturation: 1.03 });
  }

  nLog("[DELIVERY_EXPORT_MODE]", {
    stageLabel,
    enhancementsApplied,
    isStage2,
    stage2PolishApplied: shouldApplyStage2Polish,
    resized: shouldResize,
  });

  if (shouldApplyStage2Polish) {
    const resizedBuffer = await pipeline.withMetadata().toBuffer();
    const analysis = await analyzeFinalPresentationPolish(resizedBuffer);
    return applyFinalPresentationPolish(resizedBuffer, analysis);
  }

  return pipeline
    .withMetadata()
    .jpeg({
      quality: DELIVERY_EXPORT_JPEG_QUALITY,
      chromaSubsampling: "4:4:4",
      mozjpeg: true,
    })
    .toBuffer();
}

async function prepareDeliveryExport(localPath: string, stageLabel: string): Promise<string> {
  if (path.basename(localPath).includes("-delivery")) {
    return localPath;
  }

  const normalizedStageLabel = String(stageLabel || "").toLowerCase();
  if (normalizedStageLabel.includes("mask") || normalizedStageLabel.includes("failed") || normalizedStageLabel === "original") {
    return localPath;
  }

  const metadata = await sharp(localPath).metadata();
  const width = metadata.width || 0;
  const height = metadata.height || 0;
  if (!width || !height) {
    return localPath;
  }

  const currentLongSide = Math.max(width, height);
  const needsUpscale = DELIVERY_EXPORT_UPSCALE_ENABLED && currentLongSide < DELIVERY_EXPORT_MIN_LONG_SIDE;
  const needsEnhancement = DELIVERY_EXPORT_ENHANCE_ENABLED && !isStage2DeliveryStage(stageLabel);
  const needsStage2Polish = isStage2DeliveryStage(stageLabel);
  if (!needsUpscale && !needsEnhancement && !needsStage2Polish) {
    return localPath;
  }

  const safeSuffix = normalizedStageLabel.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "delivery";
  const exportPath = siblingOutPath(localPath, `-${safeSuffix}-delivery`, ".jpg");

  const inputBuffer = await fs.promises.readFile(localPath);
  const outputBuffer = await upscaleAndEnhanceForDelivery(inputBuffer, stageLabel, DELIVERY_EXPORT_MIN_LONG_SIDE);
  const outputMeta = await sharp(outputBuffer).metadata();

  await fs.promises.writeFile(exportPath, outputBuffer);

  nLog(
    `[DELIVERY_EXPORT] stage=${stageLabel} source=${width}x${height} target=${outputMeta.width || width}x${outputMeta.height || height} path=${exportPath}`
  );
  return exportPath;
}

async function detectStage1ABorderOrCornerArtifact(imagePath: string): Promise<boolean> {
  return false; // Disabled by user request
}

function computeCurtainRailFeatures(mask?: { width: number; height: number; data: Uint8Array }) {
  if (!mask || !mask.width || !mask.height || !mask.data) {
    return { horizontalLinesNearTop: 0, windowTopEdgeDensity: 0 };
  }

  const { width, height, data } = mask;
  const topBandHeight = Math.max(1, Math.floor(height * 0.2));
  const rowEdgeCounts = new Array(topBandHeight).fill(0);
  let topEdges = 0;

  for (let y = 0; y < topBandHeight; y++) {
    let rowCount = 0;
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      if (data[rowOffset + x]) {
        rowCount++;
        topEdges++;
      }
    }
    rowEdgeCounts[y] = rowCount;
  }

  const rowThreshold = Math.max(1, Math.floor(width * 0.15));
  const rowsWithLines = rowEdgeCounts.filter((c) => c >= rowThreshold).length;
  const horizontalLinesNearTop = rowsWithLines / Math.max(1, topBandHeight);
  const windowTopEdgeDensity = topEdges / Math.max(1, width * topBandHeight);

  return { horizontalLinesNearTop, windowTopEdgeDensity };
}

async function checkStage2AlreadyFinal(jobId: string, attemptedBy: string): Promise<boolean> {
  try {
    const current = await getJob(jobId);
    const status = current?.status as string | undefined;
    const finalStage = (current as any)?.finalStage as string | undefined;
    if (status === "complete" && finalStage === "2") {
      nLog(`[COMPLETION_GUARD] skip write — Stage2 already final jobId=${jobId} attemptedBy=${attemptedBy}`);
      const incomingType = attemptedBy === "edit"
        ? "edit"
        : attemptedBy === "region-edit"
          ? "region"
          : attemptedBy === "stage2_only"
            ? "stage1B"
            : "partial";
      nLog(`[COMPLETION_GUARD_BLOCKED] job=${jobId} attemptId=${attemptedBy} incomingType=${incomingType} finalStatusAlreadySet=true`);
      return true;
    }
  } catch {}
  return false;
}

async function completePartialJob(params: {
  jobId: string;
  triggerStage: "1B" | "2";
  finalStage: "1A" | "1B";
  finalPath: string;
  pub1AUrl?: string;
  pub1BUrl?: string;
  sceneMeta?: Record<string, any>;
  userMessage: string;
  reason: string;
  stageOutputs: { "1A": string; "1B"?: string };
  billingContext?: {
    payload?: any;
    sceneType?: string;
    stage1BUserSelected?: boolean;
    geminiHasFurniture?: boolean | null;
  };
}) {
  const { jobId, triggerStage, finalStage, finalPath, pub1AUrl, pub1BUrl, sceneMeta, userMessage, reason, stageOutputs, billingContext } = params;

  if (finalStage === "1A") {
    try {
      const stage1ATainted = await detectStage1ABorderOrCornerArtifact(finalPath);
      if (stage1ATainted) {
        nLog("[STAGE1A_TAINTED_FALLBACK_BLOCKED]", {
          jobId,
          triggerStage,
          reason,
          finalPath,
        });
        await safeWriteJobStatus(
          jobId,
          {
            status: "failed",
            errorMessage: "stage1a_tainted_fallback_blocked",
            currentStage: "1A",
            stage: "1A",
            meta: {
              stage1ATainted: true,
              stage1ATaintReason: "black_corner_or_border_detected",
              fallbackBlocked: true,
            },
          },
          "stage1a_tainted_fallback_blocked"
        );
        return;
      }
    } catch (taintErr: any) {
      nLog("[STAGE1A_TAINT_CHECK_ERROR]", {
        jobId,
        reason: taintErr?.message || String(taintErr),
      });
    }
  }

  let resultUrl = finalStage === "1A" ? pub1AUrl : pub1BUrl;
  if (!resultUrl) {
    const pub = await publishWithOptionalBlackEdgeGuard(finalPath, `partial-${finalStage}`);
    resultUrl = pub.url;
  }

  nLog(`[FALLBACK_TRIGGERED] stage=${triggerStage} reason=${reason}`);

  if (await checkStage2AlreadyFinal(jobId, triggerStage)) {
    return;
  }

  // Completion guard — partial completions have no validator result
  const currentJob = await getJob(jobId);
  const guard = canMarkJobComplete(currentJob as any, null, {
    outputUrl: resultUrl,
    finalStageRan: finalStage,
    expectedFinalStage: finalStage,
  });
  logCompletionGuard(jobId, guard);
  if (!guard.ok) {
    await safeWriteJobStatus(jobId, { status: "failed", errorMessage: `completion_guard_block: ${guard.reason}` }, "completion_guard_block");
    return;
  }

  const isManualRetry = (billingContext?.payload as any)?.retryType === "manual_retry";
  const existingRetryOutputs = Array.isArray((currentJob as any)?.retryOutputs)
    ? ((currentJob as any).retryOutputs as any[]).filter((v) => typeof v === "string" && v.trim().length > 0)
    : [];
  const nextRetryOutputs = isManualRetry && resultUrl
    ? (existingRetryOutputs.includes(resultUrl) ? existingRetryOutputs : [...existingRetryOutputs, resultUrl])
    : undefined;

  await safeWriteJobStatus(jobId, {
    status: "complete",
    success: true,
    completed: true,
    currentStage: "finalizing",
    finalStage: finalStage,
    resultStage: finalStage,
    finalOutputUrl: resultUrl,
    resultUrl,
    imageUrl: resultUrl,
    message: userMessage,
    latestRetryUrl: isManualRetry ? resultUrl : undefined,
    retryLatestUrl: isManualRetry ? resultUrl : undefined,
    retryLatestJobId: isManualRetry ? jobId : undefined,
    retryOutputs: nextRetryOutputs,
    stageUrls: {
      "1A": pub1AUrl ?? null,
      "1B": pub1BUrl ?? null,
      "2": null,
    },
    stageOutputs: {
      "1A": stageOutputs["1A"],
      "1B": stageOutputs["1B"],
    },
    meta: {
      ...(sceneMeta || {}),
      partial: true,
      fallbackStage: finalStage,
      fallbackReason: reason,
      userMessage,
    },
  }, `partial_complete:${reason}`);

  nLog(`[PARTIAL_COMPLETE] finalStage=${finalStage} resultUrl=${resultUrl}`);

  // Stamp parent job with latestRetryUrl so client can display retry output on the original card
  if (isManualRetry && resultUrl) {
    const retryParentJobIdForStamp = String((billingContext?.payload as any)?.retryParentJobId || "").trim();
    if (retryParentJobIdForStamp) {
      await updateJob(retryParentJobIdForStamp, {
        latestRetryUrl: resultUrl,
        retryLatestUrl: resultUrl,
        retryLatestJobId: jobId,
      }).catch(() => {});
    }
  }

  // Persist partial fallback output in gallery history as well.
  // This keeps enhanced history aligned with the image actually shown to users.
  if ((billingContext?.payload as any)?.agencyId && resultUrl) {
    const extractKey = (url?: string | null) => {
      if (!url) return null;
      try {
        const u = new URL(url);
        return u.pathname.startsWith('/') ? u.pathname.slice(1) : u.pathname;
      } catch {
        return null;
      }
    };

    const payloadAny = (billingContext?.payload as any) || {};
    const historyUserId = String(payloadAny.userId || "").trim();
    if (!historyUserId) {
      nLog(`[enhanced-images] Skipping partial fallback history record due to missing userId for job=${jobId}`);
    } else {
      const auditRef = generateAuditRef();
    const traceId = generateTraceId(jobId);
    const stagesCompleted: string[] = finalStage === "1B" ? ["1A", "1B"] : ["1A"];
    const historyOriginalUrl = payloadAny.remoteOriginalUrl || pub1AUrl || null;
    const originalKey = payloadAny.remoteOriginalKey || extractStorageKeyFromUrl(historyOriginalUrl);
    const enhancedKey = extractStorageKeyFromUrl(resultUrl);
    const thumbnail = await resolveGalleryThumbnailDerivative({
      sourcePath: finalPath,
      published: { url: resultUrl, kind: "s3", key: enhancedKey || undefined },
      context: `partial-${finalStage}`,
    });

      recordEnhancedImageHistory({
        agencyId: payloadAny.agencyId,
        userId: historyUserId,
        jobId,
        propertyId: payloadAny.propertyId || null,
        parentImageId: payloadAny.galleryParentImageId || null,
        source: "stage2",
        stagesCompleted,
        completionType: finalStage === "1B" ? "fallback_1b" : reason === "nothing_to_stage" ? "optimized_1a_success" : "fallback_1a",
        publicUrl: resultUrl,
        thumbnailUrl: thumbnail.thumbnailUrl,
        originalUrl: historyOriginalUrl,
        originalS3Key: originalKey,
        enhancedS3Key: enhancedKey,
        thumbS3Key: thumbnail.thumbS3Key,
        auditRef,
        traceId,
      }).catch((err) => {
        nLog(`[enhanced-images] Failed to record partial fallback image: ${err}`);
      });
    }
  }

  const finalizedJob = await getJob(jobId);
  const finalizedStatus = String((finalizedJob as any)?.status || "").toLowerCase();
  const isTerminalComplete = finalizedStatus === "complete" || finalizedStatus === "completed";
  const hasUsableFinalOutput = typeof resultUrl === "string" && resultUrl.length > 0;
  const billableFinalSuccess = isTerminalComplete && hasUsableFinalOutput;
  const isEnhancementJob = (billingContext?.payload as any)?.type === "enhance";
  const isFreeManualRetry = (billingContext?.payload as any)?.retryType === "manual_retry";
  const completionType: "fallback_1b" | "fallback_1a" = finalStage === "1B" ? "fallback_1b" : "fallback_1a";
  // A room that is never staged (a garage), or one where staging found
  // nothing to add: the enhanced photo IS the result, billed like "Enhance
  // only" (1 credit) — not refunded as a failed staging (owner, Nov 2026).
  const nothingToStage = reason === "nothing_to_stage";
  const finalDeliveredStage: "1A" | "1B" = finalStage;
  const requestedBeyond1A = !!(
    (billingContext?.payload as any)?.options?.declutter ||
    (billingContext?.payload as any)?.options?.virtualStage
  );
  const effectiveSceneType = String(
    billingContext?.sceneType || (billingContext?.payload as any)?.options?.sceneType || "interior"
  ).toLowerCase();
  const isExterior = effectiveSceneType === "exterior";
  const billingStage1ASuccess = !!(pub1AUrl || pub1BUrl || resultUrl);
  const billingStage1BSuccess = finalStage === "1B" ? !!(pub1BUrl || resultUrl) : false;
  const billingStage2Success = false;
  const billingEffectiveStage1B =
    billingStage1BSuccess &&
    ((billingContext?.stage1BUserSelected === true) || (billingContext?.geminiHasFurniture === true));
  const shouldChargeDeliveredFallback =
    isExterior ||
    nothingToStage ||
    completionType === "fallback_1b" ||
    (completionType === "fallback_1a" && !requestedBeyond1A);
  const actualCharge =
    billableFinalSuccess &&
    !isFreeManualRetry &&
    isEnhancementJob &&
    shouldChargeDeliveredFallback
      ? 1
      : 0;
  const reservationStage12Success =
    completionType === "fallback_1b" ||
    (completionType === "fallback_1a" && !requestedBeyond1A) ||
    nothingToStage ||
    isExterior;

  try {
    const agencyId = (billingContext?.payload as any)?.agencyId || null;
    const imagesUsed = billableFinalSuccess && !isFreeManualRetry && isEnhancementJob ? 1 : 0;
    if (billingContext?.payload) {
      await recordEnhanceBundleUsage(billingContext.payload, imagesUsed, agencyId);
    }
  } catch (usageErr) {
    nLog("[USAGE] Failed to record usage for partial completion (non-blocking):", (usageErr as any)?.message || usageErr);
  }

  nLog("[BILLING_CHARGE_TELEMETRY]", {
    jobId,
    imageId: (billingContext?.payload as any)?.imageId,
    stage1ASuccess: billingStage1ASuccess,
    stage1BSuccess: billingStage1BSuccess,
    stage2Success: billingStage2Success,
    finalCharge: actualCharge,
    path: "partial_fallback",
    stage1BUserSelected: billingContext?.stage1BUserSelected === true,
    geminiHasFurniture: billingContext?.geminiHasFurniture ?? null,
    billingEffectiveStage1B,
    billableFinalSuccess,
    completedStatus: finalizedStatus,
    isEnhancementJob,
    freeRetryNoAdditionalCharge: isFreeManualRetry,
  });

  try {
    await finalizeReservationFromWorker({
      jobId,
      stage12Success: reservationStage12Success,
      stage2Success: false,
      actualCharge,
    });
    nLog(
      `[BILLING] Finalized reservation for partial completion ${jobId}: stage12=${reservationStage12Success}, stage2=false, completionType=${completionType}, requestedBeyond1A=${requestedBeyond1A}`
    );
  } catch (billingErr) {
    nLog("[BILLING] Failed to finalize reservation for partial completion (non-blocking):", (billingErr as any)?.message || billingErr);
  }

  if (!isFreeManualRetry && isEnhancementJob) {
    try {
      await finalizeImageChargeFromWorker({
        jobId,
        stage1ASuccess: billingStage1ASuccess,
        stage1BSuccess: billingStage1BSuccess,
        stage2Success: billingStage2Success,
        sceneType: billingContext?.sceneType || "interior",
        // "optimized_1a_success": the enhanced photo is the intended result (billable).
        completionType: nothingToStage && completionType === "fallback_1a" ? "optimized_1a_success" : completionType,
        finalDeliveredStage,
        requestedBeyond1A,
        stage1BUserSelected: billingContext?.stage1BUserSelected === true,
        geminiHasFurniture: billingContext?.geminiHasFurniture ?? undefined,
      });
    } catch (chargeErr) {
      nLog("[BILLING] Failed to finalize charge for partial completion (non-blocking):", (chargeErr as any)?.message || chargeErr);
    }
  } else {
    nLog(`[BILLING] Skipping charge finalization for partial completion non-billable job type or free manual retry: ${jobId}`);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// CRITICAL: Global error handlers to prevent silent crashes (bus errors)
// ═══════════════════════════════════════════════════════════════════════════════

process.on('uncaughtException', (error, origin) => {
  logEvent("UNHANDLED_EXCEPTION", {
    kind: "uncaughtException",
    message: error?.message || String(error),
    origin,
  });
  console.error('[FATAL] Uncaught Exception:', {
    error: error.message,
    stack: error.stack,
    origin
  });
  // Log but don't exit immediately - let worker finish current job
  setTimeout(() => {
    console.error('[FATAL] Exiting after uncaught exception');
    process.exit(1);
  }, 5000);
});

process.on('unhandledRejection', (reason, promise) => {
  logEvent("UNHANDLED_EXCEPTION", {
    kind: "unhandledRejection",
    reason: String((reason as any)?.message || reason),
  });
  console.error('[FATAL] Unhandled Promise Rejection:', {
    reason,
    promise
  });
  // Don't exit - just log for debugging
});

// Module-level ref so shutdown handlers can access the BullMQ worker
// (assigned after the Worker constructor at the bottom of the file)
let _workerRef: import('bullmq').Worker | null = null;
let _queueEventsRef: QueueEvents | null = null;
let _queueSchedulerRef: { close?: () => Promise<void> } | null = null;

async function gracefulShutdown(signal: string) {
  logEvent("SYSTEM_START", { phase: "shutdown", signal });
  const FORCE_EXIT_MS = 10_000;
  const forceTimer = setTimeout(() => {
    console.error(`[WORKER] Forced exit after ${FORCE_EXIT_MS}ms`);
    process.exit(1);
  }, FORCE_EXIT_MS);
  // Prevent the timer from keeping the process alive
  forceTimer.unref();

  try {
    if (_queueEventsRef) {
      await _queueEventsRef.close();
      _queueEventsRef = null;
    }
    if (_queueSchedulerRef?.close) {
      await _queueSchedulerRef.close();
      _queueSchedulerRef = null;
    }
    if (_workerRef) {
      await _workerRef.close();
      logEvent("SYSTEM_START", { phase: "shutdown_complete" });
    }
  } catch (err) {
    logEvent("SYSTEM_ERROR", {
      phase: "shutdown",
      error: (err as any)?.message || String(err),
    });
    console.error('[WORKER] Error closing worker:', err);
  }
  process.exit(0);
}

process.on('SIGTERM', () => { gracefulShutdown('SIGTERM'); });
process.on('SIGINT', () => { gracefulShutdown('SIGINT'); });

// ═══════════════════════════════════════════════════════════════════════════════

/**
 * OPTIMIZED GEMINI API CALL STRATEGY
 * ==================================
 * 
 * To minimize costs and API calls, we use these strategies:
 * 
 * Case A - Enhance Only (no declutter, no staging):
 *   • Stage 1A: Sharp pre-process → 1 Gemini call (enhance-only prompt) → save as 1A
 *   • Total: 1 Gemini call per image
 * 
 * Case B - Enhance + Declutter (no staging):
 *   • Stage 1A: Sharp pre-process → save as 1A (no Gemini, just technical prep)
 *   • Stage 1B: 1 Gemini call (combined enhance+declutter prompt) → save as 1B
 *   • Total: 1 Gemini call per image (saves cost vs separate enhance + declutter)
 * 
 * Case C - Enhance + Declutter + Staging:
 *   • Stage 1A: Sharp pre-process → save as 1A (no Gemini)
 *   • Stage 1B: 1 Gemini call (combined enhance+declutter prompt) → save as 1B
 *   • Stage 2: 1 Gemini call (virtual staging) → save as 2
 *   • Total: 2 Gemini calls per image
 * 
 * Maximum reduction: From 3 potential calls → 2 max, 1 typical
 */

type Stage2ValidationPipelineContext<TSpecialistResults = any, TComplianceDecision = any> = {
  jobId: string;
  source?: string;
  runSpecialists: () => Promise<{
    specialistResults: TSpecialistResults;
    specialistAdvisorySignals: string[];
    specialistCompletionSummary?: SpecialistCompletionSummary;
  }>;
  runUnified: (args: {
    specialistResults: TSpecialistResults;
    specialistAdvisorySignals: string[];
    specialistCompletionSummary?: SpecialistCompletionSummary;
  }) => Promise<UnifiedValidationResult | undefined>;
  runCompliance: (args: {
    specialistResults: TSpecialistResults;
    specialistAdvisorySignals: string[];
    specialistCompletionSummary?: SpecialistCompletionSummary;
    unifiedValidation: UnifiedValidationResult | undefined;
  }) => Promise<TComplianceDecision>;
};

type Stage2ValidationPipelineResult<TSpecialistResults = any, TComplianceDecision = any> = {
  specialistResults: TSpecialistResults;
  specialistAdvisorySignals: string[];
  specialistCompletionSummary?: SpecialistCompletionSummary;
  unifiedValidation: UnifiedValidationResult | undefined;
  complianceDecision: TComplianceDecision;
};

type SpecialistOrchestrationStatus =
  | "completed"
  | "failed"
  | "timeout"
  | "retry_attempted"
  | "retry_succeeded"
  | "retry_failed";

type SpecialistLifecycle = {
  name: "opening" | "fixture" | "floor" | "envelope";
  status: SpecialistOrchestrationStatus;
  retryCount: number;
  startTime: number;
  completionTime: number;
  durationMs: number;
  available: boolean;
  error?: string;
};

type SpecialistCompletionSummary = {
  expectedSpecialistCount: number;
  completedCount: number;
  failedCount: number;
  retryFailedCount: number;
  namesOfMissingSpecialists: string[];
  allSpecialistsSettled: boolean;
  allSpecialistsCompleted: boolean;
  lifecycles: SpecialistLifecycle[];
};

function emitValidatorBlockEnd(
  jobId: string,
  validator: string,
  durationMs: number,
  extra: Record<string, unknown> = {}
): void {
  try {
    vDetailLog(JSON.stringify({
      event: "VALIDATOR_BLOCK_END",
      jobId,
      validator,
      phase: "validator_block",
      durationMs: Math.max(0, Math.round(durationMs)),
      ...extra,
    }));
  } catch (err: any) {
    nLog("[VALIDATOR_BLOCK_END_LOG_ERROR]", {
      jobId,
      validator,
      error: String(err?.message || err || "validator_block_log_error"),
    });
  }
}

async function orchestrateSpecialistsWithRetry<T>(params: {
  jobId: string;
  imageId?: string;
  attempt: number;
  source: string;
  maxRetries: number;
  timeoutMs: number;
  timeoutMsBySpecialist?: Partial<Record<"opening" | "fixture" | "floor" | "envelope", number>>;
  tasks: Record<"opening" | "fixture" | "floor" | "envelope", () => Promise<T>>;
}): Promise<{
  results: Partial<Record<"opening" | "fixture" | "floor" | "envelope", T>>;
  summary: SpecialistCompletionSummary;
}> {
  const names: Array<"opening" | "fixture" | "floor" | "envelope"> = ["opening", "fixture", "floor", "envelope"];
  const runWithTimeout = async <R>(promise: Promise<R>, timeoutMs: number, name: string): Promise<R> => {
    if (!(timeoutMs > 0)) return promise;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeoutPromise = new Promise<R>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`SPECIALIST_TIMEOUT:${name}:${timeoutMs}`)), timeoutMs);
      });
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const settled = await Promise.allSettled(names.map(async (name) => {
    let retryCount = 0;
    let lastError = "";
    while (true) {
      const startTime = Date.now();
      try {
        const timeoutMs = Math.max(
          0,
          Number(params.timeoutMsBySpecialist?.[name] ?? params.timeoutMs)
        );
        const value = await runWithTimeout(params.tasks[name](), timeoutMs, name);
        const completionTime = Date.now();
        const durationMs = Math.max(0, completionTime - startTime);
        const status: SpecialistOrchestrationStatus = retryCount > 0 ? "retry_succeeded" : "completed";
        nLog("[SPECIALIST_ORCHESTRATION]", {
          jobId: params.jobId,
          imageId: params.imageId,
          attempt: params.attempt,
          source: params.source,
          specialist: name,
          startTime,
          completionTime,
          durationMs,
          status,
          retryCount,
        });
        return {
          name,
          lifecycle: {
            name,
            status,
            retryCount,
            startTime,
            completionTime,
            durationMs,
            available: true,
          } as SpecialistLifecycle,
          value,
        };
      } catch (err: any) {
        const completionTime = Date.now();
        const durationMs = Math.max(0, completionTime - startTime);
        const errorText = String(err?.message || err || "specialist_error");
        const timedOut = errorText.includes("SPECIALIST_TIMEOUT");
        lastError = errorText;

        nLog("[SPECIALIST_ORCHESTRATION]", {
          jobId: params.jobId,
          imageId: params.imageId,
          attempt: params.attempt,
          source: params.source,
          specialist: name,
          startTime,
          completionTime,
          durationMs,
          status: timedOut ? "timeout" : "failed",
          retryCount,
          error: errorText,
        });

        if (retryCount < params.maxRetries) {
          nLog("[SPECIALIST_ORCHESTRATION]", {
            jobId: params.jobId,
            imageId: params.imageId,
            attempt: params.attempt,
            source: params.source,
            specialist: name,
            startTime,
            completionTime,
            durationMs,
            status: "retry_attempted",
            retryCount: retryCount + 1,
            error: errorText,
          });
          retryCount += 1;
          continue;
        }

        nLog("[SPECIALIST_ORCHESTRATION]", {
          jobId: params.jobId,
          imageId: params.imageId,
          attempt: params.attempt,
          source: params.source,
          specialist: name,
          startTime,
          completionTime,
          durationMs,
          status: "retry_failed",
          retryCount,
          error: errorText,
        });

        return {
          name,
          lifecycle: {
            name,
            status: "retry_failed",
            retryCount,
            startTime,
            completionTime,
            durationMs,
            available: false,
            error: lastError,
          } as SpecialistLifecycle,
          value: undefined,
        };
      }
    }
  }));

  const results: Partial<Record<"opening" | "fixture" | "floor" | "envelope", T>> = {};
  const lifecycles: SpecialistLifecycle[] = [];
  for (let idx = 0; idx < settled.length; idx += 1) {
    const item = settled[idx];
    const fallbackName = names[idx] || "opening";
    if (item.status === "fulfilled") {
      lifecycles.push(item.value.lifecycle);
      if (item.value.value !== undefined) {
        results[item.value.name] = item.value.value;
      }
      continue;
    }

    const completionTime = Date.now();
    const fallbackLifecycle: SpecialistLifecycle = {
      name: fallbackName,
      status: "retry_failed",
      retryCount: 0,
      startTime: completionTime,
      completionTime,
      durationMs: 0,
      available: false,
      error: String(item.reason || "specialist_orchestration_unhandled_rejection"),
    };
    lifecycles.push(fallbackLifecycle);
  }

  const expectedSpecialistCount = names.length;
  const completedCount = lifecycles.filter((l) => l.available).length;
  const retryFailedCount = lifecycles.filter((l) => l.status === "retry_failed").length;
  const failedCount = lifecycles.filter((l) => l.status === "failed" || l.status === "timeout" || l.status === "retry_failed").length;
  const namesOfMissingSpecialists = lifecycles.filter((l) => !l.available).map((l) => l.name);
  const summary: SpecialistCompletionSummary = {
    expectedSpecialistCount,
    completedCount,
    failedCount,
    retryFailedCount,
    namesOfMissingSpecialists,
    allSpecialistsSettled: true,
    allSpecialistsCompleted: namesOfMissingSpecialists.length === 0,
    lifecycles,
  };

  nLog("[SPECIALIST_COMPLETION_SUMMARY]", {
    jobId: params.jobId,
    imageId: params.imageId,
    attempt: params.attempt,
    source: params.source,
    expectedSpecialistCount,
    completedCount,
    failedCount,
    retryFailedCount,
    namesOfMissingSpecialists,
  });

  return { results, summary };
}

async function runStage2ValidationPipeline<TSpecialistResults = any, TComplianceDecision = any>(
  ctx: Stage2ValidationPipelineContext<TSpecialistResults, TComplianceDecision>
): Promise<Stage2ValidationPipelineResult<TSpecialistResults, TComplianceDecision>> {
  console.debug("[STAGE2_VALIDATION_PIPELINE_EXECUTED]", {
    jobId: ctx.jobId,
    source: ctx.source || "unknown",
  });

  const { specialistResults, specialistAdvisorySignals, specialistCompletionSummary } = await ctx.runSpecialists();
  const unifiedValidation = await ctx.runUnified({
    specialistResults,
    specialistAdvisorySignals,
    specialistCompletionSummary,
  });
  const complianceDecision = await ctx.runCompliance({
    specialistResults,
    specialistAdvisorySignals,
    specialistCompletionSummary,
    unifiedValidation,
  });

  return {
    specialistResults,
    specialistAdvisorySignals,
    specialistCompletionSummary,
    unifiedValidation,
    complianceDecision,
  };
}

function normalizeExteriorDetectedItemType(rawType: unknown): string {
  const normalized = String(rawType || "").toLowerCase().trim().replace(/[\s-]+/g, "_");
  if (normalized === "construction_material") return "building_material";
  if (normalized === "loose_debris") return "debris";
  if (normalized === "extension_lead") return "extension_cord";
  if (normalized === "garden_hose") return "hose";
  if (normalized === "hosepipe") return "hose";
  if (normalized === "garbage_bin" || normalized === "trash_bin") return "bin";
  if (normalized === "trash_can" || normalized === "rubbish") return "trash";
  return normalized;
}

function getExteriorDetectedItems(detectorResult: FurnitureDetectionResult | null): Array<{ type: string; confidence: number | null }> {
  if (!isFurnitureDetectionSuccess(detectorResult)) {
    return [];
  }

  const rawItems = Array.isArray(detectorResult.detectedItems) ? detectorResult.detectedItems : [];
  return rawItems
    .map((item) => ({
      type: normalizeExteriorDetectedItemType(item?.type),
      confidence: typeof item?.confidence === "number" ? item.confidence : null,
    }))
    .filter((item) => {
      if (!item.type || !ALLOWED_EXTERIOR_DECLUTTER_TYPES.has(item.type)) {
        return false;
      }

      if (typeof item.confidence !== "number") {
        return false;
      }

      return item.confidence >= Math.min(EXTERIOR_DECLUTTER_ITEM_CONFIDENCE_MIN, 0.45);
    });
}

function countValidExteriorItems(items: Array<{ type: string; confidence: number | null }>): number {
  return items.filter((item) => typeof item.confidence === "number" && item.confidence >= 0.45).length;
}

function computeExteriorClutterScore(
  detection: FurnitureDetectionResult,
  items: Array<{ type: string; confidence: number | null }>
): number {
  if (!isFurnitureDetectionSuccess(detection)) {
    return 0;
  }

  const weights: Record<string, number> = {
    ladder: 1.0,
    building_material: 0.95,
    tools: 0.85,
    wheelbarrow: 0.8,
    hose: 0.7,
    hose_reel: 0.7,
    bin: 0.6,
    bucket: 0.6,
    garden_clutter: 0.6,
    debris: 0.6,
    extension_cord: 0.55,
    loose_chair: 0.45,
    bicycle: 0.4,
  };

  let score = items.reduce((sum, item) => {
    if (typeof item.confidence !== "number") {
      return sum;
    }
    return sum + ((weights[item.type] || 0) * item.confidence);
  }, 0);

  if (detection.hasLoosePortableItems) score += 0.25;
  if (detection.hasSurfaceClutter) score += 0.15;
  if (items.length >= 2) score += 0.15;

  return Number(score.toFixed(3));
}

function isCoherentOutdoorFurnitureSet(items: Array<{ type: string; confidence: number | null }>): boolean {
  const looseChairCount = items.filter((item) => item.type === "loose_chair").length;
  const looseTableCount = items.filter((item) => item.type === "loose_table").length;
  const furnitureOnly = items.every((item) => item.type === "loose_chair" || item.type === "loose_table");
  return furnitureOnly && looseTableCount >= 1 && looseChairCount >= 2;
}

function isLooseSeating(items: Array<{ type: string; confidence: number | null }>): boolean {
  const looseChairCount = items.filter((item) => item.type === "loose_chair").length;
  const looseTableCount = items.filter((item) => item.type === "loose_table").length;
  return looseChairCount >= 2 && looseTableCount === 0;
}

type ExteriorDeclutterImageStats = {
  objectCount: number;
  edgeDensity: number;
  colorVariance: number;
};

function likelyExteriorClutter(imageStats: ExteriorDeclutterImageStats): boolean {
  const extremeSignals = [
    imageStats.objectCount >= EXTERIOR_DECLUTTER_FALLBACK_OBJECT_COUNT_THRESHOLD,
    imageStats.edgeDensity >= EXTERIOR_DECLUTTER_FALLBACK_EDGE_DENSITY_THRESHOLD,
    imageStats.colorVariance >= EXTERIOR_DECLUTTER_FALLBACK_COLOR_VARIANCE_THRESHOLD,
  ];

  const extremeSignalCount = extremeSignals.filter(Boolean).length;
  return extremeSignalCount >= 2;
}

async function computeExteriorDeclutterImageStats(imagePath: string): Promise<ExteriorDeclutterImageStats> {
  const { data, info } = await sharp(imagePath)
    .rotate()
    .removeAlpha()
    .resize(160, 160, { fit: "inside", withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width || 0;
  const height = info.height || 0;
  const channels = info.channels || 3;
  if (!width || !height || channels < 3) {
    return { objectCount: 0, edgeDensity: 0, colorVariance: 0 };
  }

  const startRow = Math.max(0, Math.floor(height * 0.2));
  const cellColumns = 4;
  const cellRows = 4;
  const cellComparisons = new Array<number>(cellColumns * cellRows).fill(0);
  const cellEdgeHits = new Array<number>(cellColumns * cellRows).fill(0);

  let comparisons = 0;
  let edgeHits = 0;
  let redSum = 0;
  let greenSum = 0;
  let blueSum = 0;
  let redSqSum = 0;
  let greenSqSum = 0;
  let blueSqSum = 0;

  const getLuma = (pixelIndex: number): number => {
    const offset = pixelIndex * channels;
    const red = data[offset] ?? 0;
    const green = data[offset + 1] ?? 0;
    const blue = data[offset + 2] ?? 0;
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixelIndex = y * width + x;
      const offset = pixelIndex * channels;
      const red = data[offset] ?? 0;
      const green = data[offset + 1] ?? 0;
      const blue = data[offset + 2] ?? 0;

      redSum += red;
      greenSum += green;
      blueSum += blue;
      redSqSum += red * red;
      greenSqSum += green * green;
      blueSqSum += blue * blue;

      if (y < startRow) {
        continue;
      }

      const rowRatio = (y - startRow) / Math.max(1, height - startRow);
      const cellRow = Math.min(cellRows - 1, Math.floor(rowRatio * cellRows));
      const cellColumn = Math.min(cellColumns - 1, Math.floor((x / Math.max(1, width)) * cellColumns));
      const cellIndex = cellRow * cellColumns + cellColumn;
      const centerLuma = getLuma(pixelIndex);

      if (x + 1 < width) {
        const diff = Math.abs(centerLuma - getLuma(pixelIndex + 1));
        comparisons += 1;
        cellComparisons[cellIndex] += 1;
        if (diff > 28) {
          edgeHits += 1;
          cellEdgeHits[cellIndex] += 1;
        }
      }

      if (y + 1 < height) {
        const diff = Math.abs(centerLuma - getLuma(pixelIndex + width));
        comparisons += 1;
        cellComparisons[cellIndex] += 1;
        if (diff > 28) {
          edgeHits += 1;
          cellEdgeHits[cellIndex] += 1;
        }
      }
    }
  }

  const totalPixels = width * height;
  const redMean = redSum / Math.max(1, totalPixels);
  const greenMean = greenSum / Math.max(1, totalPixels);
  const blueMean = blueSum / Math.max(1, totalPixels);
  const redStd = Math.sqrt(Math.max(0, (redSqSum / Math.max(1, totalPixels)) - (redMean * redMean)));
  const greenStd = Math.sqrt(Math.max(0, (greenSqSum / Math.max(1, totalPixels)) - (greenMean * greenMean)));
  const blueStd = Math.sqrt(Math.max(0, (blueSqSum / Math.max(1, totalPixels)) - (blueMean * blueMean)));

  const objectCount = cellEdgeHits.reduce((count, hits, index) => {
    const density = hits / Math.max(1, cellComparisons[index]);
    return density > 0.18 ? count + 1 : count;
  }, 0);

  return {
    objectCount,
    edgeDensity: comparisons > 0 ? edgeHits / comparisons : 0,
    colorVariance: Math.max(0, Math.min(1, ((redStd + greenStd + blueStd) / 3) / 128)),
  };
}

async function shouldRunExteriorDeclutter(params: {
  detection: FurnitureDetectionResult | null;
  imagePath: string;
}): Promise<{ hasClutter: boolean; fallbackUsed: boolean; imageStats: ExteriorDeclutterImageStats | null }> {
  if (isFurnitureDetectionSuccess(params.detection)) {
    const confidence = typeof params.detection.confidence === "number"
      ? Math.max(0, Math.min(1, params.detection.confidence))
      : 0;
    const detectedItems = getExteriorDetectedItems(params.detection)
      .map((item) => ({
        ...item,
        type: normalizeExteriorDetectedItemType(item.type),
      }))
      .filter((item) => typeof item.confidence === "number" && item.confidence >= 0.45);
    const score = computeExteriorClutterScore(params.detection, detectedItems);
    const itemCount = countValidExteriorItems(detectedItems);
    const coherentSet = isCoherentOutdoorFurnitureSet(detectedItems);
    const looseSeating = isLooseSeating(detectedItems);
    const hasRealClutterTypes = detectedItems.some((item) =>
      ["ladder", "hose", "bin", "debris", "tools", "building_material"].includes(item.type)
    );

    console.info("EXTERIOR_DECLUTTER_SCORE", {
      event: "EXTERIOR_DECLUTTER_SCORE",
      imagePath: path.basename(params.imagePath),
      confidence,
      confidenceThreshold: EXTERIOR_DECLUTTER_CONFIDENCE_THRESHOLD,
      score,
      itemCount,
      coherentSet,
      looseSeating,
      hasRealClutterTypes,
      detectedItems,
    });

    return {
      hasClutter:
        !coherentSet && (
          score >= 0.55 ||
          (itemCount >= 2 && score >= 0.5) ||
          (params.detection.hasLoosePortableItems && score >= 0.35) ||
          looseSeating ||
          hasRealClutterTypes
        ),
      fallbackUsed: false,
      imageStats: null,
    };
  }

  console.warn("[DECLUTTER] Furniture detection failed — using fallback heuristic");
  const imageStats = await computeExteriorDeclutterImageStats(params.imagePath);
  return {
    hasClutter: likelyExteriorClutter(imageStats),
    fallbackUsed: true,
    imageStats,
  };
}

function summarizeExteriorDeclutterStats(imageStats: ExteriorDeclutterImageStats | null): Record<string, number> | undefined {
  if (!imageStats) {
    return undefined;
  }

  return {
    objectCount: Number(imageStats.objectCount.toFixed(0)),
    edgeDensity: Number(imageStats.edgeDensity.toFixed(3)),
    colorVariance: Number(imageStats.colorVariance.toFixed(3)),
  };
}

// Return value drives real Stage 2 routing (see call site in
// handleEnhanceJob): "present" -> anchor survived 1B, safe to run Refresh
// mode as originally intended; "absent" -> the anchor that justified
// Refresh mode is gone from the actual image Stage 2 will process, so the
// caller should fall back to FROM_EMPTY/full mode instead, which carries
// the much more robust structural-protection machinery (buildUniversal-
// FeatureProtectionSection, wall-visibility, anchor-locked planning) that
// Refresh mode's generic "keep the anchor exactly where it is" instruction
// depends on an anchor actually existing to apply to. "inconclusive" ->
// detector failed or gave no usable result; caller should fail back to
// today's existing behavior (REFRESH), matching this codebase's established
// precedent elsewhere of treating detector failure as "assume furnished."
export type PostStage1BAnchorResult = "present" | "absent" | "inconclusive";

async function runPostStage1BAnchorValidator(params: {
  payload: EnhanceJobPayload;
  imagePath: string;
  detectorCache: Map<string, CachedFurnitureDetectionResult>;
  detectorCacheStats: { requests: number; hits: number };
  intent: "stage" | "non_stage";
  stage1BRan: boolean;
  // Whether a room-type-correct PRIMARY anchor was detected BEFORE Stage 1B
  // ran (frozenRoutingSnapshot.hasPrimaryAnchor at the call site) — NOT the
  // broader "any anchor-class item" signal. A room with no primary anchor
  // (only secondary furniture like a chair/coffee table/wardrobe/cabinet)
  // is unconditionally directed to Stage 2 from empty regardless of what
  // Stage 1B's output shows — Stage 1B can only remove things, never
  // invent a primary anchor from nothing, so there's nothing to re-check.
  // Only a room that genuinely had its own primary anchor pre-1B is worth
  // this re-check, to catch Stage 1B accidentally destroying it.
  hadAnchorPreStage1B: boolean;
  roomType?: string;
  // Retained for existing POST_1B_DETECTOR_RESULT telemetry only — no
  // longer used to gate whether this runs.
  initialState: "EMPTY" | "ANCHOR_CLEAN" | "CLUTTERED" | null;
}): Promise<PostStage1BAnchorResult> {
  const { payload, imagePath, detectorCache, detectorCacheStats, intent, stage1BRan, hadAnchorPreStage1B, roomType, initialState } = params;
  if (
    intent !== "stage"
    || stage1BRan !== true
    || hadAnchorPreStage1B !== true
  ) {
    return "inconclusive";
  }

  try {
    const post1BAnalysis = await runFurnitureDetectionOnce({
      payload,
      imagePath,
      detectorCache,
      detectorCacheStats,
      timeoutMs: POST_1B_TIMEOUT_MS,
      startedEvent: "POST_1B_DETECTOR_STARTED",
      startedFields: {
        jobId: payload.jobId,
        imageId: payload.imageId,
        initialState,
      },
    });

    if (!isFurnitureDetectionSuccess(post1BAnalysis)) {
      logger.warn("POST_1B_DETECTOR_FAILED", jobLogContext(payload, {
        event: "POST_1B_DETECTOR_FAILED",
        jobId: payload.jobId,
        imageId: payload.imageId,
        error: "DETECTION_FAILED_AFTER_RETRIES",
      }));
      return "inconclusive";
    }

    const post1BState = deriveRoomState(post1BAnalysis);
    const post1BGateDecision = resolveFurnishedGateDecision({
      analysis: post1BAnalysis,
      localEmpty: false,
      roomType,
    });
    // Room-type-correct PRIMARY anchor specifically (see hasPrimaryAnchor's
    // own comment) — this function only runs when the room genuinely had
    // one pre-1B (hadAnchorPreStage1B), so the question here is precisely
    // "did THAT survive Stage 1B," not "is any anchor-class item visible."
    // A secondary item merely surviving alongside a real destroyed anchor
    // (e.g. a nightstand remaining after the bed is gone) must not read as
    // "anchor survived."
    const anchorStillPresent = post1BGateDecision.hasPrimaryAnchor === true;
    logger.info("POST_1B_DETECTOR_RESULT", jobLogContext(payload, {
      event: "POST_1B_DETECTOR_RESULT",
      jobId: payload.jobId,
      imageId: payload.imageId,
      initialState,
      post1BState,
      anchorStillPresent,
    }));
    return anchorStillPresent ? "present" : "absent";
  } catch (error) {
    logger.warn("POST_1B_DETECTOR_FAILED", jobLogContext(payload, {
      event: "POST_1B_DETECTOR_FAILED",
      jobId: payload.jobId,
      imageId: payload.imageId,
      error: error instanceof Error ? error.message : String(error),
    }));
    return "inconclusive";
  }
}

function normalizeValidatorReason(reason: string): string {
  const normalized = String(reason || "unknown")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized || "unknown";
}

// handle "enhance" pipeline
async function handleEnhanceJob(payload: EnhanceJobPayload) {
  // Start memory tracking for this job
  startMemoryTracking(payload.jobId);

  logger.info("JOB_START", jobLogContext(payload, {
    event: "JOB_START",
    stage: "enhance",
  }));

  if (isValidationFocusMode()) {
    nLog("[VALIDATION_FOCUS_MODE] enabled — suppressing non-validator logs");
  }

  nLog(`========== PROCESSING JOB ${payload.jobId} ==========`);
  const isManualRetryPayload = (payload as any).retryType === "manual_retry";
  if (isManualRetryPayload) {
    const retryParentJobId = String((payload as any).retryParentJobId || "").trim();
    const retryParentImageId = String((payload as any).retryParentImageId || "").trim();
    let parentJobImageId = "";

    if (retryParentJobId) {
      try {
        const parentJob = await getJob(retryParentJobId);
        parentJobImageId = String((parentJob as any)?.imageId || "").trim();
      } catch (err: any) {
        nLog("[IMAGE_ID_CHAIN_PARENT_LOOKUP_WARN]", {
          jobId: payload.jobId,
          parentJobId: retryParentJobId,
          error: err?.message || String(err),
        });
      }
    }

    if (retryParentImageId && parentJobImageId && retryParentImageId !== parentJobImageId) {
      logPipelineContextEvent(
        {
          jobId: payload.jobId,
          imageId: String(payload.imageId || "").trim(),
          stage: "lineage",
          attempt: 1,
        },
        "IMAGE_ID_CHAIN_MISMATCH",
        {
          incomingImageId: String(payload.imageId || "").trim() || null,
          parentImageId: retryParentImageId || null,
          sourceImageId: null,
          jobId: payload.jobId,
          parentJobId: retryParentJobId || null,
          parentJobImageId: parentJobImageId || null,
        },
      );
      nLog("[IMAGE_ID_CHAIN_MISMATCH]", {
        jobId: payload.jobId,
        parentJobId: retryParentJobId || null,
        retryParentImageId,
        parentJobImageId,
      });
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: "invalid_manual_retry_payload:image_id_chain_mismatch" },
        "invalid_manual_retry_payload_image_id_chain_mismatch",
      );
      return;
    }

    const canonicalImageId = parentJobImageId || retryParentImageId || String(payload.imageId || "").trim();
    if (!canonicalImageId) {
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: "invalid_manual_retry_payload:missing_canonical_image_id" },
        "invalid_manual_retry_payload_missing_canonical_image_id",
      );
      return;
    }

    if (String(payload.imageId || "").trim() !== canonicalImageId) {
      nLog("[IMAGE_ID_CHAIN_NORMALIZED]", {
        jobId: payload.jobId,
        from: payload.imageId || null,
        to: canonicalImageId,
        parentJobId: retryParentJobId || null,
      });
      (payload as any).imageId = canonicalImageId;
    }

    if (retryParentJobId && !(payload as any).retryParentImageId) {
      (payload as any).retryParentImageId = canonicalImageId;
    }
  }

  const imageLabel = (payload as any).label || (payload as any).originalFilename || payload.imageId || "unknown";
  let stagingStyleNorm: string | undefined =
    typeof (payload as any)?.options?.stagingStyle === "string"
      ? String((payload as any).options.stagingStyle).trim()
      : undefined;
  nLog(`[JOB_START] job=${payload.jobId} image=${imageLabel} stagingStyle=${normalizeForensicStagingStyle(stagingStyleNorm)}`);
  if ((payload as any).retryType === "manual_retry") {
    nLog(`[JOB_START] retryType=manual_retry sourceStage=${(payload as any).retrySourceStage || 'upload'} sourceUrl=${(payload as any).retrySourceUrl || 'n/a'} sourceKey=${(payload as any).retrySourceKey || 'n/a'} parentJobId=${(payload as any).retryParentJobId || 'n/a'} stagingStyle=${normalizeForensicStagingStyle(stagingStyleNorm)}`);
    // Attach retryMeta for observability
    buildRetryMeta(payload.jobId, {
      attempt: 1,
      reason: "manual_retry",
      stage: ((payload as any).retrySourceStage as any) || "1A",
      parentJobId: (payload as any).retryParentJobId,
    });
  }

  // Re-hydrate and repair job metadata contract for ownership validation
  nLog("[JOB_LINEAGE_START]", {
    jobId: payload.jobId,
    sourceStage: (payload as any).sourceStage || null,
    baselineStage: (payload as any).baselineStage || null,
    retrySourceStage: (payload as any).retrySourceStage || null,
    retryBaselineStage: (payload as any).retryBaselineStage || null,
  });
  const buildRequestedStages = (): any => ({
    stage1a: true,
    stage1b: (payload as any).options?.declutter
      ? ((payload as any).options?.declutterMode === "light" ? "light" : "full")
      : undefined,
    stage2: !!(payload as any).options?.virtualStage,
    stage2Mode: (payload as any).options?.virtualStage
      ? ((payload as any).options?.stagingPreference === "refresh"
        ? "refresh"
        : (payload as any).options?.stagingPreference === "full"
          ? "empty"
          : "auto")
      : undefined,
  });

  let requestedStages: any | undefined;
  let preflightCancelIntent = false;
  let preflightCancelSource: "job_record" | "redis" | "job_record+redis" | null = null;

  type RoutingSnapshot = {
    authority: "localEmptyBypass" | "gemini" | "exteriorClutter";
    localEmpty: boolean;
    geminiHasFurniture: boolean | null;
    geminiConfidence: number | null;
    roomState?: "EMPTY" | "ANCHOR_CLEAN" | "CLUTTERED" | "FURNISHED_TIDY" | "FURNISHED_CLUTTERED" | null;
    hasClutter: boolean | null;
    directRefreshEligible?: boolean | null;
    exteriorDetectionStatus?: "success" | "failed" | null;
    exteriorFallbackUsed?: boolean;
    excessFurnitureCount?: number | null;
    skipStage1B: boolean;
    stage1BSkippedByDesign?: boolean;
    declutterMode: "light" | "stage-ready" | null;
    stage1BRequired: boolean;
    stage1BMode?: "light" | "stage-ready" | null;
    stage2Mode?: "FROM_EMPTY" | "REFRESH" | null;
    sourceStagePolicy?: "1A" | "1B-light" | "1B-stage-ready" | null;
    allowStage1AFallback?: boolean | null;
    // Room-type-correct PRIMARY anchor only (bed/sofa-tv/dining_table/desk
    // per room type) — narrower than geminiHasFurniture, which is true for
    // ANY anchor-class item including secondary furniture (chair, coffee
    // table, wardrobe, cabinet). null when unavailable (detector fallback,
    // exterior, local-empty bypass) — see gateDecision.hasPrimaryAnchor.
    hasPrimaryAnchor?: boolean | null;
  };

  let frozenRoutingSnapshot: RoutingSnapshot | null = null;

  try {
    const [liveJob, savedMeta] = await Promise.all([
      getJob(payload.jobId),
      getJobMetadata(payload.jobId),
    ]);

    const existingMeta = (liveJob as any)?.metadata as JobOwnershipMetadata | undefined;
    const existingRoutingSnapshot = (liveJob as any)?.meta?.routingSnapshot || (liveJob as any)?.metadata?.routingSnapshot;
    if (existingRoutingSnapshot && typeof existingRoutingSnapshot === "object") {
      frozenRoutingSnapshot = existingRoutingSnapshot as RoutingSnapshot;
    }
    const merged: JobOwnershipMetadata = {
      userId: savedMeta?.userId || existingMeta?.userId || payload.userId,
      imageId: savedMeta?.imageId || existingMeta?.imageId || payload.imageId,
      jobId: payload.jobId,
      createdAt: savedMeta?.createdAt || existingMeta?.createdAt || payload.createdAt || new Date().toISOString(),
      requestedStages: savedMeta?.requestedStages || existingMeta?.requestedStages || buildRequestedStages(),
      stageUrls: savedMeta?.stageUrls || existingMeta?.stageUrls,
      resultUrl: savedMeta?.resultUrl || existingMeta?.resultUrl,
      s3: savedMeta?.s3 || existingMeta?.s3,
      warnings: savedMeta?.warnings || existingMeta?.warnings,
      debug: savedMeta?.debug || existingMeta?.debug,
    };

    requestedStages = merged.requestedStages;

    const liveStatus = String((liveJob as any)?.status || "").toLowerCase();
    const hasJobCancelIntent =
      liveStatus === "cancelling" ||
      liveStatus === "cancelled" ||
      (liveJob as any)?.cancelRequested === true ||
      String((liveJob as any)?.errorMessage || "").toLowerCase() === "cancel_requested";
    if (hasJobCancelIntent) {
      preflightCancelIntent = true;
      preflightCancelSource = "job_record";
    }

    const missingFields: string[] = [];
    if (!savedMeta?.userId && !existingMeta?.userId) missingFields.push("userId");
    if (!savedMeta?.imageId && !existingMeta?.imageId) missingFields.push("imageId");
    if (!savedMeta?.requestedStages && !existingMeta?.requestedStages) missingFields.push("requestedStages");
    if (missingFields.length) {
      nLog(`[JOB_META_REPAIRED] jobId=${payload.jobId} missingFields=${missingFields.join(",")}`);
    }

    await Promise.all([
      updateJob(payload.jobId, { metadata: merged }),
      saveJobMetadata(merged, JOB_META_TTL_PROCESSING_SECONDS),
    ]);
  } catch (metaErr: any) {
    nLog(`[JOB_META_WARN] Failed to repair metadata for job ${payload.jobId}: ${metaErr?.message || metaErr}`);
  }

  if (!requestedStages) {
    requestedStages = buildRequestedStages();
  }

  let hasRedisCancelFlag = false;
  try {
    hasRedisCancelFlag = await isCancelled(payload.jobId);
  } catch {
    hasRedisCancelFlag = false;
  }
  if (hasRedisCancelFlag) {
    preflightCancelIntent = true;
    preflightCancelSource = preflightCancelSource === "job_record" ? "job_record+redis" : "redis";
  }
  if (preflightCancelIntent) {
    nLog("[JOB_CANCELLED]", {
      jobId: payload.jobId,
      checkpoint: "preflight",
      source: preflightCancelSource,
    });
    nLog("[CANCEL_PREFLIGHT_EXIT]", {
      jobId: payload.jobId,
      source: preflightCancelSource,
    });
    await safeWriteJobStatus(
      payload.jobId,
      { status: "cancelled", errorMessage: "cancelled" },
      "cancel_preflight"
    );
    return;
  }

  const stopIfCancelled = async (reason: string): Promise<boolean> => {
    if (!(await isCancelled(payload.jobId))) return false;
    nLog("[JOB_CANCELLED]", { jobId: payload.jobId, checkpoint: reason });
    nLog("[CANCEL_CHECKPOINT_HIT]", { jobId: payload.jobId, reason });
    await safeWriteJobStatus(
      payload.jobId,
      { status: "cancelled", errorMessage: "cancelled" },
      `cancel_${reason}`
    );
    return true;
  };

  let stage12Success = false;
  let stage2Success = false;
  let stage2PublishSuccess = false;
  let stage2PublishedUrl: string | undefined = undefined;
  let stage2AttemptsUsed = 0;
  let stage2MaxAttempts = 1;
  let stage2ValidationRisk = false;
  let stage2Blocked = false;
  let stage2BlockedReason: string | undefined;
  let stage2Skipped = false;
  let stage2SkipReason: string | undefined;
  let stage2FallbackStage: "1A" | "1B" | null = null;
  let fallbackUsed: string | null = null;
  let stage2NeedsConfirm = false;
  let stage2LocalReasons: string[] = [];
  let stage2ConsensusCaseACount = 0;
  let stage2ConsensusCaseBCount = 0;
  let stage2ConsensusCaseCCount = 0;
  let compliance: any = undefined;
  const stage2AttemptOutputs: Array<{
    attempt: number;
    localPath: string;
    publishedUrl?: string;
    signedUrl?: string;
    imageKey?: string;
    blockedBy?: string | null;
    reasons?: string[] | null;
  }> = [];
  const stageOutputSigningCache = new Map<string, { signedUrl: string | null; imageKey: string | null; publishedUrl: string | null }>();
  const jobAttemptLog = {
    jobId: payload.jobId,
    roomType: payload.options.roomType || null,
    stagingStyle: stagingStyleNorm,
    stageLogs: {
      "1B": [] as Array<{
        attempt: number;
        signedUrl: string | null;
        imageKey: string | null;
        publishedUrl: string | null;
        validation: {
          local: Record<string, any>;
          gemini: Record<string, any>;
          confirm: Record<string, any> | null;
          final: Record<string, any>;
        };
      }>,
      "2": [] as Array<{
        attempt: number;
        signedUrl: string | null;
        imageKey: string | null;
        publishedUrl: string | null;
        validation: {
          local: Record<string, any>;
          gemini: Record<string, any>;
          confirm: Record<string, any> | null;
          final: Record<string, any>;
        };
      }>,
    },
  };
  let jobAttemptSummaryEmitted = false;
  let stage2SummaryLogged = false;
  let stage2SummaryEligible = false;
  const localValidatorMode = getLocalValidatorMode();
  const geminiValidatorMode = getGeminiValidatorMode();
  const geminiBlockingEnabled = isGeminiBlockingEnabled();
  // SINGLE-AUTHORITY: Blocking is always enabled. No log-only escape hatch.
  const VALIDATION_BLOCKING_ENABLED = true;
  const GEMINI_CONFIRMATION_ENABLED = true;
  const structureValidatorMode = localValidatorMode;
  
  // SINGLE-AUTHORITY: Validators always block
  const VALIDATORS_ARE_BLOCKING = true;
  const COMPLIANCE_BLOCK_THRESHOLD = Number(process.env.COMPLIANCE_BLOCK_THRESHOLD ?? 0.85);
  
  // Sharp-based semantic structure validator control
  const sharpFinalValidatorRaw = process.env.SHARP_FINAL_VALIDATOR;
  const sharpFinalValidatorMode = sharpFinalValidatorRaw?.trim().toLowerCase() === "block" ? "block" : 
                                   sharpFinalValidatorRaw?.trim().toLowerCase() === "log" ? "log" : null;
  const SHARP_SEMANTIC_ENABLED = sharpFinalValidatorMode !== null;
  
  // Gemini-based semantic validation control (Stage 2 perspective/furniture/realism checks)
  const geminiSemanticValidatorRaw = process.env.ENABLE_GEMINI_SEMANTIC_VALIDATION;
  const geminiSemanticValidatorMode = geminiSemanticValidatorRaw?.trim().toLowerCase() === "block" ? "block" : 
                                       geminiSemanticValidatorRaw?.trim().toLowerCase() === "log" ? "log" : null;
  const USE_FROM_EMPTY_VALIDATION_FOR_REFRESH = true;
  
  logValidationModes();

  // ═══════════ PER-IMAGE JOB EXECUTION CONTEXT (CROSS-IMAGE ISOLATION) ═══════════
  // Prevents shared mutable state corruption across concurrent image processing
  interface JobExecutionContext {
    jobId: string;
    imageId: string;
    roomType?: string;
    canonicalPath: string | null;
    furnitureDetectionCache: Map<string, CachedFurnitureDetectionResult>;
    detectorCacheStats: { requests: number; hits: number };
    baseArtifacts: any;
    baseArtifactsCache: Map<string, any>;
    structuralMask: { width: number; height: number; data: Uint8Array } | null;
    curtainRailLikely: boolean | "unknown";
    curtainRailConfidence: number;
    jobSampling: any;
    jobDeclutterIntensity?: "light" | "standard" | "heavy";
    stagingRegion: any;
    structuralBaseline: StructuralBaseline | null;
  }

  const jobContext: JobExecutionContext = {
    jobId: payload.jobId,
    imageId: payload.imageId,
    roomType: (payload.options as any)?.roomType,
    canonicalPath: null,
    furnitureDetectionCache: new Map(),
    detectorCacheStats: { requests: 0, hits: 0 },
    baseArtifacts: null,
    baseArtifactsCache: new Map(),
    structuralMask: null,
    curtainRailLikely: "unknown",
    curtainRailConfidence: 0,
    jobSampling: null,
    jobDeclutterIntensity: undefined,
    stagingRegion: null,
    structuralBaseline: null,
  };

  const stageLineage = {
    jobId: payload.jobId,
    imageId: payload.imageId,
    stage1A: { input: null as string | null, output: null as string | null, committed: false },
    stage1B: { input: null as string | null, output: null as string | null, committed: false },
    stage2: { input: null as string | null, output: null as string | null, committed: false },
    curtainRailLikely: "unknown" as boolean | "unknown",
    baseArtifacts: null as any,
    fallbackUsed: null as string | null,
  };

  const stage2LayoutPlanCache = new Map<string, Stage2LayoutPlan>();
  const normalizedRetryInstructions = String((payload as any).retryInstructions || "").trim();
  const hasRetryInstructions = normalizedRetryInstructions.length > 0;
  const retryInstructionHash = hasRetryInstructions
    ? createHash("sha1").update(normalizedRetryInstructions).digest("hex")
    : "none";
  const isPersistableLayoutPlan = (value: any): value is Stage2LayoutPlan => {
    return !!(
      value &&
      typeof value === "object" &&
      typeof value.room_type === "string" &&
      Array.isArray(value.layout) &&
      Array.isArray(value.avoid_zones)
    );
  };

  let structuralBaseline: StructuralBaseline | null = null;
  let structuralBaselinePromise: Promise<StructuralBaseline | null> | null = null;
  try {
    const existingJobState: any = await getJob(payload.jobId);
    const persistedBaseline = existingJobState?.structuralBaseline || existingJobState?.meta?.structuralBaseline;
    if (persistedBaseline && Array.isArray(persistedBaseline.openings)) {
      structuralBaseline = persistedBaseline as StructuralBaseline;
      jobContext.structuralBaseline = structuralBaseline;
      structuralBaselinePromise = Promise.resolve(structuralBaseline);
      nLog(`[STRUCTURAL_BASELINE_HYDRATED] jobId=${payload.jobId} openings=${structuralBaseline.openings.length}`);
    }

    const persistedLayoutPlans =
      existingJobState?.meta?.stage2LayoutPlans ||
      existingJobState?.metadata?.stage2LayoutPlans;
    if (!isManualRetryPayload && persistedLayoutPlans && typeof persistedLayoutPlans === "object") {
      for (const [cacheKey, maybePlan] of Object.entries(persistedLayoutPlans as Record<string, any>)) {
        if (!isPersistableLayoutPlan(maybePlan)) continue;
        stage2LayoutPlanCache.set(cacheKey, maybePlan as Stage2LayoutPlan);
      }
      if (stage2LayoutPlanCache.size > 0) {
        nLog("[STAGE2_LAYOUT_PLAN_HYDRATED]", {
          jobId: payload.jobId,
          entries: stage2LayoutPlanCache.size,
        });
      }
    }
  } catch (hydrateErr: any) {
    nLog(`[STRUCTURAL_BASELINE_HYDRATE_ERROR] jobId=${payload.jobId} reason=${hydrateErr?.message || hydrateErr}`);
  }

  const logStageInput = (stage: string, sourceStage: string | null, path: string) => {
    nLog("[STAGE_INPUT_SELECTED]", { jobId: payload.jobId, stage, sourceStage, path: path.substring(path.length - 40) });
  };

  const logStageOutput = (stage: string, path: string) => {
    nLog("[STAGE_OUTPUT_COMMITTED]", { jobId: payload.jobId, stage, path: path.substring(path.length - 40) });
  };

  const resolveStructuralBaselineForValidation = async (source: string): Promise<StructuralBaseline | null> => {
    if (structuralBaseline) {
      nLog("[OPENING_BASELINE_REUSE]", {
        jobId: payload.jobId,
        imageId: payload.imageId,
        source,
        baselineStatus: "ready",
        openings: structuralBaseline.openings.length,
      });
      return structuralBaseline;
    }
    if (!structuralBaselinePromise) {
      nLog("[OPENING_BASELINE_REUSE]", {
        jobId: payload.jobId,
        imageId: payload.imageId,
        source,
        baselineStatus: "missing",
      });
      return null;
    }
    const waitStartedAt = Date.now();
    nLog("[OPENING_BASELINE_REUSE]", {
      jobId: payload.jobId,
      imageId: payload.imageId,
      source,
      baselineStatus: "waiting",
    });
    try {
      const resolved = await structuralBaselinePromise;
      if (resolved) {
        structuralBaseline = resolved;
        jobContext.structuralBaseline = resolved;
      }
      nLog("[OPENING_BASELINE_REUSE]", {
        jobId: payload.jobId,
        imageId: payload.imageId,
        source,
        baselineStatus: resolved ? "resolved" : "null",
        waitMs: Date.now() - waitStartedAt,
        openings: resolved?.openings?.length || 0,
      });
      return resolved || null;
    } catch (err: any) {
      nLog("[OPENING_BASELINE_REUSE]", {
        jobId: payload.jobId,
        imageId: payload.imageId,
        source,
        baselineStatus: "error",
        waitMs: Date.now() - waitStartedAt,
        error: err?.message || String(err),
      });
      return null;
    }
  };

  const recordStage2AttemptOutput = (attempt: number, localPath: string) => {
    if (!Number.isFinite(attempt) || attempt < 0) return;
    if (stage2AttemptOutputs.some((entry) => entry.localPath === localPath)) return;
    stage2AttemptOutputs.push({ attempt, localPath });
  };

  const recordStage2AttemptsFromResult = (basePath: string, attemptsUsed?: number) => {
    if (!attemptsUsed || attemptsUsed < 1) return;
    for (let attempt = 0; attempt < attemptsUsed; attempt++) {
      const suffix = attempt === 0 ? "-2" : `-2-retry${attempt}`;
      recordStage2AttemptOutput(attempt, siblingOutPath(basePath, suffix, ".webp"));
    }
  };

  const attachStage2PublishedUrl = (localPath: string, publishedUrl: string) => {
    const match = stage2AttemptOutputs.find((entry) => entry.localPath === localPath);
    if (match) {
      match.publishedUrl = publishedUrl;
    }
  };

  const ensureAttemptLogEntry = (stage: "1B" | "2", attempt: number) => {
    let entry = jobAttemptLog.stageLogs[stage].find((item) => item.attempt === attempt);
    if (!entry) {
      entry = {
        attempt,
        signedUrl: null,
        imageKey: null,
        publishedUrl: null,
        validation: {
          local: {},
          gemini: {},
          confirm: null,
          final: {},
        },
      };
      jobAttemptLog.stageLogs[stage].push(entry);
      jobAttemptLog.stageLogs[stage].sort((a, b) => a.attempt - b.attempt);
    }
    return entry;
  };

  const mergeAttemptValidation = (
    stage: "1B" | "2",
    attempt: number,
    patch: {
      local?: Record<string, any>;
      gemini?: Record<string, any>;
      confirm?: Record<string, any> | null;
      final?: Record<string, any>;
    }
  ) => {
    const entry = ensureAttemptLogEntry(stage, attempt);
    if (patch.local) {
      entry.validation.local = { ...entry.validation.local, ...patch.local };
    }
    if (patch.gemini) {
      entry.validation.gemini = { ...entry.validation.gemini, ...patch.gemini };
    }
    if (patch.confirm !== undefined) {
      entry.validation.confirm = patch.confirm;
    }
    if (patch.final) {
      entry.validation.final = { ...entry.validation.final, ...patch.final };
    }
  };

  const annotateAttemptSignedUrl = (
    stage: "1B" | "2",
    attempt: number,
    signed: { signedUrl: string | null; imageKey: string | null; publishedUrl: string | null }
  ) => {
    const entry = ensureAttemptLogEntry(stage, attempt);
    entry.signedUrl = signed.signedUrl;
    entry.imageKey = signed.imageKey;
    entry.publishedUrl = signed.publishedUrl;
  };

  const captureSignedStageOutput = async (
    stage: "1B" | "2",
    attempt: number,
    localPath: string,
  ): Promise<{ signedUrl: string | null; imageKey: string | null; publishedUrl: string | null }> => {
    if (!SIGN_ALL_STAGE_OUTPUTS_ENABLED) {
      return { signedUrl: null, imageKey: null, publishedUrl: null };
    }

    if (stageOutputSigningCache.has(localPath)) {
      const cached = stageOutputSigningCache.get(localPath)!;
      annotateAttemptSignedUrl(stage, attempt, cached);
      // Deliberately bypasses nLog, like [BATCH_FORENSIC_SUMMARY] below: this
      // is the one per-attempt line meant to survive every log tier
      // (PRODUCTION_LOG_MODE, VALIDATOR_LOGS_FOCUS) — every attempt, pass or
      // fail, on every stage, is exactly what it's for. It was silently
      // caught in the PRODUCTION_LOG_MODE=true blanket mute when that
      // tiering was introduced; this restores it specifically.
      console.log(
        `[IMAGE_ATTEMPT_URL] stage=${stage} attempt=${attempt} job_id=${payload.jobId} file=${localPath.split("/").pop() || localPath} signed_url=${cached.signedUrl || ""}`
      );
      logStructured("STAGE_OUTPUT_SIGNED", {
        jobId: payload.jobId,
        stage,
        attempt,
        imageKey: cached.imageKey,
        signedUrl: cached.signedUrl,
      });
      return cached;
    }

    logImageContentHash({
      point: "pre_debug_upload",
      filePath: localPath,
      ctx: { jobId: payload.jobId, imageId: payload.imageId, stage, attempt },
    });
    // Debug upload in the background: read the image now (so temp-file
    // cleanup can't race it), return at once, and fill in this same snapshot
    // object (already handed to the attempt log) when the upload finishes.
    const snapshot: { signedUrl: string | null; imageKey: string | null; publishedUrl: string | null } = {
      signedUrl: null,
      imageKey: null,
      publishedUrl: null,
    };
    stageOutputSigningCache.set(localPath, snapshot);
    const body = await fs.promises.readFile(localPath);
    trackDebugUpload(
      createDebugSignedUrl(localPath, payload.jobId, { body })
        .then((signed) => {
          const imageKey = signed.key;
          const signedUrl = signed.signedUrl;
          // Deliberately bypasses nLog — see comment on the cached branch above.
          console.log(
            `[IMAGE_ATTEMPT_URL] stage=${stage} attempt=${attempt} job_id=${payload.jobId} file=${localPath.split("/").pop() || localPath} signed_url=${signedUrl || ""}`
          );
          snapshot.signedUrl = signedUrl;
          snapshot.imageKey = imageKey;
          snapshot.publishedUrl = signedUrl;
          annotateAttemptSignedUrl(stage, attempt, snapshot);
          const stage2Match = stage === "2"
            ? stage2AttemptOutputs.find((entry) => entry.localPath === localPath)
            : null;
          if (stage2Match) {
            stage2Match.signedUrl = signedUrl || undefined;
            stage2Match.imageKey = imageKey || undefined;
            stage2Match.publishedUrl = stage2Match.publishedUrl || signedUrl || undefined;
          }
          logStructured("STAGE_OUTPUT_SIGNED", {
            jobId: payload.jobId,
            stage,
            attempt,
            imageKey,
            signedUrl,
          });
        })
        .catch((signErr: any) => {
          nLog("[STAGE_OUTPUT_SIGNED] background sign failed", {
            jobId: payload.jobId,
            stage,
            attempt,
            error: signErr?.message || String(signErr),
          });
        })
    );
    annotateAttemptSignedUrl(stage, attempt, snapshot);
    return snapshot;
  };

  const emitJobAttemptSummary = (finalStatus: "SUCCESS" | "EXHAUSTED" | "BLOCKED") => {
    if (jobAttemptSummaryEmitted) return;
    jobAttemptSummaryEmitted = true;

    // Debug uploads run in the background; give any still in flight a moment
    // (max 20 s) so the summaries carry their links. The job doesn't wait.
    const writeSummary = () => {
      logStructured("JOB_ATTEMPT_SUMMARY", {
        ...jobAttemptLog,
        detectorCacheStats: {
          requests: jobContext.detectorCacheStats.requests,
          hits: jobContext.detectorCacheStats.hits,
          hitRate: jobContext.detectorCacheStats.requests > 0
            ? Number((jobContext.detectorCacheStats.hits / jobContext.detectorCacheStats.requests).toFixed(4))
            : 0,
        },
        finalStatus,
      });

      const lines: string[] = [];
      lines.push("==============================");
      lines.push("IMAGE JOB SUMMARY");
      lines.push("==============================");
      lines.push(`Image: ${payload.jobId}`);
      lines.push(`Room: ${jobAttemptLog.roomType || payload.options.roomType || "unknown"}`);
      lines.push(`Staging Style: ${normalizeForensicStagingStyle(jobAttemptLog.stagingStyle)}`);
      lines.push(
        `Detector Cache Hit Rate: ${jobContext.detectorCacheStats.requests > 0 ? `${Math.round((jobContext.detectorCacheStats.hits / jobContext.detectorCacheStats.requests) * 100)}%` : "0%"} (${jobContext.detectorCacheStats.hits}/${jobContext.detectorCacheStats.requests})`
      );
      lines.push("");

      const renderStage = (stageLabel: "1B" | "2") => {
        lines.push(`Stage ${stageLabel}:`);
        const attempts = [...jobAttemptLog.stageLogs[stageLabel]].sort((a, b) => a.attempt - b.attempt);
        if (!attempts.length) {
          lines.push("  (no attempts)");
          lines.push("");
          return;
        }
        for (const attemptEntry of attempts) {
          lines.push(`  Attempt ${attemptEntry.attempt}:`);
          lines.push(`    URL: ${attemptEntry.signedUrl || "N/A"}`);
          const result = String(attemptEntry.validation.final?.result || "UNKNOWN").toUpperCase();
          lines.push(`    Result: ${result}`);
          const reason = attemptEntry.validation.final?.reason || attemptEntry.validation.gemini?.violationType;
          if (reason) {
            const confidence = attemptEntry.validation.gemini?.confidence;
            lines.push(
              `    Reason: ${reason}${typeof confidence === "number" ? ` (confidence ${confidence})` : ""}`
            );
          }
          lines.push("");
        }
      };

      renderStage("1B");
      renderStage("2");
      lines.push(`Final Status: ${finalStatus}`);
      lines.push("==============================");

      for (const line of lines) {
        nLog(line);
      }
    };
    void Promise.race([flushDebugUploads(), new Promise((r) => setTimeout(r, 20000))]).then(writeSummary);
  };

  const inferForensicRetryReason = (attemptNumber: number, reasonText: string): "initial" | "structural_violation" | "opening_removed" | "cosmetic" | "unknown" => {
    if (attemptNumber <= 1) return "initial";
    const normalized = String(reasonText || "").toLowerCase();
    if (!normalized) return "unknown";
    if (/(opening|window|door|closet|infilled|relocat)/.test(normalized)) return "opening_removed";
    if (/(structural|invariant|topology|wall|drift|distortion|orientation)/.test(normalized)) return "structural_violation";
    if (/(style|cosmetic|lighting|decor|furniture)/.test(normalized)) return "cosmetic";
    return "unknown";
  };

  const normalizeForensicDecisionSource = (blockedBy?: string | null): "local" | "gemini" | "consensus" | "specialist" => {
    const normalized = String(blockedBy || "").toLowerCase();
    if (normalized === "specialist") return "specialist";
    if (normalized === "gemini") return "gemini";
    if (normalized === "consensus") return "consensus";
    return "local";
  };

  const inferForensicRetryTrigger = (params: {
    attemptNumber: number;
    blockedBy?: string | null;
    finalReason?: string | null;
    localReasons?: string[];
    localWarnings?: string[];
  }): string => {
    if (params.attemptNumber <= 1) return "initial";

    const blockedBy = String(params.blockedBy || "").toLowerCase();
    if (blockedBy === "consensus") return "validator_consensus";
    if (blockedBy === "gemini") return "gemini_structural_fail";

    const joined = [
      params.finalReason || "",
      ...(params.localReasons || []),
      ...(params.localWarnings || []),
      blockedBy,
    ].join(" ").toLowerCase();

    if (/(opening_removed|opening_removal|opening removed|opening removal)/.test(joined)) {
      return "opening_removed";
    }
    if (/(geometry|drift|topology|opening_preservation|structural_invariant|topology_violation)/.test(joined)) {
      return "opening_geometry_drift";
    }
    if (/(consensus|case_a|case_b|case_c)/.test(joined)) {
      return "validator_consensus";
    }
    if (/(gemini|semantic|compliance)/.test(joined)) {
      return "gemini_structural_fail";
    }
    return "unknown";
  };

  const isHttpUrl = (value: unknown): value is string => {
    if (typeof value !== "string") return false;
    return /^https?:\/\//i.test(value.trim());
  };

  const toLikelyDebugUrlFromKey = (key?: string | null): string | null => {
    if (!key || !key.startsWith("debug-attempts/")) return null;
    const base = String(process.env.S3_PUBLIC_BASEURL || "").replace(/\/$/, "");
    if (!base) return null;
    return `${base}/${key}`;
  };

  const flushEnhanceForensicSnapshot = (params: {
    uploadUrl?: string | null;
    stage1AUrl?: string | null;
    finalStatus?: string;
    warningsCount?: number;
    hardFail?: boolean;
    completionGuard?: string;
    finalOutputUrl?: string | null;
  }) => {
    const attempts = [...jobAttemptLog.stageLogs["2"]]
      .sort((a, b) => a.attempt - b.attempt)
      .map((attemptEntry) => {
        const outputMatches = stage2AttemptOutputs.filter((entry) => entry.attempt === attemptEntry.attempt - 1);
        const outputMatch = outputMatches[0];
        const localReasons = Array.isArray(attemptEntry.validation.local?.reasons)
          ? attemptEntry.validation.local.reasons.map((x: any) => String(x))
          : [];
        const localWarnings = Array.isArray(attemptEntry.validation.local?.warnings)
          ? attemptEntry.validation.local.warnings.map((x: any) => String(x))
          : [];
        const finalReason = String(attemptEntry.validation.final?.reason || localReasons.join(";") || "");
        const retryKind = inferForensicRetryReason(attemptEntry.attempt, finalReason);
        const model = resolveStage2Model(attemptEntry.attempt, retryKind as any);
        const candidateUrl = attemptEntry.signedUrl || outputMatch?.signedUrl || outputMatch?.publishedUrl || null;
        const outputUrl = attemptEntry.publishedUrl || outputMatch?.publishedUrl || null;

        const outputUrls = outputMatches.flatMap((entry) => [
          entry.signedUrl,
          entry.publishedUrl,
        ]);
        const debugUrlsFromKeys = [
          toLikelyDebugUrlFromKey(attemptEntry.imageKey),
          ...outputMatches.map((entry) => toLikelyDebugUrlFromKey(entry.imageKey)),
        ];
        const artifactUrls = [
          candidateUrl,
          outputUrl,
          attemptEntry.signedUrl,
          attemptEntry.publishedUrl,
          ...outputUrls,
          ...debugUrlsFromKeys,
          outputMatch?.signedUrl,
          outputMatch?.publishedUrl,
        ].filter((value, index, arr): value is string => isHttpUrl(value) && arr.indexOf(value) === index);

        const decisionSource = normalizeForensicDecisionSource(
          outputMatch?.blockedBy
          || attemptEntry.validation.final?.decisionSource
          || (attemptEntry.validation.gemini?.hardFail === true ? "gemini" : null)
          || (attemptEntry.validation.final?.result === "FAILED" && attemptEntry.validation.local?.hardFail === true ? "local" : null)
          || null
        );
        const retryTrigger = inferForensicRetryTrigger({
          attemptNumber: attemptEntry.attempt,
          blockedBy: outputMatch?.blockedBy || null,
          finalReason,
          localReasons,
          localWarnings,
        });

        return {
          attemptNumber: attemptEntry.attempt,
          pipelineStage: "2" as const,
          model,
          retryReason: finalReason || retryKind,
          retryTrigger,
          validatorWarnings: [...localReasons, ...localWarnings].filter((value, index, arr) => arr.indexOf(value) === index),
          decisionSource,
          compositeDecision:
            attemptEntry.validation.final?.result === "FAILED" || attemptEntry.validation.local?.hardFail === true
              ? "FAIL"
              : "PASS",
          geminiConfirmation: attemptEntry.validation.confirm !== null,
          geminiResult: (attemptEntry.validation.gemini?.hardFail === true ? "fail" : "pass") as "pass" | "fail",
          candidateUrl,
          outputUrl,
          artifactUrls,
        };
      });

    upsertForensicJobSnapshot(payload.jobId, {
      stagingStyle: normalizeForensicStagingStyle(stagingStyleNorm),
      uploadUrl: params.uploadUrl ?? null,
      stage1AUrl: params.stage1AUrl ?? null,
      attempts,
      finalStatus: params.finalStatus || "processing",
      warningsCount: Number.isFinite(Number(params.warningsCount)) ? Number(params.warningsCount) : 0,
      hardFail: params.hardFail === true,
      completionGuard: params.completionGuard || "unknown",
      finalOutputUrl: params.finalOutputUrl ?? null,
    });
  };

  const flushStage1AFailureForensicSnapshot = (reason: string) => {
    upsertForensicJobSnapshot(payload.jobId, {
      stagingStyle: normalizeForensicStagingStyle(stagingStyleNorm),
      uploadUrl: (payload as any).remoteOriginalUrl || null,
      attempts: [
        {
          attemptNumber: 1,
          pipelineStage: "1A",
          model: "stage1A",
          retryReason: reason,
          retryTrigger: reason,
          validatorWarnings: [reason],
          decisionSource: "local",
          compositeDecision: "FAIL",
          geminiConfirmation: false,
          geminiResult: "pass",
          candidateUrl: null,
          outputUrl: null,
          artifactUrls: [],
        },
      ],
      finalStatus: "failed",
      warningsCount: 1,
      hardFail: true,
      completionGuard: "stage1a_blocked",
      finalOutputUrl: null,
    });
  };

  const completePartialJobWithSummary = async (params: Parameters<typeof completePartialJob>[0]) => {
    emitJobAttemptSummary("EXHAUSTED");
    flushEnhanceForensicSnapshot({
      uploadUrl: (payload as any).remoteOriginalUrl || null,
      stage1AUrl: params.pub1AUrl || null,
      finalStatus: "partial",
      warningsCount: 0,
      hardFail: true,
      completionGuard: "fallback",
      finalOutputUrl: (params.finalStage === "1A" ? params.pub1AUrl : params.pub1BUrl) || null,
    });
    await completePartialJob(params);
  };

  const stage2BlockedByPriority = (blockedBy?: string | null): number => {
    if (blockedBy === "gemini") return 3;
    if (blockedBy === "specialist") return 3;
    if (blockedBy === "consensus") return 2;
    if (blockedBy === "local") return 2;
    if (blockedBy === "timeout") return 1;
    if (blockedBy === "guard") return 1;
    if (blockedBy) return 1;
    return 0;
  };

  const setStage2AttemptValidation = (
    localPath: string | undefined | null,
    blockedBy: string,
    reasons: string[] | undefined,
  ) => {
    if (!localPath) return;
    const match = stage2AttemptOutputs.find((entry) => entry.localPath === localPath);
    if (!match) return;
    const nextPriority = stage2BlockedByPriority(blockedBy);
    const currentPriority = stage2BlockedByPriority(match.blockedBy ?? null);
    if (nextPriority < currentPriority) return;
    match.blockedBy = blockedBy;
    match.reasons = reasons && reasons.length ? reasons : [];
  };

  const getUnifiedValidatorReasons = (result: UnifiedValidationResult | undefined): string[] => {
    if (!result) return [];
    if (result.reasons && result.reasons.length) return result.reasons;
    const rawEntries = result.raw ? Object.entries(result.raw) : [];
    const failedNames = rawEntries
      .filter(([, verdict]) => verdict && verdict.passed === false)
      .map(([name]) => name);
    return failedNames;
  };

  const logStage2RetrySummary = (selectedPath?: string | null) => {
    if (stage2SummaryLogged || !stage2SummaryEligible) return;
    stage2SummaryLogged = true;
    const selectedFinalAttempt = selectedPath
      ? stage2AttemptOutputs.find((entry) => entry.localPath === selectedPath)?.attempt ?? null
      : null;
    const attemptsSummary = stage2AttemptOutputs.map((entry) => {
      const label = entry.attempt === 0 ? "base" : `retry${entry.attempt}`;
      return {
        attempt: entry.attempt,
        label,
        url: entry.publishedUrl ?? null,
        signedUrl: entry.signedUrl ?? null,
        imageKey: entry.imageKey ?? null,
        blockedBy: entry.blockedBy ?? null,
        reasons: entry.reasons ?? null,
      };
    });
    const urls = attemptsSummary
      .filter((entry) => entry.url)
      .map((entry) => ({ label: entry.label, url: entry.url as string }));
    nLog("[STAGE2_RETRY_SUMMARY]", {
      jobId: payload.jobId,
      attemptCount: attemptsSummary.length,
      adoptedAttempt: selectedFinalAttempt ?? null,
      attempts: attemptsSummary,
      urls,
      regenEnabled: stage2MaxAttempts > 1,
      regenMaxAttempts: stage2MaxAttempts,
      completionGuardActive: true,
    });
  };

  const commitStageOutput = (stage: "1A" | "1B" | "2", outputPath: string) => {
    const stageEntry = stage === "1A"
      ? stageLineage.stage1A
      : stage === "1B"
        ? stageLineage.stage1B
        : stageLineage.stage2;
    if (!stageEntry) {
      nLog("[STAGE_OUTPUT_COMMIT_SKIPPED]", { jobId: payload.jobId, stage, path: outputPath });
      return;
    }
    stageEntry.output = outputPath;
    stageEntry.committed = true;
    logStageOutput(stage, outputPath);
  };

  const withMemoryPhase = async <T>(
    phase: string,
    metadata: Record<string, unknown>,
    run: () => Promise<T>
  ): Promise<T> => {
    const token = beginMemoryPhase(payload.jobId, phase, metadata);
    try {
      const result = await run();
      markMemoryPhasePeak(token);
      endMemoryPhase(token, "ok", {
        ...metadata,
        resources: getJobResourceSnapshot(payload.jobId),
      });
      return result;
    } catch (error: any) {
      markMemoryPhasePeak(token);
      endMemoryPhase(token, "error", {
        ...metadata,
        error: error?.message || String(error),
        resources: getJobResourceSnapshot(payload.jobId),
      });
      throw error;
    }
  };

  const trackImageResource = async (key: string, imagePath: string, label: string) => {
    try {
      const stat = fs.statSync(imagePath);
      let width = 0;
      let height = 0;
      try {
        const meta = await sharp(imagePath).metadata();
        width = Number(meta?.width || 0);
        height = Number(meta?.height || 0);
      } catch {
        width = 0;
        height = 0;
      }
      trackJobImage(payload.jobId, key, {
        estimatedBytes: stat.size,
        width,
        height,
        label,
      });
    } catch {
      // Best-effort forensic telemetry should never block job flow.
    }
  };

  // Strict boolean normalization to avoid truthy string issues (e.g. "false" becoming true)
  const strictBool = (v: any): boolean => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v === 1;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (["true","1","yes","y","on"].includes(s)) return true;
      if (["false","0","no","n","off",""] .includes(s)) return false;
    }
    return false;
  };
  const rawDeclutter = (payload as any).options.declutter;
  const rawVirtualStage = (payload as any).options.virtualStage;
  (payload as any).options.declutter = strictBool(rawDeclutter);
  (payload as any).options.virtualStage = strictBool(rawVirtualStage);
  if (typeof rawDeclutter !== 'boolean') {
    nLog(`[WORKER] Normalized declutter '${rawDeclutter}' → ${payload.options.declutter}`);
  }

  if (typeof rawVirtualStage !== 'boolean') {
    nLog(`[WORKER] Normalized virtualStage '${rawVirtualStage}' → ${payload.options.virtualStage}`);
  }
  
  const normalizePayloadSourceStage = (value: string | null | undefined): "original" | "stage1A" | "stage1B" | "stage2" | null => {
    const normalized = String(value || "").trim().toLowerCase();
    if (!normalized) return null;
    if (normalized === "original" || normalized === "original_upload") return "original";
    if (normalized === "stage2" || normalized === "2") return "stage2";
    if (normalized === "stage1b" || normalized === "1b") return "stage1B";
    if (normalized === "stage1a" || normalized === "1a") return "stage1A";
    return null;
  };

  const payloadSourceStage = normalizePayloadSourceStage((payload as any).sourceStage || (payload as any).retrySourceStage);
  const explicitSourceUrl = String((payload as any).sourceUrl || "").trim() || null;
  const payloadStageUrls = normalizeStageUrls(
    (((payload as any).stageUrls || {}) as Record<string, string | null | undefined>)
  );
  const isDerivedEnhanceJob = (payload as any).retryType === "manual_retry"
    || !!(payload as any).sourceStage
    || !!(payload as any).baselineStage;
  const normalizedJobType = String((payload as any).jobType || "").trim().toLowerCase();
  const payloadJobType: "initial" | "retry" | "edit" = normalizedJobType === "retry"
    ? "retry"
    : normalizedJobType === "edit"
      ? "edit"
      : normalizedJobType === "initial"
        ? "initial"
        : (isDerivedEnhanceJob ? "retry" : "initial");

  // Check if we have a remote original URL (multi-service deployment)
  const remoteUrl: string | undefined = (payload as any).remoteOriginalUrl;
  let origPath: string;

  if (payloadJobType !== "initial") {
    if (!payloadSourceStage || payloadSourceStage === "original" || !explicitSourceUrl) {
      throw new Error("Missing sourceUrl/sourceStage for retry/edit job");
    }

    const lineageSourceUrl = explicitSourceUrl;

    logEvent("PIPELINE_START", {
      jobId: payload.jobId,
      sourceStage: payloadSourceStage,
      sourceUrl: lineageSourceUrl,
      jobType: payloadJobType,
    });

    nLog("[WORKER_LINEAGE_INPUT]", {
      jobId: payload.jobId,
      sourceStage: payloadSourceStage,
      baselineStage: (payload as any).baselineStage || null,
      sourceUrl: lineageSourceUrl,
      stageUrls: payloadStageUrls,
    });
    logEvent("SOURCE_RESOLVED", {
      jobId: payload.jobId,
      imageId: payload.imageId,
      sourceStage: payloadSourceStage,
      sourceUrl: lineageSourceUrl,
      uiSelectedTab: (payload as any).sourceStage || (payload as any).retrySourceStage || null,
    });

    origPath = await downloadToTemp(lineageSourceUrl, `${payload.jobId}-${payloadSourceStage}`);
    nLog("[STAGE_INPUT_SELECTED]", {
      jobId: payload.jobId,
      stage: "bootstrap",
      sourceStage: payloadSourceStage,
      path: origPath.substring(Math.max(0, origPath.length - 40)),
    });
  } else {
    let initialSourceUrl = explicitSourceUrl;
    if (!initialSourceUrl && remoteUrl) {
      initialSourceUrl = remoteUrl;
    }
    if (!initialSourceUrl) {
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: "Initial job missing sourceUrl" },
        "initial_source_missing"
      );
      throw new Error("Initial job missing sourceUrl");
    }

    const initialSourceStage = payloadSourceStage || "original";
    logEvent("PIPELINE_START", {
      jobId: payload.jobId,
      sourceStage: initialSourceStage,
      sourceUrl: initialSourceUrl,
      jobType: payloadJobType,
    });
    // Initial flow uses an explicit source URL; no chained source fallbacks.
    try {
      if (!VALIDATION_FOCUS_MODE) {
        nLog(`[WORKER] Initial source detected, downloading: ${initialSourceUrl}\n`);
      }
      origPath = await downloadToTemp(initialSourceUrl, payload.jobId);
      if (!VALIDATION_FOCUS_MODE) {
        nLog(`[WORKER] Remote original downloaded to: ${origPath}\n`);
      }
      logImageContentHash({
        point: "post_original_download",
        filePath: origPath,
        ctx: { jobId: payload.jobId, imageId: payload.imageId },
      });
    } catch (e) {
      if (!VALIDATION_FOCUS_MODE) {
        nLog(`[WORKER] ERROR: Failed to download remote original: ${(e as any)?.message || e}\n`);
      }
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: `Failed to download original: ${(e as any)?.message || 'unknown error'}` },
        "download_original_failed"
      );
      return;
    }
  }

  await trackImageResource("source:orig", origPath, "source-original");

  // Track primary scene detection (interior/exterior) confidence across all flows
  let scenePrimary: any = undefined;

  // ═══════════ STAGE-2-ONLY RETRY MODE ═══════════
  // ✅ Smart retry: Skip 1A/1B, run only Stage-2 from validated 1B output
  const stage2Requested =
    requestedStages?.stage2 === true
    || requestedStages?.stage2 === "true"
    || payload.options?.virtualStage === true;
  const stage1BRequestedByUser =
    requestedStages?.stage1b === true
    || requestedStages?.stage1b === "true"
    || requestedStages?.stage1b === "light"
    || requestedStages?.stage1b === "full"
    || requestedStages?.declutter === true
    || payload.options?.declutter === true;
  const enhanceOnlyRequested = !stage2Requested && !stage1BRequestedByUser;
  let stage2AttemptId: string | undefined;
  const stage2SupersededActions = new Set<string>();
  const STAGE2_FORCE_REFRESH_ROOM_TYPES = new Set(["kitchen_living_dining", "kitchen_dining", "kitchen_living", "living_dining"]);

  const canonicalizeStage2RoomType = (rawRoomType: unknown) => {
    const normalizedRoomType = String(rawRoomType || "")
      .toLowerCase()
      .replace(/-/g, "_")
      .trim();
    return (normalizedRoomType === "multiple_living_areas" || normalizedRoomType === "multiple_living")
      ? "kitchen_living_dining"
      : normalizedRoomType;
  };

  const normalizeStage2ModeOverride = (rawMode: unknown): "REFRESH" | "FROM_EMPTY" | undefined => {
    const normalized = String(rawMode || "").trim().toUpperCase();
    if (normalized === "REFRESH") return "REFRESH";
    if (normalized === "FROM_EMPTY") return "FROM_EMPTY";
    return undefined;
  };

  const stage2PromptModeFromOverride = (stage2Mode: "REFRESH" | "FROM_EMPTY"): "refresh" | "full" => {
    return stage2Mode === "REFRESH" ? "refresh" : "full";
  };

  const resolveStage2Routing = (ctx: {
    roomType: unknown;
    isExteriorScene: boolean;
    baseStage: "1A" | "1B";
    stage1BMode?: "light" | "stage-ready" | null;
    sourceStageHint?: "1A" | "1B-light" | "1B-stage-ready" | null;
  }) => {
    const canonicalRoomType = canonicalizeStage2RoomType(ctx.roomType);
    const forceRefresh = STAGE2_FORCE_REFRESH_ROOM_TYPES.has(canonicalRoomType);

    let sourceStage: "1A" | "1B-light" | "1B-stage-ready" = "1A";
    let reason = "default_1a";

    if (ctx.isExteriorScene) {
      sourceStage = "1A";
      reason = "exterior_scene";
    } else if (ctx.sourceStageHint === "1A" || ctx.sourceStageHint === "1B-light" || ctx.sourceStageHint === "1B-stage-ready") {
      sourceStage = ctx.sourceStageHint === "1B-stage-ready" ? "1B-light" : ctx.sourceStageHint;
      reason = "hint";
    } else if (ctx.baseStage === "1B") {
      sourceStage = "1B-light";
      reason = ctx.stage1BMode === "stage-ready" ? "stage1b_mode_structured_retain" : "stage1b_mode_light";
    }

    const mode: "refresh" | "full" = ctx.isExteriorScene
      ? "refresh"
      : (sourceStage === "1A" ? "full" : "refresh");
    if (forceRefresh && sourceStage === "1A") {
      reason = `${reason}+force_refresh_room_type`;
    }

    return {
      canonicalRoomType,
      forceRefresh,
      sourceStage,
      mode,
      reason,
    };
  };

  const logMultiZoneFullMode = (ctx: {
    path: "main" | "stage2_only" | "light_declutter_backstop";
    canonicalRoomType: string;
    sourceStage: "1A" | "1B-light" | "1B-stage-ready";
    enforced: boolean;
  }) => {
    if (STAGE2_FORCE_REFRESH_ROOM_TYPES.has(ctx.canonicalRoomType) && ctx.sourceStage === "1A") {
      nLog("[MULTI_ZONE_FULL_MODE]", {
        jobId: payload.jobId,
        imageId: payload.imageId,
        path: ctx.path,
        roomType: ctx.canonicalRoomType,
        sourceStage: ctx.sourceStage,
        enforced: ctx.enforced,
      });
    }
  };

  const resolveStage2LayoutPlan = async (ctx: {
    basePath: string;
    path: "main" | "stage2_only" | "light_declutter_backstop";
    promptMode: "full" | "refresh";
    sourceStage: "1A" | "1B-light" | "1B-stage-ready";
    isExteriorScene: boolean;
  }): Promise<Stage2LayoutPlan | null> => {
    const plannerEnabled = String(process.env.USE_GEMINI_LAYOUT_PLANNER || "1") !== "0";
    if (!plannerEnabled) return null;
    if (!ctx.basePath) return null;
    if (ctx.isExteriorScene) return null;
    // The room brief (STAGE2_ROOM_BRIEF=1) writes the layout itself for full
    // staging — no separate layout-planner call (cost).
    if (roomBriefEnabled() && ctx.promptMode === "full") return null;

    // Routing fix: anchorLockedStaging.ts and layoutPlanner.ts used to both
    // always run, with layoutPlanner.ts's independently-computed plan
    // unconditionally appended after whatever anchorLockedStaging already
    // produced — two separate plans concatenated into one prompt, capable
    // of real contradiction (see shouldUseAnchorLockedLayoutPlanning's own
    // doc comment for the confirmed sofa_group case). Decided once, here,
    // before layoutPlanner.ts is ever invoked: when anchorLockedStaging is
    // going to handle this room, skip calling the layout planner entirely
    // rather than computing a plan that would either be discarded or
    // (the actual prior bug) wrongly appended anyway.
    if (shouldUseAnchorLockedLayoutPlanning(canonicalizeStage2RoomType(payload.options.roomType), ctx.promptMode)) {
      nLog("[STAGE2_LAYOUT_PLANNER_SKIPPED]", {
        jobId: payload.jobId,
        path: ctx.path,
        promptMode: ctx.promptMode,
        roomType: canonicalizeStage2RoomType(payload.options.roomType),
        reason: "anchor_locked_staging_will_handle_this_room",
      });
      return null;
    }

    const manualRetryPlannerMode = isManualRetryPayload ? "manual_retry_replan" : "standard";
    const layoutPlanCacheKey = `${ctx.path}|${ctx.promptMode}|${ctx.sourceStage}|${ctx.basePath}|${manualRetryPlannerMode}|${retryInstructionHash}`;
    const cachedLayoutPlan = stage2LayoutPlanCache.get(layoutPlanCacheKey);
    if (!isManualRetryPayload && cachedLayoutPlan) {
      nLog("[STAGE2_LAYOUT_PLANNER_CACHE_HIT]", {
        jobId: payload.jobId,
        path: ctx.path,
        promptMode: ctx.promptMode,
        sourceStage: ctx.sourceStage,
      });
      return cachedLayoutPlan;
    }

    const anchorPlannerEligible =
      STAGE2_ANCHOR_PLANNER_ENABLED &&
      ctx.promptMode === "full";

    let anchorBaseline: StructuralBaseline | null = null;
    if (anchorPlannerEligible) {
      if (structuralBaseline) {
        anchorBaseline = structuralBaseline;
      } else if (structuralBaselinePromise) {
        const waitStart = Date.now();
        nLog("[ANCHOR_BASELINE_SYNC_WAIT_START]", {
          jobId: payload.jobId,
          path: ctx.path,
        });
        try {
          anchorBaseline = await structuralBaselinePromise;
          if (anchorBaseline) {
            structuralBaseline = anchorBaseline;
            jobContext.structuralBaseline = anchorBaseline;
          }
          nLog("[ANCHOR_BASELINE_SYNC_WAIT_DONE]", {
            jobId: payload.jobId,
            path: ctx.path,
            elapsedMs: Date.now() - waitStart,
            openings: anchorBaseline?.openings?.length || 0,
          });
        } catch (baselineSyncErr: any) {
          nLog("[ANCHOR_BASELINE_SYNC_WAIT_FAILED]", {
            jobId: payload.jobId,
            path: ctx.path,
            elapsedMs: Date.now() - waitStart,
            error: baselineSyncErr?.message || String(baselineSyncErr),
          });
        }
      } else {
        nLog("[ANCHOR_BASELINE_SYNC_UNAVAILABLE]", {
          jobId: payload.jobId,
          path: ctx.path,
        });
      }
    }

    try {
      const plan = await planStage2Layout(ctx.basePath, {
        jobId: payload.jobId,
        roomType: String(payload.options.roomType || ""),
        stagingStyle: String(payload.options.stagingStyle || "standard_listing"),
        retryInstructions: isManualRetryPayload ? normalizedRetryInstructions : undefined,
        anchorPlannerEnabled: anchorPlannerEligible,
        structuralBaseline: anchorBaseline,
        anchorConfidenceThreshold: STAGE2_ANCHOR_MIN_CONFIDENCE,
        useGeminiFallback: true,
      });

      if (plan) {
        stage2LayoutPlanCache.set(layoutPlanCacheKey, plan);
        try {
          const existingDurableMeta = await getJobMetadata(payload.jobId);
          const persistedLayoutPlans = {
            ...((existingDurableMeta as any)?.stage2LayoutPlans || {}),
            [layoutPlanCacheKey]: plan,
          };
          const durableMetaWithPlans = {
            ...(existingDurableMeta || {}),
            stage2LayoutPlans: persistedLayoutPlans,
          } as JobOwnershipMetadata & { stage2LayoutPlans: Record<string, Stage2LayoutPlan> };

          await Promise.all([
            updateJob(payload.jobId, {
              metadata: durableMetaWithPlans,
              meta: {
                ...(sceneLabel ? { ...sceneMeta } : {}),
                stage2LayoutPlans: persistedLayoutPlans,
              },
            }),
            saveJobMetadata(durableMetaWithPlans, JOB_META_TTL_PROCESSING_SECONDS),
          ]);
        } catch (persistErr: any) {
          nLog("[STAGE2_LAYOUT_PLAN_PERSIST_ERROR]", {
            jobId: payload.jobId,
            path: ctx.path,
            error: persistErr?.message || String(persistErr),
          });
        }
      }

      nLog("[STAGE2_LAYOUT_PLANNER]", {
        jobId: payload.jobId,
        path: ctx.path,
        promptMode: ctx.promptMode,
        sourceStage: ctx.sourceStage,
        manualRetryReplan: isManualRetryPayload,
        retryInstructionHash,
        status: plan ? "ready" : "fallback",
        roomType: plan?.room_type || null,
        layoutItems: plan?.layout?.length || 0,
        anchorPlannerEnabled: anchorPlannerEligible,
        anchorItem: plan?.anchorItem || null,
        anchorWall: plan?.anchorWall || null,
        anchorOrientation: plan?.anchorOrientation || null,
      });
      if (anchorPlannerEligible && !plan?.anchorItem) {
        nLog("[ANCHOR_PLAN_FALLBACK]", {
          jobId: payload.jobId,
          path: ctx.path,
          reason: "anchor_unavailable_or_low_confidence",
        });
      }
      return plan;
    } catch (plannerError: any) {
      nLog("[STAGE2_LAYOUT_PLANNER]", {
        jobId: payload.jobId,
        path: ctx.path,
        promptMode: ctx.promptMode,
        sourceStage: ctx.sourceStage,
        status: "failed",
        error: plannerError?.message || String(plannerError),
      });
      return null;
    }
  };

  const getStage2Context = async () => {
    const latestJob = await getJob(payload.jobId);
    return {
      status: latestJob?.status as string | undefined,
      stage2AttemptId: (latestJob as any)?.stage2AttemptId as string | undefined,
      retryPendingStage2: Boolean((latestJob as any)?.retryPendingStage2),
    };
  };

  const ensureStage2AttemptId = async () => {
    if (stage2AttemptId) return stage2AttemptId;
    const current = await getStage2Context();
    if (current.stage2AttemptId) {
      stage2AttemptId = current.stage2AttemptId;
      return stage2AttemptId;
    }
    stage2AttemptId = randomUUID();
    await updateJob(payload.jobId, { stage2AttemptId, retryPendingStage2: false });
    return stage2AttemptId;
  };

  const scheduleStage2Retry = async (reason: string) => {
    const currentAttemptId = await ensureStage2AttemptId();
    const nextAttemptId = randomUUID();
    await updateJob(payload.jobId, { stage2AttemptId: nextAttemptId, retryPendingStage2: true });
    nLog("[STAGE2_RETRY_SCHEDULED]", {
      jobId: payload.jobId,
      reason,
      fromAttemptId: currentAttemptId,
      toAttemptId: nextAttemptId,
    });
    nLog("[RETRY_STATUS_WRITE]", {
      jobId: payload.jobId,
      stage: "2",
      reason,
      attemptId: nextAttemptId,
    });
    await safeWriteJobStatus(
      payload.jobId,
      {
        status: "processing",
        retryingStage: "2",
        retryAttempt: 1,
        message: "Retrying Stage 2 with stricter validation...",
        retryMeta: buildRetryMeta(payload.jobId, {
          attempt: 1,
          reason,
          stage: "2",
        }),
      },
      "stage2_retry_scheduled"
    );
    nLog("[STAGE2_ATTEMPT_SUPERSEDED]", {
      jobId: payload.jobId,
      reason,
      fromAttemptId: currentAttemptId,
      toAttemptId: nextAttemptId,
    });
    stage2AttemptId = nextAttemptId;
    return nextAttemptId;
  };

  const ensureStage2AttemptOwner = async (action: string) => {
    const currentAttemptId = await ensureStage2AttemptId();
    const current = await getStage2Context();
    if (current.stage2AttemptId && current.stage2AttemptId !== currentAttemptId) {
      nLog("[STAGE2_STALE_ATTEMPT_WRITE_BLOCKED]", {
        jobId: payload.jobId,
        action,
        currentAttemptId,
        activeAttemptId: current.stage2AttemptId,
      });

      if (!stage2SupersededActions.has(action)) {
        stage2SupersededActions.add(action);
        try {
          await safeWriteJobStatus(
            payload.jobId,
            {
              status: "processing",
              message: "Stage 2 retry superseded by a newer attempt. Continuing latest attempt.",
              retryPendingStage2: true,
              stage2Superseded: {
                action,
                staleAttemptId: currentAttemptId,
                activeAttemptId: current.stage2AttemptId,
                at: new Date().toISOString(),
              },
            },
            "stage2_attempt_superseded"
          );
        } catch (supersededWriteErr: any) {
          nLog("[STAGE2_SUPERSEDED_STATUS_WRITE_FAILED]", {
            jobId: payload.jobId,
            action,
            error: supersededWriteErr?.message || String(supersededWriteErr),
          });
        }
      }

      return false;
    }
    return true;
  };

  const canCompleteStage2 = async (validationPassed: boolean, action: string) => {
    const currentAttemptId = await ensureStage2AttemptId();
    const current = await getStage2Context();
    if (current.stage2AttemptId && current.stage2AttemptId !== currentAttemptId) {
      nLog("[STAGE2_STALE_ATTEMPT_WRITE_BLOCKED]", {
        jobId: payload.jobId,
        action,
        currentAttemptId,
        activeAttemptId: current.stage2AttemptId,
      });

      if (!stage2SupersededActions.has(action)) {
        stage2SupersededActions.add(action);
        try {
          await safeWriteJobStatus(
            payload.jobId,
            {
              status: "processing",
              message: "Stage 2 completion skipped because a newer retry attempt is active.",
              retryPendingStage2: true,
              stage2Superseded: {
                action,
                staleAttemptId: currentAttemptId,
                activeAttemptId: current.stage2AttemptId,
                at: new Date().toISOString(),
              },
            },
            "stage2_completion_superseded"
          );
        } catch (supersededWriteErr: any) {
          nLog("[STAGE2_SUPERSEDED_STATUS_WRITE_FAILED]", {
            jobId: payload.jobId,
            action,
            error: supersededWriteErr?.message || String(supersededWriteErr),
          });
        }
      }

      return false;
    }
    if (isTerminalStatus(current.status)) return false;
    if (current.retryPendingStage2) return false;
    if (!validationPassed) return false;
    nLog("[STAGE2_COMPLETION_ALLOWED]", {
      jobId: payload.jobId,
      action,
      currentAttemptId,
    });
    return true;
  };

  const clearStage2RetryPending = async (action: string) => {
    if (!(await ensureStage2AttemptOwner(action))) return false;
    await updateJob(payload.jobId, { retryPendingStage2: false });
    return true;
  };
  const failManualStage2Retry = async (
    failureReason: string,
    errorMessage?: string,
    timingSnapshot: Record<string, number> = {}
  ) => {
    await clearStage2RetryPending(`manual_retry_failed_${failureReason}`);
    await safeWriteJobStatus(
      payload.jobId,
      {
        status: "failed",
        success: false,
        completed: false,
        currentStage: "failed",
        finalStage: "failed",
        resultStage: "failed",
        finalOutputUrl: null,
        resultUrl: null,
        imageUrl: null,
        latestRetryUrl: null,
        retryLatestUrl: null,
        validationNote: failureReason,
        errorMessage: errorMessage || `stage2_retry_failed: ${failureReason}`,
        meta: {
          timings: timingSnapshot,
          retryFailed: true,
          failureReason,
          stage2OnlyRetry: true,
        },
      },
      `stage2_retry_failed:${failureReason}`
    );
    flushEnhanceForensicSnapshot({
      uploadUrl: (payload as any).remoteOriginalUrl || null,
      stage1AUrl: ((payload.stage2OnlyMode as any)?.base1AUrl as string | undefined) || null,
      finalStatus: "failed",
      warningsCount: 1,
      hardFail: true,
      completionGuard: failureReason,
      finalOutputUrl: null,
    });
    emitJobAttemptSummary("EXHAUSTED");
  };
  const isManualRetry = (payload as any).retryType === "manual_retry";
  let manualRetryAttemptConsumed = false;
  const consumeManualRetryAttemptIfNeeded = async (stage: string, geminiProducedOutput: boolean) => {
    if (!isManualRetry || manualRetryAttemptConsumed || !geminiProducedOutput) {
      return;
    }

    const parentJobId = String((payload as any).retryParentJobId || "").trim();
    const userId = String((payload as any).userId || "").trim();
    if (!parentJobId) {
      nLog("[FREE_RETRY_CONSUME_SKIPPED]", {
        jobId: payload.jobId,
        stage,
        reason: "missing_parent_job",
      });
      return;
    }

    try {
      const retryUse = await consumeFreeRetryOnGeminiOutput({ parentJobId, userId });
      manualRetryAttemptConsumed = true;

      const parentMeta = await getJobMetadata(parentJobId).catch(() => null as any);
      const parentJob = await getJob(parentJobId).catch(() => null as any);
      const baseMeta = parentMeta && (parentMeta as any).jobId
        ? parentMeta
        : {
            jobId: parentJobId,
            userId: (parentJob as any)?.userId || userId || payload.userId,
            imageId: (parentJob as any)?.imageId || String((payload as any).retryParentImageId || ""),
            createdAt: (parentJob as any)?.createdAt || new Date().toISOString(),
          };

      await saveJobMetadata({
        ...baseMeta,
        freeRetryCount: retryUse.count,
        freeRetryLimit: retryUse.limit,
        freeRetryUsed: retryUse.count >= retryUse.limit,
        freeRetryUsedAt: retryUse.allowed ? new Date().toISOString() : (baseMeta as any)?.freeRetryUsedAt,
      } as any);

      nLog("[FREE_RETRY_CONSUMED]", {
        jobId: payload.jobId,
        parentJobId,
        stage,
        allowed: retryUse.allowed,
        count: retryUse.count,
        limit: retryUse.limit,
      });
    } catch (consumeErr: any) {
      nLog("[FREE_RETRY_CONSUME_ERROR]", {
        jobId: payload.jobId,
        parentJobId,
        stage,
        error: consumeErr?.message || String(consumeErr),
      });
    }
  };
  const retryExecutionPlan = ((payload as any).executionPlan && typeof (payload as any).executionPlan === "object")
    ? ((payload as any).executionPlan as {
        runStage1A?: boolean;
        runStage1B?: boolean;
        runStage2?: boolean;
        stage2Baseline?: "1A" | "1B" | "original_upload";
        baselineUrl?: string;
        sourceStage?: string;
      })
    : undefined;
  const retryStagesToRunRaw = Array.isArray((payload as any).retryStagesToRun)
    ? ((payload as any).retryStagesToRun as string[])
    : [];
  const retryStagesToRun = Array.from(
    new Set(
      retryStagesToRunRaw
        .map((stage) => String(stage || "").trim().toUpperCase())
        .filter((stage): stage is "1A" | "1B" | "2" => stage === "1A" || stage === "1B" || stage === "2")
    )
  );
  const retryPlanIsStage2Only = retryExecutionPlan
    ? (!!retryExecutionPlan.runStage2 && !retryExecutionPlan.runStage1A && !retryExecutionPlan.runStage1B)
    : (retryStagesToRun.length
      ? (retryStagesToRun.length === 1 && retryStagesToRun[0] === "2")
      : true);

  if (isManualRetry && retryPlanIsStage2Only && stage2Requested) {
    const retryParentImageId = String((payload as any).retryParentImageId || "").trim();
    const retryParentJobId = String((payload as any).retryParentJobId || "").trim();

    nLog("RETRY_BASELINE_INPUT", {
      jobId: payload.jobId,
      jobImageId: payload.imageId,
      parentImageId: retryParentImageId || null,
      parentJobId: retryParentJobId || null,
    });

    if (!retryParentImageId || !retryParentJobId) {
      nLog("RETRY_BASELINE_PARENT_STATE", {
        jobId: payload.jobId,
        parentJobFound: false,
        reason: "missing_retry_parent_identity",
      });
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: "stage2_retry_failed: missing_retry_parent_identity" },
        "stage2_retry_failed_missing_retry_parent_identity"
      );
      return;
    }

    const [retryParentJob, retryParentMeta] = await Promise.all([
      getJob(retryParentJobId),
      getJobMetadata(retryParentJobId).catch(() => null as any),
    ]);

    const retryParentJobImageId = String((retryParentJob as any)?.imageId || "").trim();
    if (!retryParentJob || (retryParentJobImageId && retryParentJobImageId !== retryParentImageId)) {
      nLog("RETRY_BASELINE_PARENT_STATE", {
        jobId: payload.jobId,
        parentJobFound: !!retryParentJob,
        parentJobId: retryParentJobId,
        parentImageId: retryParentImageId,
        parentJobImageId: retryParentJobImageId || null,
        reason: !retryParentJob ? "parent_job_not_found" : "parent_identity_mismatch",
      });
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: "stage2_retry_failed: invalid_retry_parent_identity" },
        "stage2_retry_failed_invalid_retry_parent_identity"
      );
      return;
    }

    const mergedParentStageUrls = normalizeStageUrls(mergeStageUrls(
      normalizeStageUrls(((retryParentMeta as any)?.stageUrls || {}) as Record<string, string | null | undefined>),
      normalizeStageUrls(((retryParentJob as any)?.stageUrls || (retryParentJob as any)?.stageOutputs || {}) as Record<string, string | null | undefined>)
    ));
    const parentStage1AUrl = resolveStageUrl(mergedParentStageUrls, "1A");
    const parentStage1BUrl = resolveStageUrl(mergedParentStageUrls, "1B");

    nLog("RETRY_BASELINE_PARENT_STATE", {
      jobId: payload.jobId,
      parentJobId: retryParentJobId,
      parentImageId: retryParentImageId,
      hasStage1A: !!parentStage1AUrl,
      hasStage1B: !!parentStage1BUrl,
    });

    const resolvedBaselineStage: "1A" | "1B" | null = parentStage1BUrl ? "1B" : (parentStage1AUrl ? "1A" : null);
    const resolvedBaselineUrl = resolvedBaselineStage === "1B" ? parentStage1BUrl : parentStage1AUrl;

    if (!resolvedBaselineStage || !resolvedBaselineUrl) {
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: "stage2_retry_failed: parent_stage_baseline_missing" },
        "stage2_retry_failed_parent_stage_baseline_missing"
      );
      return;
    }

    nLog("RETRY_BASELINE_FINAL", {
      jobId: payload.jobId,
      parentJobId: retryParentJobId,
      parentImageId: retryParentImageId,
      baselineUrl: resolvedBaselineUrl,
      resolvedFrom: resolvedBaselineStage,
    });

    if (retryExecutionPlan) {
      retryExecutionPlan.stage2Baseline = resolvedBaselineStage;
      retryExecutionPlan.baselineUrl = resolvedBaselineUrl;
      retryExecutionPlan.sourceStage = resolvedBaselineStage;
    } else {
      (payload as any).executionPlan = {
        runStage1A: false,
        runStage1B: false,
        runStage2: true,
        stage2Baseline: resolvedBaselineStage,
        baselineUrl: resolvedBaselineUrl,
        sourceStage: resolvedBaselineStage,
      };
    }

    (payload as any).retryBaselineStage = resolvedBaselineStage;
    (payload as any).retryBaselineUrl = resolvedBaselineUrl;
    (payload as any).stage2OnlyMode = {
      enabled: true,
      baseStage: resolvedBaselineStage,
      base1AUrl: parentStage1AUrl || undefined,
      base1BUrl: resolvedBaselineStage === "1B" ? resolvedBaselineUrl : undefined,
      sourceStage: resolvedBaselineStage === "1B"
        ? (payload.options?.declutterMode === "light" ? "1B-light" : "1B-stage-ready")
        : "1A",
      stage1BMode: payload.options?.declutterMode === "light" ? "light" : "stage-ready",
    };
  }

  if (isManualRetry && retryExecutionPlan?.runStage2) {
    const hasBaselineUrl = !!retryExecutionPlan.baselineUrl;
    const hasBaselineStage =
      retryExecutionPlan.stage2Baseline === "1A"
      || retryExecutionPlan.stage2Baseline === "1B"
      || retryExecutionPlan.stage2Baseline === "original_upload";
    if (!hasBaselineUrl || !hasBaselineStage) {
      nLog("[STAGE2_EXECUTION_PLAN_INVALID]", {
        jobId: payload.jobId,
        retryType: (payload as any).retryType,
        executionPlan: retryExecutionPlan,
      });
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: "stage2_retry_failed: invalid_execution_plan" },
        "stage2_retry_failed_invalid_execution_plan"
      );
      return;
    }
  }

  if (isManualRetry && retryExecutionPlan && retryPlanIsStage2Only && !payload.stage2OnlyMode?.enabled) {
    const planBaseline = retryExecutionPlan.stage2Baseline;
    const planBaselineUrl = retryExecutionPlan.baselineUrl;
    if ((planBaseline === "1A" || planBaseline === "1B") && !!planBaselineUrl) {
      const inferredStage1BMode: "light" | "stage-ready" = payload.options?.declutterMode === "light" ? "light" : "stage-ready";
      (payload as any).stage2OnlyMode = {
        enabled: true,
        baseStage: planBaseline,
        base1AUrl: planBaseline === "1A" ? planBaselineUrl : undefined,
        base1BUrl: planBaseline === "1B" ? planBaselineUrl : undefined,
        sourceStage: retryExecutionPlan.sourceStage || (planBaseline === "1A" ? "1A" : "1B-stage-ready"),
        stage1BMode: inferredStage1BMode,
      };

      const derivedBaselineSourceCount = Number(planBaseline === "1A" && !!(payload as any).stage2OnlyMode.base1AUrl)
        + Number(planBaseline === "1B" && !!(payload as any).stage2OnlyMode.base1BUrl);
      if (derivedBaselineSourceCount !== 1) {
        nLog("[STAGE2_ONLY_DERIVATION_INVALID]", {
          jobId: payload.jobId,
          executionPlan: retryExecutionPlan,
          derivedStage2OnlyMode: (payload as any).stage2OnlyMode,
          derivedBaselineSourceCount,
        });
        await safeWriteJobStatus(
          payload.jobId,
          { status: "failed", errorMessage: "stage2_retry_failed: invalid_derived_stage2_baseline" },
          "stage2_retry_failed_invalid_derived_stage2_baseline"
        );
        return;
      }
    }
  }

  if (isManualRetry && retryPlanIsStage2Only) {
    const stage2OnlyBaseStage = retryExecutionPlan?.stage2Baseline === "1A"
      ? "1A"
      : ((payload.stage2OnlyMode as any)?.baseStage === "1A")
        ? "1A"
        : "1B";
    const hasValidRetryBaseline = stage2OnlyBaseStage === "1A"
      ? (
        !!(retryExecutionPlan?.baselineUrl || (payload.stage2OnlyMode as any)?.base1AUrl)
        && !(payload as any).retryStage1BWasRequested
      )
      : !!(retryExecutionPlan?.baselineUrl || payload.stage2OnlyMode?.base1BUrl);
    const hasDeterministicStage2OnlyPayload =
      stage2Requested &&
      ((retryExecutionPlan && retryExecutionPlan.runStage2 === true) || payload.stage2OnlyMode?.enabled) &&
      hasValidRetryBaseline;
    if (!hasDeterministicStage2OnlyPayload) {
      nLog("[STAGE2_ONLY_PAYLOAD_INVALID]", {
        jobId: payload.jobId,
        retryType: (payload as any).retryType,
        hasExecutionPlan: !!retryExecutionPlan,
        executionPlan: retryExecutionPlan || null,
        stage2Requested,
        stage2OnlyEnabled: !!payload.stage2OnlyMode?.enabled,
        baseStage: stage2OnlyBaseStage,
        hasBase1BUrl: !!(retryExecutionPlan?.baselineUrl || payload.stage2OnlyMode?.base1BUrl),
        hasBase1AUrl: !!(retryExecutionPlan?.baselineUrl || (payload.stage2OnlyMode as any)?.base1AUrl),
        retryStage1BWasRequested: !!(payload as any).retryStage1BWasRequested,
      });
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: "stage2_retry_failed: invalid_manual_retry_payload" },
        "stage2_retry_failed_invalid_payload"
      );
      flushEnhanceForensicSnapshot({
        uploadUrl: (payload as any).remoteOriginalUrl || null,
        stage1AUrl: (payload.stage2OnlyMode as any)?.base1AUrl || null,
        finalStatus: "failed",
        warningsCount: 1,
        hardFail: true,
        completionGuard: "invalid_manual_retry_payload",
        finalOutputUrl: null,
      });
      return;
    }
  }

  if (!stage2Requested && payload.stage2OnlyMode?.enabled) {
    nLog(`[worker] Stage-2-only retry requested but stage2 was not requested; skipping stage2-only mode.`);
  }
  const stage2OnlyBaseStage = ((payload.stage2OnlyMode as any)?.baseStage === "1A") ? "1A" : "1B";
  const stage2OnlyBaseSourceUrl = stage2OnlyBaseStage === "1A"
    ? ((payload.stage2OnlyMode as any)?.base1AUrl as string | undefined)
    : (payload.stage2OnlyMode?.base1BUrl as string | undefined);
  if (isManualRetry && retryPlanIsStage2Only && stage2Requested && payload.stage2OnlyMode?.enabled && !!stage2OnlyBaseSourceUrl) {
    nLog(`[worker] 🚀 ═══════════ STAGE-2-ONLY RETRY MODE ACTIVATED ═══════════`);
    nLog(`[worker] Reusing validated Stage-${stage2OnlyBaseStage} output: ${stage2OnlyBaseSourceUrl}`);

    try {
      await ensureStage2AttemptId();
      if (await stopIfCancelled("stage2_only_start")) return;
      const timings: Record<string, number> = {};
      const t0 = Date.now();
      const t2 = Date.now();

      // Download deterministic Stage-1A or Stage-1B base image
      const basePath = await downloadToTemp(stage2OnlyBaseSourceUrl, `${payload.jobId}-stage${stage2OnlyBaseStage}`);
      if (!VALIDATION_FOCUS_MODE) {
        nLog(`[worker] Downloaded Stage-${stage2OnlyBaseStage} base to: ${basePath}`);
      }

      // Validation baseline must always be the exact image fed into Stage 2 generation.
      const stage2OnlyValidationBaseline = basePath;
      nLog(`[STAGE2_BASELINE] using=stage2_input`);
      if (await stopIfCancelled("stage2_only_pre_stage2")) return;

      // Run Stage-2 only (using 1B as base)
      stage2SummaryEligible = true;
      const stage2OnlyMeta = (payload.stage2OnlyMode as any) || {};
      const explicitStage2ModeStage2Only = normalizeStage2ModeOverride(
        stage2OnlyMeta.stage2Mode ?? (payload.options as any)?.stage2Mode
      );
      const stage2OnlyRouting = resolveStage2Routing({
        roomType: payload.options.roomType,
        isExteriorScene: payload.options.sceneType === "exterior",
        baseStage: stage2OnlyBaseStage,
        stage1BMode: stage2OnlyMeta.stage1BMode || undefined,
        sourceStageHint: stage2OnlyMeta.sourceStage || undefined,
      });
      const stage2OnlyPromptMode = explicitStage2ModeStage2Only
        ? stage2PromptModeFromOverride(explicitStage2ModeStage2Only)
        : stage2OnlyRouting.mode;
      const stage2OnlyValidationMode = getStage2ValidationModeFromPromptMode(stage2OnlyPromptMode);
      const stage2OnlyIsRefreshMode = stage2OnlyBaseStage === "1B";
      const stage2OnlySelectedValidationMode = stage2OnlyIsRefreshMode && USE_FROM_EMPTY_VALIDATION_FOR_REFRESH
        ? "FULL_STAGE_ONLY"
        : stage2OnlyValidationMode;
      nLog("STAGE2_VALIDATION_ROUTE", {
        jobId: payload.jobId,
        isRefreshMode: stage2OnlyIsRefreshMode,
        routedTo: stage2OnlyIsRefreshMode && USE_FROM_EMPTY_VALIDATION_FOR_REFRESH
          ? "FROM_EMPTY"
          : stage2OnlyIsRefreshMode
            ? "REFRESH"
            : "FROM_EMPTY",
      });
      logMultiZoneFullMode({
        path: "stage2_only",
        canonicalRoomType: stage2OnlyRouting.canonicalRoomType,
        sourceStage: stage2OnlyRouting.sourceStage,
        enforced: true,
      });
      nLog("[STAGE2_VALIDATOR_MODE]", {
        jobId: payload.jobId,
        path: "stage2_only",
        validationMode: stage2OnlySelectedValidationMode,
      });
      if (!stage2OnlyMeta.sourceStage && !stage2OnlyMeta.stage1BMode) {
        nLog("[STAGE2_ONLY_MODE_CONTEXT_MISSING]", {
          jobId: payload.jobId,
          warning: "stage2_only payload missing sourceStage/stage1BMode; using deterministic fallback resolver",
          roomType: payload.options.roomType,
          resolvedSourceStage: stage2OnlyRouting.sourceStage,
          resolvedMode: stage2OnlyPromptMode,
        });
      }
      nLog("[STAGE2_ROUTING_DECISION]", {
        jobId: payload.jobId,
        path: "stage2_only",
        baseStage: stage2OnlyBaseStage,
        hasStage1BLineage: stage2OnlyBaseStage === "1B",
        stage1BMode: stage2OnlyMeta.stage1BMode || null,
        roomType: payload.options.roomType,
        canonicalRoomType: stage2OnlyRouting.canonicalRoomType,
        forceRefresh: stage2OnlyRouting.forceRefresh,
        sourceStage: stage2OnlyRouting.sourceStage,
        finalMode: stage2OnlyPromptMode,
        reason: stage2OnlyRouting.reason,
        stage2ModeOverride: explicitStage2ModeStage2Only || null,
      });
      nLog("[STAGE2_BASE_PROOF]", {
        jobId: payload.jobId,
        path: "stage2_only",
        stage1APath: stage2OnlyBaseStage === "1A" ? basePath : stageLineage.stage1A.output,
        stage1BPath: stage2OnlyBaseStage === "1B" ? basePath : null,
        chosenBasePath: basePath,
        chosenBaseStage: stage2OnlyBaseStage,
        stage1BRequested: stage2OnlyBaseStage === "1B",
      });
      if (basePath && stageLineage.stage1A.output && basePath === stageLineage.stage1A.output) {
        nLog("[STAGE2_INVARIANT_VIOLATION]", {
          jobId: payload.jobId,
          path: "stage2_only",
          stage1A: stageLineage.stage1A.output,
          stage1B: basePath,
          chosen: basePath,
          chosenBaseStage: stage2OnlyBaseStage,
        });
      }
      nLog("[STAGE2_PROMPT_SOURCE]", {
        source: "pipeline",
        retryType: "initial",
      });
      const stage2OnlyLayoutPlan = await resolveStage2LayoutPlan({
        basePath,
        path: "stage2_only",
        promptMode: stage2OnlyPromptMode,
        sourceStage: stage2OnlyRouting.sourceStage,
        isExteriorScene: payload.options.sceneType === "exterior",
      });
      const stage2OnlyStructuralBaseline = await resolveStructuralBaselineForValidation("stage2_generation_anchor_locked");
      // Manual retries use the same merged staging as new uploads (Oct 2026:
      // retries still published Gemini's raw staging through the old path).
      const stage2OnlyRetrySceneInterior = payload.options.sceneType !== "exterior";
      const useMaskedRetry = stage2OnlyRetrySceneInterior && maskedStage2Enabled() && (
        stage2OnlyPromptMode === "full" || ["1", "on", "true", "yes"].includes(String(process.env.STAGE2_MASKED_REFRESH || "").trim().toLowerCase())
      );
      let maskedRetryUsed = false;
      let stage2Result: any;
      if (useMaskedRetry && roomGetsNoStaging(String(payload.options.roomType || ""))) {
        // A garage is never staged: stop before any Gemini call, without
        // using up a retry (Nov 2026: garage retries failed after 2 stagings each).
        console.log(`[STAGE2_MASKED_SUMMARY] job=${payload.jobId} path=manual_retry RESULT=nothing to stage (${payload.options.roomType}) attempts=0`);
        await failManualStage2Retry("nothing_to_stage", noStagingMessage(String(payload.options.roomType || "")), { stage2Ms: Date.now() - t2 });
        return;
      }
      if (useMaskedRetry) {
        const retryRoomType = String(payload.options.roomType || "living_room");
        // Manual retries keep their work images too (Nov 2026: a retry's
        // phantom shadow couldn't be looked into — nothing was saved).
        const retryDebugUpload = maskedStage2DebugUploadEnabled();
        const retryDebugSaver = maskedDebugSaver(payload.jobId);
        // Keep the original job's furniture plan unless the retry note asks
        // for layout changes (see roomBriefReuse.ts).
        let reusedPlan: any = null;
        let parentLessons: string[] = [];
        {
          const parentId = String((payload as any).retryParentJobId || "").trim();
          if (parentId) {
            try {
              const parentRec: any = await getJob(parentId).catch(() => null);
              // The original job failed because its bed plan made Gemini change
              // the room: plan again with that lesson instead of reusing the plan
              // (or planning blind). See lessonsFromFailedJob.
              if (REPLAN_ON_REPEAT) parentLessons = lessonsFromFailedJob(parentRec?.stage2Masked, retryRoomType);
              if (parentLessons.length) nLog("[RETRY_PLAN_LESSONS]", { jobId: payload.jobId, parentJobId: parentId, lessons: parentLessons });
              const decision = await loadReusablePlan({
                note: (payload as any).retryInstructions,
                roomType: retryRoomType,
                stagingStyle: String(payload.options.stagingStyle || "standard_listing"),
                parentRoomType: parentRec?.payload?.options?.roomType ?? parentRec?.options?.roomType ?? parentRec?.meta?.roomType ?? null,
                parentStagingStyle: parentRec?.payload?.options?.stagingStyle ?? parentRec?.options?.stagingStyle ?? null,
                readParentFile: (name) => readMaskedDebugText(parentId, name),
              });
              if (decision.reuse && !parentLessons.length) reusedPlan = decision.brief;
              nLog("[RETRY_PLAN_REUSE]", { jobId: payload.jobId, parentJobId: parentId, reused: decision.reuse, ...(decision.reuse ? { from: decision.from } : { reason: decision.reason }) });
            } catch (err: any) {
              nLog("[RETRY_PLAN_REUSE]", { jobId: payload.jobId, parentJobId: parentId, reused: false, reason: `error: ${err?.message || String(err)}` });
            }
          }
        }
        const maskedRetry = await withMemoryPhase("stage2_generation_masked", { stage2BaseStage: stage2OnlyBaseStage, promptMode: stage2OnlyPromptMode, retry: true }, () => runMaskedStage2Job({
          inputPath: basePath,
          roomType: retryRoomType,
          jobId: payload.jobId,
          doors: async () => doorsFromStructuralBaseline(stage2OnlyStructuralBaseline || await resolveStructuralBaselineForValidation("stage2_masked_door_check")),
          maxRestages: MASKED_STAGE2_MAX_RESTAGES,
          planFeedback: parentLessons.length ? parentLessons : null,
          stage: (attempt, hints, input, plan) =>
            runStage2GenerationAttempt(input?.path ?? basePath, {
              roomBriefFeedback: plan?.feedback ?? null,
              roomType: retryRoomType,
              sceneType: "interior",
              structuralBaseline: input ? remapBaselineForCrop(stage2OnlyStructuralBaseline, input.crop) : stage2OnlyStructuralBaseline,
              roomBriefSkipPrefetch: Boolean(input),
              // The original plan was made on the full photo, not one with its near-wall strip cut off.
              reuseRoomBrief: input ? null : reusedPlan,
              stagingStyle: payload.options.stagingStyle || "standard_listing",
              sourceStage: stage2OnlyRouting.sourceStage,
              promptMode: stage2OnlyPromptMode,
              stage2Mode: explicitStage2ModeStage2Only,
              jobId: payload.jobId,
              imageId: payload.imageId,
              outputPath: siblingOutPath(basePath, `-2-masked-staged${attempt}`, ".webp"),
              attempt,
              layoutPlan: input ? null : stage2OnlyLayoutPlan,
              retryType: (payload as any).retryType,
              retryInstructions: (payload as any).retryInstructions,
              retryCorrectionHints: hints.length ? hints : null,
              curtainRailLikely: jobContext.curtainRailLikely,
              modelReason: attempt === 1 ? "stage2_masked_retry_generation" : `stage2_masked_retry_restage_${attempt - 1}`,
            }),
          outputPathFor: (attempt) => siblingOutPath(basePath, attempt === 1 ? "-2" : `-2-retry${attempt - 1}`, ".webp"),
          workDir: siblingOutPath(basePath, "-2-masked-work", ""),
          onAttemptFiles: retryDebugUpload ? retryDebugSaver.onAttemptFiles : undefined,
          log: (msg) => console.log(`[STAGE2_MASKED] ${msg}`),
          warn: (msg) => console.warn(`[STAGE2_MASKED] ${msg}`),
        }));
        console.log(`[STAGE2_MASKED_SUMMARY] job=${payload.jobId} path=manual_retry RESULT=${maskedRetry.ok ? "published" : `FAILED (${maskedRetry.reasons.join(", ")})`} attempts=${maskedRetry.attempts}`);
        console.log("[STAGE2_MASKED_RESULT]", JSON.stringify({ jobId: payload.jobId, imageId: payload.imageId, path: "manual_retry", ok: maskedRetry.ok, attempts: maskedRetry.attempts, reports: maskedRetry.reports }));
        try { await updateJob(payload.jobId, { stage2Masked: { ok: maskedRetry.ok, attempts: maskedRetry.attempts, ...(maskedRetry.ok ? {} : { reasons: maskedRetry.reasons }), reports: maskedRetry.reports, ...(retryDebugUpload ? { debugFiles: retryDebugSaver.files, debugPrefix: retryDebugSaver.prefix } : {}) } }); } catch {}
        if (!maskedRetry.ok && (maskedRetry as any).nothingToStage) {
          await failManualStage2Retry("nothing_to_stage", noStagingMessage(retryRoomType), { stage2Ms: Date.now() - t2 });
          return;
        }
        if (!maskedRetry.ok) {
          await consumeManualRetryAttemptIfNeeded("stage2_only", true);
          await failManualStage2Retry(
            "stage2_masked_failed",
            `stage2_retry_failed: ${maskedRetry.reasons.join(", ")}`,
            { stage2Ms: Date.now() - t2 }
          );
          return;
        }
        maskedRetryUsed = true;
        stage2Result = {
          outputPath: maskedRetry.outputPath,
          attempts: maskedRetry.attempts,
          maxAttempts: MASKED_STAGE2_MAX_RESTAGES + 1 + MASKED_STAGE2_EXTRA_RESTAGES,
          validationRisk: false,
        };
      } else stage2Result = await runStage2(basePath, stage2OnlyBaseStage, {
        stagingStyle: payload.options.stagingStyle || "standard_listing",
        roomType: payload.options.roomType,
        sceneType: payload.options.sceneType as any,
        angleHint: undefined,
        profile: undefined,
        stagingRegion: undefined,
        structuralBaseline: stage2OnlyStructuralBaseline,
        sourceStage: stage2OnlyRouting.sourceStage,
        promptMode: stage2OnlyPromptMode,
        stage2Mode: explicitStage2ModeStage2Only,
        jobId: payload.jobId,
        imageId: payload.imageId,
        layoutPlan: stage2OnlyLayoutPlan,
        retryType: (payload as any).retryType,
        retryInstructions: (payload as any).retryInstructions,
        curtainRailLikely: jobContext.curtainRailLikely === "unknown" ? undefined : jobContext.curtainRailLikely,
        onAttemptSuperseded: (nextAttemptId) => {
          stage2AttemptId = nextAttemptId;
        },
      });
      await consumeManualRetryAttemptIfNeeded("stage2_only", Number((stage2Result as any)?.attempts || 0) > 0);
      const path2 = stage2Result.outputPath;
      if (await stopIfCancelled("stage2_only_post_stage2")) return;
      recordStage2AttemptsFromResult(basePath, stage2Result.attempts);
      const stage2OnlyAttemptsUsed = Math.max(1, Number(stage2Result.attempts || 1));
      for (let attemptIndex = 0; attemptIndex < stage2OnlyAttemptsUsed; attemptIndex++) {
        const attemptNo = attemptIndex + 1;
        const attemptPath = attemptIndex === stage2OnlyAttemptsUsed - 1
          ? path2
          : siblingOutPath(basePath, attemptIndex === 0 ? "-2" : `-2-retry${attemptIndex}`, ".webp");
        try {
          const signed = await captureSignedStageOutput("2", attemptNo, attemptPath);
          annotateAttemptSignedUrl("2", attemptNo, signed);
        } catch (signErr) {
          nLog("[STAGE_OUTPUT_SIGNED] stage=2 stage2-only sign failed", {
            jobId: payload.jobId,
            attempt: attemptNo,
            error: (signErr as any)?.message || String(signErr),
          });
        }
      }
      let stage2ValidationPassed = stage2Result.validationRisk !== true;
      let stage2OnlyBlockedReason: string | null = null;
      let stage2OnlyFallbackStage: "1A" | "1B" = stage2OnlyBaseStage;
      const stage2OnlyAttemptNo = stage2OnlyAttemptsUsed;

      timings.stage2Ms = Date.now() - t2;
      nLog(`[worker] Stage-2-only completed in ${timings.stage2Ms}ms`);

      // Run validators on Stage-2 output
      // Baseline: use Stage 1A when available to match normal pipeline validation behavior
      const sceneLabel = payload.options.sceneType === "exterior" ? "exterior" : "interior";
      const validationBaselineCandidate = stage2OnlyValidationBaseline;
      if (typeof validationBaselineCandidate !== "string" || !validationBaselineCandidate.trim() || !String(path2 || "").trim()) {
        throw new Error("VALIDATION_INPUT_MISSING");
      }
      const validationBaseline = validationBaselineCandidate;

      // ═══ Unified Validation (primary validator) ═══
      let unifiedRetryValidation: UnifiedValidationResult | undefined;

      // ═══ Phase H: Stage output consistency check ═══
      const stageOutputCheck = checkStageOutput(path2, "2", payload.jobId);
      if (!stageOutputCheck.readable) {
        nLog(`[worker] Stage output missing/unreadable before validation — falling back to best available prior stage`, {
          jobId: payload.jobId,
          stage: "2",
          path: path2,
          fallbackStage: stage2OnlyBaseStage,
        });
        if (isManualRetry) {
          await failManualStage2Retry(
            "stage2_output_unavailable",
            "stage2_retry_failed: stage2_output_unavailable",
            timings
          );
          return;
        }
        await completePartialJobWithSummary({
          jobId: payload.jobId,
          triggerStage: "2",
          finalStage: stage2OnlyBaseStage,
          finalPath: basePath,
          pub1AUrl: (payload.stage2OnlyMode as any)?.base1AUrl || undefined,
          pub1BUrl: payload.stage2OnlyMode?.base1BUrl || undefined,
          sceneMeta: {
            timings,
            scene: { label: sceneLabel as any, confidence: scenePrimary?.confidence ?? null },
            stage2OnlyRetry: true,
          },
          userMessage: stage2OnlyBaseStage === "1B"
            ? "We preserved your Stage 1B result because Stage 2 output was unavailable."
            : "We preserved your Stage 1A result because Stage 2 output was unavailable.",
          reason: "missing_stage_output",
          stageOutputs: {
            "1A": ((payload.stage2OnlyMode as any)?.base1APath || stageLineage.stage1A.output || basePath),
            ...(stage2OnlyBaseStage === "1B" ? { "1B": basePath } : {}),
          },
          billingContext: {
            payload,
            sceneType: sceneLabel || "interior",
            stage1BUserSelected: !!(payload.options as any)?.declutter,
            geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
          },
        });
        return;
      }

      // Merged staging has its own checks (room shape, doors, blend); the old
      // validator stack is for Gemini's raw staging only.
      if (!maskedRetryUsed) await runStage2ValidationPipeline({
        jobId: payload.jobId,
        source: "stage2_only_retry",
        runSpecialists: async () => {
          const specialistAdvisorySignals: string[] = [];
          const specialistResults: Record<string, any> = {};
          let specialistCompletionSummary: SpecialistCompletionSummary | undefined;
          // ═══ Specialist Validators (opening, fixture, floor, envelope) ═══
          // Run the same specialist stack as main Stage 2 path while keeping Stage-2-only generation.
          try {
            const { runEnvelopeValidator } = await import("./validators/envelopeValidator.js");
            const { runOpeningValidator } = await import("./validators/openingValidator.js");
            const { runFixtureValidator } = await import("./validators/fixtureValidator.js");
            const { runFloorIntegrityValidator } = await import("./validators/floorIntegrityValidator.js");

            const specialistHardFailReasons: string[] = [];
            const appendAdvisories = (validator: "openings" | "fixtures" | "floor" | "envelope", advisories: string[] | undefined) => {
              if (!Array.isArray(advisories) || advisories.length === 0) return;
              for (const advisory of advisories) {
                const normalized = String(advisory || "").trim();
                if (!normalized) continue;
                specialistAdvisorySignals.push(`${validator}:${normalized}`);
              }
            };

            const specialistBatchStartedAt = Date.now();
            const specialistTiming: Record<"opening" | "fixture" | "floor" | "envelope", {
              startTimestamp: number;
              endTimestamp: number;
              durationMs: number;
            }> = {
              opening: { startTimestamp: 0, endTimestamp: 0, durationMs: 0 },
              fixture: { startTimestamp: 0, endTimestamp: 0, durationMs: 0 },
              floor: { startTimestamp: 0, endTimestamp: 0, durationMs: 0 },
              envelope: { startTimestamp: 0, endTimestamp: 0, durationMs: 0 },
            };

            const runSpecialistWithTiming = async <T>(
              validator: "opening" | "fixture" | "floor" | "envelope",
              runner: () => Promise<T>
            ): Promise<T> => {
              const startTimestamp = Date.now();
              specialistTiming[validator].startTimestamp = startTimestamp;
              nLog("[SPECIALIST_VALIDATION_START]", {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt: stage2OnlyAttemptNo,
                source: "stage2_only_retry",
                validator,
                startTimestamp,
              });
              try {
                const result = await runner();
                const endTimestamp = Date.now();
                const durationMs = Math.max(0, endTimestamp - startTimestamp);
                specialistTiming[validator].endTimestamp = endTimestamp;
                specialistTiming[validator].durationMs = durationMs;
                nLog("[SPECIALIST_VALIDATION_COMPLETE]", {
                  jobId: payload.jobId,
                  imageId: payload.imageId,
                  attempt: stage2OnlyAttemptNo,
                  source: "stage2_only_retry",
                  validator,
                  startTimestamp,
                  endTimestamp,
                  durationMs,
                });
                emitValidatorBlockEnd(payload.jobId, validator, durationMs, { source: "stage2_only_retry" });
                return result;
              } catch (err) {
                const endTimestamp = Date.now();
                const durationMs = Math.max(0, endTimestamp - startTimestamp);
                specialistTiming[validator].endTimestamp = endTimestamp;
                specialistTiming[validator].durationMs = durationMs;
                throw err;
              }
            };

            const stage2OnlyBaselinePromise = resolveStructuralBaselineForValidation("stage2_only_retry_opening_validator");
            const maxRetries = Math.max(0, Number(process.env.STAGE2_SPECIALIST_EXEC_RETRIES || 1));
            const timeoutMs = Math.max(0, Number(process.env.STAGE2_SPECIALIST_EXEC_TIMEOUT_MS || 45000));
            const openingTimeoutMs = Math.max(
              0,
              Number(process.env.STAGE2_SPECIALIST_OPENING_TIMEOUT_MS || timeoutMs * 2)
            );
            const specialistOrchestration = await orchestrateSpecialistsWithRetry<any>({
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt: stage2OnlyAttemptNo,
              source: "stage2_only_retry",
              maxRetries,
              timeoutMs,
              timeoutMsBySpecialist: {
                opening: openingTimeoutMs,
                fixture: timeoutMs,
                floor: timeoutMs,
                envelope: timeoutMs,
              },
              tasks: {
                opening: () => runSpecialistWithTiming("opening", async () => {
                  const stage2OnlyBaseline = await stage2OnlyBaselinePromise;
                  return runOpeningValidator(validationBaseline, path2, {
                    jobId: payload.jobId,
                    imageId: payload.imageId,
                    attempt: stage2OnlyAttemptNo,
                    baseline: stage2OnlyBaseline || undefined,
                  });
                }),
                fixture: () => runSpecialistWithTiming("fixture", async () => runFixtureValidator(validationBaseline, path2, {
                  jobId: payload.jobId,
                  imageId: payload.imageId,
                  attempt: stage2OnlyAttemptNo,
                })),
                floor: () => runSpecialistWithTiming("floor", async () => runFloorIntegrityValidator(validationBaseline, path2, {
                  jobId: payload.jobId,
                  imageId: payload.imageId,
                  attempt: stage2OnlyAttemptNo,
                })),
                envelope: () => runSpecialistWithTiming("envelope", async () => runEnvelopeValidator(validationBaseline, path2, {
                  jobId: payload.jobId,
                  imageId: payload.imageId,
                  attempt: stage2OnlyAttemptNo,
                })),
              },
            });
            specialistCompletionSummary = specialistOrchestration.summary;

            const missingSpecialists = specialistCompletionSummary.namesOfMissingSpecialists;
            const specialistExecutionFailed = missingSpecialists.length > 0;
            const specialistQuorumFailed = specialistCompletionSummary.completedCount === 0;
            if (specialistExecutionFailed || specialistQuorumFailed) {
              stage2ValidationPassed = false;
              if (!stage2OnlyBlockedReason) {
                const reasonTokens: string[] = [];
                if (specialistQuorumFailed) reasonTokens.push("quorum_zero");
                if (specialistExecutionFailed) {
                  reasonTokens.push(`missing_${missingSpecialists.join("_") || "unknown"}`);
                }
                stage2OnlyBlockedReason = `stage2_specialist_execution_failed:${reasonTokens.join("|")}`;
              }
              nLog("[STAGE2_ONLY_SPECIALIST_EXECUTION_FAIL_CLOSED]", {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt: stage2OnlyAttemptNo,
                completedCount: specialistCompletionSummary.completedCount,
                expectedSpecialistCount: specialistCompletionSummary.expectedSpecialistCount,
                unavailableSpecialists: missingSpecialists,
                action: "block_stage2_retry",
              });
            }

            const opRes = specialistOrchestration.results.opening;
            const fixRes = specialistOrchestration.results.fixture;
            const floorRes = specialistOrchestration.results.floor;
            const envRes = specialistOrchestration.results.envelope;

            const totalConcurrentDurationMs = Math.max(0, Date.now() - specialistBatchStartedAt);
            const equivalentSequentialDurationMs =
              specialistTiming.opening.durationMs
              + specialistTiming.fixture.durationMs
              + specialistTiming.floor.durationMs
              + specialistTiming.envelope.durationMs;
            const estimatedSavingsMs = Math.max(0, equivalentSequentialDurationMs - totalConcurrentDurationMs);
            nLog("[SPECIALIST_VALIDATION_SUMMARY]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt: stage2OnlyAttemptNo,
              source: "stage2_only_retry",
              openingDurationMs: specialistTiming.opening.durationMs,
              fixtureDurationMs: specialistTiming.fixture.durationMs,
              floorDurationMs: specialistTiming.floor.durationMs,
              envelopeDurationMs: specialistTiming.envelope.durationMs,
              totalConcurrentDurationMs,
              equivalentSequentialDurationMs,
              estimatedSavingsMs,
            });

            const opHardFail = opRes?.hardFail === true;
            specialistResults.openings = opRes;
            if (opHardFail) {
              specialistHardFailReasons.push(`openings:${String(opRes?.reason || "opening_hard_fail").trim()}`);
            }
            appendAdvisories("openings", opRes?.advisorySignals);

            const fixHardFail = fixRes?.hardFail === true;
            specialistResults.fixtures = fixRes;
            if (fixHardFail) {
              specialistHardFailReasons.push(`fixtures:${String(fixRes?.reason || "fixture_hard_fail").trim()}`);
            }
            appendAdvisories("fixtures", fixRes?.advisorySignals);

            const floorHardFail = floorRes?.hardFail === true;
            specialistResults.floor = floorRes;
            if (floorHardFail) {
              specialistHardFailReasons.push(`floor:${String(floorRes?.reason || "floor_hard_fail").trim()}`);
            }
            appendAdvisories("floor", floorRes?.advisorySignals);

            const envHardFail = envRes?.hardFail === true;
            specialistResults.envelope = envRes;
            if (envHardFail) {
              specialistHardFailReasons.push(`envelope:${String(envRes?.reason || "envelope_hard_fail").trim()}`);
            }
            appendAdvisories("envelope", envRes?.advisorySignals);

            nLog("[STAGE2_ONLY_SPECIALIST_SIGNALS]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt: stage2OnlyAttemptNo,
              opening: { status: opRes?.status || "unknown", hardFail: opHardFail, reason: opRes?.reason || "none" },
              fixture: { status: fixRes?.status || "unknown", hardFail: fixHardFail, reason: fixRes?.reason || "none" },
              floor: { status: floorRes?.status || "unknown", hardFail: floorHardFail, reason: floorRes?.reason || "none" },
              envelope: { status: envRes?.status || "unknown", hardFail: envHardFail, reason: envRes?.reason || "none" },
              advisorySignals: specialistAdvisorySignals,
            });

            if (specialistCompletionSummary && specialistCompletionSummary.namesOfMissingSpecialists.length > 0) {
              nLog("[STAGE2_ONLY_SPECIALIST_UNAVAILABLE]", {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt: stage2OnlyAttemptNo,
                unavailableSpecialists: specialistCompletionSummary.namesOfMissingSpecialists,
                action: "block_stage2_retry",
              });
            }

            if (specialistHardFailReasons.length > 0) {
              stage2ValidationPassed = false;
              if (!stage2OnlyBlockedReason) {
                const normalizedStage2OnlyReason = String(specialistHardFailReasons[0] || "specialist_hard_fail")
                  .trim()
                  .toLowerCase()
                  .replace(/\s+/g, "_")
                  .replace(/[^a-z0-9:_-]+/g, "_")
                  .replace(/_+/g, "_")
                  .replace(/^_+|_+$/g, "");
                stage2OnlyBlockedReason = `stage2_specialist_hard_fail:${normalizedStage2OnlyReason || "specialist_hard_fail"}`;
              }
              nLog("[STAGE2_ONLY_SPECIALIST_HARD_FAIL_OBSERVED]", {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt: stage2OnlyAttemptNo,
                reasons: specialistHardFailReasons,
                action: "block_stage2_retry",
              });
            }
          } catch (specialistErr: any) {
            const specialistErrorText = String(specialistErr?.message || specialistErr || "specialist_validation_error");
            stage2ValidationPassed = false;
            if (!stage2OnlyBlockedReason) {
              stage2OnlyBlockedReason = `stage2_specialist_execution_error:${specialistErrorText}`;
            }
            nLog("[worker] Specialist validation error (stage2-only, fail-closed):", specialistErrorText);
          }

          return {
            specialistResults,
            specialistAdvisorySignals,
            specialistCompletionSummary,
          };
        },
        runUnified: async ({ specialistAdvisorySignals, specialistCompletionSummary }) => {
          try {
            // SINGLE-AUTHORITY: always enforce, always run Gemini
            nLog("[UNIFIED_EVIDENCE_GATE]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt: stage2OnlyAttemptNo,
              source: "stage2_only_retry",
              allSpecialistsSettled: specialistCompletionSummary?.allSpecialistsSettled === true,
              allSpecialistsCompleted: specialistCompletionSummary?.allSpecialistsCompleted === true,
              specialistCount: specialistCompletionSummary?.expectedSpecialistCount ?? 4,
              specialistResultsPresent: specialistCompletionSummary?.completedCount ?? 0,
              specialistSignalsCount: specialistAdvisorySignals.length,
            });
            nLog(`[worker] ═══════════ Running Unified Validation (stage2-only retry) mode=enforce ═══════════`);
            const unifiedBlockStartedAt = Date.now();
            unifiedRetryValidation = await runUnifiedValidation({
              originalPath: validationBaseline,
              enhancedPath: path2,
              stage: "2",
              sceneType: sceneLabel as any,
              roomType: payload.options.roomType,
              mode: "enforce",
              geminiPolicy: "always",
              jobId: payload.jobId,
              imageId: payload.imageId,
              stagingStyle: payload.options.stagingStyle || "standard_listing",
              stage1APath: validationBaseline,
              sourceStage: stage2OnlyRouting.sourceStage,
              validationMode: stage2OnlySelectedValidationMode,
              specialistAdvisorySignals,
            });
            emitValidatorBlockEnd(payload.jobId, "unified", Date.now() - unifiedBlockStartedAt, { source: "stage2_only_retry" });
            nLog("[UNIFIED_RESULT]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt: stage2OnlyAttemptNo,
              path: "stage2_only",
              overall: unifiedRetryValidation.passed === true ? "PASSED" : "FAILED",
              hardFail: unifiedRetryValidation.hardFail === true,
              action: "pre-decision",
            });
            nLog(`[worker] Unified validation (stage2-only): ${unifiedRetryValidation.passed ? "PASSED" : "FAILED"} (score: ${unifiedRetryValidation.score})`);
            if (unifiedRetryValidation.passed !== true || unifiedRetryValidation.hardFail === true) {
              const reason = String(unifiedRetryValidation.reasons?.[0] || "unified_failure").trim();
              stage2ValidationPassed = false;
              if (!stage2OnlyBlockedReason) {
                stage2OnlyBlockedReason = `stage2_unified_failed:${reason}`;
              }
            }
            const stage2OnlyGeminiRaw = (unifiedRetryValidation.raw?.geminiSemantic as any)?.details || {};
            mergeAttemptValidation("2", stage2OnlyAttemptNo, {
              local: {
                passed: unifiedRetryValidation.passed,
                hardFail: unifiedRetryValidation.hardFail,
                score: unifiedRetryValidation.score,
                reasons: unifiedRetryValidation.reasons,
                warnings: unifiedRetryValidation.warnings,
              },
              gemini: {
                category: stage2OnlyGeminiRaw.category || "unknown",
                violationType: stage2OnlyGeminiRaw.violationType || "other",
                hardFail: stage2OnlyGeminiRaw.hardFail === true,
                confidence: Number.isFinite(stage2OnlyGeminiRaw.confidence) ? stage2OnlyGeminiRaw.confidence : 0,
                builtInDetected: stage2OnlyGeminiRaw.builtInDetected ?? false,
                structuralAnchorCount: stage2OnlyGeminiRaw.structuralAnchorCount ?? 0,
                builtInLowConfidence: stage2OnlyGeminiRaw.builtInLowConfidence ?? false,
                builtInDowngradeAllowed: stage2OnlyGeminiRaw.builtInDowngradeAllowed ?? false,
              },
              confirm: null,
            });
            logEvent("VALIDATION_RESULT", {
              jobId: payload.jobId,
              stage: "2",
              attempt: stage2OnlyAttemptNo,
              localPass: unifiedRetryValidation.passed === true,
              geminiPass: ((stage2OnlyGeminiRaw.hardFail === true) ? false : true),
              confirmPass: null,
              finalPass: stage2ValidationPassed,
              violationType: stage2OnlyGeminiRaw.violationType || null,
              retriesRemaining: 0,
            });
            return unifiedRetryValidation;
          } catch (unifiedErr: any) {
            nLog(`[worker] Unified validation error (stage2-only, non-fatal):`, unifiedErr?.message || unifiedErr);
            return unifiedRetryValidation;
          }
        },
        runCompliance: async () => {
          // AUDIT FIX: Compliance gate before publish in stage2-only path
          // Respects geminiSemanticValidatorMode: null=skip, "log"=log-only, "block"=blocking
          if (!stage2OnlyBlockedReason && geminiSemanticValidatorMode !== null) {
            try {
              const ai = getGeminiClient();
              const baseRef = toBase64(validationBaseline);
              const enhanced = toBase64(path2);
              const complianceBlockStartedAt = Date.now();
              const s2oCompliance = await checkCompliance(ai as any, baseRef.data, enhanced.data, {
                validationMode: stage2OnlySelectedValidationMode,
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt: stage2OnlyAttemptNo,
              });
              emitValidatorBlockEnd(payload.jobId, "compliance", Date.now() - complianceBlockStartedAt, { source: "stage2_only_retry" });
              if (s2oCompliance && s2oCompliance.ok === false) {
                const confidence = s2oCompliance.confidence ?? 0.6;
                const tier = Number.isFinite((s2oCompliance as any).tier)
                  ? Math.max(1, Math.min(3, Math.floor((s2oCompliance as any).tier)))
                  : 1;
                const reasonText = String((s2oCompliance as any).reason || (s2oCompliance.reasons || ["Compliance failed"]).join("; "));
                nLog("[COMPLIANCE_GATE_DECISION]", {
                  jobId: payload.jobId,
                  path: "stage2_only",
                  ok: false,
                  confidence,
                  tier,
                  reason: reasonText,
                  mode: geminiSemanticValidatorMode,
                  action: "log-only",
                });
                nLog(`[worker] ⚠️  Compliance finding (stage2-only) confidence=${confidence.toFixed(2)} — proceeding`);
              } else {
                nLog(`[AUDIT FIX] Compliance passed (stage2-only) — proceeding to publish`);
              }
            } catch (compErr: any) {
              nLog("[worker] compliance check skipped (stage2-only):", compErr?.message || compErr);
            }
          } else if (geminiSemanticValidatorMode === null) {
            nLog(`[worker] Compliance check skipped (stage2-only) - geminiSemanticValidatorMode=disabled`);
          }

          return stage2OnlyBlockedReason || "not_run";
        },
      });

      // ═══ Semantic + Masked Edge Validators (secondary) ═══
      if (LOCAL_VALIDATORS_FULL) {
        await runSemanticStructureValidator({
          originalImagePath: validationBaseline,
          enhancedImagePath: path2,
          scene: sceneLabel as any,
          mode: "log",
        });

        await runMaskedEdgeValidator({
          originalImagePath: validationBaseline,
          enhancedImagePath: path2,
          scene: sceneLabel as any,
          mode: "log",
          jobId: payload.jobId,
        });
      } else {
        nLog("[LOCAL_VALIDATOR_TIER] FULL-only secondary semantic/masked validators skipped", {
          jobId: payload.jobId,
          tier: LOCAL_VALIDATOR_TIER,
          stage: "2",
          path: "stage2_only",
        });
      }

      // ═══ Structural Geometry Check — only if published URLs exist ═══
      // (Don't introduce new publish steps; use URLs available post-publish below)

      if (!stage2ValidationPassed) {
        if (!stage2OnlyBlockedReason) {
          const usedAttempts = Number.isFinite((stage2Result as any)?.attempts)
            ? Math.max(1, Math.floor((stage2Result as any).attempts))
            : 1;
          const maxAttempts = Number.isFinite((stage2Result as any)?.maxAttempts)
            ? Math.max(1, Math.floor((stage2Result as any).maxAttempts))
            : usedAttempts;
          stage2OnlyBlockedReason = `stage2_structural_exhausted after ${usedAttempts}/${maxAttempts} attempts`;
          nLog(`[STAGE2_STRUCTURE_EXHAUSTED] attempts=${usedAttempts} fallback=${stage2OnlyFallbackStage}`);
        } else {
          nLog("[STAGE2_VALIDATION_BLOCKED]", {
            jobId: payload.jobId,
            reason: stage2OnlyBlockedReason,
            fallback: stage2OnlyFallbackStage,
          });
        }
        nLog(`[FALLBACK_TO_STAGE${stage2OnlyFallbackStage}] reason=${stage2OnlyBlockedReason}`);
        mergeAttemptValidation("2", stage2OnlyAttemptNo, {
          final: {
            result: "FAILED",
            finalHard: true,
            finalCategory: "structure",
            retryTriggered: false,
            retriesExhausted: true,
            reason: stage2OnlyBlockedReason,
          },
        });
      }

      if (stage2OnlyBlockedReason) {
        const fallbackPath = basePath;
        if (isManualRetry) {
          await failManualStage2Retry(
            "stage2_validation_failed",
            `stage2_retry_failed: ${stage2OnlyBlockedReason}`,
            timings
          );
          return;
        }
        await clearStage2RetryPending("stage2_only_fallback_clear_pending");
        await completePartialJobWithSummary({
          jobId: payload.jobId,
          triggerStage: "2",
          finalStage: stage2OnlyFallbackStage,
          finalPath: fallbackPath,
          pub1AUrl: (payload.stage2OnlyMode as any)?.base1AUrl || undefined,
          pub1BUrl: payload.stage2OnlyMode?.base1BUrl || undefined,
          sceneMeta: {
            timings,
            scene: { label: sceneLabel as any, confidence: scenePrimary?.confidence ?? null },
            stage2OnlyRetry: true,
          },
          userMessage: stage2OnlyFallbackStage === "1B"
            ? "We preserved your Stage 1B result because Stage 2 could not be validated safely."
            : "We preserved your Stage 1A result because Stage 2 could not be validated safely.",
          reason: stage2OnlyBlockedReason,
          stageOutputs: {
            "1A": ((payload.stage2OnlyMode as any)?.base1APath || stageLineage.stage1A.output || basePath),
            ...(stage2OnlyFallbackStage === "1B" ? { "1B": fallbackPath } : {}),
          },
          billingContext: {
            payload,
            sceneType: sceneLabel || "interior",
            stage1BUserSelected: !!(payload.options as any)?.declutter,
            geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
          },
        });
        return;
      }

      // Publish Stage-2 result
      if (!(await ensureStage2AttemptOwner("stage2_only_publish"))) return;
      if (await stopIfCancelled("stage2_only_pre_publish")) return;
      const pub2 = await publishWithOptionalBlackEdgeGuard(path2, "stage2-only");
      const pub2Url = pub2.url;
      if (pub2Url) {
        attachStage2PublishedUrl(path2, pub2Url);

        // ═══ Structural Geometry Check (post-publish, log-only) ═══
        // Only run if we now have a published Stage 1B URL available
        const base1BPublishedUrl = stage2OnlyBaseStage === "1B" ? payload.stage2OnlyMode.base1BUrl : null;
        if (base1BPublishedUrl) {
          try {
            await runStructuralCheck(base1BPublishedUrl, pub2Url, { stage: "stage2", jobId: payload.jobId });
          } catch (geoErr: any) {
            nLog(`[worker] Structural geometry check error (stage2-only, non-fatal):`, geoErr?.message || geoErr);
          }
        }
      }

      stage2Success = true;
      stage2PublishSuccess = !!pub2Url;
      stage2PublishedUrl = pub2Url;
      mergeAttemptValidation("2", stage2OnlyAttemptNo, {
        final: {
          result: "PASSED",
          finalHard: false,
          finalCategory: "accept",
          retryTriggered: false,
          retriesExhausted: false,
        },
      });
      
      // Track memory after Stage 2
      updatePeakMemory(payload.jobId);
      if (isMemoryCritical()) {
        nLog(`[MEMORY] WARNING: Memory usage critical after Stage 2 - forcing garbage collection`);
        forceGC();
      }

      timings.totalMs = Date.now() - t0;

      await clearStage2RetryPending("stage2_only_complete_clear_pending");
      if (!(await canCompleteStage2(stage2ValidationPassed, "stage2_only_complete"))) {
        // Same forensic-visibility gap as the main-flow completion guard
        // (see comment there): without this, a manually-retried job
        // blocked here writes status "failed" with no surviving log
        // channel carrying that attempt's signed URL.
        emitJobAttemptSummary("BLOCKED");
        flushEnhanceForensicSnapshot({
          uploadUrl: (payload as any).remoteOriginalUrl || null,
          finalStatus: "blocked",
          warningsCount: 0,
          hardFail: true,
          completionGuard: "block",
          finalOutputUrl: pub2Url || null,
        });
        await safeWriteJobStatus(
          payload.jobId,
          { status: "failed", errorMessage: "stage2_retry_failed: completion_guard_blocked_or_validation_failed" },
          "stage2_retry_failed_completion_blocked"
        );
        return;
      }
      if (await checkStage2AlreadyFinal(payload.jobId, "stage2_only")) return;

      // Completion guard
      const s2onlyJob = await getJob(payload.jobId);
      const s2onlyGuard = canMarkJobComplete(s2onlyJob as any, null, {
        outputUrl: pub2Url,
        finalStageRan: "2",
        expectedFinalStage: "2",
      });
      logCompletionGuard(payload.jobId, s2onlyGuard);
      if (!s2onlyGuard.ok) {
        emitJobAttemptSummary("BLOCKED");
        flushEnhanceForensicSnapshot({
          uploadUrl: (payload as any).remoteOriginalUrl || null,
          finalStatus: "blocked",
          warningsCount: 0,
          hardFail: true,
          completionGuard: "block",
          finalOutputUrl: pub2Url || null,
        });
        await safeWriteJobStatus(payload.jobId, { status: "failed", errorMessage: `completion_guard_block: ${s2onlyGuard.reason}` }, "completion_guard_block");
        return;
      }

      const stage2OnlyBase1AUrl = ((payload.stage2OnlyMode as any)?.base1AUrl as string | undefined) || null;
      const stage2OnlyBase1BUrl = (payload.stage2OnlyMode?.base1BUrl as string | undefined) || null;

      await safeWriteJobStatus(payload.jobId, {
        status: "complete",
        finalOutputUrl: pub2Url,
        resultUrl: pub2Url,
        latestRetryUrl: pub2Url,
        retryLatestUrl: pub2Url,
        retryLatestJobId: payload.jobId,
        stageUrls: {
          "1A": stage2OnlyBaseStage === "1A" ? stage2OnlyBase1AUrl : null,
          "1B": stage2OnlyBaseStage === "1B" ? stage2OnlyBase1BUrl : null,
          "2": pub2Url,
        },
        meta: {
          stage2OnlyRetry: true,
          timings,
          scene: { label: sceneLabel as any, confidence: scenePrimary?.confidence ?? null },
        }
      }, "stage2_only_complete");

      // Stamp parent job with latestRetryUrl so client can display retry output on the original card
      const stage2OnlyParentJobId = String((payload as any).retryParentJobId || "").trim();
      if (stage2OnlyParentJobId && pub2Url) {
        await updateJob(stage2OnlyParentJobId, {
          latestRetryUrl: pub2Url,
          retryLatestUrl: pub2Url,
          retryLatestJobId: payload.jobId,
          stageUrls: {
            "1A": stage2OnlyBaseStage === "1A" ? stage2OnlyBase1AUrl : null,
            "1B": stage2OnlyBaseStage === "1B" ? stage2OnlyBase1BUrl : null,
            "2": pub2Url,
            stage1A: stage2OnlyBaseStage === "1A" ? stage2OnlyBase1AUrl : null,
            stage1B: stage2OnlyBaseStage === "1B" ? stage2OnlyBase1BUrl : null,
            stage2: pub2Url,
          },
        }).catch(() => {});
      }

      flushEnhanceForensicSnapshot({
        uploadUrl: (payload as any).remoteOriginalUrl || null,
        stage1AUrl: ((payload.stage2OnlyMode as any)?.base1AUrl as string | undefined) || null,
        finalStatus: "completed",
        warningsCount: 0,
        hardFail: false,
        completionGuard: "passed",
        finalOutputUrl: pub2Url || null,
      });

      emitJobAttemptSummary("SUCCESS");

      // Finalize reservation with bundled pricing: Stage1 already done, Stage2 succeeded here
      try {
        const isEnhancementJob = (payload as any).type === "enhance";
        const isFreeManualRetry = (payload as any).retryType === "manual_retry";
        const billingStage1BUrl = stage2OnlyBaseStage === "1B" ? (payload.stage2OnlyMode?.base1BUrl || null) : null;
        const billingStage2Url = pub2Url || null;
        const billingStage1AUrl = stage2OnlyBaseStage === "1A"
          ? (((payload.stage2OnlyMode as any)?.base1AUrl as string | undefined) || null)
          : (((payload.stage2OnlyMode as any)?.base1AUrl as string | undefined) || null);
        const billingStage1ASuccess = !!billingStage1AUrl || !!billingStage1BUrl;
        const billingStage1BSuccess = !!billingStage1BUrl;
        const billingStage2Success = !!billingStage2Url;
        const completedJob = await getJob(payload.jobId);
        const completedStatus = String((completedJob as any)?.status || "").toLowerCase();
        const isTerminalComplete = completedStatus === "complete" || completedStatus === "completed";
        const hasUsableFinalOutput = typeof pub2Url === "string" && pub2Url.length > 0;
        const billableFinalSuccess = isTerminalComplete && hasUsableFinalOutput;
        // Staging delivered: same rule as the main pipeline (free when it is a
        // manual retry, which is how stage-2-only jobs are created today).
        const quotedCreditsS2 = Number((payload.options as any)?.quotedCredits);
        const actualCharge = deliveredImageCharge({
          billable: billableFinalSuccess && !isFreeManualRetry && isEnhancementJob,
          sceneType: String(sceneLabel || "interior"),
          stagedDelivered: billingStage2Success,
          quotedCredits: Number.isFinite(quotedCreditsS2) ? quotedCreditsS2 : null,
        });

        nLog("[BILLING_CHARGE_TELEMETRY]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          stage1ASuccess: billingStage1ASuccess,
          stage1BSuccess: billingStage1BSuccess,
          stage2Success: billingStage2Success,
          finalCharge: actualCharge,
          path: "stage2_only_retry",
          billableFinalSuccess,
          completedStatus,
          isEnhancementJob,
          freeRetryNoAdditionalCharge: isFreeManualRetry,
        });

        await finalizeReservationFromWorker({
          jobId: payload.jobId,
          stage12Success: true,
          stage2Success: true,
          actualCharge,
        });
        nLog(`[BILLING] Finalized reservation for stage2-only retry: ${payload.jobId}`);
      } catch (billingErr) {
        nLog("[BILLING] Failed to finalize reservation (stage2-only retry):", (billingErr as any)?.message || billingErr);
      }

      // ✅ BILLING FINALIZATION: Compute final charge based on published outputs
      if ((payload as any).retryType !== "manual_retry" && (payload as any).type === "enhance") {
        try {
          const billingStage1BUrl = stage2OnlyBaseStage === "1B" ? (payload.stage2OnlyMode?.base1BUrl || null) : null;
          const billingStage2Url = pub2Url || null;
          const billingStage1AUrl = stage2OnlyBaseStage === "1A"
            ? (((payload.stage2OnlyMode as any)?.base1AUrl as string | undefined) || null)
            : (((payload.stage2OnlyMode as any)?.base1AUrl as string | undefined) || null);
          const billingStage1ASuccess = !!billingStage1AUrl || !!billingStage1BUrl;
          const billingStage1BSuccess = !!billingStage1BUrl;
          const billingStage2Success = !!billingStage2Url;
          await finalizeImageChargeFromWorker({
            jobId: payload.jobId,
            stage1ASuccess: billingStage1ASuccess,
            stage1BSuccess: billingStage1BSuccess,
            stage2Success: billingStage2Success,
            sceneType: sceneLabel || "interior",
            completionType: "full_success",
            finalDeliveredStage: "2",
            requestedBeyond1A: true,
            stage1BUserSelected: false,
          });
        } catch (chargeErr) {
          nLog("[BILLING] Failed to finalize charge (stage2-only retry):", (chargeErr as any)?.message || chargeErr);
        }
      } else {
        nLog(`[BILLING] Skipping charge finalization for non-billable job type or free manual retry: ${payload.jobId}`);
      }

      // Keep stage2-only retry outputs discoverable by region-edit URL lookup.
      try {
        if (pub2Url) {
          const extractKey = (url?: string | null) => {
            if (!url) return null;
            try {
              const u = new URL(url);
              return u.pathname.startsWith("/") ? u.pathname.slice(1) : u.pathname;
            } catch {
              return null;
            }
          };

          const baseKey = pub2Url.split("?")[0].split("/").pop() || "";
          const finalPathKey = extractKey(pub2Url) || baseKey;
          const fallbackVersionKey = finalPathKey ? computeFallbackVersionKey(finalPathKey) : undefined;

          await recordEnhancedImageRedis({
            userId: payload.userId,
            imageId: payload.imageId,
            publicUrl: pub2Url,
            baseKey,
            versionId: fallbackVersionKey || "",
            fallbackVersionKey,
            stage: "2",
          });

          if (payload.agencyId) {
            const stage1AUrl = ((payload.stage2OnlyMode as any)?.base1AUrl as string | undefined) || null;
            const stage1BUrl = stage2OnlyBaseStage === "1B"
              ? (payload.stage2OnlyMode?.base1BUrl || null)
              : null;
            const auditRef = generateAuditRef();
            const traceId = generateTraceId(payload.jobId);
            const thumbnail = await resolveGalleryThumbnailDerivative({
              sourcePath: path2,
              published: pub2,
              context: "stage2-only",
            });

            recordEnhancedImageHistory({
              agencyId: payload.agencyId,
              userId: payload.userId,
              jobId: payload.jobId,
              propertyId: (payload as any).propertyId || null,
              parentImageId: (payload as any).galleryParentImageId || null,
              source: "stage2",
              stagesCompleted: stage1BUrl ? ["1A", "1B", "2"] : ["1A", "2"],
              completionType: "full_success",
              publicUrl: pub2Url,
              thumbnailUrl: thumbnail.thumbnailUrl,
              originalUrl: stage1AUrl,
              originalS3Key: extractStorageKeyFromUrl(stage1AUrl),
              enhancedS3Key: extractStorageKeyFromUrl(pub2Url),
              thumbS3Key: thumbnail.thumbS3Key,
              auditRef,
              traceId,
            }).catch((err) => {
              nLog(`[enhanced-images] Failed to record stage2-only retry image: ${err}`);
            });
          }
        }
      } catch (historyErr: any) {
        nLog("[worker] Stage-2-only retry history indexing failed (non-critical):", historyErr?.message || historyErr);
      }

      nLog(`[worker] ✅ Stage-2-only retry complete: ${pub2Url}`);
      logStage2RetrySummary(path2);
      return; // ✅ Exit early - full pipeline not needed

    } catch (err: any) {
      nLog(`[worker] ❌ Stage-2-only retry failed: ${err?.message || err}`);
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: `stage2_retry_failed: ${err?.message || "unknown_error"}` },
        "stage2_retry_failed"
      );
      return;
    }
  }

  const timings: Record<string, number> = {};
  const t0 = Date.now();
  
  // FIX 6: Track lifecycle timestamps for observability
  const timestamps = {
    queued: t0,
    stage1AStart: null as number | null,
    stage1AEnd: null as number | null,
    stage1BStart: null as number | null,
    stage1BEnd: null as number | null,
    stage2Start: null as number | null,
    stage2End: null as number | null,
    completed: null as number | null
  };

  // UNIFIED VALIDATION CONFIGURATION (env-driven)
  nLog(`[worker] Validator config: structureMode=${structureValidatorMode}, localBlocking=${VALIDATION_BLOCKING_ENABLED ? "ENABLED" : "DISABLED"}, geminiConfirmation=${GEMINI_CONFIRMATION_ENABLED ? "ENABLED" : "DISABLED"}, geminiMode=${geminiValidatorMode}, sharpSemantic=${sharpFinalValidatorMode || "disabled"}, geminiSemantic=${geminiSemanticValidatorMode || "disabled"}`);
  nLog(`[worker] Local validator tier: ${LOCAL_VALIDATOR_TIER}`);

  // VALIDATOR FOCUS MODE: Print session header
  if (VALIDATOR_FOCUS) {
    vLog("════════ IMAGE VALIDATION SESSION ════════");
    const imageLabel = (payload as any).label || (payload as any).originalFilename || payload.imageId || 'unknown';
    vLog(`[VAL][job=${payload.jobId}] label="${imageLabel}"`);
    vLog(`[VAL][job=${payload.jobId}] originalUrl=${remoteUrl || origPath}`);
  }

  // Publish original so client can render before/after across services
  nLog(`\n[WORKER] ═══════════ Publishing original image ═══════════`);
  const publishedOriginal = await publishImage(origPath);
  nLog(`[WORKER] Original published: kind=${publishedOriginal?.kind} url=${(publishedOriginal?.url||'').substring(0, 80)}...\n\n`);
  // surface early so UI can show before/after immediately
  await safeWriteJobStatus(
    payload.jobId,
    { status: "processing", currentStage: "upload-original", stage: "upload-original", progress: 10, originalUrl: publishedOriginal?.url },
    "upload_original"
  );

  // Auto detection: primary scene (interior/exterior) + room type
  let detectedRoom: string | undefined;
  let sceneLabel = (payload.options.sceneType as any) || "auto";
  let allowStaging = true;
  let stagingRegionGlobal: any = null;

  // ═══════════════════════════════════════════════════════════════════════════════
  // SKY_SAFE FORCING LOGIC (V1 Launch Safety)
  // ═══════════════════════════════════════════════════════════════════════════════
  // Manual scene override flag passed from client/server
  const manualSceneOverride = strictBool((payload as any).manualSceneOverride) || strictBool(((payload as any).options || {}).manualSceneOverride);

  // Client-side scene prediction (passed from upload for SKY_SAFE forcing)
  const clientScenePrediction = (payload.options as any)?.scenePrediction;
  const SCENE_CONF_THRESHOLD = Number(process.env.SCENE_CONF_THRESHOLD || 0.65);

  // Determine if scene was uncertain from client prediction
  const requiresSceneConfirm = ((): boolean => {
    if (!clientScenePrediction) return false; // No client prediction → auto-detected by worker
    if (clientScenePrediction.scene === null) return true; // Explicit null scene
    if (clientScenePrediction.reason === "uncertain") return true; // Uncertain reason
    if (clientScenePrediction.reason === "covered_exterior_suspect") return true; // Covered exterior suspect
    const conf = typeof clientScenePrediction.confidence === "number" ? clientScenePrediction.confidence : 0;
    if (conf < SCENE_CONF_THRESHOLD) return true; // Below threshold
    return false;
  })();

  // Track whether to force SKY_SAFE (user involvement indicator)
  const hasManualSceneOverride = !!manualSceneOverride;

  const tScene = Date.now();
  try {
    const buf = fs.readFileSync(origPath);
    // Primary scene (ONNX + heuristic fallback)
    const primary = await detectSceneFromImage(buf);
    scenePrimary = primary;
    const fmt = (v: any) => typeof v === "number" && Number.isFinite(v) ? v.toFixed(3) : "n/a";
    logIfNotFocusMode(`[SCENE] primary=${primary?.label ?? "unknown"} conf=${fmt(primary?.confidence)} sky=${fmt((primary as any)?.skyPct)} grass=${fmt((primary as any)?.grassPct)} deck=${fmt((primary as any)?.woodDeckPct)}`);

    // Sky mode determination for exteriors (SKY_SAFE vs SKY_STRONG)
    if (primary?.label === "exterior") {
      const baseSkyModeResult = determineSkyMode(primary);

      // ═══════════════════════════════════════════════════════════════════════════
      // FORCE SKY_SAFE RULE: If user was involved (uncertain scene OR manual override)
      // ═══════════════════════════════════════════════════════════════════════════
      const effectiveScene = sceneLabel !== "auto" ? sceneLabel : primary?.label;
      const forceSkySafe = effectiveScene === "exterior" && (requiresSceneConfirm || hasManualSceneOverride);

      // Apply force-safe override if needed
      const finalSkyModeResult = forceSkySafe ? {
        ...baseSkyModeResult,
        mode: "safe" as const,
        allowStrongSky: false,
        forcedSafe: true,
        forcedReason: requiresSceneConfirm ? "scene_uncertain" : "manual_override"
      } : baseSkyModeResult;

      (scenePrimary as any).skyModeResult = finalSkyModeResult;

      // Enhanced logging for debugging
      nLog(`[SKY_MODE] mode=${finalSkyModeResult.mode} allowStrongSky=${finalSkyModeResult.allowStrongSky} coveredSuspect=${baseSkyModeResult.coveredExteriorSuspect}`);
      nLog(`[SKY_MODE] features: skyTop10=${fmt(finalSkyModeResult.features.skyTop10)} skyTop40=${fmt(finalSkyModeResult.features.skyTop40)} blueOverall=${fmt(finalSkyModeResult.features.blueOverall)}`);
      nLog(`[SKY_MODE] thresholds: skyTop40Min=${finalSkyModeResult.thresholds.skyTop40Min} blueOverallMin=${finalSkyModeResult.thresholds.blueOverallMin}`);
      if (forceSkySafe) {
        nLog(`[SKY_MODE] ⚠️ FORCED SKY_SAFE: reason=${(finalSkyModeResult as any).forcedReason} requiresSceneConfirm=${requiresSceneConfirm} hasManualSceneOverride=${hasManualSceneOverride}`);
      }

      // ═══════════════════════════════════════════════════════════════════════════
      // PER-FILE SCENE/SKY DECISION LOG (PART B - One line per file)
      // ═══════════════════════════════════════════════════════════════════════════
      const clientPred = clientScenePrediction;
      const skyReplacementAllowed = finalSkyModeResult.mode === "strong";
      nLog(`[SCENE_SKY_DECISION] imageId=${payload.imageId} ` +
        `scene=${effectiveScene} skyMode=${finalSkyModeResult.mode} confidence=${fmt(primary?.confidence)} ` +
        `coveredExteriorSuspect=${baseSkyModeResult.coveredExteriorSuspect} ` +
        `skyReplacementAllowed=${skyReplacementAllowed} ` +
        `reason=${(finalSkyModeResult as any).forcedReason || (skyReplacementAllowed ? 'confident_open_sky' : 'features_below_threshold')} ` +
        `envThresholds={skyTop40Min:${finalSkyModeResult.thresholds.skyTop40Min},blueOverallMin:${finalSkyModeResult.thresholds.blueOverallMin}} ` +
        `features={skyTop10:${fmt(finalSkyModeResult.features.skyTop10)},skyTop40:${fmt(finalSkyModeResult.features.skyTop40)},blueOverall:${fmt(finalSkyModeResult.features.blueOverall)}} ` +
        `clientPrediction=${clientPred?.scene ?? 'null'}/${fmt(clientPred?.confidence)}/${clientPred?.reason ?? 'n/a'} ` +
        `manualOverride=${hasManualSceneOverride} requiresConfirm=${requiresSceneConfirm}`);
    }
    // Room type (ONNX + heuristic fallback; fallback again to legacy heuristic)
    let room = await detectRoomType(buf).catch(async () => null as any);
    if (!room) {
      const heur = await classifyScene(origPath);
      room = { label: heur.label, confidence: heur.confidence } as any;
    }
    detectedRoom = room.label as string;
    // Use primary scene detector for interior/exterior when sceneType=auto
    if (sceneLabel === "auto" || !sceneLabel) sceneLabel = (primary?.label as any) || "interior";
    // Outdoor staging area detection for exteriors
    let stagingRegion: any = null;
    // Master kill switch for outdoor staging (default OFF for V1 launch)
    const outdoorStagingEnabled = (process.env.OUTDOOR_STAGING_ENABLED || '0') === '1';
    if (sceneLabel === "exterior" && !outdoorStagingEnabled) {
      nLog(`[WORKER] Outdoor staging disabled via OUTDOOR_STAGING_ENABLED=0 (default for V1)`);
    }
    if (sceneLabel === "exterior" && outdoorStagingEnabled) {
      try {
        const { getGeminiClient } = await import("./ai/gemini.js");
        const { detectStagingArea } = await import("./ai/staging-area-detector.js");
        const { detectStagingRegion } = await import("./ai/region-detector.js");
        const sharpMod: any = await import("sharp");
        const ai = getGeminiClient();
        const base64 = toBase64(origPath).data;
        const stagingResult = await detectStagingArea(ai, base64);
        // ---------- Exterior gating rules ----------
        // Allowed types and confidence
        const allowedTypes = (process.env.EXTERIOR_STAGING_ALLOWED_TYPES || "deck,patio,balcony,terrace,verandah")
          .split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
        const minConfLevel = (process.env.EXTERIOR_STAGING_MIN_CONFIDENCE_LEVEL || "medium").toLowerCase();
        const confRank = (c: string) => c === 'high' ? 3 : (c === 'medium' ? 2 : 1);
        const minRank = confRank(minConfLevel);

        // Initial decision from detector
        allowStaging = !!stagingResult.hasStagingArea;
        // Area type filter (defensive)
        const areaType = String(stagingResult.areaType || 'none').toLowerCase();
        if (!allowedTypes.includes(areaType)) {
          allowStaging = false;
          nLog(`[WORKER] Exterior gating: areaType='${areaType}' not in allowedTypes=[${allowedTypes.join(', ')}] → disallow staging`);
        }
        // Confidence gate
        const level = String(stagingResult.confidence || 'low').toLowerCase();
        if (confRank(level) < minRank) {
          allowStaging = false;
          nLog(`[WORKER] Exterior gating: confidence='${level}' < minLevel='${minConfLevel}' → disallow staging`);
        }

        // Region detection only if preliminarily allowed
        if (allowStaging) {
          stagingRegion = await detectStagingRegion(ai, base64);
          // Compute coverage % if region detected and image size known
          try {
            const meta = await sharpMod.default(origPath).metadata();
            const W = meta.width || 0;
            const H = meta.height || 0;
            if (stagingRegion && W > 0 && H > 0) {
              const area = Math.max(0, Math.min(stagingRegion.width, W)) * Math.max(0, Math.min(stagingRegion.height, H));
              const coverage = area / (W * H);
              const minCoverage = Number(process.env.EXTERIOR_STAGING_MIN_COVERAGE || 0.2);
              // Optional: require region to exist for staging
              const requireRegion = (process.env.EXTERIOR_STAGING_REQUIRE_REGION || '1') === '1';
              if (coverage < minCoverage) {
                allowStaging = false;
                nLog(`[WORKER] Exterior staging region below threshold: ${(coverage*100).toFixed(1)}% < ${(minCoverage*100).toFixed(0)}% → disallow staging`);
              } else {
                nLog(`[WORKER] Exterior staging region coverage: ${(coverage*100).toFixed(1)}% (>= ${(minCoverage*100).toFixed(0)}%)`);
              }
              if (requireRegion && !stagingRegion) {
                allowStaging = false;
                nLog(`[WORKER] Exterior gating: requireRegion=1 but no region detected → disallow staging`);
              }
              // If region has areaType metadata, ensure it matches allowed types
              const regionType = String((stagingRegion as any)?.areaType || areaType).toLowerCase();
              if (!allowedTypes.includes(regionType)) {
                allowStaging = false;
                nLog(`[WORKER] Exterior gating: region.areaType='${regionType}' not allowed → disallow staging`);
              }
              // Green dominance sanity check inside region (avoid staging on lawns)
              const greenCheck = (process.env.EXTERIOR_REGION_GREEN_CHECK || '1') === '1';
              if (allowStaging && greenCheck) {
                try {
                  const analysisSize = Math.max(64, Number(process.env.EXTERIOR_REGION_ANALYSIS_SIZE || 256));
                  const H_MIN = Number(process.env.EXTERIOR_GREEN_H_MIN || 70);
                  const H_MAX = Number(process.env.EXTERIOR_GREEN_H_MAX || 160);
                  const S_MIN = Number(process.env.EXTERIOR_GREEN_S_MIN || 0.28);
                  const V_MIN = Number(process.env.EXTERIOR_GREEN_V_MIN || 0.25);
                  const maxGreen = Math.min(0.9, Math.max(0, Number(process.env.EXTERIOR_REGION_GREEN_MAX || 0.25)));
                  // Shrink region by 5% margins to avoid boundary bleed
                  const shrinkX = Math.floor(stagingRegion.width * 0.05);
                  const shrinkY = Math.floor(stagingRegion.height * 0.05);
                  const rx = Math.max(0, Math.min(W - 1, Math.floor(stagingRegion.x + shrinkX)));
                  const ry = Math.max(0, Math.min(H - 1, Math.floor(stagingRegion.y + shrinkY)));
                  const rw = Math.max(1, Math.min(W - rx, Math.floor(stagingRegion.width - shrinkX * 2)));
                  const rh = Math.max(1, Math.min(H - ry, Math.floor(stagingRegion.height - shrinkY * 2)));
                  const patch = await sharpMod.default(origPath)
                    .extract({ left: rx, top: ry, width: rw, height: rh })
                    .resize(analysisSize, analysisSize, { fit: 'cover' })
                    .raw()
                    .toBuffer({ resolveWithObject: true });
                  const buf = patch.data as Buffer;
                  const w = analysisSize, h = analysisSize;
                  let green = 0, total = 0;
                  for (let y = 0; y < h; y++) {
                    for (let x = 0; x < w; x++) {
                      const i = (y * w + x) * 3; // raw() defaults to 3 channels without alpha
                      const r = buf[i] / 255, g = buf[i+1] / 255, b = buf[i+2] / 255;
                      const max = Math.max(r,g,b), min = Math.min(r,g,b);
                      const v = max; const d = max - min; const s = max === 0 ? 0 : d / max;
                      let hdeg = 0;
                      if (d !== 0) {
                        if (max === r) hdeg = ((g - b) / d) % 6; else if (max === g) hdeg = (b - r) / d + 2; else hdeg = (r - g) / d + 4;
                        hdeg *= 60; if (hdeg < 0) hdeg += 360;
                      }
                      const isGreen = (v > V_MIN) && (s > S_MIN) && (hdeg >= H_MIN && hdeg <= H_MAX);
                      if (isGreen) green++;
                      total++;
                    }
                  }
                  const greenRatio = green / Math.max(1, total);
                  const decision = greenRatio <= maxGreen;
                  nLog(`[WORKER] Exterior region green check: green=${(greenRatio*100).toFixed(1)}% max=${(maxGreen*100).toFixed(0)}% → ${decision ? 'allow' : 'disallow'}`);
                  if (!decision) {
                    allowStaging = false;
                  }
                } catch (e) {
                  nLog('[WORKER] Green-region check failed; proceeding without this gate', e);
                }
              }
              // attach coverage for meta/debugging
              (stagingRegion as any).coverage = coverage;
            }
          } catch (e) {
            nLog('[WORKER] Failed to compute staging coverage; proceeding without area gate', e);
          }
        }
        nLog(`[WORKER] Outdoor staging area: has=${stagingResult.hasStagingArea}, type=${stagingResult.areaType}, conf=${stagingResult.confidence}`);
        nLog(`[WORKER] Exterior staging decision: allowStaging=${allowStaging} (minConf=${minConfLevel}, minCoverage=${Number(process.env.EXTERIOR_STAGING_MIN_COVERAGE || 0.2)})`);
        if (stagingRegion) {
          nLog(`[WORKER] Staging region:`, stagingRegion);
        }
        stagingRegionGlobal = stagingRegion;
      } catch (e) {
        allowStaging = false;
        stagingRegion = null;
        stagingRegionGlobal = null;
        nLog(`[WORKER] Outdoor staging area/region detection failed, defaulting to no staging:`, e);
      }
    }
    const explicitSceneType = String(payload.options.sceneType || "auto").toLowerCase();
    const sceneSource: "client_prediction" | "worker_onnx" | "worker_heuristic" | "user_override" =
      (manualSceneOverride && (explicitSceneType === "interior" || explicitSceneType === "exterior"))
        ? "user_override"
        : ((explicitSceneType === "interior" || explicitSceneType === "exterior")
            ? "client_prediction"
            : ((primary?.sceneSource as "worker_onnx" | "worker_heuristic" | undefined) || "worker_heuristic"));

    nLog("[SCENE_TELEMETRY]", {
      imageId: payload.imageId || null,
      sceneSource,
      sceneLabel,
      confidence: typeof primary?.confidence === "number" ? Number(primary.confidence.toFixed(4)) : null,
      stage: "scene_resolution",
    });

    // store interim meta (non-fatal if write fails)
    updateJob(payload.jobId, { meta: {
      scene: { label: sceneLabel as any, confidence: primary?.confidence ?? null },
      sceneSource,
      scenePrimary: primary,
      allowStaging,
      stagingRegion: stagingRegionGlobal,
      roomTypeDetected: detectedRoom,
      roomType: payload.options.roomType || undefined
    } });
    try {
      nLog(`[WORKER] Scene resolved: primary=${primary?.label}(${(primary?.confidence??0).toFixed(2)}) → resolved=${sceneLabel}, room=${room.label}`);
    } catch {}
  } catch {
    if (sceneLabel === "auto" || !sceneLabel) sceneLabel = "other" as any;
    allowStaging = false;
  }
  timings.sceneDetectMs = Date.now() - tScene;

  const sceneMeta: Record<string, any> = { scene: { label: sceneLabel as any, confidence: scenePrimary?.confidence ?? null }, scenePrimary };
  let exteriorEnvironment: GeminiEnvironmentResult | null = null;
  let exteriorLightingDecision: LightingDecision | null = null;

  if (await isCancelled(payload.jobId)) {
    await safeWriteJobStatus(payload.jobId, { status: "cancelled", errorMessage: "cancelled" }, "cancel");
    return;
  }

  // CANONICAL PREPROCESS (new) for structural baseline
  let canonicalPath = origPath.replace(/\.(jpg|jpeg|png|webp)$/i, "-canonical.webp");
  try {
    const baseArtifacts = await withMemoryPhase(
      "canonical_preprocess",
      { sceneLabel, source: "orig" },
      () => preprocessToCanonical(origPath, canonicalPath, sceneLabel, {
        buildArtifacts: true,
        smallSize: 512,
        jobId: payload.jobId,
      })
    );
    if (baseArtifacts) {
      jobContext.baseArtifacts = baseArtifacts;
      jobContext.baseArtifactsCache.set(canonicalPath, baseArtifacts);
      // Isolate base artifacts per image
      stageLineage.baseArtifacts = baseArtifacts;
    }
    jobContext.canonicalPath = canonicalPath;
    await trackImageResource("source:canonical", canonicalPath, "canonical-preprocess");
    // Precompute structural mask (architecture only) from canonical
    try {
      const mask = await computeStructuralEdgeMask(canonicalPath, baseArtifacts);
      jobContext.structuralMask = mask;
      nLog(`[WORKER] Structural mask computed: ${mask.width}x${mask.height}`);
    } catch (e) {
      nLog('[WORKER] Failed to compute structural mask:', e);
    }
  } catch (e: any) {
    nLog('[WORKER] Canonical preprocess failed; falling back to original for stages', e);
    canonicalPath = origPath; // fallback
    jobContext.canonicalPath = canonicalPath;
  }

  // STAGE 1A
  const t1A = Date.now();
  logger.info("STAGE_ENTER", jobLogContext(payload, {
    event: "STAGE_ENTER",
    stage: "Stage1A",
  }));
  timestamps.stage1AStart = t1A; // FIX 6: Track Stage 1A start
  try {
    const stage1AInputMeta = await sharp(canonicalPath).metadata();
    nLog(`[stage0] STAGE1A_INPUT size=${stage1AInputMeta.width || 0}x${stage1AInputMeta.height || 0}`);
  } catch {}
  // Inject per-job tuning into context for pipeline modules (simple dependency injection)
  try {
    const s = (payload.options as any)?.sampling || {};
    jobContext.jobSampling = {
      temperature: typeof s.temperature === 'number' ? s.temperature : undefined,
      topP: typeof s.topP === 'number' ? s.topP : undefined,
      topK: typeof s.topK === 'number' ? s.topK : undefined,
    };
    jobContext.jobDeclutterIntensity = (payload.options as any)?.declutterIntensity;
  stageLineage.stage1A.input = origPath;
  logStageInput("1A", null, origPath);
  } catch {}
  
  // ═══════════════════════════════════════════════════════════════════════════════
  // PATH VARIABLES + STAGELINEAGE (FIX 1.3 - Sprint 1)
  // ═══════════════════════════════════════════════════════════════════════════════
  // path1A, path1B, path2: Function-scoped convenience variables (LOW RISK for cross-contamination)
  // stageLineage: Single source of truth for committed stage outputs
  // 
  // Pattern:
  // 1. Stage executes → assigns to local path variable
  // 2. commitStageOutput(stage, path) → syncs to stageLineage
  // 3. Validation guards read from stageLineage to detect/correct mismatches
  // 
  // Guards in place:
  // - Stage 1B input: synced from stageLineage.stage1A.output (line 1138)
  // - Stage 2 input: validated against stageLineage with mismatch correction (line 1871)
  // - Final output: validated against stageLineage (line 3009)
  // ═══════════════════════════════════════════════════════════════════════════════
  let path1A: string = origPath;
  const autoSceneRequested = !payload.options.sceneType || payload.options.sceneType === "auto";
  const stage1AProbableExterior = (() => {
    if (!autoSceneRequested || sceneLabel === "exterior") return false;
    const p: any = scenePrimary || {};
    const conf = typeof p.confidence === "number" ? p.confidence : 0;
    const skyTop40 = typeof p.skyTop40 === "number" ? p.skyTop40 : 0;
    const blueOverall = typeof p.blueOverall === "number" ? p.blueOverall : 0;
    const grassPct = typeof p.grassPct === "number" ? p.grassPct : 0;
    const woodDeckPct = typeof p.woodDeckPct === "number" ? p.woodDeckPct : 0;
    const clientSuggestsExterior = clientScenePrediction?.scene === "exterior";
    const visualExteriorSignals = skyTop40 >= 0.10 || blueOverall >= 0.06 || grassPct >= 0.08 || woodDeckPct >= 0.12;
    return clientSuggestsExterior || (conf < SCENE_CONF_THRESHOLD && visualExteriorSignals);
  })();
  const stage1ASceneLabel = stage1AProbableExterior ? "exterior" : sceneLabel;
  if (stage1AProbableExterior) {
    nLog(`[WORKER] Stage1A probable exterior fallback: resolvedScene=${sceneLabel} -> stage1AScene=exterior`);
  }

  // "Twilight / Dusk Photo" checkbox (Stage 1A Exterior Enhancement). Scene-
  // disjoint from "Enhance Exterior Outlook" (enhanceExteriorSky) by
  // construction: that flag only ever fires for interior scenes, this one
  // only for exterior — both derive from the same single scene resolution
  // here, so there is no window where they could conflict. Must stay that
  // way; do not add UI-level mutual exclusion (a batch can legitimately mix
  // interior and exterior photos with different global toggles applying).
  const stage1ADuskExteriorRequested = strictBool((payload.options as any)?.enhanceExteriorDusk);
  const stage1ADuskExteriorEnabled = stage1ADuskExteriorRequested && stage1ASceneLabel === "exterior";
  nLog(`[WORKER] Dusk exterior checkbox: requested=${stage1ADuskExteriorRequested} enabled=${stage1ADuskExteriorEnabled} stage1AScene=${stage1ASceneLabel}`);

  let hasRoofStructure = false;
  if (stage1ASceneLabel === "exterior") {
    try {
      const { detectRoofOrPergola } = await import("./validators/pergolaGuard.js");
      hasRoofStructure = await detectRoofOrPergola(origPath);
    } catch (e) {
      nLog(`[WORKER] Pergola detector error during environment precheck:`, (e as any)?.message || e);
    }
  }

  const userSceneOverride = manualSceneOverride && (payload.options.sceneType === "interior" || payload.options.sceneType === "exterior")
    ? { sceneOverride: payload.options.sceneType as "interior" | "exterior" }
    : undefined;
  // Production incident (job_5671358c, 2026-09-16): this used to read the
  // raw, pre-correction `scenePrimary?.label` instead of the final resolved
  // `sceneLabel` (which already incorporates the user's manual scene
  // confirmation/override and is what the rest of the pipeline — Stage 1A's
  // own prompt selection, staging gates, etc. — trusts). For an interior
  // photo whose raw auto-detector guess was a confident-but-wrong
  // "exterior" (e.g. a large, bright window/sliding-door view dominating
  // the frame), that mismatch let determineLightingDecision's interior
  // no-op guard get skipped, sending applyExteriorRelighting's maximum
  // strength/profile at a genuinely interior room and clipping its walls to
  // white. Must stay in sync with `sceneLabel`, not the raw detector field.
  const sceneDetectionForLighting = {
    sceneType: sceneLabel === "exterior" ? "exterior" : "interior",
    confidence: typeof scenePrimary?.confidence === "number" ? scenePrimary.confidence : 0,
    needsConfirm: Boolean(scenePrimary?.needsConfirm || requiresSceneConfirm),
  } as const;
  // Widened (Stage 1A Exterior Enhancement): previously only ambiguous/
  // low-confidence/user-overridden/pergola-containing photos ever reached
  // analyzeExteriorEnvironment/applyExteriorRelighting — an ordinary,
  // confidently-classified exterior listing photo (the common case) skipped
  // this whole block, so the relighting engine never ran on it at all. This
  // is now unconditional for any exterior-classified photo. Verified safe:
  // determineLightingDecision independently re-checks scene.sceneType ===
  // "interior" and no-ops regardless of why it was called, so this cannot
  // cause relighting to run on an interior photo.
  //
  // Excluded when dusk mode is active: this whole engine exists to decide
  // whether/how to brighten an existing daytime sky (analyzeExteriorEnvironment,
  // determineLightingDecision, applyExteriorRelighting), which is the wrong
  // tool for a full generative twilight repaint — dusk jobs are routed
  // through their own dedicated prompt (stage1A.ts) instead, and skipping
  // this also saves the extra Gemini classifier call.
  const shouldAnalyzeExteriorEnvironment = Boolean(
    !stage1ADuskExteriorEnabled && (
      sceneDetectionForLighting.needsConfirm ||
      sceneDetectionForLighting.confidence < SCENE_CONF_THRESHOLD ||
      userSceneOverride?.sceneOverride === "exterior" ||
      hasRoofStructure ||
      sceneDetectionForLighting.sceneType === "exterior"
    )
  );

  if (stage1ADuskExteriorEnabled) {
    nLog(`[WORKER] Exterior environment analysis skipped — dusk mode active`);
  }

  if (shouldAnalyzeExteriorEnvironment) {
    const exteriorEnvAnalysisStartedAt = Date.now();
    exteriorEnvironment = await analyzeExteriorEnvironment(toBase64(canonicalPath).data);
    nLog(`[EXTERIOR_ENV_TIMING] durationMs=${Date.now() - exteriorEnvAnalysisStartedAt}`);
    exteriorLightingDecision = determineLightingDecision({
      scene: sceneDetectionForLighting,
      userOverride: userSceneOverride,
      gemini: exteriorEnvironment,
    });

    sceneMeta.exteriorEnvironment = exteriorEnvironment;
    sceneMeta.exteriorLightingDecision = exteriorLightingDecision;
    nLog(
      `[EXTERIOR_ENV] environment=${exteriorEnvironment.environment} envConfidence=${exteriorEnvironment.confidence.toFixed(2)} ` +
      `profile=${exteriorLightingDecision.profile} strength=${exteriorLightingDecision.strength.toFixed(2)} ` +
      `replaceSky=${exteriorLightingDecision.shouldReplaceSky} reason=${exteriorLightingDecision.reason}`
    );
  }

  // Stage 1A: Always run Gemini for quality enhancement (HDR, color, sharpness)
  // SKY SAFEGUARD: compute safeReplaceSky using manual override + pergola/roof detection
  let safeReplaceSky: boolean = ((): boolean => {
    const explicit = (payload.options.replaceSky as any);
    const explicitBool = typeof explicit === 'boolean' ? explicit : undefined;
    const defaultExterior = stage1ASceneLabel === "exterior";
    return explicitBool === undefined ? defaultExterior : explicitBool;
  })();

  // Hard lock: only exterior scenes can use sky replacement.
  if (stage1ASceneLabel !== "exterior") {
    safeReplaceSky = false;
  }

  // Additional safety: if detector is confidently interior, never allow sky replacement,
  // even if an upstream flag attempted to force it on.
  const detectorConfidentInterior =
    scenePrimary?.label === "interior" &&
    typeof scenePrimary?.confidence === "number" &&
    scenePrimary.confidence >= SCENE_CONF_THRESHOLD;
  if (detectorConfidentInterior && safeReplaceSky) {
    safeReplaceSky = false;
    nLog(`[WORKER] Sky Safeguard: confident interior detection (${scenePrimary.confidence.toFixed(3)}) -> disable sky replacement`);
  }

  // Force-safe when user was involved (uncertain scene or manual override)
  const effectiveSceneForSafe = stage1ASceneLabel !== "auto" ? stage1ASceneLabel : (scenePrimary?.label || "interior");
  const forceSkySafeForReplace = effectiveSceneForSafe === "exterior" && (requiresSceneConfirm || hasManualSceneOverride);
  if (forceSkySafeForReplace) {
    safeReplaceSky = false;
    nLog(`[WORKER] Sky Safeguard: forceSkySafe=1 (requiresSceneConfirm=${requiresSceneConfirm}, hasManualSceneOverride=${hasManualSceneOverride}) → disable sky replacement`);
  }

  if (manualSceneOverride) {
    safeReplaceSky = false;
    nLog(`[WORKER] Sky Safeguard: manualSceneOverride=1 → disable sky replacement`);
  }

  let skyModeForStage1A: "safe" | "strong" = stage1ASceneLabel === "exterior"
    ? (((scenePrimary as any)?.skyModeResult || (scenePrimary ? determineSkyMode(scenePrimary as any) : null))?.mode || "safe")
    : "safe";

  if (stage1ASceneLabel === "exterior" && exteriorLightingDecision) {
    if (exteriorLightingDecision.shouldReplaceSky) {
      safeReplaceSky = true;
      skyModeForStage1A = "strong";
      nLog(`[WORKER] Exterior environment override: forcing Stage1A sky replacement (profile=${exteriorLightingDecision.profile}, strength=${exteriorLightingDecision.strength.toFixed(2)})`);
    } else {
      safeReplaceSky = false;
      nLog(`[WORKER] Exterior environment override: disabling Stage1A sky replacement (reason=${exteriorLightingDecision.reason})`);
    }
  }

  if (stage1ASceneLabel === "exterior") {
    try {
      if (hasRoofStructure) {
        if (exteriorEnvironment?.environment === "exterior_partial_cover") {
          safeReplaceSky = true;
          skyModeForStage1A = "strong";
          nLog(`[WORKER] Sky Safeguard: pergola/roof detected with partial-cover environment → allow sky replacement`);
        } else {
          safeReplaceSky = false;
          skyModeForStage1A = "safe";
          nLog(`[WORKER] Sky Safeguard: pergola/roof detected without partial-cover environment → disable sky replacement`);
        }
      }
    } catch (e) {
      nLog(`[WORKER] Sky Safeguard: pergola detector error (fail-open):`, (e as any)?.message || e);
    }
  }

  // Dusk mode wins over every safeguard above: a full generative twilight
  // repaint doesn't use the daytime mask-based sky-replacement mechanism
  // those safeguards protect, and leaving safeReplaceSky=true here would
  // double-instruct the model (both the dusk prompt and a separate sky-mask
  // replacement pass). Placed last so it overrides unconditionally.
  if (stage1ADuskExteriorEnabled) {
    safeReplaceSky = false;
    skyModeForStage1A = "safe";
    nLog(`[WORKER] Dusk mode active — forcing safeReplaceSky=false, skyMode=safe`);
  }

  // "Enhance Exterior Outlook" checkbox (reintroduced 2026-08-30 — ported
  // from opening-validator-and-stage-2-prompt-amendments, deliberately
  // excluding that lineage's later Grok-Stage1A-generator experiment).
  // Brightens the exterior visible through windows/doors on INTERIOR
  // shots only — see stage1A.ts's own gating on effectiveSceneType.
  // On unless STAGE1A_EXTERIOR_OUTLOOK=off. It was switched off in Oct 2026
  // (Gemini invented windows and doorways in rooms without a visible view);
  // now a survey first checks for a real outside view, and only the sky is
  // left to Gemini.
  const exteriorOutlookAllowed = !["0", "false", "off", "no"].includes(String(process.env.STAGE1A_EXTERIOR_OUTLOOK || "").trim().toLowerCase());
  const stage1ASunnyExteriorEnabled = exteriorOutlookAllowed && strictBool((payload.options as any)?.enhanceExteriorSky);
  logIfNotFocusMode(`[STAGE1A] Final: sceneLabel=${sceneLabel} stage1AScene=${stage1ASceneLabel} skyMode=${skyModeForStage1A} safeReplaceSky=${safeReplaceSky}`);
  if (await stopIfCancelled("pre_stage1a")) return;
  // Window/door survey: reads the original photo, not the Stage 1A result, so
  // start it alongside Stage 1A rather than after it (it used to start only
  // once Stage 1A finished — 40-55 s later than it could).
  const baselineApiKeyPresent = Boolean(process.env.GEMINI_API_KEY || process.env.REALENHANCE_API_KEY);
  // The window/door survey only serves staging, and exteriors are never
  // staged: skip it (production Oct 2026: a 72 s Gemini call, and the job
  // waited for it after deciding not to stage).
  const canRunParallelBaseline = stage2Requested && baselineApiKeyPresent && stage1ASceneLabel !== "exterior" && sceneLabel !== "exterior";
  const shouldTriggerBaselineDuringStage1A = canRunParallelBaseline && !structuralBaseline && !structuralBaselinePromise;
  const baselineTriggerReason = !stage2Requested
    ? "stage2_not_required"
    : !baselineApiKeyPresent
      ? "missing_gemini_key"
      : structuralBaseline
        ? "already_hydrated"
        : structuralBaselinePromise
          ? "already_in_progress"
          : "stage2_required_parallel_stage1a";
  nLog("[OPENING_BASELINE_TRIGGER]", {
    jobId: payload.jobId,
    imageId: payload.imageId,
    stage2Required: stage2Requested,
    baselineStarted: shouldTriggerBaselineDuringStage1A,
    reason: baselineTriggerReason,
  });

  if (shouldTriggerBaselineDuringStage1A) {
    const baselineStartedAt = Date.now();
    structuralBaselinePromise = (async () => {
      try {
        const extractedBaseline = await withMemoryPhase(
          "stage1a_structural_baseline",
          { attempt: 1, startedDuringStage1A: true },
          async () => {
            try {
              return await extractStructuralBaseline(canonicalPath, {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt: 1,
              });
            } catch (firstAttemptErr: any) {
              // One retry only, not a loop — this whole block already requires
              // stage2Requested (see canRunParallelBaseline above), and runs in
              // parallel with Stage 1A so the extra latency is largely hidden.
              // A null baseline here silently degrades the combined-mode prompt
              // assembly to generic text with no protected-feature list at all,
              // so a transient failure is worth one retry before falling back.
              nLog(`[STRUCTURAL_BASELINE_RETRY] jobId=${payload.jobId} reason=${firstAttemptErr?.message || firstAttemptErr}`);
              return await extractStructuralBaseline(canonicalPath, {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt: 2,
              });
            }
          }
        );
        structuralBaseline = extractedBaseline;
        jobContext.structuralBaseline = extractedBaseline;

        const persistenceStartedAt = Date.now();
        await updateJob(payload.jobId, {
          structuralBaseline: extractedBaseline as any,
          meta: {
            structuralBaseline: extractedBaseline as any,
          } as any,
        });
        const persistenceMs = Date.now() - persistenceStartedAt;
        const baselineCompletedAt = Date.now();
        const totalMs = Math.max(0, baselineCompletedAt - baselineStartedAt);
        const extractionCalls = Number(extractedBaseline?.graphMeta?.passCount || 1);
        const totalGeminiCalls = Number(extractedBaseline?.graphMeta?.geminiCalls || extractionCalls || 1);
        const mode = Number(extractedBaseline?.graphMeta?.geminiCalls || 0) === 1
          ? "single_pass"
          : String(extractedBaseline?.graphMeta?.baselineMethod || "consensus");
        const completedBeforeStage1AFinished = timestamps.stage1AEnd === null
          ? true
          : baselineCompletedAt <= Number(timestamps.stage1AEnd);

        nLog("[OPENING_BASELINE_METRICS]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          mode,
          extractionCalls,
          totalGeminiCalls,
          totalMs,
          startedDuringStage1A: true,
          completedBeforeStage1AFinished,
          persistenceMs,
        });
        const anchorFixtureSummary = (extractedBaseline.anchorFixtures || [])
          .map((f) => `${f.type}:${f.wallIndex}`)
          .join(",");
        nLog(`[STRUCTURAL_BASELINE_EXTRACTED] jobId=${payload.jobId} openings=${extractedBaseline.openings.length} anchorFixtures=${(extractedBaseline.anchorFixtures || []).length} anchorFixtureSummary=[${anchorFixtureSummary}]`);
        return extractedBaseline;
      } catch (baselineErr: any) {
        nLog(`[STRUCTURAL_BASELINE_ERROR] jobId=${payload.jobId} reason=${baselineErr?.message || baselineErr}`);
        return null;
      }
    })();
    nLog(`[STRUCTURAL_BASELINE_STARTED] jobId=${payload.jobId} source=canonical startedDuringStage1A=true`);
  }
  // Exterior clutter check early start: exteriors always get this check (it
  // decides the automatic exterior tidy-up), and it used to run only after
  // Stage 1A, adding ~30 s after the enhanced photo was ready (production
  // Oct 2026: 31 s, then a timeout). Run it on the original now, alongside
  // Stage 1A — enhancing changes light and colour, not what's in the yard.
  let exteriorClutterPrefetch: Promise<CachedFurnitureDetectionResult | null> | null = null;
  if (stage1ASceneLabel === "exterior" && !frozenRoutingSnapshot) {
    nLog("[EXTERIOR_CLUTTER_PREFETCH_START]", { jobId: payload.jobId });
    const prefetchStartedAt = Date.now();
    exteriorClutterPrefetch = runFurnitureDetectionOnce({
      payload,
      imagePath: canonicalPath,
      detectorCache: jobContext.furnitureDetectionCache,
      detectorCacheStats: jobContext.detectorCacheStats,
      sceneType: "exterior",
      startedEvent: "DETECTOR_STARTED",
      startedFields: { confidence: null, finalSkipStage1B: null, early: true },
    })
      .then((r) => {
        nLog("[EXTERIOR_CLUTTER_PREFETCH_DONE]", { jobId: payload.jobId, ms: Date.now() - prefetchStartedAt, status: (r as any)?.status ?? null });
        return r;
      })
      .catch((err: any) => {
        nLog("[EXTERIOR_CLUTTER_PREFETCH_FAILED]", { jobId: payload.jobId, error: err?.message || String(err) });
        return null;
      });
  }
  // Layout planner early start (empty rooms only): the upload pre-check
  // already found the room empty, so Stage 2 will furnish it from the Stage
  // 1A photo and run the room brief anyway. Start the brief on the original
  // now so it runs alongside Stage 1A (which changes light and colour, not
  // the room's shape). Furnished rooms go through 1B and refresh mode, where
  // no planner runs, so nothing starts early for them.
  try {
    const earlyRoomType = String(payload.options.roomType || "").trim();
    const earlyPrecheck = (payload.options as any)?.furniturePrecheck as { localEmpty?: boolean; analysis?: any } | undefined;
    // Same "empty" decision the routing makes later: the local check, or the
    // pre-check's furniture detector finding no furniture (the local check
    // often says false on empty rooms that the detector clears).
    const earlyRoomEmpty = earlyPrecheck?.localEmpty === true
      || (!!earlyPrecheck?.analysis && isFurnitureDetectionSuccess(earlyPrecheck.analysis) && earlyPrecheck.analysis.hasFurniture === false);
    const earlyStage2Mode = String((payload.options as any)?.stage2Mode || "").trim().toUpperCase();
    if (
      payload.options.virtualStage
      && roomBriefEnabled()
      && stage1ASceneLabel === "interior"
      && earlyRoomEmpty
      && earlyRoomType
      && !["auto", "unknown"].includes(earlyRoomType.toLowerCase())
      && earlyStage2Mode !== "REFRESH"
      && !roomGetsNoStaging(earlyRoomType)
    ) {
      const earlyStyle = (payload as any)?.options?.stagingStyle;
      startRoomBriefPrefetch({
        jobId: payload.jobId,
        imagePath: canonicalPath,
        roomType: earlyRoomType,
        styleDescription: roomBriefStyleFor(earlyRoomType, typeof earlyStyle === "string" ? earlyStyle.trim() : undefined),
      });
    }
  } catch (err: any) {
    console.warn("[ROOM_BRIEF_PREFETCH_SKIPPED]", { jobId: payload.jobId, error: err?.message || String(err) });
  }
  await safeWriteJobStatus(
    payload.jobId,
    {
      status: "processing",
      currentStage: "STAGE_1A",
      stage: "1A",
      progress: 30,
    },
    "stage1a_start"
  );
  path1A = await withMemoryPhase(
    "stage1a_generation",
    {
      sceneType: stage1ASceneLabel,
      replaceSky: safeReplaceSky,
      skyMode: skyModeForStage1A,
    },
    () => runStage1A(canonicalPath, {
      replaceSky: safeReplaceSky,
      enhanceExteriorSky: stage1ASunnyExteriorEnabled,
      duskMode: stage1ADuskExteriorEnabled,
      declutter: false, // Never declutter in Stage 1A - that's Stage 1B's job
      sceneType: stage1ASceneLabel,
      interiorProfile: ((): any => {
        const p = (payload.options as any)?.interiorProfile;
        if (p === 'nz_high_end' || p === 'nz_standard') return p;
        return undefined;
      })(),
      skyMode: skyModeForStage1A,
      jobId: payload.jobId,
      imageId: payload.imageId,
      roomType: payload.options.roomType,
      baseArtifacts: jobContext.baseArtifacts,
      baseArtifactsCache: jobContext.baseArtifactsCache,
      jobSampling: jobContext.jobSampling,
    })
  );

  if (exteriorLightingDecision?.shouldRelight) {
    path1A = await applyExteriorRelighting(path1A, exteriorLightingDecision, exteriorEnvironment?.environment || "uncertain");
  }

  // Exterior colour finish (code only — colour and tone, never content); not
  // for dusk shots, which have their own look. See exteriorColourFinish.ts.
  if (stage1ASceneLabel === "exterior" && !stage1ADuskExteriorEnabled && exteriorColourFinishEnabled()) {
    path1A = await applyExteriorColourFinish(path1A);
  }

  // (The window/door survey now starts before Stage 1A — see above.)

  try {
    const mask = jobContext.structuralMask;
    const features = computeCurtainRailFeatures(mask || undefined);
    const curtainRail = detectCurtainRail(features);
    jobContext.curtainRailLikely = curtainRail.railLikely;
    jobContext.curtainRailConfidence = curtainRail.confidence;
    stageLineage.curtainRailLikely = curtainRail.railLikely;
    nLog(`[CURTAIN_RAIL_DETECT] railLikely=${curtainRail.railLikely} conf=${curtainRail.confidence.toFixed(2)}`);
  } catch (err) {
    jobContext.curtainRailLikely = "unknown";
    jobContext.curtainRailConfidence = 0;
    stageLineage.curtainRailLikely = "unknown";
    nLog(`[CURTAIN_RAIL_DETECT] railLikely=unknown conf=0.00 reason=error`);
  }
  logIfNotFocusMode(`[stage1a] Gemini validation skipped by design (local-only sanity checks)`);
  
  commitStageOutput("1A", path1A);
  await trackImageResource("stage:1A", path1A, "stage1a-output");
  // Track memory after Stage 1A
  updatePeakMemory(payload.jobId);
  if (isMemoryCritical()) {
    nLog(`[MEMORY] WARNING: Memory usage critical after Stage 1A - forcing garbage collection`);
    forceGC();
  }
  timings.stage1AMs = Date.now() - t1A;
  timestamps.stage1AEnd = Date.now(); // FIX 6: Track Stage 1A completion
  logger.info("STAGE_COMPLETE", jobLogContext(payload, {
    event: "STAGE_COMPLETE",
    stage: "Stage1A",
  }));
  
  // Record 1A version (optional in multi-service mode where images.json is not shared)
  let v1A: any = null;
  try {
    v1A = pushImageVersion({ imageId: payload.imageId, userId: payload.userId, stageLabel: "1A", filePath: path1A, note: "Quality enhanced" });
  } catch (e) {
    // Silently ignore - images.json is not available in multi-service deployment
    // This is expected and normal behavior
  }
  
  let pub1AUrl: string | undefined = undefined;
  let pub1BUrl: string | undefined = undefined;
  try {
    const pub1A = await publishWithOptionalBlackEdgeGuard(path1A, "1A");
    pub1AUrl = pub1A.url;
    if (v1A) {
      try {
        setVersionPublicUrl(payload.imageId, v1A.versionId, pub1A.url);
      } catch (e) {
        // Ignore - images.json not accessible in multi-service mode
      }
    }
    // VALIDATOR FOCUS: Log Stage 1A URL
    vLog(`[VAL][job=${payload.jobId}] stage1AUrl=${pub1AUrl}`);
  } catch (e) {
    nLog('[worker] failed to publish 1A', e);
  }
  // ✅ FIX 3: Add updatedAt timestamp for stuck detection
  const now = new Date().toISOString();
  await safeWriteJobStatus(
    payload.jobId,
    {
      status: "processing",
      currentStage: "1A",
      stage: "1A",
      progress: 35,
      stageUrls: { "1A": pub1AUrl ?? null },
      updatedAt: now,
      updated_at: now,
    },
    "stage1a_progress"
  );
  flushEnhanceForensicSnapshot({
    uploadUrl: (payload as any).remoteOriginalUrl || null,
    stage1AUrl: pub1AUrl || null,
    finalStatus: "processing",
    warningsCount: 0,
    hardFail: false,
    completionGuard: "in_progress",
    finalOutputUrl: null,
  });
  if (await isCancelled(payload.jobId)) {
    await safeWriteJobStatus(payload.jobId, { status: "cancelled", errorMessage: "cancelled" }, "cancel");
    return;
  }

  if (enhanceOnlyRequested) {
    nLog("Enhance Only selected - terminating pipeline after Stage 1A");
    nLog("[ROUTING_DECISION]", {
      jobId: payload.jobId,
      path: "1A",
      reason: "explicit_enhance_only",
      terminalReason: "explicit_enhance_only",
      completionType: "intentional_1a_success",
    });

    stage12Success = true;

    let resultUrl = pub1AUrl;
    if (!resultUrl) {
      const pub = await publishWithOptionalBlackEdgeGuard(path1A, "enhance-only-1A-final");
      resultUrl = pub.url;
      pub1AUrl = resultUrl;
    }

    if (await checkStage2AlreadyFinal(payload.jobId, "explicit_enhance_only")) {
      return;
    }

    const currentJob = await getJob(payload.jobId);
    const guard = canMarkJobComplete(currentJob as any, null, {
      outputUrl: resultUrl,
      finalStageRan: "1A",
      expectedFinalStage: "1A",
    });
    logCompletionGuard(payload.jobId, guard);
    if (!guard.ok) {
      await safeWriteJobStatus(payload.jobId, { status: "failed", errorMessage: `completion_guard_block: ${guard.reason}` }, "completion_guard_block");
      return;
    }

    await safeWriteJobStatus(payload.jobId, {
      status: "complete",
      success: true,
      completed: true,
      currentStage: "finalizing",
      finalStage: "1A",
      resultStage: "1A",
      stageCompleted: "1A",
      originalUrl: publishedOriginal?.url,
      finalOutputUrl: resultUrl,
      resultUrl,
      imageUrl: resultUrl,
      stageUrls: {
        "1A": resultUrl ?? null,
        "1B": null,
        "2": null,
      },
      stageOutputs: {
        "1A": path1A,
      },
      meta: {
        ...sceneMeta,
        routingSnapshot: {
          authority: "localEmptyBypass",
          localEmpty: false,
          geminiHasFurniture: null,
          geminiConfidence: null,
          hasClutter: null,
          skipStage1B: false,
          declutterMode: null,
          stage1BRequired: false,
        },
        stage2Skipped: true,
        stage2SkipReason: "explicit_enhance_only",
        stageCompleted: "1A",
        terminalReason: "explicit_enhance_only",
        completionType: "intentional_1a_success",
      },
    }, "enhance_only_complete");

    const finalizedJob = await getJob(payload.jobId);
    const finalizedStatus = String((finalizedJob as any)?.status || "").toLowerCase();
    const isTerminalComplete = finalizedStatus === "complete" || finalizedStatus === "completed";
    const hasUsableFinalOutput = typeof resultUrl === "string" && resultUrl.length > 0;
    const billableFinalSuccess = isTerminalComplete && hasUsableFinalOutput;
    const isEnhancementJob = (payload as any).type === "enhance";
    const isFreeManualRetry = (payload as any).retryType === "manual_retry";
    const actualCharge = billableFinalSuccess && !isFreeManualRetry && isEnhancementJob ? 1 : 0;

    try {
      const agencyId = (payload as any).agencyId || null;
      const imagesUsed = billableFinalSuccess && !isFreeManualRetry && isEnhancementJob ? 1 : 0;
      await recordEnhanceBundleUsage(payload, imagesUsed, agencyId);
    } catch (usageErr) {
      nLog("[USAGE] Failed to record usage for enhance-only completion (non-blocking):", (usageErr as any)?.message || usageErr);
    }

    try {
      await finalizeReservationFromWorker({
        jobId: payload.jobId,
        stage12Success: true,
        stage2Success: false,
        actualCharge,
      });
    } catch (billingErr) {
      nLog("[BILLING] Failed to finalize reservation for enhance-only completion (non-blocking):", (billingErr as any)?.message || billingErr);
    }

    if (!isFreeManualRetry && isEnhancementJob) {
      try {
        await finalizeImageChargeFromWorker({
          jobId: payload.jobId,
          stage1ASuccess: true,
          stage1BSuccess: false,
          stage2Success: false,
          sceneType: sceneLabel || "interior",
          completionType: "intentional_1a_success",
          finalDeliveredStage: "1A",
          requestedBeyond1A: false,
          stage1BUserSelected: false,
          geminiHasFurniture: undefined,
        });
      } catch (chargeErr) {
        nLog("[BILLING] Failed to finalize charge for enhance-only completion (non-blocking):", (chargeErr as any)?.message || chargeErr);
      }
    }

    if (payload.agencyId && resultUrl) {
      const auditRef = generateAuditRef();
      const traceId = generateTraceId(payload.jobId);
      const enhancedKey = extractStorageKeyFromUrl(resultUrl);
      const thumbnail = await resolveGalleryThumbnailDerivative({
        sourcePath: path1A,
        published: { url: resultUrl, kind: "s3", key: enhancedKey || undefined },
        context: "enhance-only-1A",
      });

      recordEnhancedImageHistory({
        agencyId: payload.agencyId,
        userId: payload.userId,
        jobId: payload.jobId,
        propertyId: (payload as any).propertyId || null,
        parentImageId: (payload as any).galleryParentImageId || null,
        source: 'stage2',
        stagesCompleted: ['1A'],
        completionType: 'intentional_1a_success',
        publicUrl: resultUrl,
        thumbnailUrl: thumbnail.thumbnailUrl,
        originalUrl: publishedOriginal?.url || (payload as any).remoteOriginalUrl || null,
        originalS3Key: extractStorageKeyFromUrl((payload as any).remoteOriginalUrl || publishedOriginal?.url || null),
        enhancedS3Key: enhancedKey,
        thumbS3Key: thumbnail.thumbS3Key,
        auditRef,
        traceId,
      }).catch((err) => {
        nLog(`[enhanced-images] Failed to record enhance-only image: ${err}`);
      });
    }

    return;
  }

  // STAGE 1B (optional declutter)
  if (await stopIfCancelled("pre_stage1b")) return;
  let path1B: string | undefined = undefined;
  let stage1BValidatedForCommit = false;
  let stage1BStructuralSafe = true;
  let stage1BDeclutterReasons: string[] = [];
  let stage1BDeclutterResult: Stage1BClutterHeuristicResult | undefined;
  
  // ✅ STRICT PAYLOAD MODE — derive declutterMode if missing but declutter requested (safety net)
  let declutterMode: "light" | "stage-ready" | null = (payload.options as any).declutterMode || null;

  // Capture user's original declutter intent BEFORE any gate override may mutate payload.options.declutter.
  // This is used to distinguish user-requested Stage1B from gate-triggered-only Stage1B.
  const originalUserDeclutter = !!payload.options.declutter;
  
  // ✅ PER-IMAGE ROUTING: Override for multi-room types (must have virtualStage enabled)
  const roomType = payload.options.roomType;
  const normalizedRoomType = String(roomType || "").toLowerCase().replace(/-/g, "_").trim();
  const canonicalRoomType = (normalizedRoomType === "multiple_living_areas" || normalizedRoomType === "multiple_living") ? "kitchen_living_dining" : normalizedRoomType;
  const forceLightRoomTypes = new Set(["kitchen_living_dining", "kitchen_dining", "kitchen_living", "living_dining"]);

  const snapshotImpliesResolvedFurnishedGate = (snapshot: any): boolean => {
    if (!snapshot || typeof snapshot !== "object") return false;
    const policyMode = String(snapshot?.policyMode || "");
    const roomState = String(snapshot?.roomState || "");
    const stage2Mode = String(snapshot?.stage2Mode || "");
    const stage1BMode = String(snapshot?.stage1BMode || "");
    const directRefreshEligible = snapshot?.directRefreshEligible === true;
    const stage1BRequired = snapshot?.stage1BRequired === true;

    return (
      policyMode === "FULL_FURNITURE_REMOVAL" ||
      roomState === "FURNISHED_TIDY" ||
      roomState === "FURNISHED_CLUTTERED" ||
      stage2Mode === "REFRESH" ||
      stage1BMode === "stage-ready" ||
      directRefreshEligible ||
      stage1BRequired
    );
  };

  const reassertFurnishedGateResolvedFromSnapshot = async (
    snapshot: any,
    source: string
  ): Promise<boolean> => {
    if (!snapshotImpliesResolvedFurnishedGate(snapshot)) return false;

    const currentJob = await getJob(payload.jobId);
    const currentMeta = ((currentJob as any)?.meta && typeof (currentJob as any).meta === "object")
      ? (currentJob as any).meta
      : {};
    if (currentMeta?.furnishedGateResolved === true) return true;

    const inferredGateDecision = snapshot?.roomState === "FURNISHED_TIDY"
      ? "furnished_refresh"
      : snapshot?.roomState === "FURNISHED_CLUTTERED"
        ? "needs_declutter_light"
        : "empty_full_stage";

    await updateJob(payload.jobId, {
      meta: {
        ...currentMeta,
        furnishedGateResolved: true,
        routingSnapshot: currentMeta?.routingSnapshot || snapshot,
        furnishedGate: {
          ...(currentMeta?.furnishedGate || {}),
          enabled: true,
          source: currentMeta?.furnishedGate?.source || snapshot?.authority || "snapshot_reassert",
          gateDecision: currentMeta?.furnishedGate?.gateDecision || inferredGateDecision,
        },
      },
    });

    nLog("[FURNISHED_GATE_REASSERTED]", {
      jobId: payload.jobId,
      source,
      policyMode: snapshot?.policyMode || null,
      mode: snapshot?.roomState || snapshot?.gateDecision || null,
      stageReady: snapshot?.directRefreshEligible === true,
      declutterMode: snapshot?.declutterMode || null,
      stage1BRequired: snapshot?.stage1BRequired === true,
    });

    return true;
  };

  // Furnished gate routing after Stage 1A
  // For stage2Only + interior, this gate must run regardless of declutter flag.
  // Order: local empty prefilter -> (if not empty) Gemini furnished confirmation.
  const hasVirtualStage = payload.options.virtualStage;
  const isInteriorScene = sceneLabel === "interior";
  const isExteriorScene = sceneLabel === "exterior";
  const isStage2Only = hasVirtualStage && (payload.options as any).stage2Only === true;
  // Extend gate to cover declutter-only interior: detector must run so optimized_1a_success
  // can terminate early when the room is confirmed empty (high-confidence). Stage 2 requests
  // continue through the gate unchanged — FROM_EMPTY routing is unaffected.
  const shouldResolveFurnishedGate = (hasVirtualStage || !!payload.options.declutter) && isInteriorScene;
  const shouldResolveExteriorDeclutter = isExteriorScene;
  if (shouldResolveFurnishedGate || shouldResolveExteriorDeclutter) {
    let routingSnapshot = frozenRoutingSnapshot;

    if (routingSnapshot) {
      nLog("[ROUTING] Using frozen routing snapshot", {
        jobId: payload.jobId,
      });
      nLog("[ROUTING] Reusing frozen routing snapshot");
      await reassertFurnishedGateResolvedFromSnapshot(routingSnapshot, "frozen_routing_snapshot");
    } else {
      const latestBeforeDetect = await getJob(payload.jobId);
      const latestFrozenSnapshot = ((latestBeforeDetect as any)?.meta?.routingSnapshot
        || (latestBeforeDetect as any)?.metadata?.routingSnapshot
        || frozenRoutingSnapshot) as RoutingSnapshot | null;
      if (latestFrozenSnapshot) {
        routingSnapshot = latestFrozenSnapshot;
        nLog("[ROUTING] Using frozen routing snapshot", {
          jobId: payload.jobId,
        });
        nLog("[ROUTING] Reusing frozen routing snapshot");
        await reassertFurnishedGateResolvedFromSnapshot(routingSnapshot, "job_meta_routing_snapshot");
      } else {
        const stage1ABuffer = await fs.promises.readFile(path1A);
        // Furniture pre-check (run on the website preview before submit, and
        // used to quote/reserve the credits): reuse its answer so the room is
        // routed exactly as quoted. A failed pre-check detector result is not
        // reused — the detector runs here as before.
        const furniturePrecheck = (payload.options as any)?.furniturePrecheck as
          | { localEmpty?: boolean; analysis?: any }
          | undefined;
        const usePrecheck = !shouldResolveExteriorDeclutter
          && !!furniturePrecheck
          && typeof furniturePrecheck.localEmpty === "boolean";
        const localEmpty = usePrecheck ? furniturePrecheck!.localEmpty === true : await isRoomEmpty(stage1ABuffer);
        if (usePrecheck && !localEmpty && isFurnitureDetectionSuccess(furniturePrecheck!.analysis)) {
          jobContext.furnitureDetectionCache.set(
            getFurnitureDetectionCacheKey({ imagePath: path1A, sceneType: "interior" }),
            furniturePrecheck!.analysis
          );
        }
        if (usePrecheck) {
          nLog("[FURNITURE_PRECHECK_REUSED]", {
            jobId: payload.jobId,
            localEmpty,
            detectorReused: !localEmpty && isFurnitureDetectionSuccess(furniturePrecheck!.analysis),
            quotedCredits: (payload.options as any)?.quotedCredits ?? null,
          });
        }

        if (shouldResolveExteriorDeclutter) {
          const exteriorDetection = (exteriorClutterPrefetch ? await exteriorClutterPrefetch : null) || await runFurnitureDetectionOnce({
            payload,
            imagePath: path1A,
            detectorCache: jobContext.furnitureDetectionCache,
            detectorCacheStats: jobContext.detectorCacheStats,
            sceneType: "exterior",
            startedEvent: "DETECTOR_STARTED",
            startedFields: {
              confidence: null,
              finalSkipStage1B: null,
            },
          });
          const exteriorDeclutterDecision = await shouldRunExteriorDeclutter({
            detection: exteriorDetection,
            imagePath: path1A,
          });
          const detectedItems = getExteriorDetectedItems(exteriorDetection);
          const detectionStatus = exteriorDetection?.status || null;
          const detectionConfidence = isFurnitureDetectionSuccess(exteriorDetection)
            && typeof exteriorDetection.confidence === "number"
            ? exteriorDetection.confidence
            : null;
          const hasClutter = exteriorDeclutterDecision.hasClutter;
          const fallbackStats = summarizeExteriorDeclutterStats(exteriorDeclutterDecision.imageStats);

          routingSnapshot = {
            authority: "exteriorClutter",
            localEmpty: false,
            geminiHasFurniture: null,
            geminiConfidence: detectionConfidence,
            hasClutter,
            exteriorDetectionStatus: detectionStatus,
            exteriorFallbackUsed: exteriorDeclutterDecision.fallbackUsed,
            skipStage1B: !hasClutter,
            stage1BSkippedByDesign: !hasClutter,
            declutterMode: hasClutter ? "light" : null,
            stage1BRequired: hasClutter,
          };

          logger.info("DETECTOR_RESULT", jobLogContext(payload, {
            event: "DETECTOR_RESULT",
            detector: "furniture",
            confidence: detectionConfidence,
            detectedItems,
            detectionStatus,
            fallbackUsed: exteriorDeclutterDecision.fallbackUsed,
            finalSkipStage1B: !hasClutter,
          }));

          if (!hasClutter) {
            logger.info("EXTERIOR_DECLUTTER_SKIPPED", jobLogContext(payload, {
              event: "EXTERIOR_DECLUTTER_SKIPPED",
              confidence: routingSnapshot.geminiConfidence,
              detectedItems,
              detectionStatus,
              fallbackUsed: exteriorDeclutterDecision.fallbackUsed,
              fallbackStats,
              reason: exteriorDeclutterDecision.fallbackUsed ? "heuristic_no_clutter" : "detector_no_clutter",
            }));
          }

          nLog("[EXTERIOR_ROUTING]", {
            jobId: payload.jobId,
            clutterDetected: hasClutter,
            confidence: routingSnapshot.geminiConfidence,
            detectedItems,
            detectionStatus,
            fallbackUsed: exteriorDeclutterDecision.fallbackUsed,
            fallbackStats,
            stage1B: routingSnapshot.stage1BRequired,
            stage2: false,
          });
          nLog(
            `[ROUTING] authority=exteriorClutter | confidence=${routingSnapshot.geminiConfidence === null ? "null" : routingSnapshot.geminiConfidence.toFixed(2)} | detectedItems=${JSON.stringify(detectedItems.map((item) => item.type))} | hasClutter=${routingSnapshot.hasClutter === true} | stage1BRequired=${routingSnapshot.stage1BRequired} | skipStage1B=${routingSnapshot.skipStage1B === true}`
          );
        } else if (localEmpty) {
          routingSnapshot = {
            authority: "localEmptyBypass",
            localEmpty: true,
            geminiHasFurniture: null,
            geminiConfidence: null,
            hasClutter: false,
            skipStage1B: false,
            declutterMode: null,
            stage1BRequired: false,
          };
          nLog("[ROUTING] authority=localEmptyBypass | stage1BRequired=false");
        } else {
          const geminiAnalysis = await runFurnitureDetectionOnce({
            payload,
            imagePath: path1A,
            detectorCache: jobContext.furnitureDetectionCache,
            detectorCacheStats: jobContext.detectorCacheStats,
            startedEvent: "DETECTOR_STARTED",
            startedFields: {
              confidence: null,
              finalSkipStage1B: null,
            },
          });
          const analysis = isFurnitureDetectionSuccess(geminiAnalysis) ? geminiAnalysis : null;
          const legacyRoomState = analysis ? deriveRoomState(analysis) : null;
          const gateDecision = analysis
            ? resolveFurnishedGateDecision({
                analysis: geminiAnalysis,
                localEmpty: false,
                roomType: canonicalRoomType,
                userSelectedDeclutter: originalUserDeclutter,
              })
            : null;

          const roomState = gateDecision?.roomState ?? legacyRoomState;
          const hasClutter = gateDecision?.hasClutter === true || roomState === "CLUTTERED" || roomState === "FURNISHED_CLUTTERED";
          const detectedAnchors = Array.isArray(analysis?.detectedAnchors)
            ? analysis.detectedAnchors
            : [];
          const movableAnchors = Array.isArray(gateDecision?.movableAnchors)
            ? gateDecision.movableAnchors
            : detectedAnchors;
          const movableFurnitureDetected = gateDecision?.movableFurnitureDetected === true;
          const hasBuiltInFixtures = gateDecision?.hasBuiltInFixtures === true;
          const builtInFixtureTypes = Array.isArray(gateDecision?.builtInFixtureTypes)
            ? gateDecision?.builtInFixtureTypes
            : [];
          const furnitureItems = analysis?.furnitureItems;
          const anchorCount = movableAnchors.length;
          const totalFurniture = Array.isArray(furnitureItems) ? furnitureItems.length : null;
          const excessFurnitureCount = totalFurniture === null ? null : Math.max(0, totalFurniture - anchorCount);
          const anchorDetected = analysis
            ? (movableAnchors.length > 0 || movableFurnitureDetected)
            : false;
          const detectorFallback = !analysis;
          const detectorFailure = detectorFallback ? (geminiAnalysis as any) : null;
          const detectorLatencyMs = Number((geminiAnalysis as any)?.detectorLatencyMs || 0) || null;
          const detectorModel = typeof (geminiAnalysis as any)?.detectorModel === "string"
            ? String((geminiAnalysis as any).detectorModel)
            : null;
          const detectorProvider = typeof (geminiAnalysis as any)?.detectorProvider === "string"
            ? String((geminiAnalysis as any).detectorProvider)
            : null;
          const fallbackReason = detectorFailure?.failureCode
            || detectorFailure?.message
            || "detector_failed_unknown";
          const fallbackSource = "detector_runtime";
          const wantsStage2 = payload.options.virtualStage === true || isStage2Only === true;
          const userGoal: "stageOnly" | "declutterAndStage" | "declutterOnly" | "enhanceOnly" = stage2Requested
            ? (stage1BRequestedByUser ? "declutterAndStage" : "stageOnly")
            : (stage1BRequestedByUser ? "declutterOnly" : "enhanceOnly");
          const stage1BForcedByFallback = detectorFallback
            ? (userGoal === "declutterAndStage" || userGoal === "declutterOnly")
            : false;
          const stage1BRequired = detectorFallback
            ? stage1BForcedByFallback
            : gateDecision?.requiresStage1B === true;
          const skipStage1B = !stage1BRequired;
          const resolvedDeclutterMode: "light" | "stage-ready" | null = detectorFallback
            ? (stage1BRequired ? (userGoal === "declutterAndStage" ? "stage-ready" : "light") : null)
            : stage1BRequired
              ? (wantsStage2 ? "stage-ready" : "light")
              : null;
          const resolvedStage2Mode: "FROM_EMPTY" | "REFRESH" | null = detectorFallback
            ? (userGoal === "stageOnly"
              ? "FROM_EMPTY"
              : (userGoal === "declutterAndStage" ? "REFRESH" : null))
            : gateDecision?.stage2ModeCandidate ?? (roomState === "EMPTY" ? "FROM_EMPTY" : roomState ? "REFRESH" : null);
          const sourceStagePolicy: "1A" | "1B-light" | "1B-stage-ready" | null = stage1BRequired
            ? (resolvedDeclutterMode === "light" ? "1B-light" : "1B-stage-ready")
            : (resolvedStage2Mode === "FROM_EMPTY" ? "1A" : "1A");
          const routingDecisionSource = detectorFallback
            ? `detector_failed_follow_user_intent_${userGoal}`
            : gateDecision?.reason || "gemini";

          if (detectorFallback) {
            const selectedPath = userGoal === "stageOnly"
              ? "Stage2"
              : (userGoal === "declutterAndStage"
                ? "Stage1B→Stage2"
                : (userGoal === "declutterOnly" ? "Stage1B" : "Stage1A"));
            nLog("[DETECTOR_FAILURE_ROUTING]", {
              job: payload.jobId,
              userGoal,
              detectorFallback: true,
              selectedPath,
              stage2Mode: resolvedStage2Mode,
              stage1BRequired,
              skipStage1B,
              reason: "following user intent",
            });
          }

          const failRoutingInvariant = (code: string, details: Record<string, unknown>): void => {
            logger.error("ROUTING_INVARIANT_VIOLATION", jobLogContext(payload, {
              event: "ROUTING_INVARIANT_VIOLATION",
              mode: "SOFT_FAIL_PREDEMO",
              code,
              ...details,
            }));
            console.error("[ROUTING_INVARIANT_VIOLATION]", {
              jobId: payload.jobId,
              mode: "SOFT_FAIL_PREDEMO",
              code,
              ...details,
            });
          };

          // TODO(post-demo): restore hard-fail invariant enforcement after validation stabilization
          if (stage1BRequired && skipStage1B) {
            failRoutingInvariant("ROUTING_INVARIANT_SKIP_STAGE1B_CONFLICT", {
              roomState,
              hasClutter,
              stage1BRequired,
              skipStage1B,
              directRefreshEligible: gateDecision?.directRefreshEligible === true,
              stage2ModeCandidate: gateDecision?.stage2ModeCandidate ?? null,
            });
          }

          // TODO(post-demo): restore hard-fail invariant enforcement after validation stabilization
          if (gateDecision?.directRefreshEligible === true && roomState === "FURNISHED_CLUTTERED") {
            failRoutingInvariant("ROUTING_INVARIANT_DIRECT_REFRESH_CLUTTER_CONFLICT", {
              roomState,
              hasClutter,
              stage1BRequired,
              skipStage1B,
              directRefreshEligible: gateDecision.directRefreshEligible,
              stage2ModeCandidate: gateDecision.stage2ModeCandidate,
            });
          }

          (payload.options as any).declutter = stage1BRequired;
          (payload.options as any).declutterMode = resolvedDeclutterMode;
          (payload.options as any).virtualStage = wantsStage2;
          (payload.options as any).stage2Mode = resolvedStage2Mode;
          (payload.options as any).stage2Variant = resolvedStage2Mode === "FROM_EMPTY" ? "2B" : (stage1BRequired ? "2A" : (wantsStage2 ? "2A" : null));
          (payload.options as any).stagingPreference = resolvedStage2Mode === "FROM_EMPTY" ? "full" : (resolvedStage2Mode === "REFRESH" ? "refresh" : null);
          (payload.options as any).furnishedState = roomState === "EMPTY" ? "empty" : "furnished";
          declutterMode = resolvedDeclutterMode;

          if (gateDecision?.minorPortableClutterOnly === true) {
            logger.info("[FURNITURE_DETECTOR_NUISANCE]", jobLogContext(payload, {
              event: "FURNITURE_DETECTOR_NUISANCE",
              detector: "furniture",
              detectedItems: Array.isArray(analysis?.detectedItems)
                ? analysis.detectedItems.map((item) => ({
                    type: (item as any)?.type || "unknown",
                    confidence: typeof (item as any)?.confidence === "number" ? (item as any).confidence : null,
                  }))
                : [],
              minorPortableClutterOnly: true,
              reason: gateDecision.reason,
              requiresStage1B: stage1BRequired,
            }));
          }

          if (analysis) {
            logger.info("[FURNITURE_DETECTOR_FIXTURES]", jobLogContext(payload, {
              event: "FURNITURE_DETECTOR_FIXTURES",
              jobId: payload.jobId,
              builtInFixtureTypes,
              hasBuiltInFixtures,
              movableAnchors,
              movableFurnitureDetected,
              hasFurniture: analysis.hasFurniture === true,
              roomState,
              stage2ModeCandidate: resolvedStage2Mode,
            }));
          }

          if (analysis) {
            logger.info("DETECTOR_SUCCESS", jobLogContext(payload, {
              event: "DETECTOR_SUCCESS",
              detector: "furniture",
              detectorModel,
              detectorProvider,
              confidence: analysis.confidence,
              anchorDetected,
              hasClutter,
              roomState,
              anchors: movableAnchors,
              movableFurnitureDetected,
              hasBuiltInFixtures,
              builtInFixtureTypes,
              finalSkipStage1B: skipStage1B,
            }));
          } else {
            logger.warn("FURNITURE_DETECTOR_FALLBACK_TRIGGERED", jobLogContext(payload, {
              event: "FURNITURE_DETECTOR_FALLBACK_TRIGGERED",
              detector: "furniture",
              fallbackReason,
              fallbackSource,
              detectorLatencyMs,
              detectorConfidence: null,
              stage1BForcedByFallback,
              userGoal,
              stage1BRequired,
              skipStage1B,
            }));
            logger.warn("DETECTOR_FAILED", jobLogContext(payload, {
              event: "DETECTOR_FAILED",
              detector: "furniture",
              detectorModel,
              detectorProvider,
              confidence: null,
              detectionStatus: geminiAnalysis?.status || null,
              finalSkipStage1B: skipStage1B,
              fallback: stage1BForcedByFallback ? "run_stage1b" : "skip_stage1b_preserve_structure",
              fallbackReason,
              fallbackSource,
              detectorLatencyMs,
              stage1BForcedByFallback,
              userGoal,
            }));
          }

          logger.info("DETECTOR_RESULT", jobLogContext(payload, {
            event: "DETECTOR_RESULT",
            detector: "furniture",
            detectorModel,
            detectorProvider,
            confidence: analysis?.confidence ?? null,
            anchorDetected: analysis ? anchorDetected : null,
            hasClutter: analysis ? hasClutter : null,
            roomState,
            anchors: movableAnchors,
            movableFurnitureDetected: analysis ? movableFurnitureDetected : null,
            hasBuiltInFixtures: analysis ? hasBuiltInFixtures : null,
            builtInFixtureTypes: analysis ? builtInFixtureTypes : [],
            gateDecision: gateDecision?.decision || "needs_declutter_light",
            gateReason: routingDecisionSource,
            minorPortableClutterOnly: gateDecision?.minorPortableClutterOnly === true,
            finalSkipStage1B: skipStage1B,
          }));

          logger.info("ROUTING_DECISION_SOURCE", jobLogContext(payload, {
            event: "ROUTING_DECISION_SOURCE",
            source: routingDecisionSource,
            confidence: analysis?.confidence ?? null,
            finalSkipStage1B: skipStage1B,
            stage1BRequired,
          }));

          logger.info("INTERIOR_FURNITURE_ANALYSIS", jobLogContext(payload, {
            event: "INTERIOR_FURNITURE_ANALYSIS",
            anchorCount,
            totalFurniture,
            excessFurnitureCount,
            anchorDetected,
            hasClutter: detectorFallback ? null : hasClutter,
            roomState,
            anchors: movableAnchors,
            movableFurnitureDetected: detectorFallback ? null : movableFurnitureDetected,
            hasBuiltInFixtures: detectorFallback ? null : hasBuiltInFixtures,
            builtInFixtureTypes: detectorFallback ? [] : builtInFixtureTypes,
            skipStage1B,
            detectorFallback,
          }));

          routingSnapshot = {
            authority: "gemini",
            localEmpty: false,
            geminiHasFurniture: detectorFallback ? null : anchorDetected,
            geminiConfidence: analysis && typeof analysis.confidence === "number" ? analysis.confidence : null,
            roomState: detectorFallback ? null : roomState,
            hasClutter: detectorFallback ? null : hasClutter,
            directRefreshEligible: detectorFallback ? null : gateDecision?.directRefreshEligible === true,
            hasPrimaryAnchor: detectorFallback ? null : gateDecision?.hasPrimaryAnchor === true,
            excessFurnitureCount,
            skipStage1B,
            stage1BSkippedByDesign: skipStage1B,
            declutterMode: resolvedDeclutterMode,
            stage1BRequired,
            stage1BMode: resolvedDeclutterMode,
            stage2Mode: resolvedStage2Mode,
            sourceStagePolicy,
            allowStage1AFallback: !stage1BRequired,
          };

          nLog(
            `[ROUTING] authority=gemini | localEmpty=false | hasFurniture=${routingSnapshot.geminiHasFurniture === true} | confidence=${routingSnapshot.geminiConfidence === null ? "null" : routingSnapshot.geminiConfidence.toFixed(2)} | hasClutter=${routingSnapshot.hasClutter === true} | skipStage1B=${routingSnapshot.skipStage1B === true} | stage1BRequired=${routingSnapshot.stage1BRequired}`
          );
        }

        const existingDurableMeta = await getJobMetadata(payload.jobId);
        const durableMetaWithSnapshot = {
          ...(existingDurableMeta || {}),
          routingSnapshot,
        } as JobOwnershipMetadata & { routingSnapshot: RoutingSnapshot };

        await Promise.all([
          updateJob(payload.jobId, {
            metadata: durableMetaWithSnapshot,
            meta: {
              ...(sceneLabel ? { ...sceneMeta } : {}),
              furnishedGateResolved: true,
              furnishedGate: {
                enabled: true,
                furnished: routingSnapshot.geminiHasFurniture === true,
                source: routingSnapshot.authority,
                escalated: routingSnapshot.authority === "gemini",
                stage1BRan: routingSnapshot.stage1BRequired,
                stage1BSkippedByDesign: routingSnapshot.stage1BSkippedByDesign === true,
                hasVirtualStage,
                isStage2Only,
                gateDecision: routingSnapshot.roomState === "FURNISHED_TIDY"
                  ? "furnished_refresh"
                  : routingSnapshot.roomState === "FURNISHED_CLUTTERED"
                    ? "needs_declutter_light"
                    : "empty_full_stage",
                gateReason: routingSnapshot.authority,
              },
              routingSnapshot,
            },
          }),
          saveJobMetadata(durableMetaWithSnapshot, JOB_META_TTL_PROCESSING_SECONDS),
        ]);
      }

      frozenRoutingSnapshot = routingSnapshot;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // OPTIMIZED 1A: declutter-only (no Stage 2) + high-confidence empty room.
    // ─────────────────────────────────────────────────────────────────────────
    // Guard: Stage 2 requests MUST NOT enter this path — they proceed to
    //        Stage 2 FROM_EMPTY via the normal routing dispatch below.
    // Confidence gate: only fires when detector is definitively certain:
    //   • localEmptyBypass authority  (fast pixel-level empty check)
    //   • OR Gemini authority with geminiHasFurniture === false AND confidence ≥ 0.85
    // Borderline / fallback / ambiguous results fall through to Stage 1B (safe default).
    if (
      !stage2Requested &&
      stage1BRequestedByUser &&
      isInteriorScene &&
      routingSnapshot
    ) {
      const isHighConfidenceEmpty =
        (routingSnapshot.authority === "localEmptyBypass" && routingSnapshot.localEmpty === true) ||
        (routingSnapshot.authority === "gemini" &&
          routingSnapshot.geminiHasFurniture === false &&
          typeof routingSnapshot.geminiConfidence === "number" &&
          routingSnapshot.geminiConfidence >= 0.85);

      if (isHighConfidenceEmpty) {
        nLog("[ROUTING_DECISION]", {
          jobId: payload.jobId,
          path: "1A",
          reason: "detector_no_furniture",
          terminalReason: "detector_no_furniture",
          completionType: "optimized_1a_success",
          authority: routingSnapshot.authority,
          geminiConfidence: routingSnapshot.geminiConfidence,
        });

        stage12Success = true;

        let opt1AResultUrl = pub1AUrl;
        if (!opt1AResultUrl) {
          const optPub = await publishWithOptionalBlackEdgeGuard(path1A, "optimized-1a-final");
          opt1AResultUrl = optPub.url;
          pub1AUrl = opt1AResultUrl;
        }

        if (await checkStage2AlreadyFinal(payload.jobId, "optimized_1a_no_furniture")) {
          return;
        }

        const opt1AJob = await getJob(payload.jobId);
        const opt1AGuard = canMarkJobComplete(opt1AJob as any, null, {
          outputUrl: opt1AResultUrl,
          finalStageRan: "1A",
          expectedFinalStage: "1A",
        });
        logCompletionGuard(payload.jobId, opt1AGuard);
        if (!opt1AGuard.ok) {
          await safeWriteJobStatus(payload.jobId, { status: "failed", errorMessage: `completion_guard_block: ${opt1AGuard.reason}` }, "completion_guard_block");
          return;
        }

        await safeWriteJobStatus(payload.jobId, {
          status: "complete",
          success: true,
          completed: true,
          currentStage: "finalizing",
          finalStage: "1A",
          resultStage: "1A",
          stageCompleted: "1A",
          originalUrl: publishedOriginal?.url,
          finalOutputUrl: opt1AResultUrl,
          resultUrl: opt1AResultUrl,
          imageUrl: opt1AResultUrl,
          stageUrls: {
            "1A": opt1AResultUrl ?? null,
            "1B": null,
            "2": null,
          },
          stageOutputs: {
            "1A": path1A,
          },
          meta: {
            ...sceneMeta,
            routingSnapshot,
            stage2Skipped: true,
            stage2SkipReason: "detector_no_furniture",
            stageCompleted: "1A",
            terminalReason: "detector_no_furniture",
            completionType: "optimized_1a_success",
          },
        }, "optimized_1a_success_complete");

        const isEnhancementJobOpt = (payload as any).type === "enhance";
        const isFreeManualRetryOpt = (payload as any).retryType === "manual_retry";
        try {
          const agencyId = (payload as any).agencyId || null;
          const imagesUsed = !isFreeManualRetryOpt && isEnhancementJobOpt ? 1 : 0;
          await recordEnhanceBundleUsage(payload, imagesUsed, agencyId);
        } catch (usageErr) {
          nLog("[USAGE] Failed to record usage for optimized-1a completion (non-blocking):", (usageErr as any)?.message || usageErr);
        }

        try {
          await finalizeReservationFromWorker({
            jobId: payload.jobId,
            stage12Success: true,
            stage2Success: false,
            actualCharge: !isFreeManualRetryOpt && isEnhancementJobOpt ? 1 : 0,
          });
        } catch (billingErr) {
          nLog("[BILLING] Failed to finalize reservation for optimized-1a completion (non-blocking):", (billingErr as any)?.message || billingErr);
        }

        if (!isFreeManualRetryOpt && isEnhancementJobOpt) {
          try {
            await finalizeImageChargeFromWorker({
              jobId: payload.jobId,
              stage1ASuccess: true,
              stage1BSuccess: false,
              stage2Success: false,
              sceneType: sceneLabel || "interior",
              completionType: "optimized_1a_success",
              finalDeliveredStage: "1A",
              requestedBeyond1A: true,
              stage1BUserSelected: true,
              geminiHasFurniture: routingSnapshot.geminiHasFurniture ?? undefined,
            });
          } catch (chargeErr) {
            nLog("[BILLING] Failed to finalize charge for optimized-1a completion (non-blocking):", (chargeErr as any)?.message || chargeErr);
          }
        }

        if (payload.agencyId && opt1AResultUrl) {
          const auditRefOpt = generateAuditRef();
          const traceIdOpt = generateTraceId(payload.jobId);
          const enhancedKeyOpt = extractStorageKeyFromUrl(opt1AResultUrl);
          const thumbnailOpt = await resolveGalleryThumbnailDerivative({
            sourcePath: path1A,
            published: { url: opt1AResultUrl, kind: "s3", key: enhancedKeyOpt || undefined },
            context: "optimized-1A",
          });
          recordEnhancedImageHistory({
            agencyId: payload.agencyId,
            userId: payload.userId,
            jobId: payload.jobId,
            propertyId: (payload as any).propertyId || null,
            parentImageId: (payload as any).galleryParentImageId || null,
            source: 'stage2',
            stagesCompleted: ['1A'],
            completionType: 'optimized_1a_success',
            publicUrl: opt1AResultUrl,
            thumbnailUrl: thumbnailOpt.thumbnailUrl,
            originalUrl: publishedOriginal?.url || (payload as any).remoteOriginalUrl || null,
            originalS3Key: extractStorageKeyFromUrl((payload as any).remoteOriginalUrl || publishedOriginal?.url || null),
            enhancedS3Key: enhancedKeyOpt,
            thumbS3Key: thumbnailOpt.thumbS3Key,
            auditRef: auditRefOpt,
            traceId: traceIdOpt,
          }).catch((err) => {
            nLog(`[enhanced-images] Failed to record optimized-1a image: ${err}`);
          });
        }

        return;
      }
    }

    if (isExteriorScene) {
      const hasClutter = routingSnapshot.stage1BRequired === true;

      payload.options.declutter = hasClutter;
      (payload.options as any).declutterMode = hasClutter ? "light" : null;
      declutterMode = hasClutter ? "light" : null;
      payload.options.virtualStage = false;
      (payload.options as any).stage2Mode = null;
      (payload.options as any).stage2Variant = null;
      (payload.options as any).stagingPreference = null;

      nLog("[EXTERIOR_ROUTING]", {
        jobId: payload.jobId,
        clutterDetected: hasClutter,
        stage1B: hasClutter,
        stage2: false,
      });
      nLog("[ROUTING_DECISION]", {
        jobId: payload.jobId,
        path: hasClutter ? "1A->1B(exterior_declutter)" : "1A",
        reason: `${routingSnapshot.authority}+exterior_clutter_only`,
      });
    } else if (routingSnapshot.stage1BMode === "stage-ready") {
      const anchorDetected = routingSnapshot.geminiHasFurniture === true;
      const hasClutter = routingSnapshot.hasClutter === true;
      const excessFurnitureCount = typeof routingSnapshot.excessFurnitureCount === "number"
        ? Math.max(0, routingSnapshot.excessFurnitureCount)
        : null;
      const skipStage1BByDesign = routingSnapshot.skipStage1B === true || routingSnapshot.stage1BRequired !== true;

      if (skipStage1BByDesign) {
        nLog("[ROUTING_OVERRIDE] Furnished gate resolved to refresh — skipping Stage1B and using the precomputed Stage 2 refresh contract", {
          jobId: payload.jobId,
          originalUserDeclutter,
          skipStage1BByDesign,
          anchorDetected,
          hasClutter,
          excessFurnitureCount,
          hasFurniture: routingSnapshot.geminiHasFurniture,
          stage2Mode: routingSnapshot.stage2Mode,
          sourceStagePolicy: routingSnapshot.sourceStagePolicy,
        });
        nLog("[ROUTING_DECISION]", {
          jobId: payload.jobId,
          path: "1A->2(refresh)",
          reason: `${routingSnapshot.authority}+stage_ready_refresh_override`,
        });
      } else {
        nLog("[ROUTING_OVERRIDE] Furniture detected — Stage1B is required before Stage2 refresh", {
          jobId: payload.jobId,
          originalUserDeclutter,
          hasFurniture: routingSnapshot.geminiHasFurniture,
          hasClutter,
          excessFurnitureCount,
          stage1BMode: routingSnapshot.stage1BMode,
        });
        nLog("[ROUTING_DECISION]", {
          jobId: payload.jobId,
          path: "1A->1B->2(refresh)",
          reason: routingSnapshot.authority,
        });
      }
    } else if (routingSnapshot.stage1BMode === "light") {
      nLog("[ROUTING_DECISION]", {
        jobId: payload.jobId,
        path: routingSnapshot.stage2Mode === "FROM_EMPTY" ? "1A->1B(light)->2(full)" : "1A->1B(light)->2(refresh)",
        reason: routingSnapshot.authority,
      });
    } else {
      nLog("[ROUTING_DECISION]", {
        jobId: payload.jobId,
        path: "1A->2(full)",
        reason: routingSnapshot.authority,
      });
    }
  }

  if (!frozenRoutingSnapshot) {
    const inferredDeclutterMode: "light" | "stage-ready" | null =
      declutterMode === "light" || declutterMode === "stage-ready"
        ? declutterMode
        : null;
    const inferredSnapshot: RoutingSnapshot = {
      authority: "localEmptyBypass",
      localEmpty: false,
      geminiHasFurniture: null,
      geminiConfidence: null,
      hasClutter: null,
      skipStage1B: false,
      declutterMode: inferredDeclutterMode,
      stage1BRequired: inferredDeclutterMode !== null,
    };

    const existingDurableMeta = await getJobMetadata(payload.jobId);
    const durableMetaWithSnapshot = {
      ...(existingDurableMeta || {}),
      routingSnapshot: inferredSnapshot,
    } as JobOwnershipMetadata & { routingSnapshot: RoutingSnapshot };

    await Promise.all([
      updateJob(payload.jobId, {
        metadata: durableMetaWithSnapshot,
        meta: {
          ...(sceneLabel ? { ...sceneMeta } : {}),
          routingSnapshot: inferredSnapshot,
        },
      }),
      saveJobMetadata(durableMetaWithSnapshot, JOB_META_TTL_PROCESSING_SECONDS),
    ]);

    frozenRoutingSnapshot = inferredSnapshot;
  }

  const resolvedDeclutterMode: "light" | "stage-ready" | null =
    declutterMode === "light" || declutterMode === "stage-ready"
      ? declutterMode
      : null;
  const stage1BRequired = frozenRoutingSnapshot.stage1BRequired === true;
  const skipStage1B = frozenRoutingSnapshot.skipStage1B === true;

  nLog(`[WORKER] Checking Stage 1B: payload.options.declutter=${payload.options.declutter}`);
  nLog(`[WORKER] Stage 1B virtualStage: ${payload.options.virtualStage}`);
  nLog(`[WORKER] Stage 1B skipStage1B=${skipStage1B}`);

  if (skipStage1B) {
    if (isExteriorScene && frozenRoutingSnapshot.authority === "exteriorClutter") {
      nLog("[EXTERIOR_DECLUTTER_SKIPPED]", {
        jobId: payload.jobId,
        reason: frozenRoutingSnapshot.exteriorFallbackUsed ? "heuristic_no_clutter" : "detector_no_clutter",
        detectionStatus: frozenRoutingSnapshot.exteriorDetectionStatus ?? null,
        stage1BRequired,
        skipStage1B,
      });
    } else {
      nLog("[STAGE1B_BYPASSED]", {
        jobId: payload.jobId,
        reason: "anchor_detected_no_clutter",
        stage1BRequired,
        skipStage1B,
      });
    }
  } else if (!stage1BRequired) {
    nLog(`[WORKER] ❌ Stage 1B DISABLED — declutterMode is null, skipping`);
  } else {
    nLog(`[WORKER] Stage 1B declutterMode from payload: ${declutterMode || 'null'}`);
    // Stage 1B hard-entry starts here only when not bypassed.
    const t1B = Date.now();
    logger.info("STAGE_ENTER", jobLogContext(payload, {
      event: "STAGE_ENTER",
      stage: "Stage1B",
    }));
    timestamps.stage1BStart = t1B; // FIX 6: Track Stage 1B start
    await safeWriteJobStatus(
      payload.jobId,
      {
        status: "processing",
        currentStage: "STAGE_1B",
        stage: "1B",
        progress: 50,
      },
      "stage1b_start"
    );

    // ═══ STAGE 1B INPUT LINEAGE GUARD ═══
    if (!stageLineage.stage1A.committed) {
      nLog("[STAGE1B_FAIL_NO_FALLBACK_TO_1A]", {
        jobId: payload.jobId,
        reason: "stage1A_not_committed",
        stage1AOutput: stageLineage.stage1A.output,
      });
      logJobErrorAndThrow(payload, "Stage 1A output not committed before Stage 1B start", {
        stage: "Stage1B",
      });
    }
    stageLineage.stage1B.input = stageLineage.stage1A.output;
    logStageInput("1B", "1A", stageLineage.stage1A.output!);

    // ✅ VALIDATE MODE
    if (declutterMode !== "light" && declutterMode !== "stage-ready") {
      const errMsg = `Invalid declutterMode: "${declutterMode}". Must be "light" or "stage-ready"`;
      console.error(`❌ ${errMsg}`);
      console.error(`Payload options:`, JSON.stringify(payload.options, null, 2));
      await safeWriteJobStatus(
        payload.jobId,
        {
          status: "failed",
          errorMessage: errMsg,
          error: errMsg,
          meta: { ...sceneMeta },
        },
        "invalid_declutter_mode"
      );
      logJobErrorAndThrow(payload, errMsg, {
        stage: "Stage1B",
      });
    }

    nLog(`[WORKER] ✅ Stage 1B ENABLED - mode: ${declutterMode}`);
    nLog(`[WORKER] Mode explanation: ${declutterMode === "light" ? "Light declutter (remove clutter, preserve furniture)" : "Structured retain declutter (preserve anchors, remove secondary items)"}`);
    nLog(`[WORKER] virtualStage setting: ${payload.options.virtualStage}`);
    const stage1BPolicyMode: Stage1BPolicyMode =
      declutterMode === "light" ? "DECLUTTER" : "FULL_FURNITURE_REMOVAL";
    nLog(`[STAGE1B_POLICY_ROUTE] mode=${declutterMode} policyMode=${stage1BPolicyMode}`);
    
    // 📊 STRUCTURED ROUTING LOG
    nLog(`[PIPELINE_ROUTING] Image routing decision:`, {
      roomType: canonicalRoomType,
      isMultiRoom: forceLightRoomTypes.has(canonicalRoomType),
      declutterMode,
      virtualStage: payload.options.virtualStage,
      expectedStage2Mode: payload.options.virtualStage ? "refresh" : "none"
    });

    let attempt = 0;
    const maxAttempts = Math.max(1, Number(process.env.STAGE1B_MAX_ATTEMPTS ?? 2));
    stage1BDeclutterReasons = [];
    stage1BDeclutterResult = undefined;

    while (attempt < maxAttempts) {
      if (await stopIfCancelled("stage1b_retry_loop")) return;
      if (Date.now() - t1B > MAX_STAGE_RUNTIME_MS) {
        logEvent("SYSTEM_ERROR", { jobId: payload.jobId, stage: "1B", kind: "timeout", elapsedMs: Date.now() - t1B });
        const latestJob = await getJob(payload.jobId);
        if (isTerminalStatus(latestJob?.status)) {
          nLog(`[FINAL_STATUS_GUARD] Skipping late Stage 1B timeout fallback`, {
            jobId: payload.jobId,
            stage: "1B",
            status: latestJob?.status,
          });
          return;
        }

        await completePartialJobWithSummary({
          jobId: payload.jobId,
          triggerStage: "1B",
          finalStage: "1A",
          finalPath: path1A,
          pub1AUrl,
          pub1BUrl,
          sceneMeta,
          userMessage: "We enhanced your image but could not safely declutter it.",
          reason: "stage1b_runtime_exceeded",
          stageOutputs: { "1A": path1A },
          billingContext: {
            payload,
            sceneType: sceneLabel || "interior",
            stage1BUserSelected: originalUserDeclutter,
            geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
          },
        });
        return;
      }

      nLog(`[STAGE1B_ATTEMPT] attempt=${attempt} max=${maxAttempts}`);
      // Sampling is set inside runStage1B (low temperature, lower again on a
      // retry). The worker used to override it with temperature 33, which
      // Gemini rejects (valid range 0-2): every light declutter failed and
      // published a blurred copy of the 1A image (Oct 2026, 33 Golf Rd).
      let candidate: string;
      try {
      candidate = await withMemoryPhase(
        "stage1b_generation_attempt",
        { attempt: attempt + 1, declutterMode },
        () => runStage1B(path1A, {
          replaceSky: exteriorLightingDecision?.shouldReplaceSky === true,
          sceneType: sceneLabel,
          roomType: payload.options.roomType,
          declutterMode,
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          canonicalPath: jobContext.canonicalPath,
          baseArtifacts: jobContext.baseArtifacts,
          curtainRailLikely: jobContext.curtainRailLikely,
          jobDeclutterIntensity: jobContext.jobDeclutterIntensity,
          jobSampling: jobContext.jobSampling,
        })
      );
      } catch (err: any) {
        // Gemini could not declutter (after its own retries and fallback
        // model). Deliver the enhanced image and say so — never a copy of
        // the 1A image presented as decluttered.
        nLog(`[STAGE1B_GENERATION_FAILED] jobId=${payload.jobId} attempt=${attempt} error=${String(err?.message || err).slice(0, 300)}`);
        const latestJob = await getJob(payload.jobId);
        if (isTerminalStatus(latestJob?.status)) return;
        await completePartialJobWithSummary({
          jobId: payload.jobId,
          triggerStage: "1B",
          finalStage: "1A",
          finalPath: path1A,
          pub1AUrl,
          pub1BUrl,
          sceneMeta,
          userMessage: "We enhanced your image but could not declutter it.",
          reason: "stage1b_generation_failed",
          stageOutputs: { "1A": path1A },
          billingContext: {
            payload,
            sceneType: sceneLabel || "interior",
            stage1BUserSelected: originalUserDeclutter,
            geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
          },
        });
        return;
      }
      await consumeManualRetryAttemptIfNeeded("stage1b", true);

      nLog(`[VALIDATOR_INPUT] stage=1B attempt=${attempt} using=${candidate}`);
      const stage1BOutputCheck = checkStageOutput(candidate, "1B", payload.jobId);
      if (!stage1BOutputCheck.readable) {
        nLog(`[worker] Stage output missing/unreadable before validation — marking failed`, { jobId: payload.jobId, stage: "1B", path: candidate });
        logJobErrorAndThrow(payload, "missing_stage_output", {
          stage: "Stage1B",
        });
      }

      const stage1BAttemptNo = attempt + 1;
      const stage1BSigned = await captureSignedStageOutput("1B", stage1BAttemptNo, candidate);
      let stage1BOutputCorrupt = false;
      let stage1BOutputAvgStdDev: number | null = null;
      let stage1BOutputBlankLike = false;
      let stage1BOutputMaxRange: number | null = null;
      try {
        const outputStats = fs.statSync(candidate);
        const outputSharp = sharp(candidate);
        const outputMeta = await outputSharp.metadata();
        const outputSignalStats = await outputSharp.stats();
        const hasValidDims =
          Number.isFinite(outputMeta?.width) && Number.isFinite(outputMeta?.height) &&
          Number(outputMeta.width) > 0 && Number(outputMeta.height) > 0;
        const channelStdDevs = (outputSignalStats?.channels || [])
          .map((c: any) => Number(c?.stdev))
          .filter((v: number) => Number.isFinite(v));
        const channelRanges = (outputSignalStats?.channels || [])
          .map((c: any) => Number(c?.max) - Number(c?.min))
          .filter((v: number) => Number.isFinite(v));
        stage1BOutputAvgStdDev = channelStdDevs.length > 0
          ? channelStdDevs.reduce((acc: number, v: number) => acc + v, 0) / channelStdDevs.length
          : null;
        stage1BOutputMaxRange = channelRanges.length > 0
          ? Math.max(...channelRanges)
          : null;
        stage1BOutputBlankLike =
          Number.isFinite(stage1BOutputAvgStdDev) &&
          Number.isFinite(stage1BOutputMaxRange) &&
          Number(stage1BOutputAvgStdDev) <= STAGE1B_BLANK_STDDEV_MAX &&
          Number(stage1BOutputMaxRange) <= STAGE1B_BLANK_RANGE_MAX;

        stage1BOutputCorrupt = !(outputStats.size > 0 && hasValidDims) || stage1BOutputBlankLike;
      } catch {
        stage1BOutputCorrupt = true;
      }
      nLog("[STAGE1B_OUTPUT_INTEGRITY]", {
        jobId: payload.jobId,
        attempt: stage1BAttemptNo,
        corrupt: stage1BOutputCorrupt,
        blankLike: stage1BOutputBlankLike,
        avgStdDev: stage1BOutputAvgStdDev,
        maxRange: stage1BOutputMaxRange,
        blankStdDevMax: STAGE1B_BLANK_STDDEV_MAX,
        blankRangeMax: STAGE1B_BLANK_RANGE_MAX,
      });

      const wallDelta = LOCAL_VALIDATORS_FULL
        ? await detectWallPlaneExpansion(path1A, candidate)
        : {
            baselineArea: 0,
            candidateArea: 0,
            deltaRatio: 0,
            newWallRatio: 0,
            planeExpansionRatio: 0,
            hardFail: false,
          };
      nLog(
        `[STAGE1B_WALL_DELTA] baselineArea=${wallDelta.baselineArea} candidateArea=${wallDelta.candidateArea} deltaRatio=${wallDelta.deltaRatio.toFixed(4)} newWallRatio=${wallDelta.newWallRatio.toFixed(4)}`
      );

      const stage1BSemanticSignals = LOCAL_VALIDATORS_FULL
        ? await runSemanticStructureValidator({
            originalImagePath: path1A,
            enhancedImagePath: candidate,
            scene: sceneLabel === "exterior" ? "exterior" : "interior",
            mode: "log",
          })
        : null;

      const stage1BMaskedEdgeResult = LOCAL_VALIDATORS_FULL
        ? await runMaskedEdgeValidator({
            originalImagePath: path1A,
            enhancedImagePath: candidate,
            scene: sceneLabel === "exterior" ? "exterior" : "interior",
            mode: "log",
            jobId: payload.jobId,
          })
        : null;
      if (!LOCAL_VALIDATORS_FULL) {
        nLog("[LOCAL_VALIDATOR_TIER] FULL-only Stage1B wall/semantic/masked validators skipped", {
          jobId: payload.jobId,
          tier: LOCAL_VALIDATOR_TIER,
          stage: "1B",
          attempt: stage1BAttemptNo,
        });
      }
      const stage1BMaskedDriftPct = Number(((stage1BMaskedEdgeResult?.maskedEdgeDrift ?? 0) * 100).toFixed(2));
      const stage1BMaskedOpeningsDeltaTotal =
        (stage1BMaskedEdgeResult?.createdOpenings ?? 0) +
        (stage1BMaskedEdgeResult?.closedOpenings ?? 0);

      const stage1BOpeningsBefore =
        (stage1BSemanticSignals?.windows?.before ?? 0) +
        (stage1BSemanticSignals?.doors?.before ?? 0);
      const stage1BOpeningsAfter =
        (stage1BSemanticSignals?.windows?.after ?? 0) +
        (stage1BSemanticSignals?.doors?.after ?? 0);
      const openingCountDelta = stage1BOpeningsAfter - stage1BOpeningsBefore;
      const openingDeltaAbs = Math.abs(openingCountDelta);
      const openingRemovalDetectedForEvidence =
        openingCountDelta <= -STAGE1B_OPENING_DELTA_STRUCTURAL_THRESHOLD;

      // Subtractive mode safety: new large flat wall patches are suspicious
      const suspiciousWallExpansion =
        !!wallDelta?.planeExpansionRatio &&
        wallDelta.planeExpansionRatio > 0.15; // keep threshold conservative

      const stage1BStructuralSignalPresent = hasStage1BStructuralSignal({
        newWallRatio: wallDelta.newWallRatio,
        suspiciousWallExpansion,
        openingCountDelta,
      });
      const stage1BMinorReconstructionSignal = isStage1BMinorReconstructionSignal({
        newWallRatio: wallDelta.newWallRatio,
        suspiciousWallExpansion,
        openingCountDelta,
      });

      const stage1BStructuralEvidence: ValidationEvidence = {
        jobId: payload.jobId,
        stage: "1B",
        roomType: payload.options.roomType,
        ssim: 1,
        ssimThreshold: 0,
        ssimPassed: true,
        openings: {
          windowsBefore: stage1BSemanticSignals?.windows?.before ?? 0,
          windowsAfter: stage1BSemanticSignals?.windows?.after ?? 0,
          doorsBefore: stage1BSemanticSignals?.doors?.before ?? 0,
          doorsAfter: stage1BSemanticSignals?.doors?.after ?? 0,
        },
        drift: {
          wallPercent: (stage1BSemanticSignals?.walls?.driftRatio ?? 0) * 100,
          maskedEdgePercent: stage1BMaskedDriftPct,
          angleDegrees: 0,
        },
        anchorChecks: {
          islandChanged: false,
          hvacChanged: false,
          cabinetryChanged: false,
          lightingChanged: false,
        },
        geometryProfile: "SOFT",
        localFlags: [
          ...(openingRemovalDetectedForEvidence ? ["opening_removal_detected"] : []),
          ...(wallDelta.newWallRatio > STAGE1B_NEW_WALL_RATIO_STRUCTURAL_THRESHOLD
            ? ["new_wall_ratio_gt_0_01"]
            : []),
          ...(suspiciousWallExpansion ? ["suspicious_wall_expansion"] : []),
        ],
        unifiedScore: 1,
        unifiedPassed: true,
      };

      const stage1BEvidenceInjected =
        isEvidenceGatingEnabledForJob(payload.jobId) &&
        stage1BStructuralSignalPresent;

      const stage1BRiskClassification = classifyRisk(stage1BStructuralEvidence);

      if (VALIDATOR_AUDIT_ENABLED) {
        const auditEscalationReasons: string[] = [];
        if (openingRemovalDetectedForEvidence) auditEscalationReasons.push("opening_removal_detected");
        if (suspiciousWallExpansion) auditEscalationReasons.push("suspicious_wall_expansion");
        if (openingDeltaAbs >= STAGE1B_OPENING_DELTA_STRUCTURAL_THRESHOLD) {
          auditEscalationReasons.push(`opening_count_delta=${openingCountDelta}`);
        }
        console.log(`[VALIDATOR AUDIT]\nJob: ${payload.jobId}\nImage: ${payload.imageId || "unknown"}\nStage: 1B\nAttempt: ${stage1BAttemptNo}\n\nLocal validator metrics:\nWallDeltaRatio: ${wallDelta.deltaRatio.toFixed(4)}\nNewWallRatio: ${wallDelta.newWallRatio.toFixed(4)}\nPlaneExpansionRatio: ${wallDelta.planeExpansionRatio.toFixed(4)}\nWindowsBefore: ${stage1BStructuralEvidence.openings.windowsBefore}\nWindowsAfter: ${stage1BStructuralEvidence.openings.windowsAfter}\nDoorsBefore: ${stage1BStructuralEvidence.openings.doorsBefore}\nDoorsAfter: ${stage1BStructuralEvidence.openings.doorsAfter}\nOpeningCountDelta: ${openingCountDelta}\nWallDriftPct: ${stage1BStructuralEvidence.drift.wallPercent.toFixed(2)}\n\nSeverity: ${stage1BRiskClassification.level}\nHardFail: ${wallDelta.hardFail}\n\nEscalated to Gemini: YES\nReason: stage1b_structural_validation + ${auditEscalationReasons.length ? auditEscalationReasons.join(", ") : "policy_always"}`);
      }

      nLog("[STAGE1B_EVIDENCE_INJECTION]", {
        jobId: payload.jobId,
        injected: stage1BEvidenceInjected,
        openingRemovalDetected: openingRemovalDetectedForEvidence,
        suspiciousWallExpansion,
        openingCountDelta,
      });

      const stage1BSemanticWallDriftPct = (stage1BSemanticSignals?.walls?.driftRatio ?? 0) * 100;
      const stage1BStructuralDeviationDeg = Number(stage1BStructuralEvidence?.drift?.angleDegrees ?? 0);
      const stage1BSemanticConsensus = {
        windowsStatus: stage1BOpeningsBefore !== stage1BOpeningsAfter ? "FAIL" : "PASS",
        wallDriftStatus: (stage1BSemanticSignals?.walls?.driftRatio ?? 0) >= 0.12 ? "FAIL" : "PASS",
      };
      const stage1BMaskedConsensus = {
        maskedDriftStatus: (stage1BMaskedEdgeResult?.maskedEdgeDrift ?? 0) > 0.18 ? "FAIL" : "PASS",
        openingsStatus: stage1BMaskedOpeningsDeltaTotal > 0 ? "FAIL" : "PASS",
      };
      const stage1BCompositeEvaluation = evaluateCompositeLocalValidator({
        structuralDeviationDeg: Number.isFinite(stage1BStructuralDeviationDeg)
          ? stage1BStructuralDeviationDeg
          : null,
        maskedDriftPct: stage1BMaskedDriftPct,
        semanticWallDriftPct: stage1BSemanticWallDriftPct,
        semanticOpeningsDeltaTotal: openingCountDelta,
        maskedOpeningsDeltaTotal: stage1BMaskedOpeningsDeltaTotal,
      });
      const stage1BConsensusClassification = classifyStructuralConsensusCase({
        stage: "1B",
        validationMode: "FULL_STAGE_ONLY",
        jobId: payload.jobId,
        semantic: stage1BSemanticConsensus,
        masked: stage1BMaskedConsensus,
        composite: {
          decision: stage1BCompositeEvaluation.failed === true ? "FAIL" : "PASS",
        },
      });

      let structureResult: Awaited<ReturnType<typeof validateStage1BStructure>>;
      if (stage1BMinorReconstructionSignal) {
        nLog("[STAGE1B_GEMINI_ESCALATION_SKIPPED]", {
          reason: "minor_surface_reconstruction",
          openingCountDelta,
          newWallRatio: wallDelta.newWallRatio,
          suspiciousWallExpansion,
        });
        structureResult = {
          hardFail: false,
          category: "structure",
          reasons: ["stage1b_minor_reconstruction_warning"],
          confidence: 0,
          violationType: "other",
          builtInDetected: false,
          structuralAnchorCount: 0,
          openingChangeSignificant: false,
          openingToleranceReason: "opening_minor_drift",
        };
      } else {
        const stage1BGeminiConsensus = await runStage1BGeminiConsensus({
          beforeImage: path1A,
          afterImage: candidate,
          evidence: stage1BStructuralEvidence,
          derivedWarnings: stage1BConsensusClassification.derivedWarnings,
          imageId: payload.imageId,
          attempt: stage1BAttemptNo,
        });
        structureResult = stage1BGeminiConsensus.result;
        nLog("[STAGE1B_GEMINI_VALIDATOR_RESULTS]", {
          jobId: payload.jobId,
          attempt: stage1BAttemptNo,
          validator_results: stage1BGeminiConsensus.validatorResults,
          consensusMode: stage1BGeminiConsensus.consensusEnabled,
          derivedWarnings: stage1BGeminiConsensus.derivedWarnings,
          validatorConfidence: stage1BGeminiConsensus.validatorConfidence,
        });
      }
      nLog(
        `[STAGE1B_STRUCTURE_RESULT] hardFail=${structureResult.hardFail} violationType=${structureResult.violationType || "none"}`
      );

      if (VALIDATOR_AUDIT_ENABLED) {
        console.log(`[VALIDATOR AUDIT]\nJob: ${payload.jobId}\nImage: ${payload.imageId || "unknown"}\nStage: 1B\nAttempt: ${stage1BAttemptNo}\n\nGemini response:\nCategory: ${structureResult.category || "unknown"}\nViolationType: ${structureResult.violationType || "other"}\nConfidence: ${Number.isFinite(structureResult.confidence) ? structureResult.confidence : 0}\nHardFail: ${structureResult.hardFail}\nReasons: ${JSON.stringify(Array.isArray(structureResult.reasons) ? structureResult.reasons : [])}`);
      }

      let effectiveHardFail = false;
      let effectiveViolationType: string | undefined = undefined;
      let effectiveReasons: string[] = [];

      if (stage1BPolicyMode === "DECLUTTER") {
        const lightPolicyDecision = await evaluateStage1BLightPolicy({
          jobId: payload.jobId,
          imageId: payload.imageId,
          attemptNo: stage1BAttemptNo,
          path1A,
          candidate,
          stage1BStructuralDeviationDeg,
          structureResult,
          wallDelta,
          openingCountDelta,
          suspiciousWallExpansion,
          stage1BSemanticWallDriftPct,
          stage1BMaskedDriftPct,
          stage1BConsensusClassification,
          stage1BMinorReconstructionSignal,
        });
        effectiveHardFail = lightPolicyDecision.effectiveHardFail;
        effectiveViolationType = lightPolicyDecision.effectiveViolationType;
        effectiveReasons = lightPolicyDecision.effectiveReasons;
      } else {
        const fullPolicyDecision = await evaluateStage1BFullPolicy({
          jobId: payload.jobId,
          imageId: payload.imageId,
          attemptNo: stage1BAttemptNo,
          path1A,
          candidate,
          structuralBaseline,
          stage1BStructuralDeviationDeg,
          openingCountDelta,
          stage1BSemanticWallDriftPct,
          stage1BMaskedDriftPct,
          stage1BConsensusClassification,
          outputCorrupt: stage1BOutputCorrupt,
        });
        effectiveHardFail = fullPolicyDecision.effectiveHardFail;
        effectiveViolationType = fullPolicyDecision.effectiveViolationType;
        effectiveReasons = fullPolicyDecision.effectiveReasons;
      }

      if (wallDelta.hardFail) {
        nLog(`[STAGE1B_STRUCTURE_RESULT] hardFail=true violationType=wall_plane_expansion`);
      }

      let stage1BUnifiedGateResult: Awaited<ReturnType<typeof runStage1BUnifiedGate>> | null = null;
      if (!effectiveHardFail) {
        const stage1BValidationMode =
          stage1BPolicyMode === "DECLUTTER" ? "LIGHT_DECLUTTER" : "STRUCTURED_RETAIN";
        stage1BUnifiedGateResult = await runStage1BUnifiedGate({
          baselinePath: path1A,
          candidatePath: candidate,
          sceneType: sceneLabel === "exterior" ? "exterior" : "interior",
          roomType: payload.options.roomType,
          jobId: payload.jobId,
          imageId: payload.imageId,
          stagingStyle: payload.options.stagingStyle,
          stage1BValidationMode,
        });

        nLog("[STAGE1B_UNIFIED_GATE]", {
          jobId: payload.jobId,
          attempt: stage1BAttemptNo,
          passed: stage1BUnifiedGateResult.passed,
          hardFail: stage1BUnifiedGateResult.hardFail,
          issueType: stage1BUnifiedGateResult.issueType || null,
          durationMs: stage1BUnifiedGateResult.durationMs,
          reasons: stage1BUnifiedGateResult.reasons,
        });

        if (!stage1BUnifiedGateResult.passed) {
          const unifiedReason =
            stage1BUnifiedGateResult.reasons[0] ||
            (stage1BUnifiedGateResult.issueType ? `issue_type:${stage1BUnifiedGateResult.issueType}` : "unified_gate_failed");
          effectiveHardFail = true;
          effectiveViolationType = "stage1b_unified_failure";
          effectiveReasons = [
            ...effectiveReasons,
            `stage1b_unified_failure:${normalizeValidatorReason(unifiedReason)}`,
          ];
        }
      }

      if (VALIDATOR_AUDIT_ENABLED) {
        const finalDecision = effectiveHardFail ? "BLOCK" : "PASS";
        const finalReason = effectiveViolationType || "none";
        console.log(`[VALIDATOR AUDIT]\nJob: ${payload.jobId}\nImage: ${payload.imageId || "unknown"}\nStage: 1B\nAttempt: ${stage1BAttemptNo}\n\nFinal decision: ${finalDecision}\nFinal reason: ${finalReason}\nEffectiveHardFail: ${effectiveHardFail}`);
      }

      nLog("[STAGE1B_VALIDATOR_CALIBRATION]", {
        openingCountDelta,
        newWallRatio: Number(wallDelta.newWallRatio.toFixed(4)),
        suspiciousWallExpansion,
        hardFailDecision: effectiveHardFail,
        policyMode: stage1BPolicyMode,
      });

      mergeAttemptValidation("1B", stage1BAttemptNo, {
        local: {
          hardFail: effectiveHardFail,
          violationType: effectiveViolationType || null,
          reasons: effectiveReasons,
          wallDelta: {
            baselineArea: wallDelta.baselineArea,
            candidateArea: wallDelta.candidateArea,
            deltaRatio: wallDelta.deltaRatio,
            newWallRatio: wallDelta.newWallRatio,
            hardFail: wallDelta.hardFail,
          },
        },
        gemini: {
          category: structureResult.category,
          violationType: structureResult.violationType || null,
          hardFail: structureResult.hardFail === true,
          confidence: structureResult.confidence,
          builtInDetected: structureResult.builtInDetected ?? false,
          structuralAnchorCount: structureResult.structuralAnchorCount ?? 0,
          builtInLowConfidence: false,
          builtInDowngradeAllowed: false,
        },
        confirm: stage1BUnifiedGateResult
          ? {
              hardFail: !stage1BUnifiedGateResult.passed,
              issueType: stage1BUnifiedGateResult.issueType || null,
              reasons: stage1BUnifiedGateResult.reasons,
              confidence: stage1BUnifiedGateResult.result.score,
              source: "stage1b_unified_gate",
            } as any
          : null,
      });

      annotateAttemptSignedUrl("1B", stage1BAttemptNo, stage1BSigned);
      logEvent("VALIDATION_RESULT", {
        jobId: payload.jobId,
        stage: "1B",
        attempt: stage1BAttemptNo,
        localPass: !effectiveHardFail,
        geminiPass: structureResult.hardFail !== true,
        confirmPass: null,
        finalPass: !effectiveHardFail,
        violationType: effectiveViolationType || null,
        retriesRemaining: Math.max(0, maxAttempts - stage1BAttemptNo),
      });

      if (effectiveHardFail) {
        logger.error("VALIDATION_FAIL", jobLogContext(payload, {
          event: "VALIDATION_FAIL",
          stage: "Stage1B",
          validator: "gemini_semantic",
          reason: effectiveViolationType || "hard_fail",
          details: effectiveReasons,
        }));
        mergeAttemptValidation("1B", stage1BAttemptNo, {
          final: {
            result: "FAILED",
            finalHard: true,
            finalCategory: "structure",
            retryTriggered: attempt + 1 < maxAttempts,
            retriesExhausted: attempt + 1 >= maxAttempts,
            reason: effectiveViolationType || "structure_hard_fail",
          },
        });

        attempt += 1;
        if (attempt >= maxAttempts) {
          nLog(`[STAGE1B_FALLBACK] triggered after attempts exhausted`);
          logEvent("FATAL_RETRY_EXHAUSTION", {
            jobId: payload.jobId,
            stage: "1B",
            attempts: attempt,
            reason: effectiveViolationType || "structure_hard_fail",
          });
          const latestJob = await getJob(payload.jobId);
          if (isTerminalStatus(latestJob?.status)) {
            nLog(`[FINAL_STATUS_GUARD] Skipping late Stage 1B structure-exhausted fallback`, {
              jobId: payload.jobId,
              stage: "1B",
              status: latestJob?.status,
            });
            return;
          }

          // If we requested virtual stage, we gracefully break out and proceed to Stage 2 with path1A baseline
          if (payload.options.virtualStage) {
            nLog("[STAGE1B_FALLBACK] Exhausted retries. Proceeding to Stage 2 with Stage 1A baseline.");
            sceneMeta.stage1BAttempts = attempt;
            sceneMeta.structureHardFail = true;
            sceneMeta.structureViolationType = effectiveViolationType;
            sceneMeta.structureReasons = effectiveReasons;
            break;
          }

          // Otherwise it's a declutter-only request and we must gracefully end the job
          await completePartialJobWithSummary({
            jobId: payload.jobId,
            triggerStage: "1B",
            finalStage: "1A",
            finalPath: path1A,
            pub1AUrl,
            pub1BUrl,
            sceneMeta: {
              ...sceneMeta,
              stage1BAttempts: attempt,
              structureHardFail: true,
              structureViolationType: effectiveViolationType,
              structureReasons: effectiveReasons,
            },
            userMessage: "We enhanced your image but could not safely declutter it.",
            reason: "stage1b_structure_hardfail_exhausted",
            stageOutputs: { "1A": path1A },
            billingContext: {
              payload,
              sceneType: sceneLabel || "interior",
              stage1BUserSelected: originalUserDeclutter,
              geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
            },
          });
          return;
        }
        logEvent("STAGE_RETRY", {
          jobId: payload.jobId,
          stage: "1B",
          retry: attempt,
          retriesRemaining: Math.max(0, maxAttempts - attempt),
          reason: effectiveViolationType || "structure_hard_fail",
        });
        continue;
      }

      path1B = candidate;
      stage1BValidatedForCommit = true;
      stage1BStructuralSafe = true;
      mergeAttemptValidation("1B", stage1BAttemptNo, {
        final: {
          result: "PASSED",
          finalHard: false,
          finalCategory: "accept",
          retryTriggered: false,
          retriesExhausted: false,
        },
      });
      break;
    }

    if (!path1B || !stage1BValidatedForCommit) {
      nLog(`[STAGE1B_FALLBACK] triggered after attempts exhausted`);
      await completePartialJobWithSummary({
        jobId: payload.jobId,
        triggerStage: "1B",
        finalStage: "1A",
        finalPath: path1A,
        pub1AUrl,
        pub1BUrl,
        sceneMeta: { ...sceneMeta, stage1BAttempts: maxAttempts, structureHardFail: true },
        userMessage: "We enhanced your image but could not safely declutter it.",
        reason: "stage1b_structure_hardfail_exhausted",
        stageOutputs: { "1A": path1A },
        billingContext: {
          payload,
          sceneType: sceneLabel || "interior",
          stage1BUserSelected: originalUserDeclutter,
          geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
        },
      });
      return;
    }

    stage1BDeclutterResult = await estimateClutterHeuristic(path1B);
    stage1BDeclutterReasons = [
      `heuristic_score:${stage1BDeclutterResult.score.toFixed(3)}`,
      `heuristic_level:${stage1BDeclutterResult.level}`,
    ];
    nLog(
      `[STAGE1B_CLUTTER_HEURISTIC] score=${stage1BDeclutterResult.score.toFixed(3)} level=${stage1BDeclutterResult.level} blocking=false retry=false`
    );

    commitStageOutput("1B", path1B);
    await trackImageResource("stage:1B", path1B, "stage1b-output");
    (sceneMeta as any).stage1BMode = declutterMode;
    nLog(`[WORKER] ✅ Recorded stage1BMode in metadata: ${declutterMode}`);

    nLog(`[LOCAL_VALIDATE] stage=1B status=pass reasons=[]`);
    nLog(`[DECLUTTER_VALIDATE] stage=1B status=log-only reasons=${JSON.stringify(stage1BDeclutterReasons)}`);
    nLog(`[VALIDATE_FINAL] stage=1B decision=accept blockedBy=none override=false retries=${attempt}`);

    timings.stage1BMs = Date.now() - t1B;
    timestamps.stage1BEnd = Date.now(); // FIX 6: Track Stage 1B completion
    logger.info("STAGE_COMPLETE", jobLogContext(payload, {
      event: "STAGE_COMPLETE",
      stage: "Stage1B",
    }));
    
    // Track memory after Stage 1B
    updatePeakMemory(payload.jobId);
    if (isMemoryCritical()) {
      nLog(`[MEMORY] WARNING: Memory usage critical after Stage 1B - forcing garbage collection`);
      forceGC();
    }
    
    // ✅ FIX 3: Add updatedAt timestamp for stuck detection
    const now1B = new Date().toISOString();
    await safeWriteJobStatus(
      payload.jobId,
      {
        status: "processing",
        currentStage: "1B",
        progress: 60,
        stageUrls: { "1A": pub1AUrl ?? null, "1B": pub1BUrl ?? null },
        updatedAt: now1B,
        updated_at: now1B,
      },
      "stage1b_progress"
    );
    if (await isCancelled(payload.jobId)) {
      await safeWriteJobStatus(payload.jobId, { status: "cancelled", errorMessage: "cancelled" }, "cancel");
      return;
    }
  }

  // Record Stage 1B publish if it exists and is different from 1A
  // pub1BUrl already declared above; removed duplicate
  if (path1B && stage1BValidatedForCommit && path1B !== path1A) {
    // ═══ FINAL STATUS GUARD ═══
    const latestJob = await getJob(payload.jobId);
    if (isTerminalStatus(latestJob?.status)) {
      nLog(`[FINAL_STATUS_GUARD] Skipping late Stage 1B main publish`, {
        jobId: payload.jobId,
        stage: "1B",
        status: latestJob?.status
      });
      return;
    }

    try {
      nLog(`[STAGE1B_PUBLISH] starting jobId=${payload.jobId}`);
      const pub1B = await publishWithOptionalBlackEdgeGuard(path1B, "1B");
      pub1BUrl = pub1B.url;
      nLog(`[STAGE1B_PUBLISH] completed jobId=${payload.jobId} url=${pub1BUrl}`);
      await safeWriteJobStatus(
        payload.jobId,
        { status: "processing", currentStage: payload.options.declutter ? "1B" : "1A", stage: payload.options.declutter ? "1B" : "1A", progress: 55, stageUrls: { "1B": pub1BUrl }, imageUrl: pub1BUrl },
        "stage1b_publish"
      );
    } catch (e) {
      nLog('[worker] failed to publish 1B', e);
    }
  }

  if (await isCancelled(payload.jobId)) {
    await safeWriteJobStatus(payload.jobId, { status: "cancelled", errorMessage: "cancelled" }, "cancel");
    return;
  }

  // Populated below (if 1B ran and there was an anchor to re-check) and
  // consumed at the Stage 2 mode decision further down — see that block's
  // comment for why this replaces the old stale-pre-1B-only decision.
  let post1BAnchorResult: PostStage1BAnchorResult | null = null;

  if (payload.options.virtualStage && payload.options.declutter && path1B && sceneLabel === "interior") {
    nLog("[STAGE1B_FURNITURE_HEURISTIC]", {
      jobId: payload.jobId,
      score: stage1BDeclutterResult?.score ?? null,
      level: stage1BDeclutterResult?.level ?? null,
      mode: "local_non_blocking",
      retryTriggered: false,
      blocking: false,
    });
  }

  if (path1B && path1B !== path1A && sceneLabel === "interior") {
    const initialState = frozenRoutingSnapshot?.roomState === "FURNISHED_CLUTTERED"
      ? "CLUTTERED"
      : frozenRoutingSnapshot?.roomState === "FURNISHED_TIDY"
        ? "ANCHOR_CLEAN"
        : frozenRoutingSnapshot?.roomState === "EMPTY"
          ? "EMPTY"
          : (frozenRoutingSnapshot?.hasClutter === true ? "CLUTTERED" : null);
    post1BAnchorResult = await runPostStage1BAnchorValidator({
      payload,
      imagePath: path1B,
      detectorCache: jobContext.furnitureDetectionCache,
      detectorCacheStats: jobContext.detectorCacheStats,
      intent: hasVirtualStage && stage2Requested ? "stage" : "non_stage",
      stage1BRan: true,
      hadAnchorPreStage1B: frozenRoutingSnapshot?.hasPrimaryAnchor === true,
      roomType: canonicalRoomType,
      initialState,
    });
  }

  // STAGE 2 (optional virtual staging via Gemini)
  const t2 = Date.now();
  logger.info("STAGE_ENTER", jobLogContext(payload, {
    event: "STAGE_ENTER",
    stage: "Stage2",
  }));
  const profileId = (payload as any)?.options?.stagingProfileId as string | undefined;
  const profile = profileId ? getStagingProfile(profileId) : undefined;
  const angleHint = (payload as any)?.options?.angleHint as any; // "primary" | "secondary" | "other"
  if (!stage2Requested && payload.options.virtualStage) {
    nLog(`[WORKER] Stage 2 was not requested; skipping virtualStage despite payload.options.virtualStage=true`);
    payload.options.virtualStage = false;
    updateJob(payload.jobId, {
      warnings: ["Stage 2 output suppressed (not requested)."],
      meta: { ...(sceneLabel ? { ...sceneMeta } : {}), stage2Skipped: true, stage2SkipReason: "not_requested" }
    });
  }
  nLog(`[WORKER] Stage 2 ${payload.options.virtualStage ? 'ENABLED' : 'DISABLED'}; USE_GEMINI_STAGE2=${process.env.USE_GEMINI_STAGE2 || 'unset'}`);

  // ═══════════════════════════════════════════════════════════════════════════════
  // STAGING GUARD (PART C) - Single source of truth for staging eligibility
  // ═══════════════════════════════════════════════════════════════════════════════
  const stagingGuardScene: SceneType = sceneLabel === "interior" ? "interior" :
                                        sceneLabel === "exterior" ? "exterior" : "unknown";
  const stagingGuardResult = canStage({
    scene: stagingGuardScene,
    roomType: payload.options.roomType,
    outdoorStagingEnabled: false // ALWAYS false for V1 - exterior staging blocked
  });

  const exteriorNoStaging = sceneLabel === "exterior" && !allowStaging;
  const imageSourceRaw = String(
    (payload as any)?.image?.source
    || (payload as any)?.imageSource
    || (payload as any)?.source
    || (payload as any)?.meta?.source
    || (payload as any)?.options?.imageSource
    || ""
  ).trim().toLowerCase();
  const isExternalImage = imageSourceRaw === "external";
  const stage2Allowed = stagingGuardResult.allowed && !exteriorNoStaging && !isExternalImage;
  const shouldSkipStage2ForExternal = isExternalImage && stage2Requested && !stage2Allowed;
  const shouldSkipStage2ForExterior = sceneLabel === "exterior" && stage2Requested;

  if (shouldSkipStage2ForExterior) {
    stage2Skipped = true;
    stage2SkipReason = "exterior_scene_not_supported_for_staging";
    payload.options.virtualStage = false;
    (payload.options as any).stage2Mode = null;
    (payload.options as any).stage2Variant = null;
    stage2Blocked = false;
    stage2BlockedReason = undefined;
    stage2FallbackStage = path1B ? "1B" : "1A";
    const exteriorStageCompleted = path1B ? "1B" : "1A";

    nLog("[PIPELINE] Stage-2 skipped - exterior image", {
      jobId: payload.jobId,
      stage2Requested,
      reason: stage2SkipReason,
      finalStage: exteriorStageCompleted,
    });
    updateJob(payload.jobId, {
      warnings: ["Stage 2 skipped for exterior image; completed without staging."],
      stageCompleted: exteriorStageCompleted,
      stage2Skipped: true,
      stage2SkipReason,
      meta: {
        ...(sceneLabel ? { ...sceneMeta } : {}),
        stageCompleted: exteriorStageCompleted,
        stage2Skipped: true,
        stage2SkipReason,
      },
    });
  }

  if (!shouldSkipStage2ForExterior && shouldSkipStage2ForExternal) {
    stage2Skipped = true;
    stage2SkipReason = "external_images_not_supported_for_staging";
    payload.options.virtualStage = false;
    payload.options.declutter = false;
    stage2Blocked = false;
    stage2BlockedReason = undefined;
    stage2FallbackStage = "1A";
    nLog("[PIPELINE] Stage-2 skipped - external image", {
      jobId: payload.jobId,
      stage2Requested,
      stage2Allowed,
      reason: stage2SkipReason,
      imageSource: imageSourceRaw || null,
    });
    updateJob(payload.jobId, {
      warnings: ["Stage 2 skipped for external image; completed at Stage-1A."],
      stageCompleted: "1A",
      stage2Skipped: true,
      stage2SkipReason,
      meta: {
        ...(sceneLabel ? { ...sceneMeta } : {}),
        stageCompleted: "1A",
        stage2Skipped: true,
        stage2SkipReason,
      },
    });
  }

  // If staging was requested but not allowed, log and skip
  if (!stage2Skipped && payload.options.virtualStage && !stagingGuardResult.allowed) {
    logStagingBlocked({
      orgId: (payload as any).agencyId,
      imageId: payload.imageId,
      scene: stagingGuardScene,
      reason: stagingGuardResult.reason
    });
    nLog(`[WORKER] ⚠️ Staging blocked: ${stagingGuardResult.reason} - ${stagingGuardResult.message}`);
    // Don't error - just skip staging and return enhanced image
    payload.options.virtualStage = false;
  }
  const stage2Active = payload.options.virtualStage && !stage2Blocked && !exteriorNoStaging;
  if (stage2Active && payload.options.stage2Only === true) {
    let currentJob = await getJob(payload.jobId);
    let furnishedGateResolved = !!(currentJob as any)?.meta?.furnishedGateResolved;
    const routingSnapshot = (currentJob as any)?.meta?.routingSnapshot || (currentJob as any)?.metadata?.routingSnapshot;
    let gateResolutionPath: "direct" | "reconstructed" | "failed" = furnishedGateResolved ? "direct" : "failed";

    nLog("[STAGE2_GATE_CHECK]", {
      jobId: payload.jobId,
      furnishedGateResolved,
      hasRoutingSnapshot: !!routingSnapshot,
      policyMode: routingSnapshot?.policyMode ?? null,
      mode: routingSnapshot?.roomState ?? routingSnapshot?.gateDecision ?? null,
      stageReady: routingSnapshot?.directRefreshEligible === true || routingSnapshot?.stage1BMode === "stage-ready",
      declutterMode: routingSnapshot?.declutterMode ?? null,
      stage1BRequired: routingSnapshot?.stage1BRequired ?? null,
    });

    if (!furnishedGateResolved) {
      const reconstructed = await reassertFurnishedGateResolvedFromSnapshot(routingSnapshot, "stage2_guard_reconstruction");
      if (reconstructed) {
        currentJob = await getJob(payload.jobId);
        furnishedGateResolved = !!(currentJob as any)?.meta?.furnishedGateResolved;
        if (furnishedGateResolved) {
          gateResolutionPath = "reconstructed";
        }
      }
      if (!furnishedGateResolved) {
        nLog("[STAGE2_GATE_METRIC]", {
          jobId: payload.jobId,
          result: "failed",
          gateResolutionPath,
          hasRoutingSnapshot: !!routingSnapshot,
        });
        logJobErrorAndThrow(payload, "Stage 2 invoked without furnished gate resolution", {
          stage: "Stage2",
        });
      }
    }

    nLog("[STAGE2_GATE_METRIC]", {
      jobId: payload.jobId,
      result: "ok",
      gateResolutionPath,
      hasRoutingSnapshot: !!routingSnapshot,
    });
  }
  // Stage 2 input selection:
  // - Interior: use Stage 1B (decluttered) if declutter enabled; else Stage 1A
  // - Exterior: always use Stage 1A
  const retrySourceStageRaw = String((payload as any).retrySourceStage || "").toLowerCase();
  const retryStage1BWasRequested = Boolean((payload as any).retryStage1BWasRequested);
  const isStage2Retry = (payload as any).retryType === "manual_retry"
    && (retryExecutionPlan
      ? !!retryExecutionPlan.runStage2
      : (retrySourceStageRaw === "stage2" || retrySourceStageRaw === "2" || retrySourceStageRaw === "1b-stage-ready"));
  const declutterRequested = !!payload.options.declutter;
  const stage1BRequested = declutterRequested
    || !!payload.stage2OnlyMode?.enabled
    || (isStage2Retry && (retryExecutionPlan ? (!!retryExecutionPlan.runStage1B || retryExecutionPlan.stage2Baseline === "1B") : true));
  const lineage1A = stageLineage.stage1A?.output;
  const lineage1B = stageLineage.stage1B?.output;
  const hasStage1BOutput = !!lineage1B;

  // CONTRACT: Stage2 must prefer Stage1B lineage over request flags.
  // - If Stage1B output exists, Stage2 must use it.
  // - Request flags must not force Stage1A while Stage1B lineage exists.
  // - Retries may use Stage1A only when Stage1B is truly unavailable and fallback is explicitly allowed.
  const resolveStage2Source = (ctx: {
    stage1BRequested: boolean;
    allowStage1AFallback: boolean;
    stage1BOutputPath?: string | null;
    stage1AOutputPath?: string | null;
  }) => {
    // Source-of-truth routing: if Stage 1B output exists, Stage 2 must use it.
    if (ctx.stage1BOutputPath) {
      return ctx.stage1BOutputPath;
    }
    if (ctx.stage1BRequested) {
      if (ctx.allowStage1AFallback && ctx.stage1AOutputPath) {
        nLog("[stage2-retry] Stage1B baseline missing, falling back to Stage1A", {
          jobId: payload.jobId,
          stage1APath: ctx.stage1AOutputPath,
        });
        return ctx.stage1AOutputPath;
      }
      logJobErrorAndThrow(payload, "Stage 2 blocked: Stage 1B requested but no Stage 1B output available", {
        stage: "Stage2",
      });
    }
    return ctx.stage1AOutputPath;
  };

  let stage2InputPath: string | undefined;
  try {
    const allowStage1AFallback = (isStage2Retry || !!payload.stage2OnlyMode?.enabled) && !retryStage1BWasRequested;
    if (!allowStage1AFallback && stage1BRequested && !lineage1B) {
      nLog("[stage2-retry] Stage1B required by retry context; Stage1A fallback disabled", {
        jobId: payload.jobId,
        retryStage1BWasRequested,
      });
    }
    stage2InputPath = resolveStage2Source({
      stage1BRequested,
      allowStage1AFallback,
      stage1BOutputPath: lineage1B,
      stage1AOutputPath: lineage1A,
    }) || undefined;
  } catch (err) {
    stage2Blocked = true;
    stage2BlockedReason = "missing_stage1b_source";
    nLog("[STAGE2_BLOCKED_NO_1B]", {
      jobId: payload.jobId,
      declutterRequested: stage1BRequested,
    });
  }

  if (stage2InputPath) {
    nLog("[STAGE2_SOURCE_LOCK]", {
      jobId: payload.jobId,
      stage1BRequested,
      hasStage1BOutput,
      using: stage2InputPath,
    });
    if ((isStage2Retry || !!payload.stage2OnlyMode?.enabled) && stage2InputPath === lineage1B) {
      nLog(`[stage2-retry] Using Stage1B baseline: ${stage2InputPath}`);
    }
  }

  stage12Success = true;
  let stage2BaseStage: "1A"|"1B" = stage2InputPath && lineage1B && stage2InputPath === lineage1B ? "1B" : "1A";
  const stage2InputUsing = stage2BaseStage === "1B" ? "1B" : "1A";
  const stage2InputSuffix = stage2InputPath ? stage2InputPath.substring(Math.max(0, stage2InputPath.length - 40)) : "";
  nLog("[STAGE2_INPUT_LINEAGE]", {
    jobId: payload.jobId,
    using: stage2InputUsing,
    pathSuffix: stage2InputSuffix,
  });

  if (payload.options.virtualStage && !isExteriorScene && stage2InputPath) {
    const resolvedRefreshGate =
      (payload.options as any).stage2Mode === "REFRESH"
      || (frozenRoutingSnapshot?.stage2Mode === "REFRESH"
        && frozenRoutingSnapshot?.skipStage1B === true);

    if (resolvedRefreshGate) {
      (payload.options as any).stage2Mode = "REFRESH";
      nLog("[ANCHOR_DETECTION_BYPASS]", {
        reason: "resolved_refresh_gate",
        anchorDetectionUsed: false,
      });
    } else if (frozenRoutingSnapshot?.hasPrimaryAnchor === false) {
      // No room-type-correct PRIMARY anchor pre-1B — a chair/coffee table/
      // side table/freestanding wardrobe/cabinet/etc. (or just clutter)
      // does not make Refresh mode applicable, regardless of whether
      // Stage 1B (which still ran, to attempt to strip the room back) fully
      // succeeded at removing it. Stage 1B can only remove things, never
      // invent a primary anchor from nothing, so unlike the real-anchor
      // case below there's nothing to re-check post-1B — this is
      // unconditional.
      (payload.options as any).stage2Mode = "FROM_EMPTY";
      nLog("[ANCHOR_DETECTION_BYPASS]", {
        reason: "no_primary_anchor_for_room_type",
        anchorDetectionUsed: false,
      });
    } else if (frozenRoutingSnapshot?.hasPrimaryAnchor === true) {
      // A real primary anchor was detected BEFORE Stage 1B ran — but 1B
      // only removes furniture, it can also (via generation error, or a
      // legitimately ambiguous "which item is dominant" call) strip the
      // very anchor that justified Refresh mode in the first place.
      // Refresh mode's own "keep the anchor exactly where it is"
      // instruction has nothing to apply to if that happened, which is a
      // real, confirmed source of instability (curtain/opening drift) on
      // rooms that reach Stage 2 effectively empty despite being routed as
      // furnished. post1BAnchorResult (see runPostStage1BAnchorValidator)
      // re-checks the ACTUAL post-1B image when one was produced, this
      // time specifically for the primary anchor's own survival; only a
      // positive "absent" confirmation flips the route — a null (1B didn't
      // run/wasn't applicable) or "inconclusive" (detector failed) result
      // preserves today's existing behavior exactly, so this can only make
      // routing safer, never flakier.
      if (post1BAnchorResult === "absent") {
        (payload.options as any).stage2Mode = "FROM_EMPTY";
        nLog("[ANCHOR_DETECTION_BYPASS]", {
          reason: "anchor_lost_during_stage1b",
          anchorDetectionUsed: true,
        });
      } else {
        (payload.options as any).stage2Mode = "REFRESH";
        nLog("[ANCHOR_DETECTION_BYPASS]", {
          reason: "reuse_post_1a_detector",
          anchorDetectionUsed: false,
          post1BAnchorResult,
        });
      }
    } else if (frozenRoutingSnapshot?.geminiHasFurniture === false) {
      // hasPrimaryAnchor unavailable (e.g. detector fallback) — fall back
      // to the broader pre-existing signal, unchanged from before.
      (payload.options as any).stage2Mode = "FROM_EMPTY";
      nLog("[ANCHOR_DETECTION_BYPASS]", {
        reason: "no_furniture_post_1a_fallback",
        anchorDetectionUsed: false,
      });
    } else if (frozenRoutingSnapshot?.geminiHasFurniture === true) {
      if (post1BAnchorResult === "absent") {
        (payload.options as any).stage2Mode = "FROM_EMPTY";
        nLog("[ANCHOR_DETECTION_BYPASS]", {
          reason: "anchor_lost_during_stage1b_fallback",
          anchorDetectionUsed: true,
        });
      } else {
        (payload.options as any).stage2Mode = "REFRESH";
        nLog("[ANCHOR_DETECTION_BYPASS]", {
          reason: "reuse_post_1a_detector_fallback",
          anchorDetectionUsed: false,
          post1BAnchorResult,
        });
      }
    }
  }
  
  // ✅ Resolve Stage 2 routing from lineage + effective Stage1B mode + room override
  const recordedStage1BMode = (sceneMeta as any).stage1BMode;
  const effectiveStage1BMode = recordedStage1BMode === "light" || recordedStage1BMode === "stage-ready"
    ? recordedStage1BMode
    : (declutterMode === "light" || declutterMode === "stage-ready"
      ? declutterMode
      : ((payload.options as any).declutterMode === "light" ? "light" : "stage-ready"));
  const stage2Routing = resolveStage2Routing({
    roomType: payload.options.roomType,
    isExteriorScene,
    baseStage: stage2BaseStage,
    stage1BMode: stage2BaseStage === "1B" ? effectiveStage1BMode : undefined,
  });
  const stage2SourceStage = stage2Routing.sourceStage;

  // TODO(post-demo): restore hard-fail invariant enforcement after validation stabilization
  //
  // C1 fix: this used to fire on stage1BRequired alone (the AI furniture
  // gate's opinion), which is deliberately non-authoritative — see
  // pipeline/routingInvariants.ts's doc comment for the full history
  // (job_1a4c8532 and the 6 exterior-scene false positives that motivated
  // this). The corrected check requires the user's own request to have
  // asked for Stage 1B too, and exempts exterior scenes outright.
  const stage1BSourceStageInvariant = evaluateStage1BSourceStageInvariant({
    isExteriorScene,
    stage1BRequired,
    stage1BRequested,
    stage2SourceStage,
  });
  if (stage1BSourceStageInvariant.violated) {
    logger.error("ROUTING_INVARIANT_VIOLATION", {
      jobId: payload.jobId,
      mode: "SOFT_FAIL_PREDEMO",
      code: stage1BSourceStageInvariant.code,
      isExteriorScene,
      roomState: frozenRoutingSnapshot?.roomState ?? null,
      stage1BRequired,
      stage1BRequested,
      skipStage1B,
      stage2SourceStage,
      stage2Mode: frozenRoutingSnapshot?.stage2Mode ?? null,
      sourceStagePolicy: frozenRoutingSnapshot?.sourceStagePolicy ?? null,
    });
    console.error("[ROUTING_INVARIANT_VIOLATION]", {
      jobId: payload.jobId,
      mode: "SOFT_FAIL_PREDEMO",
      code: stage1BSourceStageInvariant.code,
      isExteriorScene,
      roomState: frozenRoutingSnapshot?.roomState ?? null,
      stage1BRequired,
      stage1BRequested,
      skipStage1B,
      stage2SourceStage,
      stage2Mode: frozenRoutingSnapshot?.stage2Mode ?? null,
      sourceStagePolicy: frozenRoutingSnapshot?.sourceStagePolicy ?? null,
    });
  }
  
  const canonicalRoomTypeForStage2 = stage2Routing.canonicalRoomType;
  const forceRefreshPromptMode = stage2Routing.forceRefresh;
  // Validation baseline must always be the exact image fed into Stage 2 generation.
  const stage2ValidationBaseline = stage2InputPath;
  const explicitStage2ModeMain = normalizeStage2ModeOverride((payload.options as any)?.stage2Mode);
  const stage2PromptMode = explicitStage2ModeMain
    ? stage2PromptModeFromOverride(explicitStage2ModeMain)
    : stage2Routing.mode;
  const isRefreshMode = stage2BaseStage === "1B";
  const isRefreshValidationFlow = stage2PromptMode === "refresh";
  const stage2ValidationMode = getStage2ValidationModeFromPromptMode(stage2PromptMode);
  const stage2SelectedValidationMode = isRefreshMode && USE_FROM_EMPTY_VALIDATION_FOR_REFRESH
    ? "FULL_STAGE_ONLY"
    : stage2ValidationMode;
  const isRefreshValidationBehavior = isRefreshValidationFlow && !(
    isRefreshMode && USE_FROM_EMPTY_VALIDATION_FOR_REFRESH
  );
  nLog("STAGE2_VALIDATION_ROUTE", {
    jobId: payload.jobId,
    isRefreshMode,
    routedTo: isRefreshMode && USE_FROM_EMPTY_VALIDATION_FOR_REFRESH
      ? "FROM_EMPTY"
      : isRefreshMode
        ? "REFRESH"
        : "FROM_EMPTY",
  });
  logMultiZoneFullMode({
    path: "main",
    canonicalRoomType: canonicalRoomTypeForStage2,
    sourceStage: stage2SourceStage,
    enforced: true,
  });
  nLog(`[STAGE2_PROMPT_MODE] ${stage2PromptMode} sourceStage=${stage2SourceStage}`);
  nLog("[STAGE2_VALIDATOR_MODE]", {
    jobId: payload.jobId,
    path: "main",
    validationMode: stage2SelectedValidationMode,
  });
  nLog(`[WORKER] Stage 2 source: baseStage=${stage2BaseStage}, inputPath=${stage2InputPath}`);
  
  // 📊 STRUCTURED ROUTING LOG - Stage 2
  nLog(`[PIPELINE_ROUTING] Stage 2 routing:`, {
    roomType: canonicalRoomTypeForStage2,
    isMultiRoom: forceRefreshPromptMode,
    hasStage1BOutput,
    stage2InputUsing,
    stage1BModeRecorded: recordedStage1BMode || null,
    stage1BModeEffective: stage2BaseStage === "1B" ? effectiveStage1BMode : null,
    sourceStage: stage2SourceStage,
    promptMode: stage2PromptMode,
    forceRefresh: forceRefreshPromptMode,
    reason: stage2Routing.reason,
  });
  nLog("[STAGE2_ROUTING_DECISION]", {
    jobId: payload.jobId,
    path: "main",
    baseStage: stage2BaseStage,
    hasStage1BLineage: hasStage1BOutput,
    stage1BMode: stage2BaseStage === "1B" ? effectiveStage1BMode : null,
    roomType: payload.options.roomType,
    canonicalRoomType: canonicalRoomTypeForStage2,
    forceRefresh: forceRefreshPromptMode,
    sourceStage: stage2SourceStage,
    finalMode: stage2PromptMode,
    reason: stage2Routing.reason,
    stage2ModeOverride: explicitStage2ModeMain || null,
  });

  // ═══ STAGE 2 INPUT LINEAGE GUARD ═══
  if (payload.options.virtualStage && !stage2Blocked) {
    const expectedInput = stage2BaseStage === "1B" ? stageLineage.stage1B.output : stageLineage.stage1A.output;
    if (!expectedInput) {
      nLog("[STAGE2_INPUT_GUARD_FAIL]", {
        jobId: payload.jobId,
        stage2BaseStage,
        stage1ACommitted: stageLineage.stage1A.committed,
        stage1BCommitted: stageLineage.stage1B.committed,
        expectedInput,
      });
      logJobErrorAndThrow(payload, `Stage ${stage2BaseStage} output not available for Stage 2 input`, {
        stage: "Stage2",
      });
    }
    if (stage2InputPath !== expectedInput) {
      nLog("[STAGE2_INPUT_MISMATCH_CORRECTED]", {
        jobId: payload.jobId,
        stage2BaseStage,
        attempted: stage2InputPath,
        expected: expectedInput,
      });
      stage2InputPath = expectedInput;
    }
    stageLineage.stage2.input = stage2InputPath;
    logStageInput("2", stage2BaseStage, stage2InputPath);
  }
  let stage2InputResolved = stage2InputPath ?? "";
  let path2: string = stage2InputResolved;
  let stage2LayoutPlan: Stage2LayoutPlan | null = null;
  let stage2TimedOut = false; // FIX 4: Track timeout status
  // Masked Stage 2 (STAGE2_MASKED_HARMONISE): when used, the post-generation
  // validation/retry controller below is skipped — the masked pipeline does
  // its own checks and its single re-stage.
  let maskedStage2Used = false;
  
  try {
    if (payload.options.virtualStage && !stage2Blocked) {
      await ensureStage2AttemptId();
      await safeWriteJobStatus(
        payload.jobId,
        {
          status: "processing",
          currentStage: "STAGE_2",
          stage: "2",
          progress: 70,
        },
        "stage2_start"
      );
    }
    // Only allow exterior staging if allowStaging is true
    if (sceneLabel === "exterior" && !allowStaging) {
      const extFallback = stageLineage.stage1B.committed && stageLineage.stage1B.output ? stageLineage.stage1B.output : path1A;
      const extFallbackStage = extFallback === path1A ? "1A" : "1B";
      nLog(`[WORKER] Exterior image: No suitable outdoor area detected, skipping staging. Returning ${extFallbackStage} output.`);
      path2 = extFallback; // Only enhancement, no staging
    } else {
      if (payload.options.virtualStage && !stage2Blocked && !(await ensureStage2AttemptOwner("stage2_start"))) return;
      stage2SummaryEligible = true;
      // FIX 6: Track Stage 2 start
      timestamps.stage2Start = Date.now();
      updateJob(payload.jobId, { 'timestamps.stage2Start': timestamps.stage2Start });
      
      // Surface incoming stagingStyle before calling Stage 2
      const stagingStyleRaw: any = (payload as any)?.options?.stagingStyle;
      nLog("[stage2] incoming stagingStyle =", stagingStyleRaw);
      stagingStyleNorm = stagingStyleRaw && typeof stagingStyleRaw === 'string' ? stagingStyleRaw.trim() : undefined;

      // FIX 4: Add Stage 2 timeout with Promise.race
      const STAGE2_TIMEOUT_MS = Number(process.env.STAGE2_TIMEOUT_MS || 180000); // 3 minutes default
      if (payload.options.virtualStage && !stage2Blocked) {
        nLog("[STAGE2_BASE_PROOF]", {
          jobId: payload.jobId,
          path: "main",
          stage1APath: path1A,
          stage1BPath: lineage1B,
          chosenBasePath: stage2InputResolved,
          chosenBaseStage: stage2BaseStage,
          stage1BRequested,
        });
        if (lineage1B && stage2InputResolved === path1A) {
          nLog("[STAGE2_INVARIANT_VIOLATION]", {
            jobId: payload.jobId,
            path: "main",
            stage1A: path1A,
            stage1B: lineage1B,
            chosen: stage2InputResolved,
            chosenBaseStage: stage2BaseStage,
            stage1BRequested,
          });
        }
        stage2LayoutPlan = await resolveStage2LayoutPlan({
          basePath: stage2InputResolved,
          path: "main",
          promptMode: stage2PromptMode,
          sourceStage: stage2SourceStage,
          isExteriorScene: sceneLabel === "exterior",
        });
      }
      if (await stopIfCancelled("pre_stage2")) return;
      const stage2MainRoomType = (
        !payload.options.roomType ||
        ["auto", "unknown"].includes(String(payload.options.roomType).toLowerCase())
      )
        ? String(detectedRoom || "living_room")
        : payload.options.roomType;
      // ═══ MASKED STAGE 2 (STAGE2_MASKED_HARMONISE) ═══
      // Interior rooms only (exteriors never reach Stage 2). Gemini stages the
      // room; the furniture it added is traced and pasted onto the Stage 2 input
      // (so the room's structure cannot change); Gemini blends shadows/lighting;
      // the blend is checked patch by patch; a final door check runs. One
      // re-stage for any failure; if that also fails, the job falls back to the
      // last good output (the Stage 2 input) via the existing
      // composite_validation_exhausted ending.
      const useMaskedStage2 = Boolean(
        payload.options.virtualStage && !stage2Blocked && sceneLabel === "interior" && maskedStage2Enabled() &&
          // Refresh mode (room still has furniture; Gemini restyles it) stays on
          // the old path unless STAGE2_MASKED_REFRESH=1: paste-back only carries
          // new pieces, so restyled existing furniture can't come across.
          (stage2PromptMode === "full" || ["1", "on", "true", "yes"].includes(String(process.env.STAGE2_MASKED_REFRESH || "").trim().toLowerCase()))
      );
      // The window/door survey doesn't decide whether staging runs. Merged
      // staging with the room planner only needs it for the final door check
      // (and the backup prompt if the planner fails), so start staging now and
      // pick the survey up at the door check (production Oct 2026: staging
      // waited 61-79 s for it after Stage 1A on every staged room).
      const stagingWithoutSurveyWait = useMaskedStage2 && roomBriefEnabled() && stage2PromptMode === "full";
      const stage2MainStructuralBaseline = stagingWithoutSurveyWait
        ? (structuralBaseline || null)
        : await resolveStructuralBaselineForValidation("stage2_generation_anchor_locked");
      if (stagingWithoutSurveyWait) {
        nLog("[STAGE2_STARTED_WITHOUT_SURVEY_WAIT]", { jobId: payload.jobId, surveyReady: !!structuralBaseline });
      }
      if (useMaskedStage2) maskedStage2Used = true;
      // Same generation inputs as the old path (runStage2): the optional
      // layout-planner context is built the same way, from the same env var.
      let maskedLayoutContext: LayoutContextResult | null = null;
      const runMaskedStage2 = async () => {
        // A room that is never staged (garage): no Gemini calls at all — the
        // enhanced photo is delivered with a clear note and staging refunded.
        if (roomGetsNoStaging(String(stage2MainRoomType))) {
          console.log(`[STAGE2_MASKED_SUMMARY] job=${payload.jobId} RESULT=nothing to stage (${stage2MainRoomType}) attempts=0`);
          return { maskedFailed: true as const, reasons: ["nothing_to_stage"], attempts: 0, nothingToStage: true };
        }
        if (stage2PromptMode === "full" && process.env.USE_GEMINI_LAYOUT_PLANNER === "1" && !roomBriefEnabled()) {
          try {
            maskedLayoutContext = await buildLayoutContext(stage2InputResolved);
          } catch (layoutErr: any) {
            nLog("[STAGE2_MASKED] layout planner failed - continuing without layout context", { error: layoutErr?.message || String(layoutErr) });
          }
        }
        const debugUpload = maskedStage2DebugUploadEnabled();
        const debugSaver = maskedDebugSaver(payload.jobId);
        const result = await runMaskedStage2Job({
          inputPath: stage2InputResolved,
          roomType: String(stage2MainRoomType),
          jobId: payload.jobId,
          doors: stagingWithoutSurveyWait
            ? async () => doorsFromStructuralBaseline(await resolveStructuralBaselineForValidation("stage2_masked_door_check"))
            : doorsFromStructuralBaseline(stage2MainStructuralBaseline),
          maxRestages: MASKED_STAGE2_MAX_RESTAGES,
          stage: (attempt, hints, input, plan) =>
            runStage2GenerationAttempt(input?.path ?? stage2InputResolved, {
              roomBriefFeedback: plan?.feedback ?? null,
              roomType: String(stage2MainRoomType),
              sceneType: "interior",
              profile,
              structuralBaseline: input ? remapBaselineForCrop(stage2MainStructuralBaseline, input.crop) : stage2MainStructuralBaseline,
              roomBriefSkipPrefetch: Boolean(input),
              stagingStyle: stagingStyleNorm,
              sourceStage: stage2SourceStage,
              promptMode: stage2PromptMode,
              stage2Mode: explicitStage2ModeMain,
              jobId: payload.jobId,
              imageId: payload.imageId,
              outputPath: siblingOutPath(stage2InputResolved, `-2-masked-staged${attempt}`, ".webp"),
              attempt,
              // Plans made on the full photo don't fit a photo without its near-wall strip.
              layoutPlan: input ? null : stage2LayoutPlan,
              layoutContext: input ? null : maskedLayoutContext,
              retryType: (payload as any).retryType,
              retryInstructions: (payload as any).retryInstructions,
              retryCorrectionHints: hints.length ? hints : null,
              curtainRailLikely: jobContext.curtainRailLikely,
              modelReason: attempt === 1 ? "stage2_masked_initial_generation" : `stage2_masked_restage_${attempt - 1}`,
            }),
          outputPathFor: (attempt) => siblingOutPath(stage2InputResolved, attempt === 1 ? "-2" : `-2-retry${attempt - 1}`, ".webp"),
          workDir: siblingOutPath(stage2InputResolved, "-2-masked-work", ""),
          onAttemptFiles: debugUpload ? debugSaver.onAttemptFiles : undefined,
          log: (msg) => console.log(`[STAGE2_MASKED] ${msg}`),
          warn: (msg) => console.warn(`[STAGE2_MASKED] ${msg}`),
        });
        const summary = {
          ok: result.ok,
          attempts: result.attempts,
          ...(result.ok ? {} : { reasons: result.reasons }),
          reports: result.reports,
          ...(debugUpload ? { debugFiles: debugSaver.files, debugPrefix: debugSaver.prefix } : {}),
        };
        // console.log, not nLog: these must show even when quiet log modes mute nLog.
        // One short, readable line per attempt, then the full report. Work
        // images are opened from Admin > Review (no image links in the logs).
        for (const r of result.reports as any[]) {
          const parts = [
            `job=${payload.jobId}`,
            `attempt=${r.attempt}`,
            `outcome="${r.outcome || (r.error ? "error" : "?")}"`,
            r.maskPct ? `furniture=${r.maskPct.furniture}%` : null,
            r.closeUpRetrace ? `closeUpAdded=${r.closeUpRetrace.addedPctOfImage ?? 0}%` : null,
            r.bareRoomRetrace ? `bareRoomAdded=${r.bareRoomRetrace.rejected ? `rejected(${r.bareRoomRetrace.rejected})` : `${r.bareRoomRetrace.addedPctOfImage ?? 0}%`}` : null,
            r.framingCheck ? `roomReshaped=${r.framingCheck.framingChanged ? "YES" : "no"}(median ${r.framingCheck.medianDiff})` : null,
            r.checkedBlend ? `final=${r.checkedBlend.usedAppBuiltInstead ? "app-built" : "checked-blend"}(repairs ${r.checkedBlend.repairPct}%)` : null,
            r.doorAccess?.result ? `doors="${r.doorAccess.result}"` : null,
            r.error ? `error="${String(r.error).slice(0, 160)}"` : null,
          ].filter(Boolean);
          console.log(`[STAGE2_MASKED_SUMMARY] ${parts.join(" | ")}`);
        }
        console.log(`[STAGE2_MASKED_SUMMARY] job=${payload.jobId} RESULT=${result.ok ? "published" : `FAILED -> fallback (${result.reasons.join(", ")})`} attempts=${result.attempts}`);
        const { debugFiles: _files, ...summaryNoFiles } = summary as any;
        console.log("[STAGE2_MASKED_RESULT]", JSON.stringify({ jobId: payload.jobId, imageId: payload.imageId, ...summaryNoFiles }));
        try {
          await updateJob(payload.jobId, { stage2Masked: summary });
        } catch {}
        if (result.ok) {
          return {
            outputPath: result.outputPath,
            attempts: result.attempts,
            maxAttempts: MASKED_STAGE2_MAX_RESTAGES + 1 + MASKED_STAGE2_EXTRA_RESTAGES,
            validationRisk: false,
            fallbackUsed: false,
            localReasons: [] as string[],
          };
        }
        return { maskedFailed: true as const, reasons: result.reasons, attempts: result.attempts, nothingToStage: Boolean((result as any).nothingToStage) };
      };
      const stage2Promise = payload.options.virtualStage && !stage2Blocked && useMaskedStage2
        ? withMemoryPhase("stage2_generation_masked", { stage2BaseStage, promptMode: stage2PromptMode }, runMaskedStage2)
        : payload.options.virtualStage && !stage2Blocked
        ? withMemoryPhase(
            "stage2_generation_main",
            { stage2BaseStage, promptMode: stage2PromptMode },
            () => runStage2(stage2InputResolved, stage2BaseStage, {
            roomType: (
              !payload.options.roomType ||
              ["auto", "unknown"].includes(String(payload.options.roomType).toLowerCase())
            )
              ? String(detectedRoom || "living_room")
              : payload.options.roomType,
            sceneType: sceneLabel as any,
            profile,
            angleHint,
            structuralBaseline: stage2MainStructuralBaseline,
            stagingRegion: (sceneLabel === "exterior" && allowStaging) ? (stagingRegionGlobal as any) : undefined,
            stagingStyle: stagingStyleNorm,
            sourceStage: stage2SourceStage,
            promptMode: stage2PromptMode,
            stage2Mode: explicitStage2ModeMain,
            jobId: payload.jobId,
            imageId: payload.imageId,
            layoutPlan: stage2LayoutPlan,
            retryType: (payload as any).retryType,
            retryInstructions: (payload as any).retryInstructions,
            validationConfig: { localMode: localValidatorMode },
            stage1APath: stage2ValidationBaseline,
            curtainRailLikely: jobContext.curtainRailLikely === "unknown" ? undefined : jobContext.curtainRailLikely,
            onStrictRetry: ({ reasons }) => {
              void (async () => {
                if (stage2Active) {
                  if (!(await ensureStage2AttemptOwner("stage2_strict_retry"))) return;
                }
                try {
                  const msg = reasons && reasons.length
                    ? `Validation failed: ${reasons.join('; ')}. Retrying with stricter settings...`
                    : "Validation failed. Retrying with stricter settings...";
                  updateJob(payload.jobId, {
                    message: msg,
                    meta: {
                      ...(sceneLabel ? { ...sceneMeta } : {}),
                      strictRetry: true,
                      strictRetryReasons: reasons || []
                    }
                  });
                } catch {}
              })();
            },
            onAttemptSuperseded: (nextAttemptId) => {
              stage2AttemptId = nextAttemptId;
            }
          })
        )
        : (stageLineage.stage1B.committed && stageLineage.stage1B.output ? stageLineage.stage1B.output : path1A);
      if (payload.options.virtualStage && !stage2Blocked) {
        nLog("[STAGE2_PROMPT_SOURCE]", {
          source: "pipeline",
          retryType: "initial",
        });
      }
      
      // FIX 4: Wrap Stage 2 execution with timeout
      let stage2TimeoutHandle: ReturnType<typeof setTimeout> | undefined;
      // The masked pipeline (staging + tracing + blend, and possibly one full
      // re-stage) takes longer than a single staging call.
      const effectiveStage2TimeoutMs = useMaskedStage2
        ? Number(process.env.STAGE2_MASKED_TIMEOUT_MS || 900000)
        : STAGE2_TIMEOUT_MS;
      const timeoutPromise = new Promise((_, reject) => {
        stage2TimeoutHandle = setTimeout(() => reject(new Error('STAGE2_TIMEOUT')), effectiveStage2TimeoutMs);
      });
      
      let stage2Outcome: any;
      try {
        stage2Outcome = await Promise.race([stage2Promise, timeoutPromise]);
      } catch (timeoutError: any) {
        if (timeoutError?.message === 'STAGE2_TIMEOUT') {
          stage2TimedOut = true;
          logEvent("SYSTEM_ERROR", { jobId: payload.jobId, stage: "2", kind: "timeout", elapsedMs: effectiveStage2TimeoutMs });
          nLog(`[worker] ⏱️ Stage 2 timeout after ${effectiveStage2TimeoutMs}ms, falling back to Stage ${stage2BaseStage}`);
          stage2Blocked = true;
          stage2FallbackStage = stage2BaseStage;
          stage2BlockedReason = `Stage 2 processing exceeded ${effectiveStage2TimeoutMs / 1000}s timeout. Using best available result.`;
          stage2Outcome = stageLineage.stage1B.committed && stageLineage.stage1B.output ? stageLineage.stage1B.output : path1A;
        } else if (isStage2RetryableGenerationError(timeoutError)) {
          nLog("[STAGE2_GENERATION_RETRYABLE]", {
            jobId: payload.jobId,
            reason: (timeoutError as any)?.code || timeoutError?.message || String(timeoutError),
            fallback: "defer_to_unified_retry_loop",
          });
          stage2Outcome = {
            outputPath: stage2InputResolved,
            attempts: 1,
            maxAttempts: resolveStage2MaxAttempts(),
            validationRisk: true,
            fallbackUsed: false,
            localReasons: [(timeoutError as any)?.code || "stage2_generation_retryable"],
          };
        } else {
          throw timeoutError;
        }
      } finally {
        // Always clear the timeout to avoid timer leak
        if (stage2TimeoutHandle) clearTimeout(stage2TimeoutHandle);
      }
      
      // Masked Stage 2 failed even after its re-stage: fall back to the last
      // good output (the Stage 2 input) through the existing
      // composite_validation_exhausted ending after the (skipped) validation.
      if (stage2Outcome && typeof stage2Outcome === "object" && (stage2Outcome as any).maskedFailed) {
        console.log("[STAGE2_MASKED_FALLBACK]", JSON.stringify({
          jobId: payload.jobId,
          reasons: (stage2Outcome as any).reasons,
          attempts: (stage2Outcome as any).attempts,
          fallbackStage: stage2BaseStage,
        }));
        stage2Blocked = true;
        stage2FallbackStage = stage2BaseStage;
        stage2BlockedReason = (stage2Outcome as any).nothingToStage ? "nothing_to_stage" : "composite_validation_exhausted";
        stage2Outcome = stageLineage.stage1B.committed && stageLineage.stage1B.output ? stageLineage.stage1B.output : path1A;
      }

      // FIX 6: Track Stage 2 end
      timestamps.stage2End = Date.now();
      if (payload.options.virtualStage && !stage2Blocked && !(await ensureStage2AttemptOwner("stage2_end"))) return;
      updateJob(payload.jobId, { 'timestamps.stage2End': timestamps.stage2End });

      if (typeof stage2Outcome === "string") {
        path2 = stage2Outcome;
        commitStageOutput("2", stage2Outcome);
        await trackImageResource("stage:2", stage2Outcome, "stage2-output");
      } else {
        await consumeManualRetryAttemptIfNeeded("stage2", Number(stage2Outcome?.attempts || 0) > 0);
        path2 = stage2Outcome.outputPath;
        commitStageOutput("2", stage2Outcome.outputPath);
        await trackImageResource("stage:2", stage2Outcome.outputPath, "stage2-output");
        recordStage2AttemptsFromResult(stage2InputResolved, stage2Outcome.attempts);
        const generatedAttempts = Math.max(1, Number(stage2Outcome.attempts || 1));
        for (let attemptIndex = 0; attemptIndex < generatedAttempts; attemptIndex++) {
          const attemptNo = attemptIndex + 1;
          const attemptPath = siblingOutPath(
            stage2InputResolved,
            attemptIndex === 0 ? "-2" : `-2-retry${attemptIndex}`,
            ".webp"
          );
          try {
            const signed = await captureSignedStageOutput("2", attemptNo, attemptPath);
            annotateAttemptSignedUrl("2", attemptNo, signed);
          } catch (signErr) {
            nLog("[STAGE_OUTPUT_SIGNED] stage=2 sign failed", {
              jobId: payload.jobId,
              attempt: attemptNo,
              error: (signErr as any)?.message || String(signErr),
            });
          }
        }
        stage2AttemptsUsed = stage2Outcome.attempts;
        stage2MaxAttempts = stage2Outcome.maxAttempts;
        stage2ValidationRisk = stage2Outcome.validationRisk;
        stage2LocalReasons = stage2Outcome.localReasons || [];
        stage2NeedsConfirm = GEMINI_CONFIRMATION_ENABLED && stage2ValidationRisk;
      }
    }
  } catch (e: any) {
    const errMsg = e?.message || String(e);
    nLog(`[worker] Stage 2 failed: ${errMsg}`);
    logger.error("JOB_ERROR", jobLogContext(payload, {
      event: "JOB_ERROR",
      stage: "Stage2",
      reason: errMsg,
    }));
    // FIX 6: Track failure timestamp
    timestamps.stage2End = Date.now();
    const fallbackStage = path1B ? "1B" : "1A";
    const fallbackPath = path1B ? path1B : path1A;
    // ═══ FINAL STATUS GUARD ═══
    const latestJob = await getJob(payload.jobId);
    if (isTerminalStatus(latestJob?.status)) {
      nLog(`[FINAL_STATUS_GUARD] Skipping late Stage 2 catch-error fallback`, {
        jobId: payload.jobId,
        stage: "2",
        status: latestJob?.status
      });
      return;
    }

    await clearStage2RetryPending("stage2_error_clear_pending");
    if (!(await canCompleteStage2(true, "stage2_error_complete"))) return;
    logStage2RetrySummary(null);
    await completePartialJobWithSummary({
      jobId: payload.jobId,
      triggerStage: "2",
      finalStage: fallbackStage,
      finalPath: fallbackPath,
      pub1AUrl,
      pub1BUrl,
      sceneMeta: { ...sceneMeta, 'timestamps.stage2End': timestamps.stage2End },
      userMessage: fallbackStage === "1B"
        ? "We decluttered your image but could not safely stage it."
        : "We enhanced your image but could not safely stage it.",
      reason: "stage2_error",
      stageOutputs: { "1A": path1A, ...(path1B ? { "1B": path1B } : {}) },
      billingContext: {
        payload,
        sceneType: sceneLabel || "interior",
        stage1BUserSelected: originalUserDeclutter,
        geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
      },
    });
    return;
  }

  logger.info("STAGE_COMPLETE", jobLogContext(payload, {
    event: "STAGE_COMPLETE",
    stage: "Stage2",
  }));

  // Fallback: if structured-retain (stage-ready token) exhausted retries with validation risk, try light declutter then rerun Stage 2
  const declutterModeFallback = (payload.options as any).declutterMode;
  const shouldFallbackLightDeclutter = false;

  if (shouldFallbackLightDeclutter) {
    try {
      nLog(`[worker] [FALLBACK] using light declutter backstop after structured-retain retries exhausted`);
      const lightPath1B = await runStage1B(path1A, {
        replaceSky: exteriorLightingDecision?.shouldReplaceSky === true,
        sceneType: sceneLabel,
        roomType: payload.options.roomType,
        declutterMode: "light",
        jobId: payload.jobId,
        imageId: payload.imageId,
        attempt: 0,
        canonicalPath: jobContext.canonicalPath,
        baseArtifacts: jobContext.baseArtifacts,
        curtainRailLikely: jobContext.curtainRailLikely,
        jobDeclutterIntensity: jobContext.jobDeclutterIntensity,
        jobSampling: jobContext.jobSampling,
      });
      await consumeManualRetryAttemptIfNeeded("stage1b_light_backstop", true);

      stage2InputPath = lightPath1B;
      stage2InputResolved = stage2InputPath ?? "";
      stage2BaseStage = "1B";
      const fallbackRouting = resolveStage2Routing({
        roomType: payload.options.roomType,
        isExteriorScene: sceneLabel === "exterior",
        baseStage: "1B",
        stage1BMode: "light",
      });
      const explicitStage2ModeFallback = normalizeStage2ModeOverride((payload.options as any)?.stage2Mode);
      const fallbackPromptMode = explicitStage2ModeFallback
        ? stage2PromptModeFromOverride(explicitStage2ModeFallback)
        : fallbackRouting.mode;
      logMultiZoneFullMode({
        path: "light_declutter_backstop",
        canonicalRoomType: fallbackRouting.canonicalRoomType,
        sourceStage: fallbackRouting.sourceStage,
        enforced: true,
      });
      nLog("[STAGE2_ROUTING_DECISION]", {
        jobId: payload.jobId,
        path: "light_declutter_backstop",
        baseStage: "1B",
        hasStage1BLineage: true,
        stage1BMode: "light",
        roomType: payload.options.roomType,
        canonicalRoomType: fallbackRouting.canonicalRoomType,
        forceRefresh: fallbackRouting.forceRefresh,
        sourceStage: fallbackRouting.sourceStage,
        finalMode: fallbackPromptMode,
        reason: fallbackRouting.reason,
        stage2ModeOverride: explicitStage2ModeFallback || null,
      });
      nLog("[STAGE2_BASE_PROOF]", {
        jobId: payload.jobId,
        path: "light_declutter_backstop",
        stage1APath: stage2ValidationBaseline,
        stage1BPath: lightPath1B,
        chosenBasePath: stage2InputResolved,
        chosenBaseStage: stage2BaseStage,
        stage1BRequested,
      });
      if (lightPath1B && stage2InputResolved === path1A) {
        nLog("[STAGE2_INVARIANT_VIOLATION]", {
          jobId: payload.jobId,
          path: "light_declutter_backstop",
          stage1A: path1A,
          stage1B: lightPath1B,
          chosen: stage2InputResolved,
          chosenBaseStage: stage2BaseStage,
          stage1BRequested,
        });
      }
      const stagingStyleFallback = (() => {
        const raw: any = (payload as any)?.options?.stagingStyle;
        return raw && typeof raw === "string" ? raw.trim() : undefined;
      })();

      nLog("[STAGE2_PROMPT_SOURCE]", {
        source: "pipeline",
        retryType: "light_declutter_backstop",
      });
      stage2LayoutPlan = await resolveStage2LayoutPlan({
        basePath: stage2InputResolved,
        path: "light_declutter_backstop",
        promptMode: fallbackPromptMode,
        sourceStage: fallbackRouting.sourceStage,
        isExteriorScene: sceneLabel === "exterior",
      });
      const stage2BackstopStructuralBaseline = await resolveStructuralBaselineForValidation("stage2_generation_anchor_locked");
      let stage2Outcome: any;
      try {
        stage2Outcome = await runStage2(stage2InputResolved, stage2BaseStage, {
          roomType: (
            !payload.options.roomType ||
            ["auto", "unknown"].includes(String(payload.options.roomType).toLowerCase())
          )
            ? String(detectedRoom || "living_room")
            : payload.options.roomType,
          sceneType: sceneLabel as any,
          profile,
          angleHint,
          structuralBaseline: stage2BackstopStructuralBaseline,
          stagingRegion: (sceneLabel === "exterior" && allowStaging) ? (stagingRegionGlobal as any) : undefined,
          stagingStyle: stagingStyleFallback,
          sourceStage: fallbackRouting.sourceStage,
          promptMode: fallbackPromptMode,
          stage2Mode: explicitStage2ModeFallback,
          jobId: payload.jobId,
          imageId: payload.imageId,
          layoutPlan: stage2LayoutPlan,
          retryType: "light_declutter_backstop",
          retryInstructions: undefined,
          validationConfig: { localMode: localValidatorMode },
          stage1APath: stage2ValidationBaseline,
          curtainRailLikely: jobContext.curtainRailLikely === "unknown" ? undefined : jobContext.curtainRailLikely,
          onStrictRetry: ({ reasons }) => {
            void (async () => {
              if (stage2Active) {
                if (!(await ensureStage2AttemptOwner("stage2_fallback_strict_retry"))) return;
              }
              try {
                const msg = reasons && reasons.length
                  ? `Validation failed: ${reasons.join('; ')}. Retrying with stricter settings...`
                  : "Validation failed. Retrying with stricter settings...";
                updateJob(payload.jobId, {
                  message: msg,
                  meta: {
                    ...(sceneLabel ? { ...sceneMeta } : {}),
                    strictRetry: true,
                    strictRetryReasons: reasons || []
                  }
                });
              } catch {}
            })();
          },
          onAttemptSuperseded: (nextAttemptId) => {
            stage2AttemptId = nextAttemptId;
          }
        });
      } catch (stage2GenErr: any) {
        if (!isStage2RetryableGenerationError(stage2GenErr)) {
          throw stage2GenErr;
        }
        nLog("[STAGE2_GENERATION_RETRYABLE]", {
          jobId: payload.jobId,
          reason: stage2GenErr?.code || stage2GenErr?.message || String(stage2GenErr),
          fallback: "defer_to_unified_retry_loop",
        });
        stage2Outcome = {
          outputPath: stage2InputResolved,
          attempts: 1,
          maxAttempts: resolveStage2MaxAttempts(),
          validationRisk: true,
          fallbackUsed: false,
          localReasons: [stage2GenErr?.code || "stage2_generation_retryable"],
        };
      }

      if (typeof stage2Outcome === "string") {
        path2 = stage2Outcome;
        commitStageOutput("2", stage2Outcome);
      } else {
        await consumeManualRetryAttemptIfNeeded("stage2_light_backstop", Number(stage2Outcome?.attempts || 0) > 0);
        path2 = stage2Outcome.outputPath;
        commitStageOutput("2", stage2Outcome.outputPath);
        recordStage2AttemptsFromResult(stage2InputResolved, stage2Outcome.attempts);
        const generatedAttempts = Math.max(1, Number(stage2Outcome.attempts || 1));
        for (let attemptIndex = 0; attemptIndex < generatedAttempts; attemptIndex++) {
          const attemptNo = attemptIndex + 1;
          const attemptPath = siblingOutPath(
            stage2InputResolved,
            attemptIndex === 0 ? "-2" : `-2-retry${attemptIndex}`,
            ".webp"
          );
          try {
            const signed = await captureSignedStageOutput("2", attemptNo, attemptPath);
            annotateAttemptSignedUrl("2", attemptNo, signed);
          } catch (signErr) {
            nLog("[STAGE_OUTPUT_SIGNED] stage=2 sign failed", {
              jobId: payload.jobId,
              attempt: attemptNo,
              error: (signErr as any)?.message || String(signErr),
            });
          }
        }
        stage2AttemptsUsed = stage2Outcome.attempts;
        stage2MaxAttempts = stage2Outcome.maxAttempts;
        stage2ValidationRisk = stage2Outcome.validationRisk;
        stage2LocalReasons = stage2Outcome.localReasons || [];
        stage2NeedsConfirm = GEMINI_CONFIRMATION_ENABLED && stage2ValidationRisk;
      }

      fallbackUsed = "light_declutter_backstop";
    } catch (fallbackErr: any) {
      const errMsg = fallbackErr?.message || String(fallbackErr);
      nLog(`[worker] Fallback light declutter failed: ${errMsg}`);
      if (stage2Active) {
        if (!(await ensureStage2AttemptOwner("stage2_fallback_failed"))) return;
      }
      await safeWriteJobStatus(
        payload.jobId,
        { status: "failed", errorMessage: errMsg, error: errMsg, meta: { ...sceneMeta }, fallbackUsed: "light_declutter_backstop" },
        "stage2_fallback_failed"
      );
      return;
    }
  }

  // Preserve the staged candidate path before validation decides whether it can ship
  let stage2CandidatePath = path2;

  timings.stage2Ms = Date.now() - t2;
  // ✅ FIX 3: Add updatedAt timestamp for stuck detection
  const now2 = new Date().toISOString();
  if (payload.options.virtualStage && !(await ensureStage2AttemptOwner("stage2_progress"))) return;
  await safeWriteJobStatus(
    payload.jobId,
    {
      status: "processing",
      currentStage: payload.options.virtualStage ? "2" : (payload.options.declutter ? "1B" : "1A"),
      stage: payload.options.virtualStage ? "2" : (payload.options.declutter ? "1B" : "1A"),
      progress: payload.options.virtualStage ? 75 : (payload.options.declutter ? 55 : 45),
      stageUrls: { "1A": pub1AUrl ?? null, "1B": pub1BUrl ?? null },
      updatedAt: now2,
      updated_at: now2,
    },
    "stage2_progress"
  );

  if (await isCancelled(payload.jobId)) {
    await safeWriteJobStatus(payload.jobId, { status: "cancelled", errorMessage: "cancelled" }, "cancel");
    return;
  }

  // Publish Stage 2 after validation (deferred); keep placeholder for URL
  let pub2Url: string | undefined = undefined;

  // ===== STAGE 2 UNIFIED STRUCTURAL RETRY CONTROLLER =====
  let unifiedValidation: any = undefined;
  let effectiveValidationMode: "log" | "enforce" | undefined = undefined;
  // Policy: Stage 2 validation always gets one bounded retry before terminal failure.
  // This keeps retry behavior deterministic across all validation failure types.
  const MAX_STAGE2_RETRIES = 2;
  const STAGE2_RETRY_GRACE_MS = Math.max(
    30000,
    Number(process.env.STAGE2_RETRY_GRACE_MS || 180000)
  );
  const logPostCompliancePhaseEnd = (phase: string, durationMs: number, extra: Record<string, unknown> = {}) => {
    vDetailLog(JSON.stringify({
      event: "POST_COMPLIANCE_PHASE_END",
      jobId: payload.jobId,
      validator: "post_compliance",
      phase,
      durationMs: Math.max(0, Math.round(durationMs)),
      ...extra,
    }));
  };
  const tVal = Date.now();
  await safeWriteJobStatus(
    payload.jobId,
    {
      status: "processing",
      currentStage: "VALIDATING",
      stage: "VALIDATING",
      progress: 80,
    },
    "validation_start"
  );

  const hasStage2GeminiSemanticHardFail = (result?: UnifiedValidationResult): boolean => {
    if (!result || !payload.options.virtualStage) return false;
    const category = String((result.raw?.geminiSemantic?.details as any)?.category || "").toLowerCase();
    if (category !== "structure" && category !== "opening_blocked") return false;
    return result.reasons.some((reason) => reason.startsWith("Gemini "));
  };

  const hasPrimaryStructuralViolation = (result?: UnifiedValidationResult): boolean => {
    if (!result) return false;
    const geminiDetails = (result.raw?.geminiSemantic?.details as any) || {};
    const violationType = String(geminiDetails.violationType || "").toLowerCase();
    const category = String(geminiDetails.category || "").toLowerCase();
    const confidence = Number(geminiDetails.confidence ?? 0);
    const builtInDetected = geminiDetails.builtInDetected === true;
    const structuralAnchorCount = Number(geminiDetails.structuralAnchorCount ?? 0);

    const roomTypeLower = String(payload.options.roomType || "").toLowerCase();
    const kitchenContext = roomTypeLower.includes("kitchen");

    const evidence = result.evidence;
    const windowsDelta = evidence
      ? Math.abs((evidence.openings.windowsAfter ?? 0) - (evidence.openings.windowsBefore ?? 0))
      : 0;
    const doorsDelta = evidence
      ? Math.abs((evidence.openings.doorsAfter ?? 0) - (evidence.openings.doorsBefore ?? 0))
      : 0;
    const hasOpeningChange =
      violationType === "opening_change" ||
      category === "opening_blocked" ||
      windowsDelta > 0 ||
      doorsDelta > 0;

    const reasonText = [
      ...(result.reasons || []),
      ...(Array.isArray(geminiDetails.reasons) ? geminiDetails.reasons.map(String) : []),
    ].join(" ").toLowerCase();

    const hasWallGeometryDrift =
      violationType === "wall_change" ||
      violationType === "structural_consensus" ||
      ["wall removed", "wall added", "wall plane", "wall geometry", "load-bearing"].some((token) => reasonText.includes(token));

    const hasCameraShift =
      violationType === "camera_shift" ||
      ["camera shift", "camera angle", "viewpoint shift", "perspective shift", "field of view", "fov"].some((token) => reasonText.includes(token));

    const hasEnvelopeDeformation =
      ["room envelope", "envelope geometry", "room volume changed", "room width", "room depth", "architectural footprint", "ceiling plane"].some((token) => reasonText.includes(token));

    const hasConfirmedBuiltInRelocation =
      (violationType === "built_in_moved" || builtInDetected) &&
      structuralAnchorCount >= 2 &&
      confidence >= 0.85;

    const hasKitchenIslandPrimary = kitchenContext && evidence?.anchorChecks?.islandChanged === true;

    return (
      hasOpeningChange ||
      hasWallGeometryDrift ||
      hasCameraShift ||
      hasEnvelopeDeformation ||
      hasConfirmedBuiltInRelocation ||
      hasKitchenIslandPrimary
    );
  };

  // Masked Stage 2 runs its own checks (structure, checked blend, door access)
  // and its own single re-stage, so the validation/retry controller is skipped.
  if (payload.options.virtualStage && !maskedStage2Used) {
    let pendingStage2StructuralFailureType: StructuralFailureType | null = null;
    let pendingStage2RetryStrategy: string | null = null;
    let pendingStage2RetryReason: string | null = null;
    // Human-readable, specific descriptions of what a validator actually
    // found wrong on the failed attempt (e.g. "the curtain-concealed window
    // above the bed was replaced with wall art") — captured at the retry
    // decision point below and injected near the top of the very next
    // attempt's prompt, so a retry gets told what specifically went wrong
    // instead of just re-rolling the same generation blind.
    let pendingStage2RetryCorrectionHints: string[] | null = null;
    let stage2ReinforcedRetryUsed = false;
    const stage2DecisionImageUrl = (payload as any).imageUrl ?? (payload as any).baseImageUrl ?? null;

    type Stage2ValidatorLogArgs = {
      jobId?: string;
      imageId?: string;
      attempt?: number;
      validator: string;
      result: "PASS" | "FAIL";
      reason?: string;
    };

    const logValidatorContextError = (validator: string): void => {
      nLog(
        `[VALIDATOR_CONTEXT_ERROR]\nvalidator=${validator}\nmessage="validator executed without job context"`
      );
    };

    const logValidatorResult = ({ jobId, imageId, attempt, validator, result, reason }: Stage2ValidatorLogArgs): void => {
      if (!jobId || !imageId || !Number.isFinite(attempt)) {
        logValidatorContextError(validator);
        return;
      }

      logger.info("VALIDATOR_RESULT", jobLogContext(payload, {
        event: "VALIDATOR_RESULT",
        stage: "Stage2",
        validator,
        passed: result === "PASS",
        attempt,
      }));

      nLog(
        `[VALIDATOR_RESULT]\njob_id=${jobId}\nimage_id=${imageId}\nattempt=${attempt}\nvalidator=${validator}\nresult=${result}\nreason=${reason && reason.trim().length > 0 ? reason : "none"}`
      );

      if (result === "FAIL") {
        logger.error("VALIDATION_FAIL", jobLogContext(payload, {
          event: "VALIDATION_FAIL",
          stage: "Stage2",
          validator,
          reason: reason && reason.trim().length > 0 ? reason : "validator_fail",
        }));
      }
    };

    const logStage2AttemptAnchor = (attempt: number): void => {
      nLog(
        `[STAGE2_ATTEMPT]\njob_id=${payload.jobId}\nimage_id=${payload.imageId}\nattempt=${attempt}`
      );
    };

    const logStage2Candidate = (attempt: number, candidatePath: string): void => {
      nLog(
        `[STAGE2_CANDIDATE]\njob_id=${payload.jobId}\nimage_id=${payload.imageId}\nattempt=${attempt}\ncandidate_path=${candidatePath}`
      );
    };

    const logStage2Retry = (attempt: number, reason: string): void => {
      nLog(
        `[STAGE2_RETRY]\njob_id=${payload.jobId}\nimage_id=${payload.imageId}\nattempt=${attempt}\nreason=${reason}`
      );
    };

    const logValidateFinal = (attempt: number, decision: "accept" | "retry" | "reject", retries: number): void => {
      nLog(
        `[VALIDATE_FINAL]\njob_id=${payload.jobId}\nimage_id=${payload.imageId}\nattempt=${attempt}\ndecision=${decision}\nretries=${retries}`
      );
    };

    const logRefreshValidationTrace = (params: {
      specialistHardFail: boolean;
      geminiDecision: "PASS" | "FAIL";
      finalDecision: "ACCEPT" | "RETRY";
      reason?: string;
    }): void => {
      if (!isRefreshValidationFlow) return;
      nLog("[STAGE2_REFRESH_TRACE]", {
        jobId: payload.jobId,
        mode: "REFRESH",
        localUsed: false,
        specialistHardFail: params.specialistHardFail,
        geminiDecision: params.geminiDecision,
        finalDecision: params.finalDecision,
        reason: params.reason || "none",
      });
    };

    let stage2RetryGraceActivated = false;
    for (let attempt = 1; attempt <= MAX_STAGE2_RETRIES; attempt++) {
      logStage2AttemptAnchor(attempt);
      const emitStage2DecisionBreakdown = (params: {
        extremeLocalFail: boolean;
        topologyFail: boolean;
        invariantFail: boolean;
        compositeDecision: string;
        geminiConfirmStatus: string;
        complianceDecision: string;
        stage2Blocked: boolean;
        decisionPoint: "retry_schedule" | "final_block";
        reason: string;
      }) => {
        logger.info("STAGE2_DECISION_BREAKDOWN", {
          jobId: payload.jobId,
          imageurl: stage2DecisionImageUrl,
          attempt,
          extremeLocalFail: params.extremeLocalFail,
          topologyFail: params.topologyFail,
          invariantFail: params.invariantFail,
          compositeDecision: params.compositeDecision,
          geminiConfirmStatus: params.geminiConfirmStatus,
          complianceDecision: params.complianceDecision,
          stage2Blocked: params.stage2Blocked,
          decisionPoint: params.decisionPoint,
          reason: params.reason,
        });
      };

      logger.info("[STAGE2_RETRY_CONTEXT]", {
        jobId: payload.jobId,
        attempt,
        stagingStyle: normalizeForensicStagingStyle(stagingStyleNorm),
        failureType: pendingStage2StructuralFailureType,
        retryStrategy: pendingStage2RetryStrategy,
      });

      if (await stopIfCancelled("stage2_validation_loop")) return;
      const stage2ElapsedMs = Date.now() - t2;
      const stage2RetryGraceDeadlineMs = MAX_STAGE_RUNTIME_MS + STAGE2_RETRY_GRACE_MS;
      if (stage2ElapsedMs > MAX_STAGE_RUNTIME_MS) {
        // If attempt 2 was reached, allow a bounded grace window so retry generation can run.
        // This avoids terminaling immediately after retry scheduling under heavy baseline/telemetry overhead.
        if (attempt > 1 && !stage2RetryGraceActivated) {
          stage2RetryGraceActivated = true;
          const overrunMs = stage2ElapsedMs - MAX_STAGE_RUNTIME_MS;
          nLog("[STAGE2_RUNTIME_RETRY_GRACE]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            maxRuntimeMs: MAX_STAGE_RUNTIME_MS,
            overrunMs,
            graceMs: STAGE2_RETRY_GRACE_MS,
            action: "allow_retry_attempt_execution",
          });
        } else if (attempt > 1 && stage2RetryGraceActivated && stage2ElapsedMs <= stage2RetryGraceDeadlineMs) {
          // Retry grace already activated and still within grace budget; continue execution.
        } else {
          logEvent("SYSTEM_ERROR", { jobId: payload.jobId, stage: "2_validation_loop", kind: "timeout", elapsedMs: stage2ElapsedMs });
          stage2Blocked = true;
          stage2BlockedReason = "stage2_runtime_exceeded";
          // Same forensic-visibility gap as the completion guards above:
          // this can fire after one or more real Stage 2 attempts already
          // ran and got signed (attempt > 1 is exactly the case this grace
          // window exists for) — without this, that data never reaches any
          // log channel that survives PRODUCTION_LOG_MODE=true.
          emitJobAttemptSummary("BLOCKED");
          flushEnhanceForensicSnapshot({
            uploadUrl: (payload as any).remoteOriginalUrl || null,
            finalStatus: "blocked",
            warningsCount: 0,
            hardFail: true,
            completionGuard: "runtime_exceeded",
            finalOutputUrl: null,
          });
          await safeWriteJobStatus(
            payload.jobId,
            {
              status: "failed",
              errorMessage: "stage2_runtime_exceeded",
              reason: "stage2_runtime_exceeded",
            },
            "stage2_runtime_exceeded_terminal"
          );
          return;
        }
      }

      if (attempt > 1) {
        const retryAttempt = attempt - 1;
        const retryFailureType = pendingStage2StructuralFailureType;
        const useReinforcedRetry = pendingStage2RetryStrategy === "REINFORCED" && !stage2ReinforcedRetryUsed;
        let structuralConstraintBlock = "";
        const openingAuthoritativeRetry =
          STRUCTURAL_SIGNALS_ACTIVE &&
          retryAttempt === 1 &&
          pendingStage2RetryReason === "opening_authoritative_fail";

        if (openingAuthoritativeRetry) {
          const openingProtectionConstraint = `CRITICAL: Do NOT remove, resize, relocate, or occlude ANY windows or doors.
All openings must remain identical in position and size to the original image.`;
          structuralConstraintBlock = [structuralConstraintBlock, openingProtectionConstraint]
            .filter((part) => typeof part === "string" && part.trim().length > 0)
            .join("\n\n");
          nLog("[STAGE2_RETRY_CONSTRAINT_INJECTED] reason=opening_protection");
        }

        if (pendingStage2RetryReason && structuralBaseline && attempt >= 3) {
          const mode: "soft" | "hard" = attempt === 3 ? "soft" : "hard";
          const openingConstraintBlock = buildStructuralConstraintBlock(structuralBaseline, mode);
          const closetConstraint = buildClosetSurfaceExclusionConstraintBlock(structuralBaseline, mode);
          structuralConstraintBlock = [openingConstraintBlock, closetConstraint.block]
            .filter((part) => typeof part === "string" && part.trim().length > 0)
            .join("\n\n");

          if (structuralConstraintBlock) {
            logger.info({
              event: "STRUCTURAL_CONSTRAINT_INJECTED",
              jobId: payload.jobId,
              attempt,
              mode,
              retryReason: pendingStage2RetryReason,
              closetRegionCount: closetConstraint.regionCount,
            });
          }

          if (closetConstraint.regionCount > 0) {
            nLog(
              `[CLOSET][stage2] surface excluded – closet door region(s)=${closetConstraint.regionCount} attempt=${attempt} mode=${mode}`
            );
          }
        }
        if (useReinforcedRetry) {
          nLog("[STAGE2] Retry-1 using reinforced structural prompt");
        } else {
          nLog("[STAGE2] Retry using corrective structural prompt");
        }
        if (await stopIfCancelled("stage2_pre_retry_generation")) return;
        const retryStructuralBaseline = await resolveStructuralBaselineForValidation("stage2_generation_anchor_locked");
        const retryOutputPath = siblingOutPath(stage2InputResolved, `-2-retry${attempt - 1}`, ".webp");
        // IMPORTANT:
        // Retry-1 remains near-identical to initial Stage-2 generation except targeted
        // corrective constraints when an authoritative opening violation was detected.
        // It exists purely as a stochastic second attempt.
        // Do not introduce modified structural or eligibility behavior here.
        nLog("[STAGE2_PROMPT_SOURCE]", {
          source: "pipeline",
          retryType: "validator_forced_retry",
        });
        let retryStage2Path: string;
        try {
          retryStage2Path = await withMemoryPhase(
            "stage2_generation_retry_attempt",
            { attempt, strategy: useReinforcedRetry ? "reinforced" : "normal" },
            () => runStage2GenerationAttempt(stage2InputResolved, {
            roomType: payload.options.roomType,
            sceneType: sceneLabel as any,
            profile,
            referenceImagePath: undefined,
            stagingRegion: (sceneLabel === "exterior" && allowStaging) ? (stagingRegionGlobal as any) : undefined,
            stagingStyle: payload.options.stagingStyle || "standard_listing",
            sourceStage: stage2SourceStage,
            promptMode: stage2PromptMode,
            curtainRailLikely: jobContext.curtainRailLikely,
            jobId: payload.jobId,
            imageId: payload.imageId,
            outputPath: retryOutputPath,
            attempt,
            retryType: "validator_forced_retry",
            retryInstructions: undefined,
            retryCorrectionHints: pendingStage2RetryCorrectionHints || undefined,
            structuralRetryContext: {
                compositeFail: useReinforcedRetry,
                failureType: retryFailureType,
                attemptNumber: useReinforcedRetry ? 1 : attempt - 1,
              },
            layoutPlan: stage2LayoutPlan,
            structuralBaseline: retryStructuralBaseline,
            structuralConstraintBlock,
            modelReason: `stage2 unified retry ${attempt - 1}`,
          })
        );
          await consumeManualRetryAttemptIfNeeded("stage2_retry_generation", true);
        } catch (retryGenerationErr: any) {
          if (!isStage2RetryableGenerationError(retryGenerationErr)) {
            throw retryGenerationErr;
          }
          nLog("[STAGE2_GENERATION_RETRYABLE]", {
            jobId: payload.jobId,
            attempt,
            reason: retryGenerationErr?.code || retryGenerationErr?.message || String(retryGenerationErr),
          });
          stage2LocalReasons.push(retryGenerationErr?.code || "stage2_generation_retryable");
          pendingStage2StructuralFailureType = "STRUCTURAL_INVARIANT";
          pendingStage2RetryStrategy = "NORMAL";
          pendingStage2RetryReason = "opening_preservation";
          if (attempt < MAX_STAGE2_RETRIES) {
            logValidateFinal(attempt, "retry", attempt);
            logStage2Retry(attempt, "stage2_generation_retryable");
            continue;
          }

          const fallbackPath = stageLineage.stage1B.committed && stageLineage.stage1B.output
            ? stageLineage.stage1B.output
            : path1A;
          const fallbackStage: "1A" | "1B" = fallbackPath === path1A ? "1A" : "1B";
          stage2Blocked = true;
          stage2FallbackStage = fallbackStage;
          stage2BlockedReason = retryGenerationErr?.code || "stage2_generation_retryable_exhausted";
          fallbackUsed = fallbackStage === "1B" ? "stage2_structure_fallback_1b" : "stage2_structure_fallback_1a";
          path2 = fallbackPath;
          stage2CandidatePath = fallbackPath;
          break;
        }
        if (useReinforcedRetry) {
          stage2ReinforcedRetryUsed = true;
        }
        pendingStage2StructuralFailureType = null;
        pendingStage2RetryStrategy = null;
        pendingStage2RetryReason = null;
        pendingStage2RetryCorrectionHints = null;
        recordStage2AttemptOutput(attempt - 1, retryStage2Path);
        stage2CandidatePath = retryStage2Path;
        path2 = retryStage2Path;
        commitStageOutput("2", retryStage2Path);
        await trackImageResource("stage:2", retryStage2Path, `stage2-retry-${attempt - 1}`);
      }

      logStage2Candidate(attempt, path2);
      stage2AttemptsUsed = Math.max(stage2AttemptsUsed, attempt);
      stage2LocalReasons = [];
      let openingIdentityWarnings: string[] = [];
      stage2NeedsConfirm = false;

      const validationStartTime = Date.now();
      const validationStage: "1A" | "1B" | "2" = "2";
      const validationBasePathCandidate = stage2ValidationBaseline;

      if (typeof validationBasePathCandidate !== "string" || !validationBasePathCandidate.trim() || !String(path2 || "").trim()) {
        throw new Error("VALIDATION_INPUT_MISSING");
      }

      const validationBasePath = validationBasePathCandidate;

      nLog(`[STAGE2_VALIDATION_BASELINE]`, {
        jobId: payload.jobId,
        stage2InputPath: stage2InputResolved.substring(stage2InputResolved.length - 40),
        validationBasePath: validationBasePath.substring(validationBasePath.length - 40),
        stage2BaseStage,
        declutterEnabled: payload.options.declutter,
        path1BExists: !!path1B,
      });

      nLog(`[worker] ═══════════ Running Unified Structural Validation (attempt ${attempt}/${MAX_STAGE2_RETRIES}) ═══════════`);

      try {
        await logBaselineImageUrl({
          ctx: {
            jobId: payload.jobId,
            imageId: payload.imageId,
            stage: "2",
            attempt,
          },
          localPath: validationBasePath,
        });
      } catch (baselineSignErr: any) {
        nLog("[BASELINE_IMAGE_URL] sign failed", {
          jobId: payload.jobId,
          stage: "2",
          error: baselineSignErr?.message || String(baselineSignErr),
        });
      }

      nLog(`[VALIDATOR_INPUT] stage=2 attempt=${attempt} base=${validationBasePath} candidate=${path2}`);

      if (path2 === validationBasePath) {
        console.warn("[STAGE2_ERROR] Candidate equals baseline — Stage-2 output missing", {
          jobId: payload.jobId,
          attempt,
          base: validationBasePath,
          candidate: path2,
        });
        stage2LocalReasons.push("stage2_candidate_equals_baseline");
        pendingStage2StructuralFailureType = "STRUCTURAL_INVARIANT";
        pendingStage2RetryStrategy = "NORMAL";
        pendingStage2RetryReason = "opening_preservation";

        if (attempt < MAX_STAGE2_RETRIES) {
          logValidateFinal(attempt, "retry", attempt);
          logStage2Retry(attempt, "stage2_candidate_equals_baseline");
          continue;
        }

        const fallbackPath = stageLineage.stage1B.committed && stageLineage.stage1B.output
          ? stageLineage.stage1B.output
          : path1A;
        const fallbackStage: "1A" | "1B" = fallbackPath === path1A ? "1A" : "1B";
        stage2Blocked = true;
        stage2FallbackStage = fallbackStage;
        stage2BlockedReason = "stage2_candidate_equals_baseline";
        fallbackUsed = fallbackStage === "1B" ? "stage2_structure_fallback_1b" : "stage2_structure_fallback_1a";
        path2 = fallbackPath;
        stage2CandidatePath = fallbackPath;
        nLog(`[FALLBACK_TO_STAGE${fallbackStage}] reason=stage2_candidate_equals_baseline`);
        break;
      }

      effectiveValidationMode = "enforce";
      const stage2GeminiPolicy: "always" = "always";
      nLog(`[worker] Unified validation mode: configured=${structureValidatorMode} effective=${effectiveValidationMode} blocking=ON (deterministic_stage2)`);

      const stage2OutputCheck = checkStageOutput(path2, "2", payload.jobId);
      if (!stage2OutputCheck.readable) {
        const fallbackPath = stageLineage.stage1B.committed && stageLineage.stage1B.output
          ? stageLineage.stage1B.output
          : path1A;
        const fallbackStage: "1A" | "1B" = fallbackPath === path1A ? "1A" : "1B";
        nLog(`[worker] Stage output missing/unreadable before validation — falling back to best available prior stage`, {
          jobId: payload.jobId,
          stage: "2",
          path: path2,
          fallbackStage,
        });
        await completePartialJobWithSummary({
          jobId: payload.jobId,
          triggerStage: "2",
          finalStage: fallbackStage,
          finalPath: fallbackPath,
          pub1AUrl,
          pub1BUrl,
          sceneMeta: { ...sceneMeta },
          userMessage: fallbackStage === "1B"
            ? "We decluttered your image but could not safely stage it."
            : "We enhanced your image but could not safely stage it.",
          reason: "missing_stage_output",
          stageOutputs: { "1A": path1A, ...(path1B ? { "1B": path1B } : {}) },
          billingContext: {
            payload,
            sceneType: sceneLabel || "interior",
            stage1BUserSelected: originalUserDeclutter,
            geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
          },
        });
        return;
      }

      try {
        const stage2AttemptSigned = await captureSignedStageOutput("2", attempt, path2);
        annotateAttemptSignedUrl("2", attempt, stage2AttemptSigned);
      } catch (signErr) {
        nLog("[STAGE_OUTPUT_SIGNED] stage=2 prevalidation sign failed", {
          jobId: payload.jobId,
          attempt,
          error: (signErr as any)?.message || String(signErr),
        });
      }

      const normalizeValidatorReason = (reason: string): string => {
        const normalized = String(reason || "unknown")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "");
        return normalized || "unknown";
      };

      const detectMaterialOpeningFromSignals = (result: {
        status?: string;
        reason?: string;
        advisorySignals?: string[];
      } | null | undefined): boolean => {
        if (!result) return false;

        const materialTokens = new Set([
          "opening_removed",
          "opening_relocated",
          "opening_resized",
          "opening_infilled",
          "opening_sealed",
          "door_or_closet_partial_occlusion_not_allowed",
          "door_or_closet_blocked",
          "window_occlusion_exceeds_partial_threshold",
          "light_anchor_opening_infilled",
          "light_anchor_opening_removed",
          "light_anchor_opening_relocated",
          "opening_resize_ge_0_30",
        ]);

        const splitTokens = (value: string): string[] =>
          String(value || "")
            .split(/[|,;]/g)
            .map((token) => normalizeValidatorReason(token))
            .filter(Boolean);

        const reasonTokens = splitTokens(result.reason || "");
        const advisoryTokens = Array.isArray(result.advisorySignals)
          ? result.advisorySignals.flatMap((signal) => splitTokens(String(signal || "")))
          : [];

        return [...reasonTokens, ...advisoryTokens].some((token) => {
          for (const marker of materialTokens) {
            if (token === marker || token.startsWith(`${marker}_`)) return true;
          }
          return false;
        });
      };

      const clamp01 = (value: number): number => {
        if (!Number.isFinite(value)) return 0;
        return Math.max(0, Math.min(1, value));
      };

      type OpeningSignals = {
        removed: boolean;
        relocated: boolean;
        resized: boolean;
        resizeDelta: number;
        bandMismatch: boolean;
        classMismatch: boolean;
      };

      type OpeningStructuralSignalLevel = "none" | "advisory" | "strong" | "extreme";

      type OpeningStructuralSignalReason =
        | "opening_removed"
        | "opening_removed_and_relocated"
        | "opening_resize_extreme"
        | "opening_relocated_and_resized";

      type OpeningStructuralSignal = {
        type: OpeningStructuralSignalReason;
        confidence: Exclude<OpeningStructuralSignalLevel, "none">;
        resizeDelta?: number;
      };

      type SpecialistDecisionResult = {
        pass: boolean;
        hardFail: boolean;
        confidence: number;
        issueType: ValidationIssueType;
        issueTier: ValidationIssueTier;
        semanticIssueType?: ValidationIssueType;
        semanticIssueTier?: ValidationIssueTier;
        primaryStructuredIssue?: StructuredIssue;
        structuredIssues?: StructuredIssue[];
        severity?: "low" | "medium" | "high";
        // Human-readable description of what this specialist found wrong,
        // for retry-feedback prompt injection — see
        // pendingStage2RetryCorrectionHints. Only set when !pass.
        retryCorrectionHint?: string;
      };

      // Validator "reason" strings are internal/compound (pipe-delimited
      // fragments, e.g. "pass | window_artwork_replacement: W_curtain_1
      // (Closed curtain fully covering wall-mounted window above bed):
      // artwork confirmed occupying the window's own expected footprint:
      // ..."), not written as clean prose — but they already carry the one
      // thing a retry needs: which specific item, and what happened to it.
      // Deliberately no parsing/reformatting here (fragile against format
      // drift across validators); wrapped in a plain framing sentence and
      // handed to Gemini as-is, which reads real meaning out of it fine.
      const buildRetryCorrectionHint = (
        validator: "opening" | "fixture" | "envelope" | "floor",
        reason: string | undefined
      ): string | undefined => {
        const trimmed = String(reason || "").trim();
        if (!trimmed || trimmed === "specialist_unavailable") return undefined;
        const label =
          validator === "opening" ? "a window, door, or other opening"
          : validator === "fixture" ? "a fixed fixture"
          : validator === "envelope" ? "the room's structural envelope"
          : "the flooring";
        // job_eb89ba07: a corrective hint scoped only to the previous
        // attempt's specific failure (kitchen zone vanished) fixed exactly
        // that, but the retry then dropped a DIFFERENT zone (the far
        // wall's sliding door/windows/AC) that had been fine before — the
        // hint gave no reminder that everything else must also keep
        // surviving. The trailing sentence below is deliberately generic
        // (not itemized) so it applies regardless of which validator
        // triggered this hint or what else is in the room.
        return `The previous attempt on this image failed validation involving ${label}: ${trimmed}. Do not repeat this in this attempt — keep the original photo's real features exactly as shown, unaltered and unobstructed. This must not come at the cost of any other feature: every other structural element, opening, and fixture that was correctly preserved in the previous attempt must also remain exactly as shown in this attempt.`;
      };

      const HIGH_CONFIDENCE_THRESHOLD = 0.9;

      const normalizeSpecialistResult = (params: {
        validator: "opening" | "fixture" | "envelope" | "floor";
        status?: string;
        hardFail?: boolean;
        reason?: string;
        confidence?: number;
        advisorySignals?: string[];
        issueType?: ValidationIssueType;
        issueTier?: ValidationIssueTier;
        primaryStructuredIssue?: StructuredIssue;
        structuredIssues?: StructuredIssue[];
      }): SpecialistDecisionResult => {
        // SINGLE-AUTHORITY: Only explicit hardFail determines specialist failure.
        // status="fail" with hardFail=false is advisory — passed to Unified for adjudication.
        const pass = params.hardFail !== true;
        const preserveSemanticAuthority =
          (params.validator === "opening" || params.validator === "envelope") &&
          !!params.issueType &&
          params.issueType !== ISSUE_TYPES.NONE;
        const rawConfidence = Number(params.confidence);
        const confidence = Number.isFinite(rawConfidence)
          ? clamp01(rawConfidence)
          : pass
            ? 0
            : params.hardFail === true
              ? 0.9
              : 0.6;
        const issueType: ValidationIssueType = preserveSemanticAuthority
          ? (params.issueType || ISSUE_TYPES.UNIFIED_FAILURE)
          : pass
            ? ISSUE_TYPES.NONE
            : (params.issueType || ISSUE_TYPES.UNIFIED_FAILURE);
        const issueTier: ValidationIssueTier = preserveSemanticAuthority
          ? (params.issueTier || classifyIssueTier(issueType))
          : pass
            ? "none"
            : (params.issueTier || classifyIssueTier(issueType));
        const severity: "low" | "medium" | "high" | undefined = pass
          ? undefined
          : confidence >= HIGH_CONFIDENCE_THRESHOLD
            ? "high"
            : confidence >= 0.6
              ? "medium"
              : "low";

        return {
          pass,
          hardFail: params.hardFail === true,
          confidence,
          issueType,
          issueTier,
          semanticIssueType: preserveSemanticAuthority ? issueType : undefined,
          semanticIssueTier: preserveSemanticAuthority ? issueTier : undefined,
          primaryStructuredIssue: preserveSemanticAuthority ? params.primaryStructuredIssue : undefined,
          structuredIssues: preserveSemanticAuthority && Array.isArray(params.structuredIssues)
            ? params.structuredIssues
            : undefined,
          severity,
          retryCorrectionHint: pass ? undefined : buildRetryCorrectionHint(params.validator, params.reason),
        };
      };

      const extractOpeningSignals = (openingResult: { reason?: string; advisorySignals?: string[] }): OpeningSignals => {
        const reasonTokens = String(openingResult.reason || "")
          .split("|")
          .map((token) => token.trim().toLowerCase())
          .filter(Boolean);
        const advisoryTokens = Array.isArray(openingResult.advisorySignals)
          ? openingResult.advisorySignals.map((token) => String(token || "").trim().toLowerCase()).filter(Boolean)
          : [];

        const tokens = [...reasonTokens, ...advisoryTokens];
        const joined = tokens.join("|");

        const extractResizeDelta = (): number => {
          const resizeMatch = joined.match(/opening_resize(?:d_minor|_ge_0_30)?:(\d+(?:\.\d+)?)/i);
          if (resizeMatch && Number.isFinite(Number(resizeMatch[1]))) {
            return Number(resizeMatch[1]);
          }
          return 0;
        };

        const resizeDelta = extractResizeDelta();
        const resized =
          /(^|\|)opening_resized($|\|)/.test(joined) ||
          joined.includes("opening_resize_ge_0_30") ||
          joined.includes("opening_resized_minor:");

        return {
          removed: /(^|\|)opening_removed($|\|)/.test(joined),
          relocated: /(^|\|)opening_relocated($|\|)/.test(joined),
          resized,
          resizeDelta,
          bandMismatch: /(^|\|)opening_band_mismatch($|\|)/.test(joined),
          classMismatch: /(^|\|)opening_class_mismatch($|\|)/.test(joined),
        };
      };

      const evaluateOpeningStructuralConfidence = (
        signals: OpeningSignals
      ): { level: OpeningStructuralSignalLevel; reason?: OpeningStructuralSignalReason } => {
        if (signals.removed && signals.relocated) {
          return { level: "strong", reason: "opening_removed_and_relocated" };
        }

        if (signals.removed) {
          return { level: "strong", reason: "opening_removed" };
        }

        if (signals.relocated && signals.resized) {
          return { level: "strong", reason: "opening_relocated_and_resized" };
        }

        if (signals.resized && signals.resizeDelta >= 0.6) {
          return { level: "extreme", reason: "opening_resize_extreme" };
        }

        if (
          signals.relocated ||
          signals.resized ||
          signals.bandMismatch ||
          signals.classMismatch
        ) {
          return { level: "advisory" };
        }

        return { level: "none" };
      };

      let semanticWallDriftNorm = 0;
      let semanticOpeningsDeltaNorm = 0;
      let maskedEdgeDriftNorm = 0;
      let edgeOpeningRiskNorm = 0;
      let maskedDriftRegions: Array<{ bbox: [number, number, number, number]; score: number }> = [];
      let openingRegions: Array<{ bbox: [number, number, number, number]; type: "window" | "door" }> = [];

      try {
        if (LOCAL_VALIDATORS_FULL) {
          const semanticSignals = await withMemoryPhase(
            "stage2_semantic_validator",
            { attempt, validator: "semantic_structure" },
            () => runSemanticStructureValidator({
              originalImagePath: validationBasePath,
              enhancedImagePath: path2,
              scene: sceneLabel as any,
              mode: "log",
            })
          );
          const maskedSignals = await withMemoryPhase(
            "stage2_masked_edge_validator",
            { attempt, validator: "masked_edge" },
            () => runMaskedEdgeValidator({
              originalImagePath: validationBasePath,
              enhancedImagePath: path2,
              scene: sceneLabel as any,
              mode: "log",
              jobId: payload.jobId,
            })
          );

          semanticWallDriftNorm = clamp01(Number(semanticSignals?.walls?.driftRatio ?? 0));
          semanticOpeningsDeltaNorm = clamp01(
            Math.abs(semanticSignals?.windows?.change ?? 0) +
            Math.abs(semanticSignals?.doors?.change ?? 0) +
            Math.abs(semanticSignals?.openings?.created ?? 0) +
            Math.abs(semanticSignals?.openings?.closed ?? 0)
          );
          maskedEdgeDriftNorm = clamp01(Number(maskedSignals?.maskedEdgeDrift ?? 0));
          edgeOpeningRiskNorm = clamp01(Number(maskedSignals?.edgeOpeningRisk ?? 0));
          maskedDriftRegions = Array.isArray(maskedSignals?.maskedDriftRegions)
            ? maskedSignals.maskedDriftRegions
            : [];

          nLog("[STAGE2_HEURISTIC_SIGNALS]", {
            jobId: payload.jobId,
            attempt,
            semanticWallDrift: semanticWallDriftNorm,
            semanticOpeningsDelta: semanticOpeningsDeltaNorm,
            maskedEdgeDrift: maskedEdgeDriftNorm,
            edgeOpeningRisk: edgeOpeningRiskNorm,
            maskedDriftRegions,
          });

          if (!STRUCTURAL_SIGNALS_ACTIVE) {
            nLog("[STRUCTURAL_SIGNALS_LOG_ONLY]", {
              mode: STRUCTURAL_SIGNALS_MODE,
              jobId: payload.jobId,
              attempt,
              semanticOpeningsDelta: semanticOpeningsDeltaNorm,
              maskedEdgeDrift: maskedEdgeDriftNorm,
              wallDrift: semanticWallDriftNorm,
            });
          }
        } else {
          nLog("[LOCAL_VALIDATOR_TIER] FULL-only Stage2 semantic/masked validators skipped", {
            jobId: payload.jobId,
            tier: LOCAL_VALIDATOR_TIER,
            stage: "2",
            attempt,
          });
        }
      } catch (localGateErr: any) {
        nLog("[STAGE2_HEURISTIC_SIGNALS_ERROR]", {
          jobId: payload.jobId,
          attempt,
          error: localGateErr?.message || String(localGateErr),
        });
      }

      const heuristicPrecheckSignals: Stage2LocalSignals = {
        structuralDegreeChange: clamp01(Math.max(semanticWallDriftNorm, maskedEdgeDriftNorm)),
        wallDrift: clamp01(semanticWallDriftNorm),
        maskedEdgeDrift: clamp01(maskedEdgeDriftNorm),
        edgeOpeningRisk: clamp01(edgeOpeningRiskNorm),
        openingCountMismatch: clamp01(semanticOpeningsDeltaNorm),
        floorPlaneShift: 0,
        fixtureMismatch: 0,
        islandDetectionDrift: 0,
      };

      const heuristicPrecheckResult = LOCAL_VALIDATORS_FULL
        ? runUnifiedValidator(heuristicPrecheckSignals)
        : {
            decision: "PROCEED_TO_GEMINI" as const,
            severity: "LOW" as const,
            score: 0,
            warnings: [],
          };
      nLog("[STAGE2_VALIDATION_ADVISORY] heuristic_precheck log-only", {
        jobId: payload.jobId,
        imageId: payload.imageId,
        attempt,
        decision: heuristicPrecheckResult.decision,
        score: heuristicPrecheckResult.score,
        severity: heuristicPrecheckResult.severity,
        warnings: heuristicPrecheckResult.warnings,
      });

      let envelopePass = true;
      let openingPass = true;
      let fixturePass = true;
      let floorPass = true;
      // IMPORTANT:
      // "local" refers ONLY to heuristic validators (OpenCV/Sharp).
      // Specialist validators (Gemini-based) must NOT be treated as local.
      // Do not include specialist signals in heuristic filtering or stripping logic.
      const specialistAdvisorySignals: string[] = [];
      const collectedStructuralSignals: StructuralSignal[] = [];
      const specialistAdvisoryObservations: AdvisoryObservation[] = [];
      const specialistStructuredIssues: StructuredIssue[] = [];
      let openingAdvisoryObservations: AdvisoryObservation[] = [];
      let openingSignatureSignalDetected = false;
      let openingStructuralSignal: OpeningStructuralSignal | undefined;
      let openingStructuralSignalDetected = false;

      type Stage2SignalValidator = "openings" | "fixtures" | "floor" | "envelope";
      const appendAdvisories = (validator: Stage2SignalValidator, advisories: string[]) => {
        if (!Array.isArray(advisories) || advisories.length === 0) return;
        const normalized = advisories.map((signal) => `${validator}:${normalizeValidatorReason(String(signal || "advisory"))}`);
        specialistAdvisorySignals.push(...normalized);
        nLog("[VALIDATOR_ADVISORY]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          validator,
          advisorySignals: normalized,
        });
      };

      const specialistSignals = {
        openings: { pass: true, reason: "none" },
        fixtures: { pass: true, reason: "none" },
        floor: { pass: true, reason: "none" },
        envelope: { pass: true, reason: "none" },
      };

      const specialistResults: {
        opening: SpecialistDecisionResult;
        fixture: SpecialistDecisionResult;
        envelope: SpecialistDecisionResult;
        floor: SpecialistDecisionResult;
      } = {
        opening: { pass: true, hardFail: false, confidence: 0, issueType: ISSUE_TYPES.NONE, issueTier: "none" },
        fixture: { pass: true, hardFail: false, confidence: 0, issueType: ISSUE_TYPES.NONE, issueTier: "none" },
        envelope: { pass: true, hardFail: false, confidence: 0, issueType: ISSUE_TYPES.NONE, issueTier: "none" },
        floor: { pass: true, hardFail: false, confidence: 0, issueType: ISSUE_TYPES.NONE, issueTier: "none" },
      };

      type SpecialistIssueSignal = {
        validator: Stage2SignalValidator;
        issueType?: string;
        semanticIssueType?: string;
        semanticIssueTier?: string;
        hardFail?: boolean;
        reason?: string;
        confidence?: number;
        subtype?: string;
        advisorySignals?: string[];
        primaryStructuredIssue?: StructuredIssue;
        structuredIssues?: StructuredIssue[];
      };

      type StructuralClass =
        | "REMOVAL"
        | "COLLAPSE"
        | "OCCLUSION"
        | "UNKNOWN";

      function classifyStructuralSignal(
        signal: SpecialistIssueSignal,
        allSignals: SpecialistIssueSignal[]
      ): StructuralClass {
        const t = signal.issueType;

        if (
          t === ISSUE_TYPES.OPENING_INFILLED ||
          t === ISSUE_TYPES.OPENING_REMOVED ||
          t === ISSUE_TYPES.OPENING_SEALED
        ) {
          // SINGLE-AUTHORITY: Only explicit specialist hardFail triggers REMOVAL classification.
          // Confidence-only signals are advisory for Unified adjudication.
          if (signal.hardFail === true) {
            const hasEnvelopeSupport = allSignals.some(
              (s) =>
                s.issueType === ISSUE_TYPES.ENVELOPE_CORNER_FLATTENED ||
                s.issueType === ISSUE_TYPES.ENVELOPE_VERTICAL_EDGE_LOSS ||
                String(s.reason || "").includes("envelope_confirmed_structural_change")
            );
            if (hasEnvelopeSupport) {
              return "REMOVAL";
            }
          }

          return "UNKNOWN";
        }

        if (
          t === ISSUE_TYPES.ENVELOPE_CORNER_FLATTENED ||
          t === ISSUE_TYPES.ENVELOPE_VERTICAL_EDGE_LOSS
        ) {
          // SINGLE-AUTHORITY: Only explicit specialist hardFail triggers COLLAPSE.
          // Confidence alone must not bypass Unified.
          if (signal.hardFail === true) {
            return "COLLAPSE";
          }
          return "UNKNOWN";
        }

        if (
          t === ISSUE_TYPES.OPENING_RELOCATED ||
          t === ISSUE_TYPES.OPENING_RESIZED_MAJOR ||
          t === ISSUE_TYPES.OPENING_RESIZED_MINOR
        ) {
          return "OCCLUSION";
        }

        return "UNKNOWN";
      }

      const specialistIssueSignals: SpecialistIssueSignal[] = [];
      let specialistCompletionSummary: SpecialistCompletionSummary | undefined;

      const addSpecialistIssueSignal = (
        validator: Stage2SignalValidator,
        result: SpecialistDecisionResult,
        raw: {
          reason?: string;
          confidence?: number;
          advisorySignals?: string[];
          subtype?: string;
          primaryStructuredIssue?: StructuredIssue;
          structuredIssues?: StructuredIssue[];
        }
      ) => {
        specialistIssueSignals.push({
          validator,
          issueType: result.issueType,
          semanticIssueType: result.semanticIssueType,
          semanticIssueTier: result.semanticIssueTier,
          hardFail: result.hardFail,
          reason: raw.reason,
          confidence: Number.isFinite(Number(raw.confidence)) ? Number(raw.confidence) : undefined,
          subtype: raw.subtype,
          advisorySignals: Array.isArray(raw.advisorySignals) ? raw.advisorySignals : undefined,
          primaryStructuredIssue: raw.primaryStructuredIssue,
          structuredIssues: Array.isArray(raw.structuredIssues) ? raw.structuredIssues : undefined,
        });
      };

      // Extracted to a callable block (not just inline try body) so it can
      // be re-invoked against the SAME already-generated image when it
      // throws, before ever falling back to a full regenerate/fallback
      // decision — see the retry loop right after this block's closing
      // brace for why. Returns "fail_closed" (instead of directly
      // `break`-ing the outer Stage 2 attempt loop, which a nested
      // function can no longer reach) for the one internal case that must
      // hard-stop immediately with no retry at all — a genuine specialist
      // execution quorum failure, as opposed to this whole block throwing,
      // which the caller retries.
      const runSpecialistValidationBlock = async (): Promise<"success" | "fail_closed"> => {
        // Reset every accumulator this block writes to back to its initial
        // state on entry. Needed because this function can now run twice
        // for the same attempt (see the revalidate loop below) — without
        // this, a call that threw partway through (e.g. after processing
        // openings but before fixtures) would leave its partial results in
        // these outer-scope arrays/objects, and a retry would then push a
        // second, duplicate round on top rather than starting clean.
        envelopePass = true;
        openingPass = true;
        fixturePass = true;
        floorPass = true;
        specialistAdvisorySignals.length = 0;
        collectedStructuralSignals.length = 0;
        specialistAdvisoryObservations.length = 0;
        specialistStructuredIssues.length = 0;
        openingAdvisoryObservations = [];
        openingSignatureSignalDetected = false;
        openingStructuralSignal = undefined;
        openingStructuralSignalDetected = false;
        specialistSignals.openings = { pass: true, reason: "none" };
        specialistSignals.fixtures = { pass: true, reason: "none" };
        specialistSignals.floor = { pass: true, reason: "none" };
        specialistSignals.envelope = { pass: true, reason: "none" };
        specialistResults.opening = { pass: true, hardFail: false, confidence: 0, issueType: ISSUE_TYPES.NONE, issueTier: "none" };
        specialistResults.fixture = { pass: true, hardFail: false, confidence: 0, issueType: ISSUE_TYPES.NONE, issueTier: "none" };
        specialistResults.envelope = { pass: true, hardFail: false, confidence: 0, issueType: ISSUE_TYPES.NONE, issueTier: "none" };
        specialistResults.floor = { pass: true, hardFail: false, confidence: 0, issueType: ISSUE_TYPES.NONE, issueTier: "none" };
        specialistIssueSignals.length = 0;

        const { runEnvelopeValidator } = await import("./validators/envelopeValidator.js");
        const { runOpeningValidator } = await import("./validators/openingValidator.js");
        const { runFixtureValidator } = await import("./validators/fixtureValidator.js");
        const { runFloorIntegrityValidator } = await import("./validators/floorIntegrityValidator.js");

        const specialistBatchStartedAt = Date.now();
        const specialistTiming: Record<"opening" | "fixture" | "floor" | "envelope", {
          startTimestamp: number;
          endTimestamp: number;
          durationMs: number;
        }> = {
          opening: { startTimestamp: 0, endTimestamp: 0, durationMs: 0 },
          fixture: { startTimestamp: 0, endTimestamp: 0, durationMs: 0 },
          floor: { startTimestamp: 0, endTimestamp: 0, durationMs: 0 },
          envelope: { startTimestamp: 0, endTimestamp: 0, durationMs: 0 },
        };

        const runSpecialistWithTiming = async <T>(
          validator: "opening" | "fixture" | "floor" | "envelope",
          runner: () => Promise<T>
        ): Promise<T> => {
          const startTimestamp = Date.now();
          specialistTiming[validator].startTimestamp = startTimestamp;
          nLog("[SPECIALIST_VALIDATION_START]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            source: "main_stage2",
            validator,
            startTimestamp,
          });
          try {
            const result = await runner();
            const endTimestamp = Date.now();
            const durationMs = Math.max(0, endTimestamp - startTimestamp);
            specialistTiming[validator].endTimestamp = endTimestamp;
            specialistTiming[validator].durationMs = durationMs;
            nLog("[SPECIALIST_VALIDATION_COMPLETE]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              source: "main_stage2",
              validator,
              startTimestamp,
              endTimestamp,
              durationMs,
            });
            emitValidatorBlockEnd(payload.jobId, validator, durationMs);
            return result;
          } catch (err) {
            const endTimestamp = Date.now();
            const durationMs = Math.max(0, endTimestamp - startTimestamp);
            specialistTiming[validator].endTimestamp = endTimestamp;
            specialistTiming[validator].durationMs = durationMs;
            throw err;
          }
        };

        const openingBaselinePromise = resolveStructuralBaselineForValidation("stage2_opening_validator");
        const maxRetries = Math.max(0, Number(process.env.STAGE2_SPECIALIST_EXEC_RETRIES || 1));
        const timeoutMs = Math.max(0, Number(process.env.STAGE2_SPECIALIST_EXEC_TIMEOUT_MS || 45000));
        const openingTimeoutMs = Math.max(
          0,
          Number(process.env.STAGE2_SPECIALIST_OPENING_TIMEOUT_MS || timeoutMs * 2)
        );

        // Additive, switchable toggle (same discipline as STAGE2_PROMPT_VARIANT,
        // stage2.ts:815-859): only "off" changes anything. Unset / any other
        // value falls through to the existing chain, completely unaffected.
        // Testing-environment only — see worker/src/validators/openingEnvelopeValidator.ts
        // and worker/src/validators/fixtureFlooringValidator.ts for the split
        // validators the "off" path now runs (superseding singleCallStructuralValidator.ts,
        // which is retained unmodified for reference/comparison but is no
        // longer invoked from here).
        const stage2SpecialistValidatorsMode = String(process.env.STAGE2_SPECIALIST_VALIDATORS || "on").trim().toLowerCase();
        nLog("[STAGE2_SPECIALIST_VALIDATORS_MODE]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          requested: process.env.STAGE2_SPECIALIST_VALIDATORS || "on",
          mode: stage2SpecialistValidatorsMode,
        });

        let specialistOrchestration: { results: Record<string, any>; summary: any };
        if (stage2SpecialistValidatorsMode === "off") {
          const { runOpeningEnvelopeValidator } = await import("./validators/openingEnvelopeValidator.js");
          const { runFixtureFlooringValidator } = await import("./validators/fixtureFlooringValidator.js");
          const splitValidatorBaseline = await openingBaselinePromise;
          if (!splitValidatorBaseline) {
            // Fail closed, same posture as the existing chain's own fail-closed
            // check (namesOfMissingSpecialists / completedCount===0 gate) —
            // don't silently pass a job we couldn't actually validate.
            specialistOrchestration = {
              results: {},
              summary: {
                expectedSpecialistCount: 4,
                completedCount: 0,
                failedCount: 4,
                retryFailedCount: 0,
                namesOfMissingSpecialists: ["opening", "fixture", "floor", "envelope"],
                allSpecialistsSettled: true,
                allSpecialistsCompleted: false,
                lifecycles: [],
              },
            };
          } else {
            const [openingEnvelopeResult, fixtureFlooringResult] = await Promise.all([
              runOpeningEnvelopeValidator(validationBasePath, path2, splitValidatorBaseline, {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt,
              }),
              runFixtureFlooringValidator(validationBasePath, path2, splitValidatorBaseline, {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt,
              }),
            ]);
            nLog("[STAGE2_SPLIT_VALIDATOR_RESULT]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              openingStatus: openingEnvelopeResult.opening.status,
              envelopeStatus: openingEnvelopeResult.envelope.status,
              fixtureStatus: fixtureFlooringResult.fixture.status,
              floorStatus: fixtureFlooringResult.floor.status,
              openingMaterialAlteredItemIds: openingEnvelopeResult.materialAlteredItems.map((i) => i.id),
              openingLowMaterialityItemIds: openingEnvelopeResult.lowMaterialityItems.map((i) => i.id),
              fixtureMaterialAlteredItemIds: fixtureFlooringResult.materialAlteredItems.map((i) => i.id),
              fixtureLowMaterialityItemIds: fixtureFlooringResult.lowMaterialityItems.map((i) => i.id),
            });
            specialistOrchestration = {
              results: {
                opening: openingEnvelopeResult.opening,
                envelope: openingEnvelopeResult.envelope,
                fixture: fixtureFlooringResult.fixture,
                floor: fixtureFlooringResult.floor,
              },
              summary: {
                expectedSpecialistCount: 4,
                completedCount: 4,
                failedCount: 0,
                retryFailedCount: 0,
                namesOfMissingSpecialists: [],
                allSpecialistsSettled: true,
                allSpecialistsCompleted: true,
                lifecycles: [],
              },
            };
          }
        } else {
          specialistOrchestration = await orchestrateSpecialistsWithRetry<any>({
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            source: "main_stage2",
            maxRetries,
            timeoutMs,
            timeoutMsBySpecialist: {
              opening: openingTimeoutMs,
              fixture: timeoutMs,
              floor: timeoutMs,
              envelope: timeoutMs,
            },
            tasks: {
              opening: () => runSpecialistWithTiming("opening", async () => {
                const resolvedOpeningBaseline = await openingBaselinePromise;
                return runOpeningValidator(validationBasePath, path2, {
                  jobId: payload.jobId,
                  imageId: payload.imageId,
                  attempt,
                  baseline: resolvedOpeningBaseline || undefined,
                });
              }),
              fixture: () => runSpecialistWithTiming("fixture", async () => runFixtureValidator(validationBasePath, path2, {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt,
              })),
              floor: () => runSpecialistWithTiming("floor", async () => runFloorIntegrityValidator(validationBasePath, path2, {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt,
              })),
              envelope: () => runSpecialistWithTiming("envelope", async () => runEnvelopeValidator(validationBasePath, path2, {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt,
              })),
            },
          });
        }
        specialistCompletionSummary = specialistOrchestration.summary;

        const opRes = specialistOrchestration.results.opening || {
          status: "error",
          hardFail: false,
          reason: "specialist_unavailable",
          confidence: 0,
          advisorySignals: [],
          issueType: ISSUE_TYPES.NONE,
          issueTier: "none",
          primaryStructuredIssue: undefined,
          structuredIssues: [],
          advisoryObservations: [],
          openingRegions: [],
          structuralSignals: [],
        };
        const fixRes = specialistOrchestration.results.fixture || {
          status: "error",
          hardFail: false,
          reason: "specialist_unavailable",
          confidence: 0,
          advisorySignals: [],
          issueType: ISSUE_TYPES.NONE,
          issueTier: "none",
        };
        const floorRes = specialistOrchestration.results.floor || {
          status: "error",
          hardFail: false,
          reason: "specialist_unavailable",
          confidence: 0,
          advisorySignals: [],
          issueType: ISSUE_TYPES.NONE,
          issueTier: "none",
        };
        const envRes = specialistOrchestration.results.envelope || {
          status: "error",
          hardFail: false,
          reason: "specialist_unavailable",
          confidence: 0,
          advisorySignals: [],
          issueType: ISSUE_TYPES.NONE,
          issueTier: "none",
          primaryStructuredIssue: undefined,
          structuredIssues: [],
          structuralSignals: [],
        };

        const totalConcurrentDurationMs = Math.max(0, Date.now() - specialistBatchStartedAt);
        const equivalentSequentialDurationMs =
          specialistTiming.opening.durationMs
          + specialistTiming.fixture.durationMs
          + specialistTiming.floor.durationMs
          + specialistTiming.envelope.durationMs;
        const estimatedSavingsMs = Math.max(0, equivalentSequentialDurationMs - totalConcurrentDurationMs);
        nLog("[SPECIALIST_VALIDATION_SUMMARY]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          source: "main_stage2",
          openingDurationMs: specialistTiming.opening.durationMs,
          fixtureDurationMs: specialistTiming.fixture.durationMs,
          floorDurationMs: specialistTiming.floor.durationMs,
          envelopeDurationMs: specialistTiming.envelope.durationMs,
          totalConcurrentDurationMs,
          equivalentSequentialDurationMs,
          estimatedSavingsMs,
        });

        if (Array.isArray(opRes.structuralSignals)) {
          collectedStructuralSignals.push(...opRes.structuralSignals);
        }
        specialistResults.opening = normalizeSpecialistResult({
          validator: "opening",
          status: opRes.status,
          hardFail: opRes.hardFail,
          reason: opRes.reason,
          confidence: opRes.confidence,
          advisorySignals: opRes.advisorySignals,
          issueType: opRes.issueType,
          issueTier: opRes.issueTier,
          primaryStructuredIssue: opRes.primaryStructuredIssue,
          structuredIssues: opRes.structuredIssues,
        });
        nLog("[SPECIALIST_CLASSIFICATION]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          validator: "opening",
          pass: specialistResults.opening.pass,
          confidence: specialistResults.opening.confidence,
          issueType: specialistResults.opening.issueType,
          issueTier: specialistResults.opening.issueTier,
        });
        addSpecialistIssueSignal("openings", specialistResults.opening, {
          reason: opRes.reason,
          confidence: opRes.confidence,
          advisorySignals: opRes.advisorySignals,
          subtype: (opRes as any).subtype,
          primaryStructuredIssue: opRes.primaryStructuredIssue,
          structuredIssues: opRes.structuredIssues,
        });
        if (Array.isArray(specialistResults.opening.structuredIssues) && specialistResults.opening.structuredIssues.length > 0) {
          specialistStructuredIssues.push(...specialistResults.opening.structuredIssues);
        }
        appendAdvisories("openings", opRes.advisorySignals || []);
        openingAdvisoryObservations = Array.isArray(opRes.advisoryObservations)
          ? opRes.advisoryObservations
          : [];
        openingRegions = Array.isArray(opRes.openingRegions) ? opRes.openingRegions : [];
        openingSignatureSignalDetected = (opRes.advisorySignals || [])
          .map((signal) => normalizeValidatorReason(String(signal || "")))
          .some((signal) => signal === "opening_signature_mismatch");
        const openingHardFail = opRes.hardFail === true;
        const hasMaterialOpeningViolation = openingHardFail;

        if (hasMaterialOpeningViolation) {
          openingPass = false;
          specialistSignals.openings = {
            pass: false,
            reason: opRes.reason || "material_opening_change_detected",
          };
          nLog("[VALIDATOR_HARD_FAIL]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "openings",
            reason: specialistSignals.openings.reason,
            confidence: opRes.confidence,
            source: "opening_validator",
            issueType: specialistResults.opening.issueType,
            issueTier: specialistResults.opening.issueTier,
          });
          nLog("[STAGE2_VALIDATION_SIGNAL_FAIL] openings");
          logValidatorResult({
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "openingValidator",
            result: "FAIL",
            reason: normalizeValidatorReason(specialistSignals.openings.reason),
          });
        } else {
          openingPass = true;
          specialistSignals.openings = {
            pass: true,
            reason: specialistResults.opening.issueType !== ISSUE_TYPES.NONE
              ? (opRes.reason || specialistResults.opening.issueType)
              : "none",
          };
          if (opRes.status === "fail") {
            nLog("[VALIDATOR_ADVISORY_NON_BLOCKING] openings reported fail without hardFail", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              validator: "openings",
              reason: opRes.reason || "opening_status_fail_non_blocking",
              confidence: opRes.confidence,
              action: "continue_to_unified",
            });
          }
          if (specialistResults.opening.issueType !== ISSUE_TYPES.NONE) {
            nLog("[OPENING_SEMANTIC_AUTHORITY_PRESERVED]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              hardFail: specialistResults.opening.hardFail,
              issueType: specialistResults.opening.issueType,
              issueTier: specialistResults.opening.issueTier,
              structuredIssueCount: specialistResults.opening.structuredIssues?.length ?? 0,
              action: "preserve_semantic_authority_continue_unified",
            });
          }
        }

        // HIGH-CONFIDENCE REMOVAL GUARD: Prevent sensor-based downgrade for undeniable opening removals.
        // When the opening validator explicitly hard-failed with opening_removed or opening_infilled
        // at high confidence and no occlusion evidence, preserve the hard-fail and skip the
        // sensor pass path that would otherwise log a misleading PASS.
        const openingOcclusionIndicator = /\b(curtains?|blinds?|drapes?|window[\s_-]?coverings?|beds?|headboards?|sofas?|couches?|chairs?|plants?|leaves?|lamps?|shel(?:f|ves)|decor|furniture|furnishings?|nightstands?|side[\s_-]?tables?)\b/i.test(
          [opRes.reason || "", ...(opRes.advisorySignals || [])].join(" ")
        );
        const isHighConfidenceOpeningRemoval =
          hasMaterialOpeningViolation &&
          (specialistResults.opening.issueType === ISSUE_TYPES.OPENING_REMOVED ||
           specialistResults.opening.issueType === ISSUE_TYPES.OPENING_INFILLED) &&
          (opRes.confidence ?? 0) >= 0.9 &&
          !openingOcclusionIndicator;

        if (isHighConfidenceOpeningRemoval) {
          nLog("[OPENING_HIGH_CONFIDENCE_REMOVAL_GUARD]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            issueType: specialistResults.opening.issueType,
            confidence: opRes.confidence,
            reason: opRes.reason,
            action: "preserve_hard_fail_skip_sensor_downgrade",
          });
        }

        const openingSignals = extractOpeningSignals(opRes);
        const openingConfidence = evaluateOpeningStructuralConfidence(openingSignals);
        const openingReason = openingConfidence.reason;
        openingStructuralSignalDetected =
          openingConfidence.level === "strong" || openingConfidence.level === "extreme";

        nLog("[OPENING_STRUCTURAL_SIGNAL]", {
          openingStructuralSignal: openingStructuralSignalDetected,
          signalLevel: openingConfidence.level,
          reason: openingReason || "none",
          removed: openingSignals.removed,
          relocated: openingSignals.relocated,
          resized: openingSignals.resized,
          resizeDelta: openingSignals.resizeDelta,
          bandMismatch: openingSignals.bandMismatch,
          classMismatch: openingSignals.classMismatch,
        });

        if (openingStructuralSignalDetected && openingReason) {
          const confidenceLevel = openingConfidence.level;
          appendAdvisories("openings", [
            "opening_structural_signal:true",
            `opening_structural_signal_reason:${openingReason}`,
          ]);

          openingStructuralSignal = {
            type: openingReason,
            confidence: confidenceLevel === "strong" || confidenceLevel === "extreme" ? confidenceLevel : "advisory",
            resizeDelta: Number.isFinite(openingSignals.resizeDelta)
              ? openingSignals.resizeDelta
              : undefined,
          };
        }

        if (openingConfidence.level === "extreme") {
          nLog("[OPENING_STRUCTURAL_CANDIDATE]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            signalLevel: openingConfidence.level,
            reason: openingReason,
            action: "escalate_gemini_confirmation",
          });
        }

        if (openingConfidence.level === "strong") {
          nLog("[OPENING_STRUCTURAL_ESCALATION]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            signalLevel: openingConfidence.level,
            reason: openingReason,
            action: "escalate_gemini_strong_cue",
          });
        }

        if (openingConfidence.level === "advisory") {
          nLog("[OPENING_STRUCTURAL_ADVISORY]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            signalLevel: openingConfidence.level,
            reason: openingReason,
            action: "advisory_only",
          });
        }

        // Skip the sensor-pass downgrade path when the high-confidence removal guard is active.
        // The opening FAIL is preserved; sensor signals are still extracted above for telemetry.
        if (!isHighConfidenceOpeningRemoval) {
          nLog("[STAGE2_VALIDATION_A] openings sensor pass (Gemini adjudicates structural cues)");
          nLog("[OPENING_SIGNATURE_TELEMETRY]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            signalDetected: openingSignatureSignalDetected,
            decision: "proceed",
            decisionPath: "post_opening_validator",
            stage2Blocked,
          });
          logValidatorResult({
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "openingValidator",
            result: "PASS",
            reason:
              openingConfidence.level !== "none"
                ? normalizeValidatorReason(`sensor_${openingReason || "opening_signal"}`)
                : "none",
          });
        }

        specialistResults.fixture = normalizeSpecialistResult({
          validator: "fixture",
          status: fixRes.status,
          hardFail: fixRes.hardFail,
          reason: fixRes.reason,
          confidence: fixRes.confidence,
          advisorySignals: fixRes.advisorySignals,
          issueType: fixRes.issueType,
          issueTier: fixRes.issueTier,
        });
        nLog("[SPECIALIST_CLASSIFICATION]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          validator: "fixture",
          pass: specialistResults.fixture.pass,
          confidence: specialistResults.fixture.confidence,
          issueType: specialistResults.fixture.issueType,
          issueTier: specialistResults.fixture.issueTier,
        });
        addSpecialistIssueSignal("fixtures", specialistResults.fixture, {
          reason: fixRes.reason,
          confidence: fixRes.confidence,
          advisorySignals: fixRes.advisorySignals,
          subtype: (fixRes as any).subtype,
        });
        appendAdvisories("fixtures", fixRes.advisorySignals || []);
        const fixtureHardFail = fixRes.hardFail === true;
        fixturePass = !fixtureHardFail;
        if (fixtureHardFail) {
          specialistSignals.fixtures = { pass: false, reason: fixRes.reason || "fixture_signal_fail" };
          nLog("[VALIDATOR_HARD_FAIL]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "fixtures",
            reason: specialistSignals.fixtures.reason,
            confidence: fixRes.confidence,
            issueType: specialistResults.fixture.issueType,
            issueTier: specialistResults.fixture.issueTier,
          });
          nLog("[STAGE2_VALIDATION_SIGNAL_FAIL] fixtures");
          logValidatorResult({
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "fixtureValidator",
            result: "FAIL",
            reason: normalizeValidatorReason(specialistSignals.fixtures.reason),
          });
        } else {
          specialistSignals.fixtures = { pass: true, reason: "none" };
          if (fixRes.status === "fail") {
            nLog("[VALIDATOR_ADVISORY_NON_BLOCKING] fixtures reported fail without hardFail", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              validator: "fixtures",
              reason: fixRes.reason || "fixture_status_fail_non_blocking",
              confidence: fixRes.confidence,
              action: "continue_to_unified",
            });
          }
          nLog("[STAGE2_VALIDATION_A] fixtures pass");
          logValidatorResult({
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "fixtureValidator",
            result: "PASS",
            reason: "none",
          });
        }

        specialistResults.floor = normalizeSpecialistResult({
          validator: "floor",
          status: floorRes.status,
          hardFail: floorRes.hardFail,
          reason: floorRes.reason,
          confidence: floorRes.confidence,
          advisorySignals: floorRes.advisorySignals,
          issueType: floorRes.issueType,
          issueTier: floorRes.issueTier,
        });
        nLog("[SPECIALIST_CLASSIFICATION]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          validator: "floor",
          pass: specialistResults.floor.pass,
          confidence: specialistResults.floor.confidence,
          issueType: specialistResults.floor.issueType,
          issueTier: specialistResults.floor.issueTier,
        });
        addSpecialistIssueSignal("floor", specialistResults.floor, {
          reason: floorRes.reason,
          confidence: floorRes.confidence,
          advisorySignals: floorRes.advisorySignals,
          subtype: (floorRes as any).subtype,
        });
        appendAdvisories("floor", floorRes.advisorySignals || []);
        const floorHardFail = floorRes.hardFail === true;
        floorPass = !floorHardFail;
        if (floorHardFail) {
          specialistSignals.floor = { pass: false, reason: floorRes.reason || "floor_signal_fail" };
          nLog("[VALIDATOR_HARD_FAIL]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "floor",
            reason: specialistSignals.floor.reason,
            confidence: floorRes.confidence,
            issueType: specialistResults.floor.issueType,
            issueTier: specialistResults.floor.issueTier,
          });
          nLog("[STAGE2_VALIDATION_SIGNAL_FAIL] floor");
          logValidatorResult({
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "floorIntegrityValidator",
            result: "FAIL",
            reason: normalizeValidatorReason(specialistSignals.floor.reason),
          });
        } else {
          specialistSignals.floor = { pass: true, reason: "none" };
          if (floorRes.status === "fail") {
            nLog("[VALIDATOR_ADVISORY_NON_BLOCKING] floor reported fail without hardFail", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              validator: "floor",
              reason: floorRes.reason || "floor_status_fail_non_blocking",
              confidence: floorRes.confidence,
              action: "continue_to_unified",
            });
          }
          nLog("[STAGE2_VALIDATION_B] floor pass");
          logValidatorResult({
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "floorIntegrityValidator",
            result: "PASS",
            reason: "none",
          });
        }

        if (Array.isArray(envRes.structuralSignals)) {
          collectedStructuralSignals.push(...envRes.structuralSignals);
        }
        specialistResults.envelope = normalizeSpecialistResult({
          validator: "envelope",
          status: envRes.status,
          hardFail: envRes.hardFail,
          reason: envRes.reason,
          confidence: envRes.confidence,
          advisorySignals: envRes.advisorySignals,
          issueType: envRes.issueType,
          issueTier: envRes.issueTier,
          primaryStructuredIssue: envRes.primaryStructuredIssue,
          structuredIssues: envRes.structuredIssues,
        });
        nLog("[SPECIALIST_CLASSIFICATION]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          validator: "envelope",
          pass: specialistResults.envelope.pass,
          confidence: specialistResults.envelope.confidence,
          issueType: specialistResults.envelope.issueType,
          issueTier: specialistResults.envelope.issueTier,
        });
        addSpecialistIssueSignal("envelope", specialistResults.envelope, {
          reason: envRes.reason,
          confidence: envRes.confidence,
          advisorySignals: envRes.advisorySignals,
          subtype: (envRes as any).subtype,
          primaryStructuredIssue: envRes.primaryStructuredIssue,
          structuredIssues: envRes.structuredIssues,
        });
        if (Array.isArray(specialistResults.envelope.structuredIssues) && specialistResults.envelope.structuredIssues.length > 0) {
          specialistStructuredIssues.push(...specialistResults.envelope.structuredIssues);
        }
        appendAdvisories("envelope", envRes.advisorySignals || []);
        const envelopeHardFail = envRes.hardFail === true;
        envelopePass = !envelopeHardFail;
        if (envelopeHardFail) {
          specialistSignals.envelope = { pass: false, reason: envRes.reason || "envelope_signal_fail" };
          nLog("[VALIDATOR_HARD_FAIL]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "envelope",
            reason: specialistSignals.envelope.reason,
            confidence: envRes.confidence,
            issueType: specialistResults.envelope.issueType,
            issueTier: specialistResults.envelope.issueTier,
          });
          nLog("[STAGE2_VALIDATION_SIGNAL_FAIL] envelope");
          logValidatorResult({
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "envelopeValidator",
            result: "FAIL",
            reason: normalizeValidatorReason(specialistSignals.envelope.reason),
          });
        } else {
          specialistSignals.envelope = {
            pass: true,
            reason: envRes.reason || specialistResults.envelope.issueType || "none",
          };
          if (envRes.status === "fail") {
            nLog("[VALIDATOR_ADVISORY_NON_BLOCKING] envelope reported fail without hardFail", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              validator: "envelope",
              reason: envRes.reason || "envelope_status_fail_non_blocking",
              confidence: envRes.confidence,
              action: "continue_to_unified",
            });
          }
          if (specialistResults.envelope.issueType !== ISSUE_TYPES.NONE) {
            nLog("[ENVELOPE_SEMANTIC_AUTHORITY_PRESERVED]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              hardFail: specialistResults.envelope.hardFail,
              issueType: specialistResults.envelope.issueType,
              issueTier: specialistResults.envelope.issueTier,
              structuredIssueCount: specialistResults.envelope.structuredIssues?.length ?? 0,
              action: "preserve_semantic_authority_continue_unified",
            });
          }
          if (Array.isArray(specialistResults.envelope.structuredIssues) && specialistResults.envelope.structuredIssues.length > 0) {
            nLog("[ENVELOPE_STRUCTURED_ISSUES_PROPAGATED]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              count: specialistResults.envelope.structuredIssues.length,
              issues: specialistResults.envelope.structuredIssues.map((issue) => ({
                type: issue.type,
                object: issue.object,
                action: issue.action,
                severity: issue.severity,
                confidence: issue.confidence,
                evidence: issue.evidence,
              })),
            });
          }
          nLog("[STAGE2_VALIDATION_B] envelope pass");
          logValidatorResult({
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: "envelopeValidator",
            result: "PASS",
            reason: "none",
          });
        }

        nLog("[STAGE2_SPECIALIST_SIGNALS]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          signals: specialistSignals,
          advisorySignals: specialistAdvisorySignals,
          nonBlocking: true,
        });

        if (specialistCompletionSummary && specialistCompletionSummary.namesOfMissingSpecialists.length > 0) {
          nLog("[STAGE2_SPECIALIST_UNAVAILABLE]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            unavailableSpecialists: specialistCompletionSummary.namesOfMissingSpecialists,
            action: "block_stage2_fail_closed",
          });
        }

        if (specialistCompletionSummary) {
          const missingSpecialists = specialistCompletionSummary.namesOfMissingSpecialists;
          const specialistExecutionFailed = missingSpecialists.length > 0;
          const specialistQuorumFailed = specialistCompletionSummary.completedCount === 0;
          if (specialistExecutionFailed || specialistQuorumFailed) {
            const reasonTokens: string[] = [];
            if (specialistQuorumFailed) reasonTokens.push("quorum_zero");
            if (specialistExecutionFailed) reasonTokens.push(`missing_${missingSpecialists.join("_") || "unknown"}`);
            const failClosedReason = `specialist_execution_failed:${reasonTokens.join("|")}`;
            const fallbackPath = stageLineage.stage1B.committed && stageLineage.stage1B.output
              ? stageLineage.stage1B.output
              : path1A;
            const fallbackStage = fallbackPath === path1A ? "1A" : "1B";
            stage2Blocked = true;
            stage2FallbackStage = fallbackStage;
            stage2BlockedReason = failClosedReason;
            fallbackUsed = fallbackStage === "1B" ? "stage2_structure_fallback_1b" : "stage2_structure_fallback_1a";
            path2 = fallbackPath;
            stage2CandidatePath = fallbackPath;
            setStage2AttemptValidation(path2, "gemini", [failClosedReason]);
            nLog("[STAGE2_SPECIALIST_EXECUTION_FAIL_CLOSED]", {
              jobId: payload.jobId,
              imageId: payload.imageId,
              attempt,
              completedCount: specialistCompletionSummary.completedCount,
              expectedSpecialistCount: specialistCompletionSummary.expectedSpecialistCount,
              unavailableSpecialists: missingSpecialists,
              action: "blocked_pre_unified",
              reason: failClosedReason,
            });
            logValidateFinal(attempt, "reject", attempt - 1);
            return "fail_closed";
          }
        }

        // --- Build structured AdvisoryObservation[] from specialist results ---
        // SPECIALIST QUESTION FORMAT: Neutral, non-leading questions that guide
        // Unified Validator's attention without asserting that a change occurred.
        const buildValidationQuestion = (
          issueType: string,
          category: string
        ): { question: string; context: string } => {
          const it = String(issueType || "").toLowerCase();

          // ── Openings ──
          if (it.includes("opening_removed") || it.includes("opening_infilled") || it.includes("opening_sealed"))
            return {
              question: "Is there an opening (door or window) in this area that appears to have been removed, filled in, or significantly altered compared to the original image?",
              context: "Automated analysis flagged a potential difference in opening presence at this location.",
            };
          if (it.includes("opening_resized") || it.includes("opening_size_reduction"))
            return {
              question: "Does the size of the opening (window or door) in this area appear to differ between the original and enhanced images?",
              context: "Automated analysis flagged a potential dimensional change in an opening at this location.",
            };
          if (it.includes("opening_relocated"))
            return {
              question: "Does the position of any opening (window or door) in this area appear to differ between the original and enhanced images?",
              context: "Automated analysis flagged a potential positional shift of an opening.",
            };

          // ── Envelope ──
          if (it.includes("envelope_vertical_edge_loss"))
            return {
              question: "Does the wall structure at this junction appear to have changed? Specifically, are vertical boundary lines at a structural junction (such as a doorway, recess, or corner) present in both images?",
              context: "Automated analysis flagged a potential change in vertical edge density at a structural junction.",
            };
          if (it.includes("envelope_corner_flattened"))
            return {
              question: "Does the wall structure or room geometry in this corner area appear to have changed, such as two wall planes that met at a vertical corner now appearing as a single continuous surface?",
              context: "Automated analysis flagged a potential change at a wall corner junction.",
            };
          if (it.includes("envelope") || it.includes("wall_changed") || it.includes("wall_plane")) {
            if (it.includes("confirmed") || it.includes("continuoussurface") || it.includes("boundary"))
              return {
                question: "Does the wall or room geometry at this location appear to differ between the images? For example, does a previously recessed or indented area now appear as a flat continuous surface?",
                context: "Automated analysis flagged a potential change in wall depth or surface continuity.",
              };
            return {
              question: "Does the wall structure or room geometry in this area appear to have changed, such as a corner, recess, or wall plane being different between the images?",
              context: "Automated analysis flagged a potential wall or envelope difference at this location.",
            };
          }

          // ── Fixtures ──
          if (it.includes("fixture") || it.includes("ceiling") || it.includes("pendant") || it.includes("plumbing"))
            return {
              question: "Are there any fixtures in this area (e.g. lights, HVAC units, sinks, pendants) that differ in count, type, or position compared to the original image?",
              context: "Automated analysis flagged a potential difference in fixed features at this location.",
            };

          // ── Floor ──
          if (it.includes("floor"))
            return {
              question: "Does the flooring material or surface in this area appear to differ from the original image?",
              context: "Automated analysis flagged a potential change in floor surface at this location.",
            };

          return {
            question: `Does the structural consistency of the ${category} area appear to differ between the original and enhanced images?`,
            context: `Automated analysis flagged a potential structural difference for ${category}.`,
          };
        };

        /** Generate a human-readable location description from bbox + approximate bucket */
        const describeLocation = (
          approxLoc: AdvisoryObservation["approximateLocation"] | undefined,
          category: string,
          bbox?: [number, number, number, number]
        ): string => {
          const base = approxLoc ? approxLoc.replace(/-/g, " ") : "unspecified area";
          if (category === "openings") return `${base} wall — near opening`;
          if (category === "envelope") return `${base} wall area`;
          if (category === "floor") return `${base} floor area`;
          if (category === "fixtures") return `${base} — near fixture`;
          return `${base}`;
        };

        const bboxToLocation = (bbox: [number, number, number, number]): AdvisoryObservation["approximateLocation"] => {
          const cx = (bbox[0] + bbox[2]) / 2;
          if (cx < 0.2) return "left";
          if (cx < 0.4) return "center-left";
          if (cx < 0.6) return "center";
          if (cx < 0.8) return "center-right";
          return "right";
        };

        const specialistAdvisoryObservationsBatch: AdvisoryObservation[] = [];

        if (openingAdvisoryObservations.length > 0) {
          specialistAdvisoryObservationsBatch.push(...openingAdvisoryObservations);
        }

        for (const sig of specialistIssueSignals) {
          if (!sig.issueType || sig.issueType === "none") continue;
          if (sig.validator === "openings" && openingAdvisoryObservations.length > 0) continue;
          const validatorDomain = (sig.validator === "openings" ? "openings" : sig.validator === "fixtures" ? "fixtures" : sig.validator) as AdvisoryObservation["validator"];

          // Try to find a matching bbox — prefer structural signal region, fall back to openingRegions
          let bbox: [number, number, number, number] | undefined;
          let approxLocation: AdvisoryObservation["approximateLocation"];
          if (sig.validator === "openings") {
            // First, try to find a structural signal that matches this issue type
            const matchingSignal = collectedStructuralSignals.find(
              (s) => s.source === "openingPreservation" && s.openingId
            );
            if (matchingSignal) {
              const r = matchingSignal.region;
              bbox = [r.x1, r.y1, r.x2, r.y2];
              approxLocation = bboxToLocation(bbox);
            } else if (openingRegions.length > 0) {
              // Fallback to openingRegions (any available region)
              const region = openingRegions[0];
              if (region) {
                bbox = region.bbox;
                approxLocation = bboxToLocation(region.bbox);
              }
            }
          }

          const { question, context } = buildValidationQuestion(sig.issueType, validatorDomain);
          const location = describeLocation(approxLocation, validatorDomain, bbox);

          const observation: AdvisoryObservation = {
            category: validatorDomain,
            validator: validatorDomain,
            issueType: sig.issueType,
            location,
            approximateLocation: approxLocation,
            bbox,
            confidence: sig.confidence ?? 0,
            question,
            context,
            investigationTask: question, // backward compat
          };

          specialistAdvisoryObservationsBatch.push(observation);

          nLog("[SPECIALIST_SIGNAL]", {
            category: validatorDomain,
            location,
            question,
            confidence: sig.confidence ?? 0,
          });
        }

        specialistAdvisoryObservations.push(...specialistAdvisoryObservationsBatch);

        if (specialistStructuredIssues.length > 0) {
          nLog("[OPENING_STRUCTURED_ISSUES_PROPAGATED]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            count: specialistStructuredIssues.length,
            issues: specialistStructuredIssues.map((issue) => ({
              type: issue.type,
              object: issue.object,
              action: issue.action,
              severity: issue.severity,
              confidence: issue.confidence,
              evidence: issue.evidence,
            })),
          });
        }

        if (specialistAdvisoryObservations.length > 0) {
          nLog("[STAGE2_SPATIAL_OBSERVATIONS]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            count: specialistAdvisoryObservations.length,
            observations: specialistAdvisoryObservations.map((o) => ({
              category: o.category,
              location: o.location || o.approximateLocation,
              question: o.question,
              confidence: o.confidence,
            })),
          });
        }

        // ── Structural signal dedup + debug logging (Step 1 — observe only) ──
        const rawSignalCount = collectedStructuralSignals.length;
        const dedupedSignals = deduplicateSignals(collectedStructuralSignals);
        // Replace the mutable array contents with deduped set
        collectedStructuralSignals.length = 0;
        collectedStructuralSignals.push(...dedupedSignals);

        if (collectedStructuralSignals.length > 0) {
          // Per-claim frequency and confidence distribution
          const claimStats: Record<string, { count: number; minConf: number; maxConf: number }> = {};
          for (const s of collectedStructuralSignals) {
            const entry = claimStats[s.claim] ?? { count: 0, minConf: 1, maxConf: 0 };
            entry.count++;
            entry.minConf = Math.min(entry.minConf, s.confidence);
            entry.maxConf = Math.max(entry.maxConf, s.confidence);
            claimStats[s.claim] = entry;
          }

          nLog("[STRUCTURAL_SIGNALS_COLLECTED]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            rawCount: rawSignalCount,
            dedupedCount: collectedStructuralSignals.length,
            droppedDuplicates: rawSignalCount - collectedStructuralSignals.length,
            claimFrequency: claimStats,
            signals: collectedStructuralSignals.map((s) => ({
              claim: s.claim,
              region: s.region,
              confidence: s.confidence,
              source: s.source,
              openingId: s.openingId,
              openingType: s.openingType,
              wallIndex: s.wallIndex,
            })),
          });
        }
        return "success";
      };

      // An error here means the validators never actually examined this
      // image — it is NOT evidence the image itself is bad, so the first
      // response is to re-run validation on the SAME already-generated
      // image (no new generation call), same as re-submitting a request
      // that hit a transient infra error. Only if that also fails to
      // produce a real result do we treat this as a failed Stage 2 attempt
      // and fall into the existing regenerate-or-fallback decision below —
      // exactly like any other validator hard fail. Real incident this
      // guards against: a job's second attempt hit a validator execution
      // error, and — before this fix — published immediately with
      // openingPass/fixturePass/floorPass/envelopePass still at their
      // true-by-default initial values (a fabricated wall the validators
      // never actually got to examine), while its own first attempt
      // (validated normally, no error) had been correctly rejected.
      // Tier 3 (the last attempt) forces Gemini regardless of
      // STAGE2_VALIDATOR_MODEL — real production incident: three Grok
      // failures in one job (a 500, an empty response, a timeout) burned
      // both attempts without ever producing a real verdict on a visually
      // correct image, which then had to fall back for lack of any
      // validation result at all. A same-provider retry doesn't help when
      // the provider itself is having a bad stretch; switching models for
      // the final try gives a real chance at an actual verdict instead of
      // exhausting straight through to fallback. Scoped via
      // runWithForcedValidatorModel (AsyncLocalStorage), not an env/module
      // mutation, so it can never leak into another job's concurrent
      // validation calls.
      const MAX_SPECIALIST_VALIDATION_REVALIDATE_ATTEMPTS = 3;
      let specialistValidationSucceeded = false;
      let specialistValidationFailClosed = false;
      let specialistValidationLastError: any = null;
      for (let revalidateAttempt = 1; revalidateAttempt <= MAX_SPECIALIST_VALIDATION_REVALIDATE_ATTEMPTS; revalidateAttempt++) {
        const isFinalAttempt = revalidateAttempt === MAX_SPECIALIST_VALIDATION_REVALIDATE_ATTEMPTS;
        try {
          const outcome = isFinalAttempt
            ? await (async () => {
                const { runWithForcedValidatorModel } = await import("./validators/occlusionVsRemovalCheck.js");
                return runWithForcedValidatorModel("gemini", () => runSpecialistValidationBlock());
              })()
            : await runSpecialistValidationBlock();
          if (outcome === "fail_closed") {
            // Genuine quorum failure, not a thrown error — this hard-stops
            // immediately with no retry at all, same as the original
            // unconditional break this replaces (see runSpecialistValidationBlock's
            // own comment on why it can't just `break` directly anymore).
            specialistValidationFailClosed = true;
            break;
          }
          specialistValidationSucceeded = true;
          break;
        } catch (err: any) {
          specialistValidationLastError = err;
          const gateErrorMessage = err?.message || String(err);
          nLog("[STAGE2_VALIDATION_SIGNAL_ERROR] domain validators failed to run", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            revalidateAttempt,
            maxRevalidateAttempts: MAX_SPECIALIST_VALIDATION_REVALIDATE_ATTEMPTS,
            forcedGeminiThisAttempt: isFinalAttempt,
            reason: gateErrorMessage,
            action: !isFinalAttempt
              ? (revalidateAttempt === MAX_SPECIALIST_VALIDATION_REVALIDATE_ATTEMPTS - 1
                  ? "revalidating_same_image_forcing_gemini_next"
                  : "revalidating_same_image")
              : "revalidation_exhausted_treating_as_failed_attempt",
          });
        }
      }

      if (specialistValidationFailClosed) {
        break;
      }

      if (!specialistValidationSucceeded) {
        // IMPORTANT: this used to be logged as "non-blocking" and execution
        // fell through with openingPass/fixturePass/floorPass/envelopePass
        // still at their true-by-default initial values — i.e. any error
        // here silently produced an implicit PASS on every check for this
        // attempt, with the failure itself suppressed under
        // PRODUCTION_LOG_MODE=true. An attempt whose validators never
        // produced a real result (even after re-validating the same image
        // above) is not a passed attempt — treat it as a failed one, same
        // as any other validator hard fail, so it retries with a fresh
        // generation (or exhausts to fallback) instead of silently
        // publishing unvalidated.
        const gateErrorMessage = specialistValidationLastError?.message || String(specialistValidationLastError);
        logValidatorResult({
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          validator: "specialistOrchestration",
          result: "FAIL",
          reason: normalizeValidatorReason(`specialist_validation_error:${gateErrorMessage}`),
        });
        if (attempt < MAX_STAGE2_RETRIES) {
          logEvent("STAGE_RETRY", {
            jobId: payload.jobId,
            stage: "2",
            retry: attempt + 1,
            retriesRemaining: Math.max(0, MAX_STAGE2_RETRIES - attempt),
            reason: "specialist_validation_error",
          });
          continue;
        } else {
          const fallback1B = stageLineage.stage1B.committed && stageLineage.stage1B.output ? stageLineage.stage1B.output : path1B;
          const fallbackStage = fallback1B ? "1B" : "1A";
          stage2Blocked = true;
          stage2FallbackStage = fallbackStage;
          stage2BlockedReason = `stage2_specialist_validation_exhausted after ${MAX_STAGE2_RETRIES} attempts: ${gateErrorMessage}`;
          fallbackUsed = fallbackStage === "1B" ? "stage2_specialist_error_fallback_1b" : "stage2_specialist_error_fallback_1a";
          path2 = fallback1B || path1A;
          stage2CandidatePath = path2;
          logEvent("FATAL_RETRY_EXHAUSTION", {
            jobId: payload.jobId,
            stage: "2",
            attempt,
            reason: "specialist_validation_error",
            error: gateErrorMessage,
          });
          logValidateFinal(attempt, "reject", attempt - 1);
          break;
        }
      }

      if (!isRefreshValidationBehavior) {
        // IMPORTANT:
        // Heuristic signals are OpenCV/Sharp-derived metrics only.
        // Specialist Gemini validator outputs are tracked separately via specialistSignals.
        const heuristicSignalsInput: Stage2LocalSignals = {
          structuralDegreeChange: clamp01(Math.max(semanticWallDriftNorm, maskedEdgeDriftNorm, envelopePass ? 0 : 1)),
          wallDrift: clamp01(semanticWallDriftNorm),
          maskedEdgeDrift: clamp01(maskedEdgeDriftNorm),
          edgeOpeningRisk: clamp01(edgeOpeningRiskNorm),
          openingCountMismatch: clamp01(Math.max(semanticOpeningsDeltaNorm, openingPass ? 0 : 1)),
          floorPlaneShift: floorPass ? 0 : 1,
          fixtureMismatch: fixturePass ? 0 : 1,
          islandDetectionDrift: 0,
        };

        const unifiedLocalResult = LOCAL_VALIDATORS_FULL
          ? runUnifiedValidator(heuristicSignalsInput)
          : {
              decision: "PROCEED_TO_GEMINI" as const,
              severity: "LOW" as const,
              score: 0,
              warnings: [],
            };
        const formattedSignals = `structuralDegreeChange:${heuristicSignalsInput.structuralDegreeChange.toFixed(4)},wallDrift:${heuristicSignalsInput.wallDrift.toFixed(4)},maskedEdgeDrift:${heuristicSignalsInput.maskedEdgeDrift.toFixed(4)},edgeOpeningRisk:${heuristicSignalsInput.edgeOpeningRisk.toFixed(4)},openingCountMismatch:${heuristicSignalsInput.openingCountMismatch.toFixed(4)},floorPlaneShift:${heuristicSignalsInput.floorPlaneShift.toFixed(4)},fixtureMismatch:${heuristicSignalsInput.fixtureMismatch.toFixed(4)},islandDetectionDrift:${heuristicSignalsInput.islandDetectionDrift.toFixed(4)}`;

        if (unifiedLocalResult.severity === "CATASTROPHIC") {
          const catastrophicReason = unifiedLocalResult.warnings[0] || "catastrophic_structural_change";
          nLog(
            `[UNIFIED_VALIDATOR]\njob_id=${payload.jobId}\nimage_id=${payload.imageId}\nattempt=${attempt}\nseverity=CATASTROPHIC\nreason=${catastrophicReason}\ndecision=${unifiedLocalResult.decision}`
          );
        } else {
          nLog(
            `[UNIFIED_VALIDATOR]\njob_id=${payload.jobId}\nimage_id=${payload.imageId}\nattempt=${attempt}\nseverity=${unifiedLocalResult.severity}\nscore=${unifiedLocalResult.score.toFixed(4)}\nsignals={${formattedSignals}}\ndecision=${unifiedLocalResult.decision}`
          );
        }
      } else {
        nLog("[STAGE2_SPECIALIST_VALIDATORS_LOG_ONLY]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          openingPass,
          fixturePass,
          floorPass,
          envelopePass,
        });
      }

      const highConfidenceFailEntry = Object.entries(specialistResults).find(([, result]) =>
        result.pass === false &&
        result.confidence >= HIGH_CONFIDENCE_THRESHOLD &&
        CRITICAL_ISSUES.has(result.issueType)
      );

      if (highConfidenceFailEntry) {
        const [validatorName, result] = highConfidenceFailEntry;
        const specialistReason = `specialist_high_confidence:${validatorName}:${result.issueType}:${result.confidence.toFixed(3)}`;
        nLog("[STAGE2_SPECIALIST_LOG_ONLY] high-confidence specialist signal observed", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          validator: validatorName,
          confidence: result.confidence,
          issueType: result.issueType,
          issueTier: result.issueTier,
          reason: specialistReason,
          action: "telemetry_only",
        });
      }

      const isTargetCriticalFixtureChange = (signal: SpecialistIssueSignal): boolean => {
        const detail = normalizeReason(
          [signal.reason || "", signal.subtype || "", ...(signal.advisorySignals || [])].join(" ")
        );

        const hasTargetFixture = /\b(hvac|air[\s_-]?conditioner|a\/c|ac\s+unit|split[\s_-]?unit|pendant|chandelier)\b/.test(detail);
        const hasMutationSignal = /\b(add(ed|ition)?|remove(d|al)?|replace(d|ment)?)\b/.test(detail);

        // If the specialist text names a target fixture class and indicates addition/removal/replacement/change,
        // classify as categorical hard-fail candidate under the env-gated issueType policy.
        return hasTargetFixture && hasMutationSignal;
      };

      // ── SINGLE-AUTHORITY: Strict whitelist of issues allowed to hard-fail pre-Unified ──
      // Only visually undeniable structural changes may bypass Unified.
      // All other specialist outputs become advisory claims for Unified adjudication.
      const ALLOWED_HARDFAIL_ISSUES = new Set<ValidationIssueType>([
        ISSUE_TYPES.OPENING_REMOVED,
        ISSUE_TYPES.OPENING_INFILLED,
        ISSUE_TYPES.FIXTURE_CHANGED,
        ISSUE_TYPES.FLOOR_CHANGED,
        // ENVELOPE_CORNER_FLATTENED removed: envelope signals are advisory-only.
        // ENVELOPE_VERTICAL_EDGE_LOSS removed: envelope signals are advisory-only.
        // FLOOR_CHANGED is allowed only when the floor specialist explicitly hard-fails
        // on a high-confidence, identity-breaking material-class shift.
      ]);

      // ── ENVELOPE CONTRADICTION CHECK for opening signals ──
      // If envelope explicitly says room is preserved, or lacks geometric certainty
      // about a structural change, opening hard-fails are downgraded to advisory
      // and forwarded to Unified for adjudication.
      const envelopeSignal = specialistIssueSignals.find(s => s.validator === "envelope");
      const envelopeReason = String(envelopeSignal?.reason || "");
      const envelopeRelation = analyzeEnvelopeOpeningRelation({
        reason: envelopeSignal?.reason,
        advisorySignals: envelopeSignal?.advisorySignals,
        issueType: specialistResults.envelope.issueType,
        semanticIssueType: specialistResults.envelope.semanticIssueType,
        primaryStructuredIssue: specialistResults.envelope.primaryStructuredIssue,
        structuredIssues: specialistResults.envelope.structuredIssues,
        pass: specialistResults.envelope.pass,
        hardFail: specialistResults.envelope.hardFail,
      });
      const envelopeConfirmsStructuralChange =
        envelopeRelation.envelopeConfirmsStructuralChange;
      const envelopeContradicts = envelopeRelation.explicitContradiction;

      const isOpeningIssue = (issueType?: string): boolean =>
        issueType === ISSUE_TYPES.OPENING_REMOVED ||
        issueType === ISSUE_TYPES.OPENING_INFILLED ||
        issueType === ISSUE_TYPES.OPENING_SEALED;

      const logOpeningEnvelopeRelation = (issueType: ValidationIssueType, openingHardFail?: boolean) => {
        vDetailLog("[OPENING_ENVELOPE_RELATION]", {
          jobId: payload.jobId,
          issueType,
          openingHardFail,
          envelopePass: specialistResults.envelope.pass,
          envelopeHasSemanticAuthority: envelopeRelation.envelopeHasSemanticAuthority,
          envelopeConfirmsStructuralChange,
          envelopeContradicts,
          explicitPreservationSignals: envelopeRelation.explicitPreservationSignals,
          semanticSupportSignals: envelopeRelation.semanticSupportSignals,
        });
      };

      if (envelopeRelation.explicitContradiction) {
        nLog("[OPENING_ENVELOPE_EXPLICIT_CONTRADICTION]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          envelopePass: specialistResults.envelope.pass,
          envelopeReason,
          contradictionReason: envelopeRelation.contradictionReason,
          explicitPreservationSignals: envelopeRelation.explicitPreservationSignals,
          semanticSupportSignals: envelopeRelation.semanticSupportSignals,
          action: "opening_downgrade_allowed_only_with_explicit_contradiction",
        });
      }

      if (envelopeRelation.nonContradictoryAdvisory) {
        nLog("[OPENING_ENVELOPE_NON_CONTRADICTORY_ADVISORY]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          envelopePass: specialistResults.envelope.pass,
          envelopeReason,
          semanticSupportSignals: envelopeRelation.semanticSupportSignals,
          action: "do_not_downgrade_opening_from_advisory_only_envelope",
        });
      }

      const shouldHardFailFromIssueType = (signal: SpecialistIssueSignal): boolean => {
        // SINGLE-AUTHORITY: Only specialist-acknowledged hardFail may trigger pre-Unified block.
        // Confidence alone is never sufficient — the specialist must have explicitly decided hardFail.
        if (signal.hardFail !== true) {
          return false;
        }

        const issueType = signal.issueType as ValidationIssueType | undefined;
        if (!issueType || issueType === ISSUE_TYPES.NONE) {
          return false;
        }

        // SINGLE-AUTHORITY: Only whitelist issues may hard-fail
        if (!ALLOWED_HARDFAIL_ISSUES.has(issueType)) {
          return false;
        }

        if (issueType === ISSUE_TYPES.FIXTURE_CHANGED || issueType === ISSUE_TYPES.HVAC_CHANGED) {
          return isTargetCriticalFixtureChange(signal);
        }

        if (isOpeningIssue(issueType)) {
          logOpeningEnvelopeRelation(issueType, signal.hardFail);
        }

        // Opening signals contradicted by envelope → downgrade to advisory for Unified
        if (
          isOpeningIssue(issueType) &&
          envelopeContradicts
        ) {
          nLog("[OPENING_ENVELOPE_CONTRADICTION_DOWNGRADE]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            issueType,
            reason: signal.reason,
            confidence: signal.confidence,
            envelopePass: specialistResults.envelope.pass,
            envelopeReason,
            contradictionReason: envelopeRelation.contradictionReason,
            explicitPreservationSignals: envelopeRelation.explicitPreservationSignals,
            action: "downgrade_to_advisory_continue_unified",
          });
          return false;
        }

        return true;
      };

      // SINGLE-AUTHORITY: Unconditional hard-fail restricted to whitelist only.
      // Requires explicit specialist hardFail AND whitelist membership.
      const isCriticalUnconditionalHardFail = (signal: SpecialistIssueSignal): boolean => {
        if (signal.hardFail !== true) return false;
        const issueType = signal.issueType as ValidationIssueType | undefined;
        if (!issueType || issueType === ISSUE_TYPES.NONE) return false;
        if (!ALLOWED_HARDFAIL_ISSUES.has(issueType)) return false;
        if (issueType === ISSUE_TYPES.FIXTURE_CHANGED || issueType === ISSUE_TYPES.HVAC_CHANGED) return false;
        if (isOpeningIssue(issueType)) {
          logOpeningEnvelopeRelation(issueType, signal.hardFail);
        }
        // Opening signals contradicted by envelope → downgrade to advisory for Unified
        if (
          isOpeningIssue(issueType) &&
          envelopeContradicts
        ) return false;
        return true;
      };

      // Extracted to validators/openingOcclusionGuard.ts (2026-08-30) so
      // this decision logic is directly unit-testable with literal fixture
      // data, per this repo's established testing philosophy — see that
      // file's header for the full rationale and the two confirmed
      // production incidents (job_9afb6878, job_c4a18bc3) this closes.
      const isOpeningEscalationCandidate = (signal: SpecialistIssueSignal): boolean =>
        isOpeningEscalationCandidateShared(signal);

      const shouldApplyOpeningOcclusionGuard = (
        signal: SpecialistIssueSignal,
        allSignals: SpecialistIssueSignal[],
        allAdvisories: string[]
      ): { apply: boolean; occlusionHints: string[] } =>
        shouldApplyOpeningOcclusionGuardShared(signal, allSignals, allAdvisories, jobContext.curtainRailLikely === true);

      const isEnvelopeIssue = (issueType?: string): boolean =>
        issueType === ISSUE_TYPES.ENVELOPE_VERTICAL_EDGE_LOSS ||
        issueType === ISSUE_TYPES.ENVELOPE_CORNER_FLATTENED;

      const isCorroboratingOpeningIssue = (issueType?: string): boolean =>
        issueType === ISSUE_TYPES.OPENING_REMOVED ||
        issueType === ISSUE_TYPES.OPENING_INFILLED ||
        issueType === ISSUE_TYPES.OPENING_SEALED ||
        issueType === ISSUE_TYPES.OPENING_RELOCATED ||
        issueType === ISSUE_TYPES.OPENING_RESIZED_MAJOR;

      const hasOpeningSignal = specialistIssueSignals.some((signal) =>
        isCorroboratingOpeningIssue(signal.issueType)
      );

      const filteredSignals = specialistIssueSignals.filter((signal) => {
        const issueType = signal.issueType;

        if (isEnvelopeIssue(issueType)) {
          return signal.hardFail === true || hasOpeningSignal;
        }

        return true;
      });

      const structuralClasses = filteredSignals.map((signal) =>
        classifyStructuralSignal(signal, filteredSignals)
      );

      const hasRemoval = structuralClasses.includes("REMOVAL");
      const hasCollapse = structuralClasses.includes("COLLAPSE");

      let structuralOverrideBlock: SpecialistIssueSignal | undefined;

      if (hasRemoval) {
        structuralOverrideBlock = filteredSignals.find(
          (signal) =>
            signal.issueType === ISSUE_TYPES.OPENING_INFILLED ||
            signal.issueType === ISSUE_TYPES.OPENING_REMOVED ||
            signal.issueType === ISSUE_TYPES.OPENING_SEALED
        );
      }

      if (!structuralOverrideBlock && hasCollapse) {
        // Envelope collapse signals are now advisory-only.
        // They no longer trigger structuralOverrideBlock pre-Unified.
        // Unified will adjudicate extreme envelope collapse claims.
      }

      // SINGLE-AUTHORITY: categoricalBlock uses the strict whitelist gate.
      // shouldHardFailFromIssueType already enforces ALLOWED_HARDFAIL_ISSUES + HIGH_CONFIDENCE.
      const categoricalBlock =
        structuralOverrideBlock ??
        filteredSignals.find(isCriticalUnconditionalHardFail) ??
        filteredSignals.find(shouldHardFailFromIssueType);

      if (categoricalBlock) {
        const categoricalBlockClass = classifyStructuralSignal(categoricalBlock, filteredSignals);
        const openingOcclusionGuard = shouldApplyOpeningOcclusionGuard(
          categoricalBlock,
          specialistIssueSignals,
          specialistAdvisorySignals
        );

        // SINGLE-AUTHORITY: Only downgrade if explicit occlusion evidence is STRONG (multiple hints).
        // "UNKNOWN" is included alongside "OCCLUSION" here for one narrow,
        // confirmed reason: OPENING_INFILLED/OPENING_REMOVED/OPENING_SEALED
        // classify as "UNKNOWN" (not "OCCLUSION") whenever there is no
        // corroborating envelope signal — see classifyStructuralSignal —
        // which is exactly the un-corroborated, decor-driven false-positive
        // case this guard exists to catch (job_9afb6878, job_c4a18bc3).
        // openingOcclusionGuard.apply already restricts this to signals
        // isOpeningEscalationCandidate recognizes (the opening issue types
        // only), so this cannot reach unrelated issue types like
        // FIXTURE_CHANGED/FLOOR_CHANGED that also default to "UNKNOWN". A
        // signal that DOES have corroborating envelope evidence classifies
        // as "REMOVAL", not "UNKNOWN", and is deliberately left out of this
        // condition — that case is a real, corroborated structural change.
        if (
          openingOcclusionGuard.apply &&
          isEligibleForOpeningOcclusionDowngrade(categoricalBlockClass, openingOcclusionGuard.occlusionHints.length)
        ) {
          const originalIssueType = categoricalBlock.issueType || ISSUE_TYPES.UNIFIED_FAILURE;
          categoricalBlock.issueType = ISSUE_TYPES.OPENING_OCCLUSION;
          specialistAdvisorySignals.push("openings:opening_occlusion_guard_applied");

          nLog("[OPENING_OCCLUSION_GUARD_APPLIED]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            validator: categoricalBlock.validator,
            originalIssueType,
            downgradedIssueType: ISSUE_TYPES.OPENING_OCCLUSION,
            reason: categoricalBlock.reason,
            confidence: categoricalBlock.confidence,
            occlusionHints: openingOcclusionGuard.occlusionHints,
            action: "downgrade_to_advisory_continue_unified",
          });
        }
      }

      if (categoricalBlock) {
        const blockedIssueType = (categoricalBlock.issueType || ISSUE_TYPES.UNIFIED_FAILURE) as ValidationIssueType;
        if (blockedIssueType === ISSUE_TYPES.OPENING_OCCLUSION) {
          nLog("[STAGE2_ISSUETYPE_HARDFAIL_SKIPPED]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            source: "opening_occlusion_guard",
            reason: categoricalBlock.reason,
            confidence: categoricalBlock.confidence,
            advisorySignals: specialistAdvisorySignals,
          });
        } else {
          const blockedReason = normalizeValidatorReason(categoricalBlock.reason || "issue_type_gate_block");
          const decisionReason = `critical_issues_gate:${blockedIssueType}:${blockedReason}`;

          nLog("[STAGE2_ISSUETYPE_HARDFAIL]", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            issueType: blockedIssueType,
            reason: categoricalBlock.reason,
            confidence: categoricalBlock.confidence,
            source: "critical_issues_gate",
            action: "blocked_pre_unified",
          });

          // Explicitly mark this attempt as failed by pre-unified issueType gate.
          unifiedValidation = {
            passed: false,
            hardFail: true,
            blockSource: "critical_issues_gate" as any,
            reasons: [decisionReason],
            warnings: [decisionReason],
            issueType: blockedIssueType,
            issueTier: classifyIssueTier(blockedIssueType),
            score: 0,
          } as any;

          setStage2AttemptValidation(path2, "gemini", [decisionReason]);

          if (attempt < MAX_STAGE2_RETRIES) {
            // Confirmed gap (job_9afb6878): buildStructuralRetryInjection
            // already has a dedicated "do not touch this opening" correction
            // block for exactly these issueTypes, but nothing on this retry
            // path ever set pendingStage2StructuralFailureType to reach it —
            // the value stayed whatever an earlier, unrelated check last set
            // (usually null), so the retry got only the generic corrective
            // prompt with no opening-specific guidance carried forward.
            // REINFORCED is also required (not just the failure type) since
            // buildStructuralRetryInjection is only invoked when
            // compositeFail is true, which is derived from
            // pendingStage2RetryStrategy === "REINFORCED" — see worker.ts's
            // useReinforcedRetry. stage2ReinforcedRetryUsed makes this a
            // one-shot escalation per job, same as the (previously unused)
            // mechanism was already designed for.
            const openingRetryFailureType: Partial<Record<ValidationIssueType, StructuralFailureType>> = {
              [ISSUE_TYPES.OPENING_INFILLED]: "opening_infilled",
              [ISSUE_TYPES.OPENING_SEALED]: "opening_infilled",
              [ISSUE_TYPES.OPENING_REMOVED]: "opening_removed",
              [ISSUE_TYPES.OPENING_RELOCATED]: "opening_relocated",
            };
            const mappedOpeningFailureType = openingRetryFailureType[blockedIssueType];
            if (mappedOpeningFailureType) {
              pendingStage2StructuralFailureType = mappedOpeningFailureType;
              pendingStage2RetryStrategy = "REINFORCED";
            }

            logRefreshValidationTrace({
              specialistHardFail: true,
              geminiDecision: "FAIL",
              finalDecision: "RETRY",
              reason: decisionReason,
            });
            logValidateFinal(attempt, "retry", attempt);
            logStage2Retry(attempt, normalizeValidatorReason(decisionReason));
            logEvent("STAGE_RETRY", {
              jobId: payload.jobId,
              stage: "2",
              retry: attempt + 1,
              retriesRemaining: Math.max(0, MAX_STAGE2_RETRIES - attempt),
              reason: normalizeValidatorReason(decisionReason),
            });
            continue;
          }

          const fallbackPath = stageLineage.stage1B.committed && stageLineage.stage1B.output
            ? stageLineage.stage1B.output
            : path1A;
          const fallbackStage = fallbackPath === path1A ? "1A" : "1B";
          stage2Blocked = true;
          stage2FallbackStage = fallbackStage;
          stage2BlockedReason = `critical_issues_gate_exhausted:${normalizeValidatorReason(decisionReason)}`;
          fallbackUsed = fallbackStage === "1B" ? "stage2_structure_fallback_1b" : "stage2_structure_fallback_1a";
          path2 = fallbackPath;
          stage2CandidatePath = fallbackPath;
          logRefreshValidationTrace({
            specialistHardFail: true,
            geminiDecision: "FAIL",
            finalDecision: "RETRY",
            reason: decisionReason,
          });
          logValidateFinal(attempt, "reject", attempt - 1);
          break;
        }
      }

      nLog("[UNIFIED_EVIDENCE_GATE]", {
        jobId: payload.jobId,
        imageId: payload.imageId,
        attempt,
        source: "main_stage2",
        allSpecialistsSettled: specialistCompletionSummary?.allSpecialistsSettled === true,
        allSpecialistsCompleted: specialistCompletionSummary?.allSpecialistsCompleted === true,
        specialistCount: specialistCompletionSummary?.expectedSpecialistCount ?? 4,
        specialistResultsPresent: specialistCompletionSummary?.completedCount ?? 0,
        specialistSignalsCount: specialistAdvisorySignals.length,
      });

      const unifiedBlockStartedAt = Date.now();
      // Recomputed locally (identical to the derivation at the top of
      // specialist orchestration above) because that declaration lives
      // inside the try{} block wrapping specialist execution and doesn't
      // survive past its closing brace — this call site is well outside it.
      const stage2SpecialistValidatorsModeAtUnified = String(process.env.STAGE2_SPECIALIST_VALIDATORS || "on").trim().toLowerCase();
      if (stage2SpecialistValidatorsModeAtUnified === "off") {
        // Product decision: when the split Grok/Gemini specialist validators
        // (openingEnvelopeValidator + fixtureFlooringValidator) are active,
        // they are the SOLE deciding factor for Stage 2 acceptance —
        // runUnifiedValidation (a separate Gemini semantic call plus legacy
        // heuristics such as window_size_change) is skipped entirely. This
        // was confirmed necessary from a real production case (job_b29d5e7d,
        // "Bedroom 14"): the split validators passed an attempt cleanly
        // (opening/envelope/fixture/floor all "pass"), but runUnifiedValidation
        // then independently hard-failed it on a stale ceiling-fixture claim
        // and the legacy window_size_change heuristic, blocking a valid image.
        // openingPass/fixturePass/floorPass/envelopePass (set above from
        // opRes/fixRes/floorRes/envRes.hardFail) are the specialists' own
        // unfiltered verdicts — not reinterpreted through the
        // ALLOWED_HARDFAIL_ISSUES whitelist above, which was tuned for the
        // older, noisier 4-specialist chain and would silently wave through
        // specialist hard-fails it doesn't recognize (e.g. non-HVAC fixture
        // changes) once Unified is no longer there to catch them.
        const specialistsAllPass = openingPass && fixturePass && floorPass && envelopePass;
        if (specialistsAllPass) {
          unifiedValidation = {
            passed: true,
            hardFail: false,
            blockSource: null,
            score: 1,
            reasons: [],
            warnings: [],
            raw: {},
            issueType: ISSUE_TYPES.NONE,
            issueTier: "none",
          } as any;
        } else {
          // specialistResults.X.reason isn't part of the normalized shape —
          // build a reason string from issueType + whatever structured-issue
          // evidence the specialist attached, both of which do survive past
          // the try{} block (specialistResults is mutated there, not
          // redeclared, so the outer binding stays populated).
          const describeFailure = (validator: string, result: any): string => {
            const evidence = Array.isArray(result?.primaryStructuredIssue?.evidence) && result.primaryStructuredIssue.evidence.length > 0
              ? result.primaryStructuredIssue.evidence.join("; ")
              : undefined;
            return `${validator}:${result?.issueType || "hard_fail"}${evidence ? `:${evidence}` : ""}`;
          };
          const failureReasons = [
            !openingPass ? describeFailure("opening", specialistResults.opening) : null,
            !envelopePass ? describeFailure("envelope", specialistResults.envelope) : null,
            !fixturePass ? describeFailure("fixture", specialistResults.fixture) : null,
            !floorPass ? describeFailure("floor", specialistResults.floor) : null,
          ].filter((r): r is string => r !== null);
          const failingIssueType: ValidationIssueType =
            (!openingPass && specialistResults.opening.issueType) ||
            (!envelopePass && specialistResults.envelope.issueType) ||
            (!fixturePass && specialistResults.fixture.issueType) ||
            (!floorPass && specialistResults.floor.issueType) ||
            ISSUE_TYPES.UNIFIED_FAILURE;
          unifiedValidation = {
            passed: false,
            hardFail: true,
            blockSource: "local",
            score: 0,
            reasons: failureReasons.length > 0 ? failureReasons : ["specialist_hard_fail"],
            warnings: [],
            raw: {},
            issueType: failingIssueType,
            issueTier: classifyIssueTier(failingIssueType),
          } as any;
        }
        nLog("[UNIFIED_VALIDATOR_BYPASSED]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          reason: "stage2_specialist_validators_off",
          specialistsAllPass,
          openingPass,
          envelopePass,
          fixturePass,
          floorPass,
          decision: unifiedValidation.passed ? "PASS" : "FAIL",
        });
      } else {
        unifiedValidation = await runUnifiedValidation({
          originalPath: validationBasePath,
          enhancedPath: path2,
          stage: "2",
          sceneType: sceneLabel as any,
          roomType: payload.options.roomType,
          mode: "enforce",
          jobId: payload.jobId,
          imageId: payload.imageId,
          stagingStyle: payload.options.stagingStyle,
          stage1APath: validationBasePath,
          sourceStage: stage2SourceStage,
          validationMode: stage2SelectedValidationMode,
          geminiPolicy: stage2GeminiPolicy,
          specialistAdvisorySignals,
          specialistAdvisoryObservations,
          specialistStructuredIssues,
          structuralSignals: collectedStructuralSignals.length > 0 ? collectedStructuralSignals : undefined,
        });
      }
      emitValidatorBlockEnd(payload.jobId, "unified", Date.now() - unifiedBlockStartedAt);

      nLog("[UNIFIED_RESULT]", {
        jobId: payload.jobId,
        imageId: payload.imageId,
        attempt,
        path: "main_stage2",
        overall: unifiedValidation.passed === true ? "PASSED" : "FAILED",
        hardFail: unifiedValidation.hardFail === true,
        action: "pre-decision",
      });

      const unifiedPass = unifiedValidation.passed === true && unifiedValidation.hardFail !== true;

      if (!unifiedPass) {
        const specialistRetryCorrectionHints = [
          specialistResults.opening.retryCorrectionHint,
          specialistResults.envelope.retryCorrectionHint,
          specialistResults.fixture.retryCorrectionHint,
          specialistResults.floor.retryCorrectionHint,
        ].filter((h): h is string => typeof h === "string" && h.length > 0);
        if (specialistRetryCorrectionHints.length > 0) {
          pendingStage2RetryCorrectionHints = specialistRetryCorrectionHints;
        }
        const unifiedReason = unifiedValidation.reasons[0] || "unified_failure";
        const unifiedIssueType = unifiedValidation.issueType || ISSUE_TYPES.UNIFIED_FAILURE;
        const unifiedIssueTier = unifiedValidation.issueTier || classifyIssueTier(unifiedIssueType);
        const unifiedCritical = CRITICAL_ISSUES.has(unifiedIssueType);
        nLog("[UNIFIED_CLASSIFICATION]", {
          jobId: payload.jobId,
          imageId: payload.imageId,
          attempt,
          pass: false,
          issueType: unifiedIssueType,
          issueTier: unifiedIssueTier,
          critical: unifiedCritical,
          reason: unifiedReason,
        });

        const unifiedDecisionReason = `unified_failure:${unifiedIssueType}:${unifiedReason}`;
        setStage2AttemptValidation(path2, "gemini", [unifiedDecisionReason]);
        if (attempt < MAX_STAGE2_RETRIES) {
          logRefreshValidationTrace({
            specialistHardFail: false,
            geminiDecision: "FAIL",
            finalDecision: "RETRY",
            reason: unifiedDecisionReason,
          });
          logValidateFinal(attempt, "retry", attempt);
          logStage2Retry(attempt, normalizeValidatorReason(unifiedDecisionReason));
          logEvent("STAGE_RETRY", {
            jobId: payload.jobId,
            stage: "2",
            retry: attempt + 1,
            retriesRemaining: Math.max(0, MAX_STAGE2_RETRIES - attempt),
            reason: normalizeValidatorReason(unifiedDecisionReason),
          });
          continue;
        }

        const fallbackPath = stageLineage.stage1B.committed && stageLineage.stage1B.output
          ? stageLineage.stage1B.output
          : path1A;
        const fallbackStage = fallbackPath === path1A ? "1A" : "1B";
        stage2Blocked = true;
        stage2FallbackStage = fallbackStage;
        stage2BlockedReason = `unified_failure_exhausted:${normalizeValidatorReason(unifiedDecisionReason)}`;
        fallbackUsed = fallbackStage === "1B" ? "stage2_structure_fallback_1b" : "stage2_structure_fallback_1a";
        path2 = fallbackPath;
        stage2CandidatePath = fallbackPath;
        logRefreshValidationTrace({
          specialistHardFail: false,
          geminiDecision: "FAIL",
          finalDecision: "RETRY",
          reason: unifiedDecisionReason,
        });
        logValidateFinal(attempt, "reject", attempt - 1);
        break;
      }

      let compositeDecision = "pass";
      let complianceDecision = "not_run";
      let geminiConfirmStatus = "not_run";
      let derivedWarnings = 0;
      // END NEW SEQUENTIAL VALIDATORS
      // Deterministic Stage 2 requires blocking compliance behavior.
      const finalConfirmMode: "block" | "log" = "block";
      const mainValidationPipelineResult = await runStage2ValidationPipeline({
        jobId: payload.jobId,
        source: "main_stage2",
        runSpecialists: async () => ({
          specialistResults,
          specialistAdvisorySignals,
          specialistCompletionSummary,
        }),
        runUnified: async () => unifiedValidation,
        runCompliance: async ({ unifiedValidation: complianceUnifiedValidation }) => {
          let decision = "not_run";
          if (validationStage === "2") {
            try {
              // IMPORTANT:
              // "local" refers ONLY to heuristic validators (OpenCV/Sharp).
              // Specialist validators (Gemini-based) are tracked separately.
              // Stage 2 keeps specialist advisories telemetry-only and does not inject
              // heuristic or specialist advisory signals into compliance adjudication.
              const complianceAdvisorySignals: string[] = [];
              const complianceOpeningStructuralSignal = false;
              const complianceOpeningSignalContext = undefined;
              const complianceMaskedDriftRegions: Array<{ bbox: [number, number, number, number]; score: number }> = [];
              const complianceOpeningRegions: Array<{ bbox: [number, number, number, number]; type: "window" | "door" }> = [];

              const ai = getGeminiClient();
              const base1A = toBase64(path1A);
              const baseFinal = toBase64(path2);
              nLog("[GEMINI_ESCALATION]", {
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt,
                action: "run",
                model: GEMINI_STRONG_TEXT_MODEL,
                refreshMode: isRefreshValidationFlow,
                heuristicHintsSuppressed: isRefreshValidationBehavior,
                advisoryCount: complianceAdvisorySignals.length,
                advisorySignals: complianceAdvisorySignals,
                openingStructuralSignalFlag: complianceOpeningStructuralSignal,
                openingStructuralSignal: complianceOpeningSignalContext || null,
                maskedDriftRegions: complianceMaskedDriftRegions,
                openingRegions: complianceOpeningRegions,
              });
              const complianceBlockStartedAt = Date.now();
              compliance = await checkCompliance(ai as any, base1A.data, baseFinal.data, {
                validationMode: stage2SelectedValidationMode,
                advisorySignals: complianceAdvisorySignals,
                openingStructuralSignal: complianceOpeningStructuralSignal,
                openingStructuralSignalContext: complianceOpeningSignalContext,
                maskedDriftRegions: complianceMaskedDriftRegions,
                openingRegions: complianceOpeningRegions,
                jobId: payload.jobId,
                imageId: payload.imageId,
                attempt,
                modelOverride: GEMINI_STRONG_TEXT_MODEL,
              });
              emitValidatorBlockEnd(payload.jobId, "compliance", Date.now() - complianceBlockStartedAt);

              if (compliance && compliance.ok === false) {
                const HIGH_CONF = COMPLIANCE_BLOCK_THRESHOLD;
                const MED_CONF = Math.max(0, COMPLIANCE_BLOCK_THRESHOLD - 0.1);
                const confidence = compliance.confidence ?? 0.6;
                const anchorChecks = complianceUnifiedValidation?.evidence?.anchorChecks;
                  const roomTypeLower = String(payload.options.roomType || "").toLowerCase();
                  const kitchenContext = roomTypeLower.includes("kitchen");
                  const islandAnchorStructural = kitchenContext && !!anchorChecks?.islandChanged;
                const hasAnchorEvidence = !!anchorChecks && (
                    islandAnchorStructural ||
                  anchorChecks.cabinetryChanged ||
                  anchorChecks.hvacChanged ||
                  anchorChecks.lightingChanged
                );
                const primaryStructuralViolationDetected = hasPrimaryStructuralViolation(complianceUnifiedValidation);
                const structuralViolation = !!compliance.structuralViolation;
                const placementViolation = !!compliance.placementViolation;
                const tier = Number.isFinite(compliance.tier)
                  ? Math.max(1, Math.min(3, Math.floor(compliance.tier)))
                  : 1;
                const reasonText = String(
                  compliance.reason
                  || (Array.isArray(compliance.reasons) ? compliance.reasons.join("; ") : "Compliance check failed")
                );
                const complianceBlocking = true;
                const complianceRetryEligible = primaryStructuralViolationDetected;

                nLog("[STRUCTURE_COMPLIANCE_AUDIT]", {
                  jobId: payload.jobId,
                  complianceOk: compliance.ok,
                  complianceConfidence: compliance.confidence,
                  complianceTier: tier,
                  complianceReason: reasonText,
                  complianceReasons: compliance.reasons?.length ?? 0,
                  hasAnchorEvidence,
                  anchorFlags: anchorChecks ?? null,
                  maskedIou: (complianceUnifiedValidation as any)?.maskedIou ?? null,
                  lineDrift: (complianceUnifiedValidation as any)?.lineDrift ?? null,
                  dimensionDrift: (complianceUnifiedValidation as any)?.dimensionDrift ?? null,
                  riskLevel: complianceUnifiedValidation?.riskLevel ?? null,
                  stage2Input: stage2InputResolved ?? null,
                  stage1AUrl: pub1AUrl ?? null,
                  stage1BUrl: pub1BUrl ?? null,
                  finalStage2Url: null,
                });

                nLog("[COMPLIANCE_GATE_DECISION]", {
                  jobId: payload.jobId,
                  ok: compliance.ok,
                  confidence,
                  tier,
                  reason: reasonText,
                  hasAnchorEvidence,
                  primaryStructuralViolationDetected,
                  structuralViolation,
                  placementViolation,
                  highThreshold: HIGH_CONF,
                  medThreshold: MED_CONF,
                  mode: finalConfirmMode,
                  action: "log-only",
                });

                decision = "log-only";
                nLog("[COMPLIANCE_LOG_ONLY] Stage2 compliance finding recorded; decision authority remains unified Gemini", {
                  jobId: payload.jobId,
                  attempt,
                  confidence,
                  tier,
                  reason: reasonText,
                  complianceBlocking,
                  complianceRetryEligible,
                });
              }
            } catch (e: any) {
              const complianceErr = e?.message || String(e);
              nLog("[worker] compliance check error (log-only):", complianceErr);
            }
          }
          return decision;
        },
      });
      complianceDecision = String(mainValidationPipelineResult.complianceDecision || "not_run");

      // --- NEW FIXTURE VALIDATOR (Conditions A & B) ---
      const fixtureKeywordsAB = ["ceiling", "fan", "light", "fixture", "downlight", "vent", "smoke"];
      const hasCeilingDrift = Array.isArray(unifiedValidation.warnings) && 
        unifiedValidation.warnings.some(w => {
          const lowerW = w.toLowerCase();
          return fixtureKeywordsAB.some((kw) => lowerW.includes(kw));
        });
      const conditionA = typeof derivedWarnings === "number" && derivedWarnings >= 3 && derivedWarnings < 5;
      const conditionB = hasCeilingDrift;

      if (false && (conditionA || conditionB)) {
        nLog(`[FIXTURE_VALIDATOR_TRIGGER] reason=${conditionA ? "uncertain_drift" : "ceiling_drift"} job_id=${payload.jobId}`);
        try {
          const { runFixtureValidator } = await import("./validators/fixtureValidator.js");
          let passCandidateBase64 = "";
          let passBaselineBase64 = "";
          try {
             passCandidateBase64 = `data:image/jpeg;base64,${(await fs.promises.readFile(path2)).toString("base64")}`;
             passBaselineBase64 = `data:image/jpeg;base64,${(await fs.promises.readFile(path1A)).toString("base64")}`;
          } catch (err) {}
          if (passCandidateBase64 && passBaselineBase64) {
             const fixtureResult = await runFixtureValidator(passBaselineBase64, passCandidateBase64, {
               jobId: payload.jobId,
               imageId: payload.imageId,
               attempt,
             });
             if (fixtureResult.status === "fail") {
               nLog(`[FIXTURE_VALIDATOR_RESULT] ok=false detected_changes=${JSON.stringify(fixtureResult.reason)}`);
               
               const failReasons = ["fixture_validator_fail", fixtureResult.reason];
               setStage2AttemptValidation(path2, "fixture", failReasons);
               mergeAttemptValidation("2", attempt, {
                 final: {
                   result: "FAILED",
                   finalHard: true,
                   finalCategory: "fixture",
                   retryTriggered: attempt < MAX_STAGE2_RETRIES,
                   retriesExhausted: attempt >= MAX_STAGE2_RETRIES,
                   retryStrategy: "NORMAL",
                   reason: fixtureResult.reason,
                 },
               });
               
               if (attempt < MAX_STAGE2_RETRIES) {
                 emitStage2DecisionBreakdown({
                   extremeLocalFail: false,
                   topologyFail: false,
                   invariantFail: false,
                   compositeDecision,
                   geminiConfirmStatus,
                   complianceDecision: "not_run",
                   stage2Blocked: false,
                   decisionPoint: "retry_schedule",
                   reason: "fixture_validator_fail",
                 });
                 logEvent("STAGE_RETRY", {
                   jobId: payload.jobId,
                   stage: "2",
                   retry: attempt + 1,
                   retriesRemaining: Math.max(0, MAX_STAGE2_RETRIES - attempt),
                   reason: "fixture_validation_fail",
                 });
                 continue;
               } else {
                 const fallback1B = stageLineage.stage1B.committed && stageLineage.stage1B.output ? stageLineage.stage1B.output : path1B;
                 const fallbackStage = fallback1B ? "1B" : "1A";
                 stage2Blocked = true;
                 stage2FallbackStage = fallbackStage;
                 stage2BlockedReason = `stage2_fixture_exhausted after ${MAX_STAGE2_RETRIES} attempts`;
                 fallbackUsed = fallbackStage === "1B" ? "stage2_fixture_fallback_1b" : "stage2_fixture_fallback_1a";
                 path2 = fallback1B || path1A;
                 stage2CandidatePath = path2;
                 emitStage2DecisionBreakdown({
                   extremeLocalFail: false,
                   topologyFail: false,
                   invariantFail: false,
                   compositeDecision,
                   geminiConfirmStatus,
                   complianceDecision: "not_run",
                   stage2Blocked,
                   decisionPoint: "final_block",
                   reason: "fixture_validator_fail",
                 });
                 logValidateFinal(attempt, "reject", attempt - 1);
                 break;
               }
             } else {
               nLog(`[FIXTURE_VALIDATOR_PASS]`);
             }
          }
        } catch (e) {
           nLog(`[FIXTURE_VALIDATOR_ERROR] ${e}`);
        }
      }

      // Final pre-publish identity gate — PERMANENTLY REMOVED (2026-08-28),
      // not just flag-gated. See ENABLE_FINAL_STRUCTURAL_REVIEW's own
      // comment near its declaration for the full reasoning: this was a
      // single, holistic Gemini PASS/FAIL judgment fully redundant with the
      // split/specialist validators that already ran above (same checklist,
      // checked more granularly and more reliably there), that failed
      // CLOSED on parse errors, and was confirmed in production to reject a
      // clean image while every other check — including a fresh re-run of
      // this exact gate — passed it. seePass/finalFailValidator/
      // finalFailReason are kept as a permanent pass-through purely so the
      // downstream mergeAttemptValidation/retry-hint code below (which
      // several other real fixes this session depend on) doesn't need
      // reshaping. ENABLE_FINAL_STRUCTURAL_REVIEW no longer has any bearing
      // here — it now governs only the separate Stage 1B pre-flight use of
      // the same underlying function.
      const seePass = true;
      const finalFailValidator: "structural_review" | "unknown" = "unknown";
      const finalFailReason = "";
      logValidatorResult({
        jobId: payload.jobId,
        imageId: payload.imageId,
        attempt,
        validator: "structuralIdentityReview",
        result: "PASS",
        reason: "removed",
      });

      if (!seePass) {
        const normalizedFinalReason = String(finalFailReason || "final_identity_review_failed")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "") || "final_identity_review_failed";
        const retryReason = "structural_review_failed";

        stage2LocalReasons.push(retryReason);
        setStage2AttemptValidation(path2, finalFailValidator, [retryReason, normalizedFinalReason]);
        pendingStage2StructuralFailureType = "STRUCTURAL_INVARIANT";
        pendingStage2RetryStrategy = "NORMAL";
        pendingStage2RetryReason = retryReason;
        if (finalFailReason) {
          pendingStage2RetryCorrectionHints = [
            `The previous attempt on this image failed final structural review: ${finalFailReason}. Do not repeat this in this attempt — keep the original photo's real structure exactly as shown, unaltered. This must not come at the cost of any other feature: every other structural element, opening, and fixture that was correctly preserved in the previous attempt must also remain exactly as shown in this attempt.`,
          ];
        }

        mergeAttemptValidation("2", attempt, {
          final: {
            result: "FAILED",
            finalHard: true,
            finalCategory: finalFailValidator,
            retryTriggered: attempt < MAX_STAGE2_RETRIES,
            retriesExhausted: attempt >= MAX_STAGE2_RETRIES,
            retryStrategy: "NORMAL",
            reason: `${retryReason}:${normalizedFinalReason}`,
          },
        });

        if (attempt < MAX_STAGE2_RETRIES) {
          logRefreshValidationTrace({
            specialistHardFail: false,
            geminiDecision: "FAIL",
            finalDecision: "RETRY",
            reason: `${retryReason}:${normalizedFinalReason}`,
          });
          logValidateFinal(attempt, "retry", attempt);
          logStage2Retry(attempt, `${retryReason}:${normalizedFinalReason}`);
          logEvent("STAGE_RETRY", {
            jobId: payload.jobId,
            stage: "2",
            retry: attempt + 1,
            retriesRemaining: Math.max(0, MAX_STAGE2_RETRIES - attempt),
            reason: `${retryReason}:${normalizedFinalReason}`,
          });
          continue;
        }

        const fallback1B = stageLineage.stage1B.committed && stageLineage.stage1B.output ? stageLineage.stage1B.output : path1B;
        const fallbackStage = fallback1B ? "1B" : "1A";
        stage2Blocked = true;
        stage2FallbackStage = fallbackStage;
        stage2BlockedReason = `${retryReason}_exhausted`;
        fallbackUsed = fallbackStage === "1B" ? "stage2_structure_fallback_1b" : "stage2_structure_fallback_1a";
        path2 = fallback1B || path1A;
        stage2CandidatePath = path2;
        logRefreshValidationTrace({
          specialistHardFail: false,
          geminiDecision: "FAIL",
          finalDecision: "RETRY",
          reason: `${retryReason}:${normalizedFinalReason}`,
        });
        logValidateFinal(attempt, "reject", attempt - 1);
        break;
      }

      const hasStructuralOpeningChange =
        typeof semanticOpeningsDeltaNorm === "number" &&
        semanticOpeningsDeltaNorm !== 0;

      if (hasStructuralOpeningChange) {
        if (isRefreshValidationBehavior || !STRUCTURAL_SIGNALS_ACTIVE) {
          nLog("[STAGE2_VALIDATION_ADVISORY] opening_change mode=log-only action=proceed_to_gemini", {
            jobId: payload.jobId,
            imageId: payload.imageId,
            attempt,
            semanticOpeningsDelta: semanticOpeningsDeltaNorm,
            structuralSignalsMode: STRUCTURAL_SIGNALS_MODE,
          });
        } else {
          console.warn("[Stage2Guard] Blocking due to opening change", {
            semanticOpeningsDelta: semanticOpeningsDeltaNorm,
          });

          const retryReason = "stage2_guard_opening_change";
          stage2LocalReasons.push(retryReason);

          setStage2AttemptValidation(path2, "openings", [
            retryReason,
            `semanticOpeningsDelta:${semanticOpeningsDeltaNorm}`,
          ]);

          mergeAttemptValidation("2", attempt, {
            final: {
              result: "FAILED",
              finalHard: true,
              finalCategory: "openings",
              retryTriggered: attempt < MAX_STAGE2_RETRIES,
              retriesExhausted: attempt >= MAX_STAGE2_RETRIES,
              retryStrategy: "NORMAL",
              reason: `semanticOpeningsDelta:${semanticOpeningsDeltaNorm}`,
            },
          });

          if (attempt < MAX_STAGE2_RETRIES) {
            logValidateFinal(attempt, "retry", attempt);
            logStage2Retry(attempt, retryReason);
            logEvent("STAGE_RETRY", {
              jobId: payload.jobId,
              stage: "2",
              retry: attempt + 1,
              retriesRemaining: Math.max(0, MAX_STAGE2_RETRIES - attempt),
              reason: retryReason,
            });
            continue;
          }

          const fallback1B = stageLineage.stage1B.committed && stageLineage.stage1B.output ? stageLineage.stage1B.output : path1B;
          const fallbackStage = fallback1B ? "1B" : "1A";
          stage2Blocked = true;
          stage2FallbackStage = fallbackStage;
          stage2BlockedReason = `${retryReason}_exhausted`;
          fallbackUsed = fallbackStage === "1B" ? "stage2_structure_fallback_1b" : "stage2_structure_fallback_1a";
          path2 = fallback1B || path1A;
          stage2CandidatePath = path2;
          logValidateFinal(attempt, "reject", attempt - 1);
          break;
        }
      }

      const postComplianceValidationResultProcessingStartedAt = Date.now();
      nLog(`[STAGE2_UNIFIED_SUCCESS] attempt=${attempt}`);
      mergeAttemptValidation("2", attempt, {
        final: {
          result: "PASSED",
          finalHard: false,
          finalCategory: "accept",
          retryTriggered: false,
          retriesExhausted: false,
          retryStrategy: "NORMAL",
        },
      });
      logEvent("VALIDATION_RESULT", {
        jobId: payload.jobId,
        stage: "2",
        attempt,
        localPass: unifiedValidation.passed === true,
        geminiPass: true,
        confirmPass: null,
        finalPass: true,
        violationType: null,
        retriesRemaining: Math.max(0, MAX_STAGE2_RETRIES - attempt),
      });
      updateJob(payload.jobId, {
        meta: {
          ...sceneMeta,
          stage2LocalReasons,
          geminiConfirm: null,
        }
      });
      logRefreshValidationTrace({
        specialistHardFail: false,
        geminiDecision: "PASS",
        finalDecision: "ACCEPT",
        reason: "accepted",
      });
      logValidateFinal(attempt, "accept", attempt - 1);
      logPostCompliancePhaseEnd("validation_result_processing", Date.now() - postComplianceValidationResultProcessingStartedAt);
      logPostCompliancePhaseEnd("final_decision", 0, { decision: "accept" });
      break;
    }
  }

  const postCompliancePublishPrepStartedAt = Date.now();
  timings.validateMs = Date.now() - tVal;
  nLog(`[AUDIT FIX] Compliance evaluated in retry flow — proceeding to publish Stage 2 image or fallback`);
  logPostCompliancePhaseEnd("publish_prep", Date.now() - postCompliancePublishPrepStartedAt);

  if (payload.options.virtualStage && stage2Blocked && (stage2BlockedReason === "composite_validation_exhausted" || stage2BlockedReason === "nothing_to_stage")) {
    const nothingToStage = stage2BlockedReason === "nothing_to_stage";
    const fallbackStage: "1A" | "1B" = path1B ? "1B" : "1A";
    const fallbackPath = fallbackStage === "1B" ? path1B! : path1A;
    await completePartialJobWithSummary({
      jobId: payload.jobId,
      triggerStage: "2",
      finalStage: fallbackStage,
      finalPath: fallbackPath,
      pub1AUrl,
      pub1BUrl,
      sceneMeta: { ...sceneMeta },
      userMessage: nothingToStage
        ? noStagingMessage(String(payload.options.roomType || ""))
        : fallbackStage === "1B"
        ? "We decluttered your image but could not safely stage it."
        : "We enhanced your image but could not safely stage it.",
      reason: nothingToStage ? "nothing_to_stage" : "composite_validation_exhausted",
      stageOutputs: { "1A": path1A, ...(path1B ? { "1B": path1B } : {}) },
      billingContext: {
        payload,
        sceneType: sceneLabel || "interior",
        stage1BUserSelected: originalUserDeclutter,
        geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
      },
    });
    return;
  }

  // Publish Stage 2 only if it passed blocking validation
  if (payload.options.virtualStage && !stage2Blocked && stage2CandidatePath) {
    if (stage2CandidatePath === path1A) {
      nLog("[STAGE2_PUBLISH_GUARD] Stage-2 candidate equals Stage-1A; suppressing Stage-2 publish and forcing fallback", {
        jobId: payload.jobId,
        candidate: stage2CandidatePath,
        stage1A: path1A,
      });
      stage2Blocked = true;
      stage2FallbackStage = path1B ? "1B" : "1A";
      stage2BlockedReason = "stage2_candidate_equals_stage1a";
      fallbackUsed = path1B ? "stage2_structure_fallback_1b" : "stage2_structure_fallback_1a";
    }

    if (stage2Blocked) {
      nLog("[STAGE2_PUBLISH_GUARD] Skipping Stage-2 publish due to guarded fallback", {
        jobId: payload.jobId,
        reason: stage2BlockedReason,
      });
    } else {
    if (!(await ensureStage2AttemptOwner("stage2_publish_gate"))) return;
    // ═══ FINAL STATUS GUARD ═══
    const latestJob = await getJob(payload.jobId);
    if (isTerminalStatus(latestJob?.status)) {
      nLog(`[FINAL_STATUS_GUARD] Skipping late Stage 2 main publish`, {
        jobId: payload.jobId,
        stage: "2",
        status: latestJob?.status
      });
      return;
    }

    // If Stage 2 equals Stage 1B (no change), reuse the Stage 1B URL to avoid duplicate uploads
    if (stage2CandidatePath === path1B && pub1BUrl) {
      pub2Url = pub1BUrl;
      stage2Success = true;
      stage2PublishSuccess = true;
      stage2PublishedUrl = pub2Url;
      
      // Track memory after Stage 2 (reused path)
      updatePeakMemory(payload.jobId);
      if (isMemoryCritical()) {
        nLog(`[MEMORY] WARNING: Memory usage critical after Stage 2 (reused) - forcing garbage collection`);
        forceGC();
      }
      
      if (!(await ensureStage2AttemptOwner("stage2_publish_reuse_status"))) return;
      const postComplianceStatusUpdateStartedAt = Date.now();
      await safeWriteJobStatus(
        payload.jobId,
        { status: "processing", currentStage: "2", stage: "2", progress: 85, stageUrls: { "2": pub2Url }, imageUrl: pub2Url },
        "stage2_publish_reuse"
      );
      logPostCompliancePhaseEnd("status_update", Date.now() - postComplianceStatusUpdateStartedAt, { source: "stage2_publish_reuse" });
      vLog(`[VAL][job=${payload.jobId}] stage2Url=${pub2Url} (reused 1B)`);
    } else {
      let v2: any = null;
      try {
        v2 = pushImageVersion({ imageId: payload.imageId, userId: payload.userId, stageLabel: "2", filePath: stage2CandidatePath, note: "Virtual staging" });
      } catch (e) {
        nLog(`[worker] Note: Could not record Stage 2 version in images.json (expected in multi-service deployment)\n`);
      }
      try {
        if (!(await ensureStage2AttemptOwner("stage2_publish_upload"))) return;
        const pub2 = await publishWithOptionalBlackEdgeGuard(stage2CandidatePath, "2");
        pub2Url = pub2.url;
        stage2Success = true;
        stage2PublishSuccess = !!pub2?.url;
        stage2PublishedUrl = pub2?.url;
        if (pub2Url) {
          attachStage2PublishedUrl(stage2CandidatePath, pub2Url);
        }
        
        // Track memory after Stage 2 (new path)
        updatePeakMemory(payload.jobId);
        if (isMemoryCritical()) {
          nLog(`[MEMORY] WARNING: Memory usage critical after Stage 2 (new) - forcing garbage collection`);
          forceGC();
        }
        
        if (v2) {
          try {
            setVersionPublicUrl(payload.imageId, v2.versionId, pub2.url);
          } catch (e) {
            // Ignore
          }
        }
        if (!(await ensureStage2AttemptOwner("stage2_publish_status"))) return;
        const postComplianceStatusUpdateStartedAt = Date.now();
        await safeWriteJobStatus(
          payload.jobId,
          { status: "processing", currentStage: "2", stage: "2", progress: 85, stageUrls: { "2": pub2Url }, imageUrl: pub2Url },
          "stage2_publish"
        );
        logPostCompliancePhaseEnd("status_update", Date.now() - postComplianceStatusUpdateStartedAt, { source: "stage2_publish" });
        // VALIDATOR FOCUS: Log Stage 2 URL
        vLog(`[VAL][job=${payload.jobId}] stage2Url=${pub2Url}`);
        nLog(`[worker] ✅ Stage 2 published: ${pub2Url}`);
      } catch (e) {
        nLog('[worker] failed to publish Stage 2', e);
      }
    }
    }
  }

  if (payload.options.virtualStage) {
    logStage2RetrySummary(stage2Success ? stage2CandidatePath : null);
  }

  // Log combined validation summary (normal mode)
  if (unifiedValidation || compliance) {
    nLog(`[worker] ═══════════ Validation Summary ═══════════`);
    if (unifiedValidation) {
      nLog(`[worker] Unified Structural: ${unifiedValidation.hardFail ? "✗ FAILED" : "✓ PASSED"} (score: ${unifiedValidation.score})`);
      if (unifiedValidation.hardFail && unifiedValidation.reasons.length > 0) {
        nLog(`[worker] Structural issues: ${unifiedValidation.reasons.join("; ")}`);
      }
      if (!unifiedValidation.hardFail && unifiedValidation.warnings.length > 0) {
        nLog(`[worker] Structural warnings: ${unifiedValidation.warnings.join("; ")}`);
      }
    }
    if (compliance) {
      const confidence = compliance.confidence ?? 0.6;
      nLog(`[worker] Gemini Compliance: ${compliance.ok ? "✓ PASSED" : "✗ FAILED"} (confidence: ${confidence.toFixed(2)})`);
      if (!compliance.ok && compliance.reasons) {
        nLog(`[worker] Compliance issues: ${compliance.reasons.join("; ")}`);
      }
    }
    nLog(`[worker] Blocking mode: Local=${VALIDATION_BLOCKING_ENABLED ? "ENABLED" : "DISABLED"}, GeminiConfirmation=${GEMINI_CONFIRMATION_ENABLED ? "ENABLED" : "DISABLED (log-only)"}`);
    nLog(`[worker] ═══════════════════════════════════════════`);
  }

  // stage 1B publishing was deferred until here; attach URL and surface progress
  // pub1BUrl already declared above; removed duplicate
  if (payload.options.declutter) {
    if (!path1B) {
      logJobErrorAndThrow(payload, "Stage 1B path is undefined", {
        stage: "Stage1B",
      });
    }

    // ═══ FINAL STATUS GUARD ═══
    const latestJob = await getJob(payload.jobId);
    if (isTerminalStatus(latestJob?.status)) {
      nLog(`[FINAL_STATUS_GUARD] Skipping late Stage 1B deferred publish`, {
        jobId: payload.jobId,
        stage: "1B",
        status: latestJob?.status
      });
      return;
    }

    let v1B: any = null;
    try {
      v1B = pushImageVersion({ imageId: payload.imageId, userId: payload.userId, stageLabel: "1B", filePath: path1B, note: "Decluttered / depersonalized" });
    } catch (e) {
      // Silently ignore - images.json is not available in multi-service deployment
    }
    try {
      const pub1B = await publishWithOptionalBlackEdgeGuard(path1B, "1B-deferred");
      pub1BUrl = pub1B.url;
      if (v1B) {
        try {
          setVersionPublicUrl(payload.imageId, v1B.versionId, pub1B.url);
        } catch (e) {
          // Ignore
        }
      }
      const deferredPublishStatus = (() => {
        const raw = String(latestJob?.status || "").toLowerCase();
        if (raw === "queued") return "queued";
        if (raw === "processing") return "processing";
        return "processing";
      })();
      await safeWriteJobStatus(
        payload.jobId,
        { status: deferredPublishStatus, stage: "1B", progress: 55, stageUrls: { "1B": pub1BUrl } },
        "stage1b_deferred_publish"
      );
      // VALIDATOR FOCUS: Log Stage 1B URL
      vLog(`[VAL][job=${payload.jobId}] stage1BUrl=${pub1BUrl}`);
    } catch (e) {
      nLog('[worker] failed to publish 1B', e);
    }
  }

  // Recover Stage 2 publication if output exists and validation passed but URL wasn't persisted.
  // This prevents "complete" jobs from missing selectable/downloadable staged output in the UI.
  if (payload.options.virtualStage && !stage2Blocked && stage2CandidatePath && !pub2Url) {
    try {
      const stage2OutputCheck = checkStageOutput(stage2CandidatePath, "2", payload.jobId);
      if (stage2OutputCheck.readable) {
        nLog("[STAGE2_RECOVERY] Stage 2 candidate exists but URL missing — attempting recovery publish", {
          jobId: payload.jobId,
          stage2CandidatePath: stage2CandidatePath.substring(Math.max(0, stage2CandidatePath.length - 80)),
        });
        const recoveredPub2 = await publishWithOptionalBlackEdgeGuard(stage2CandidatePath, "2-recovery");
        if (recoveredPub2?.url) {
          pub2Url = recoveredPub2.url;
          stage2Success = true;
          stage2PublishSuccess = true;
          stage2PublishedUrl = recoveredPub2.url;
          attachStage2PublishedUrl(stage2CandidatePath, recoveredPub2.url);
          await safeWriteJobStatus(
            payload.jobId,
            { stage: "2", stageUrls: { "2": recoveredPub2.url }, imageUrl: recoveredPub2.url },
            "stage2_recovery_publish"
          );
          nLog("[STAGE2_RECOVERY] Stage 2 URL recovered", { jobId: payload.jobId, stage2Url: recoveredPub2.url });
        }
      }
    } catch (recoverErr) {
      nLog("[STAGE2_RECOVERY] Recovery publish failed (non-blocking)", {
        jobId: payload.jobId,
        error: (recoverErr as any)?.message || String(recoverErr),
      });
    }
  }

  // Decide final base path for versioning + final publish.
  // Preference order:
  //   1) Stage 2 (if virtualStage requested AND not blocked)
  //   2) Stage 1B (decluttered) if available
  //   3) Stage 1A
  const hasStage2 = payload.options.virtualStage && !stage2Blocked && !!pub2Url;
  let finalBasePath = hasStage2 ? stage2CandidatePath : (payload.options.declutter && path1B ? path1B! : path1A);
  const finalStageLabel = hasStage2 ? "2" : (payload.options.declutter ? "1B" : "1A");
  
  // ═══ FINAL OUTPUT LINEAGE VALIDATION (FIX 1.3) ═══
  // Verify final output path matches committed stageLineage to ensure no stale local variable usage
  const lineageOutput = finalStageLabel === "2" 
    ? stageLineage.stage2.output 
    : finalStageLabel === "1B" 
      ? stageLineage.stage1B.output 
      : stageLineage.stage1A.output;
  
  if (lineageOutput && finalBasePath !== lineageOutput) {
    nLog("[FINAL_OUTPUT_LINEAGE_MISMATCH]", {
      jobId: payload.jobId,
      finalStageLabel,
      localPath: finalBasePath,
      lineagePath: lineageOutput,
    });
    // ✅ FIX: Apply lineage correction (was logging but not applying)
    finalBasePath = lineageOutput;
    nLog("[FINAL_OUTPUT_CORRECTED]", { correctedPath: finalBasePath.substring(finalBasePath.length - 40) });
  }
  
  nLog(`[FINAL_STAGE_DECISION] finalStageLabel=${finalStageLabel} hasStage2=${hasStage2} stage2Blocked=${stage2Blocked} pub2Url=${!!pub2Url} virtualStage=${payload.options.virtualStage} declutter=${payload.options.declutter}`);

  let finalPathVersion: any = null;
  try {
    finalPathVersion = pushImageVersion({
      imageId: payload.imageId,
      userId: payload.userId,
      stageLabel: hasStage2 ? "2" : (payload.options.declutter ? "1B" : "1A"),
      filePath: finalBasePath,
      note: hasStage2 ? "Virtual staging" : (payload.options.declutter ? "Decluttered final" : "Final enhanced")
    });
  } catch (e) {
    // Silently ignore - images.json is not available in multi-service deployment
  }

  // Publish final for client consumption and attach to version

  // ═══ FINAL STATUS GUARD ═══
  const latestJobBeforeFinal = await getJob(payload.jobId);
  if (isTerminalStatus(latestJobBeforeFinal?.status)) {
    nLog(`[FINAL_STATUS_GUARD] Skipping late final publish`, {
      jobId: payload.jobId,
      stage: "final",
      status: latestJobBeforeFinal?.status
    });
    return;
  }

  let publishedFinal: any = null;
  let pubFinalUrl: string | undefined = undefined;

  // 🔍 OPENCV STRUCTURAL VALIDATOR
  // Run OpenCV-based structural validation before publishing final output
  // This must happen AFTER we know what the final output will be but BEFORE publishing
  // Note: We'll call it after publishing to get the public URL for the OpenCV service
  let structuralValidationResult: any = null;

  if (finalBasePath === path1A && pub1AUrl) {
    nLog(`\n[WORKER] ═══════════ Final image same as 1A - reusing URL ═══════════\n`);
    pubFinalUrl = pub1AUrl;
    publishedFinal = { url: pub1AUrl, kind: 's3' };
    nLog(`[WORKER] Final URL (reused from 1A): ${(pubFinalUrl||'').substring(0, 80)}...\n\n`);
  } else if (finalBasePath === path1B && pub1BUrl) {
    nLog(`\n[WORKER] ═══════════ Final image same as 1B - reusing URL ═══════════\n`);
    pubFinalUrl = pub1BUrl;
    publishedFinal = { url: pub1BUrl, kind: 's3' };
    nLog(`[WORKER] Final URL (reused from 1B): ${(pubFinalUrl||'').substring(0, 80)}...\n\n`);
  } else if (finalBasePath === stage2CandidatePath && pub2Url) {
    // Fix B: Reuse already-published Stage 2 URL instead of double-uploading
    // This ensures stageUrls["2"] and resultUrl are the same URL
    nLog(`\n[WORKER] ═══════════ Final image same as Stage 2 - reusing URL ═══════════\n`);
    pubFinalUrl = pub2Url;
    publishedFinal = { url: pub2Url, kind: 's3' };
    nLog(`[WORKER] Final URL (reused from Stage 2): ${(pubFinalUrl||'').substring(0, 80)}...\n\n`);
    vLog(`[VAL][job=${payload.jobId}] finalUrl=${pubFinalUrl} (reused stage2)`);
  } else {
    try {
      nLog(`\n[WORKER] ═══════════ Publishing final enhanced image ═══════════\n`);
      publishedFinal = await publishWithOptionalBlackEdgeGuard(finalBasePath, "final");
      pubFinalUrl = publishedFinal?.url;
      if (!pubFinalUrl) {
        logJobErrorAndThrow(payload, "publishImage returned no URL", {
          stage: "publish",
        });
      }
      if (finalPathVersion) {
        try {
          setVersionPublicUrl(payload.imageId, finalPathVersion.versionId, pubFinalUrl);
        } catch (e) {
          // Ignore - images.json not accessible in multi-service mode
        }
      }
      nLog(`[WORKER] Final published: kind=${publishedFinal?.kind} url=${(pubFinalUrl||'').substring(0, 80)}...\n\n`);
      // VALIDATOR FOCUS: Log final URL
      vLog(`[VAL][job=${payload.jobId}] finalUrl=${pubFinalUrl}`);
    } catch (e) {
      nLog(`[WORKER] CRITICAL: Failed to publish final image: ${e}\n`);
      nLog(`[WORKER] publishedFinal: ${JSON.stringify(publishedFinal)}\n`);
    }
  }

  // VALIDATOR FOCUS: Log final URL if reused from earlier stage
  if (pubFinalUrl && !publishedFinal) {
    vLog(`[VAL][job=${payload.jobId}] finalUrl=${pubFinalUrl}`);
  }

  // 🔍 RUN OPENCV STRUCTURAL VALIDATION
  // Only run on Stage 1B and Stage 2, NOT on Stage 1A
  // Stage 1A is the base enhancement and doesn't need structural validation
  // Stage 1B has its own validation at line 896
  const shouldRunFinalValidation = finalStageLabel === "1B" || finalStageLabel === "2";
  
  nLog(`[FINAL_VALIDATION_CHECK] finalStageLabel=${finalStageLabel} shouldRunFinalValidation=${shouldRunFinalValidation} hasPubFinalUrl=${!!pubFinalUrl} hasOriginalUrl=${!!publishedOriginal?.url}`);
  
  if (shouldRunFinalValidation && pubFinalUrl && publishedOriginal?.url) {
    try {
      nLog(`[worker] ═══════════ Running final structural validation for stage ${finalStageLabel} ═══════════`);
      const postComplianceStructuralCheckStartedAt = Date.now();
      structuralValidationResult = await runStructuralCheck(
        publishedOriginal.url,
        pubFinalUrl,
        { stage: finalStageLabel, jobId: payload.jobId }
      );
      logPostCompliancePhaseEnd("structural_check", Date.now() - postComplianceStructuralCheckStartedAt, { stage: finalStageLabel });
      nLog(`[worker] ═══════════ Final structural validation completed for stage ${finalStageLabel} ═══════════`);
      // Validation result is logged inside runStructuralCheck
      // If mode="block" and isSuspicious=true, it will throw and abort the job
    } catch (validationError: any) {
      // If validator throws (blocking mode), propagate the error
      if (validationError.message?.includes("Structural validation failed")) {
        nLog("[worker] Structural validation blocked the image");
        throw validationError;
      }
      // Otherwise just log and continue (fail open)
      nLog("[worker] Structural validation error (non-blocking):", validationError.message);
    }
  } else {
    if (!shouldRunFinalValidation) {
      nLog(`[worker] Skipping final structural validation for stage ${finalStageLabel} (only runs for 1B and 2)`);
    } else {
      nLog("[worker] Skipping structural validation (no public URLs available)");
    }
  }

  // 🔹 Record final output in Redis for later region-edit lookups
  try {
    if (pubFinalUrl) {
      const baseKey = pubFinalUrl.split("?")[0].split("/").pop() || "";
      const finalPathKey = (() => {
        try {
          const u = new URL(pubFinalUrl);
          return u.pathname.replace(/^\/+/, "");
        } catch {
          return baseKey;
        }
      })();
      const fallbackVersionKey = finalPathKey ? computeFallbackVersionKey(finalPathKey) : undefined;
      await recordEnhancedImageRedis({
        userId: payload.userId,
        imageId: payload.imageId,
        publicUrl: pubFinalUrl,
        baseKey, // recordEnhancedImageRedis will normalize & log if it tweaks this
        versionId: finalPathVersion?.versionId || fallbackVersionKey || "",
        fallbackVersionKey,
        stage: ((): "1A" | "1B" | "2" | "final" => {
          if (hasStage2) return "2";
          if (payload.options.declutter) return "1B";
          return "1A";
        })(),
      });
      nLog("[worker] Redis image history recorded", {
        userId: payload.userId,
        baseKey,
        imageId: payload.imageId,
      });

      // Fix C: Also record intermediate stage URLs that differ from pubFinalUrl
      // This ensures any stageUrl the client might send to /region-edit will be found
      const extraUrls: Array<{ url: string; stage: "1A" | "1B" | "2" }> = [];
      if (pub1AUrl && pub1AUrl !== pubFinalUrl) extraUrls.push({ url: pub1AUrl, stage: "1A" });
      if (pub1BUrl && pub1BUrl !== pubFinalUrl && pub1BUrl !== pub1AUrl) extraUrls.push({ url: pub1BUrl, stage: "1B" });
      if (pub2Url && pub2Url !== pubFinalUrl && pub2Url !== pub1BUrl) extraUrls.push({ url: pub2Url, stage: "2" });

      for (const extra of extraUrls) {
        try {
          const extraBaseKey = extra.url.split("?")[0].split("/").pop() || "";
          const extraPathKey = (() => {
            try { return new URL(extra.url).pathname.replace(/^\/+/, ""); } catch { return extraBaseKey; }
          })();
          await recordEnhancedImageRedis({
            userId: payload.userId,
            imageId: payload.imageId,
            publicUrl: extra.url,
            baseKey: extraBaseKey,
            versionId: computeFallbackVersionKey(extraPathKey) || "",
            stage: extra.stage,
          });
          nLog(`[worker] Redis image history recorded for stage ${extra.stage}`, { url: extra.url.substring(0, 80) });
        } catch (stageErr) {
          nLog(`[worker] Failed to record stage ${extra.stage} in Redis (non-critical):`, (stageErr as any)?.message || stageErr);
        }
      }
    } else {
      nLog("[worker] No pubFinalUrl, skipping Redis history record");
    }
  } catch (err) {
    nLog(
      "[worker] Failed to record image history in Redis:",
      (err as any)?.message || err
    );
  }

  const stage2OutputCheckAtCommit = (payload.options.virtualStage && stage2CandidatePath)
    ? checkStageOutput(stage2CandidatePath, "2", payload.jobId)
    : { exists: false, readable: false, reason: "missing_stage_output" as const };
  const stage2LineageConsistent = !!(
    payload.options.virtualStage
    && stage2CandidatePath
    && stageLineage.stage2.committed
    && stageLineage.stage2.output === stage2CandidatePath
  );
  const stage2PublishConfirmed = !!(
    stage2PublishSuccess
    && stage2PublishedUrl
    && pub2Url
    && stage2PublishedUrl === pub2Url
  );
  const stage2ArtifactReady = !!(
    pub2Url
    && stage2OutputCheckAtCommit.readable
    && stage2LineageConsistent
    && stage2PublishConfirmed
  );

  const stage1BOutputCheckAtCommit = path1B
    ? checkStageOutput(path1B, "1B", payload.jobId)
    : { exists: false, readable: false, reason: "missing_stage_output" as const };
  const stage1BLineageConsistent = !!(
    path1B
    && stageLineage.stage1B.committed
    && stageLineage.stage1B.output === path1B
  );
  const stage1BReady = !!(pub1BUrl && stage1BOutputCheckAtCommit.readable && stage1BLineageConsistent);

  const stage1AOutputCheckAtCommit = checkStageOutput(path1A, "1A", payload.jobId);
  const stage1ALineageConsistent = !!(
    stageLineage.stage1A.committed
    && stageLineage.stage1A.output === path1A
  );
  const stage1AReady = !!(pub1AUrl && stage1AOutputCheckAtCommit.readable && stage1ALineageConsistent);

  const committedFinalStageLabel: "1A" | "1B" | "2" = stage2ArtifactReady
    ? "2"
    : stage1BReady
      ? "1B"
      : "1A";
  const committedStage2Url = stage2ArtifactReady ? (pub2Url ?? null) : null;
  const committedStage1BUrl = stage1BReady ? (pub1BUrl ?? null) : null;
  const committedStage1AUrl = stage1AReady ? (pub1AUrl ?? null) : null;
  const committedResultUrl = committedFinalStageLabel === "2"
    ? (committedStage2Url || pubFinalUrl)
    : committedFinalStageLabel === "1B"
      ? (committedStage1BUrl || pubFinalUrl)
      : (committedStage1AUrl || pubFinalUrl);
  const stage2AdvertisedButMissing = finalStageLabel === "2" && committedFinalStageLabel !== "2";

  nLog("[FINAL_STAGE2_ARTIFACT_GUARD]", {
    jobId: payload.jobId,
    stage2ArtifactReady,
    stage2UrlPresent: !!pub2Url,
    stage2Readable: stage2OutputCheckAtCommit.readable,
    stage2LineageConsistent,
    stage2PublishConfirmed,
    stage2PublishedUrlMatchesStored: !!(stage2PublishedUrl && pub2Url && stage2PublishedUrl === pub2Url),
    finalStageBeforeGuard: finalStageLabel,
    finalStageAfterGuard: committedFinalStageLabel,
    stage2AdvertisedButMissing,
  });

  console.assert(
    committedFinalStageLabel !== "2" || !!committedStage2Url,
    "[INVARIANT] resultStage=2 requires readable Stage 2 artifact URL",
    {
      jobId: payload.jobId,
      committedFinalStageLabel,
      committedStage2Url,
      stage2ArtifactReady,
    }
  );

  // Build metadata BEFORE any async operations that could fail
  const meta = {
    ...sceneMeta,
    routingSnapshot: frozenRoutingSnapshot || undefined,
    roomTypeDetected: detectedRoom,
    roomType: payload.options.roomType || undefined,
    allowStaging,
    stagingRegion: stagingRegionGlobal,
    timings: { ...timings, totalMs: Date.now() - t0 },
    ...(compliance ? { compliance } : {}),
    // ✅ Save Stage-1B structural safety flag for smart retry routing
    ...(path1B ? { stage1BStructuralSafe } : {}),
    ...(stage1BDeclutterResult ? { stage1BDeclutterResult } : {}),
    ...(unifiedValidation ? { unifiedValidation } : {}),
    ...(stage2Skipped ? { stage2Skipped: true, stage2SkipReason, stageCompleted: committedFinalStageLabel } : {}),
    ...(frozenRoutingSnapshot?.stage1BSkippedByDesign === true ? { stage1BSkippedByDesign: true, stage1BSkipReason: "exterior_declutter_gate" } : {}),
    ...(stage2Blocked ? { stage2Blocked: true, stage2BlockedReason, validationNote: stage2BlockedReason, fallbackStage: stage2FallbackStage, partial: true } : {}),
    ...(stage2AdvertisedButMissing ? { stage2AdvertisedButMissing: true } : {}),
  };

  // ⚡ CRITICAL: Mark job as complete IMMEDIATELY with final URL
  // This must happen BEFORE any non-essential operations (usage tracking, billing)
  // to prevent jobs getting stuck in "processing" if those operations fail/timeout
  
  // Extract retry information from payload to preserve parent job linkage
  const retryInfo = (payload as any).retryType ? {
    retryType: (payload as any).retryType,
    sourceStage: (payload as any).retrySourceStage,
    sourceUrl: (payload as any).retrySourceUrl,
    sourceKey: (payload as any).retrySourceKey,
    parentImageId: (payload as any).retryParentImageId,
    parentJobId: (payload as any).retryParentJobId,
    clientBatchId: (payload as any).retryClientBatchId,
  } : undefined;

  // FIX 6: Mark completion timestamp
  timestamps.completed = Date.now();
  
  nLog("[worker] Marking job complete", {
    jobId: payload.jobId,
    finalStageLabel: committedFinalStageLabel,
    resultUrl: committedResultUrl,
    originalUrl: publishedOriginal?.url,
    stageUrls: {
      "1A": committedStage1AUrl,
      "1B": committedStage1BUrl,
      "2": committedStage2Url,
    },
    stage2Blocked,
    fallbackStage: stage2Blocked ? stage2FallbackStage : undefined,
    parentJobId: (payload as any).retryParentJobId || undefined,
    timestamps,
  });

  // ═══ FINAL STATUS GUARD ═══
  const latestJobBeforeCompletion = await getJob(payload.jobId);
  if (isTerminalStatus(latestJobBeforeCompletion?.status)) {
    nLog(`[FINAL_STATUS_GUARD] Skipping late job completion update`, {
      jobId: payload.jobId,
      stage: "completion",
      status: latestJobBeforeCompletion?.status
    });
    return;
  }

  // stage2Blocked is already set to true by every hard-fail branch in the validation
  // loop (critical issues gate, unified critical failure, structural review failure,
  // composite_validation_exhausted).  A non-critical unified advisory lets the loop
  // break with "accept" WITHOUT setting stage2Blocked — so the correct test for
  // "validation accepted this image" is simply !stage2Blocked, not
  // `unifiedValidation?.passed === true` which would falsely reject advisory cases.
  // We still fall back when validationRisk was set but no validation ran at all.
  const stage2ValidationPassed = !payload.options.virtualStage
    || !stage2Blocked
    || (!unifiedValidation && !stage2ValidationRisk);

  if (hasStage2 && !stage2ValidationPassed) {
    const fallbackStage: "1A" | "1B" = (payload.options.declutter && !!path1B) ? "1B" : "1A";
    const fallbackPath = fallbackStage === "1B" ? path1B! : path1A;
    await completePartialJobWithSummary({
      jobId: payload.jobId,
      triggerStage: "2",
      finalStage: fallbackStage,
      finalPath: fallbackPath,
      pub1AUrl,
      pub1BUrl,
      sceneMeta: { ...sceneMeta },
      userMessage: fallbackStage === "1B"
        ? "We decluttered your image but could not safely stage it."
        : "We enhanced your image but could not safely stage it.",
      reason: "stage2_validation_exhausted",
      stageOutputs: { "1A": path1A, ...(path1B ? { "1B": path1B } : {}) },
      billingContext: {
        payload,
        sceneType: sceneLabel || "interior",
        stage1BUserSelected: originalUserDeclutter,
        geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
      },
    });
    return;
  }

  if (hasStage2 && !(await canCompleteStage2(true, "stage2_final_complete"))) return;

  // Completion guard — full pipeline
  const postComplianceCompletionGuardStartedAt = Date.now();
  const mainGuard = canMarkJobComplete(latestJobBeforeCompletion as any, unifiedValidation as any, {
    outputUrl: committedResultUrl || pubFinalUrl,
    finalStageRan: committedFinalStageLabel,
    expectedFinalStage: hasStage2 ? "2" : (payload.options.declutter ? "1B" : "1A"),
  });
  logPostCompliancePhaseEnd("completion_guard", Date.now() - postComplianceCompletionGuardStartedAt, { ok: mainGuard.ok });
  logCompletionGuard(payload.jobId, mainGuard);
  if (!mainGuard.ok) {
    // This guard can reject a job whose Stage 2 attempts otherwise passed
    // validation — a real, distinct failure mode from the
    // stage2_validation_exhausted path above, which already emits both
    // forensic channels via completePartialJobWithSummary. Without this,
    // a job blocked here writes status "failed" but never surfaces its
    // attempts' signed URLs through any log channel that survives
    // PRODUCTION_LOG_MODE=true — the only record left is the raw DB
    // status write, with no image to actually go look at.
    emitJobAttemptSummary("BLOCKED");
    flushEnhanceForensicSnapshot({
      uploadUrl: (payload as any).remoteOriginalUrl || null,
      stage1AUrl: pub1AUrl || null,
      finalStatus: "blocked",
      warningsCount: 0,
      hardFail: true,
      completionGuard: "block",
      finalOutputUrl: committedResultUrl || pubFinalUrl || null,
    });
    await safeWriteJobStatus(payload.jobId, { status: "failed", errorMessage: `completion_guard_block: ${mainGuard.reason}` }, "completion_guard_block");
    return;
  }

  const finalHardFail = Boolean(unifiedValidation?.hardFail) || Boolean(stage2Blocked);
  const isManualRetryCompletion = (payload as any).retryType === "manual_retry";
  const existingRetryOutputs = Array.isArray((latestJobBeforeCompletion as any)?.retryOutputs)
    ? ((latestJobBeforeCompletion as any).retryOutputs as any[]).filter((v) => typeof v === "string" && v.trim().length > 0)
    : [];
  const nextRetryOutputs = isManualRetryCompletion && committedResultUrl
    ? (existingRetryOutputs.includes(committedResultUrl) ? existingRetryOutputs : [...existingRetryOutputs, committedResultUrl])
    : undefined;
  let finalizedStageUrls = normalizeStageUrls({
    stage1A: committedStage1AUrl,
    stage1B: committedStage1BUrl,
    stage2: committedStage2Url,
  });

  if (isManualRetryCompletion) {
    const retryParentJobId = String((payload as any).retryParentJobId || "").trim();
    const retryParentJob = retryParentJobId ? await getJob(retryParentJobId) : null;
    const parentStageUrls = normalizeStageUrls(
      ((retryParentJob as any)?.stageUrls || (retryParentJob as any)?.stageOutputs || null) as Record<string, string | null | undefined>
    );
    const generatedOutputUrl = committedResultUrl || pubFinalUrl || null;
    const retryOutputUrl = committedResultUrl || null;

    if (!retryOutputUrl || retryOutputUrl !== generatedOutputUrl) {
      throw new Error("Retry stage2 must use generated output");
    }

    finalizedStageUrls = normalizeStageUrls({
      ...parentStageUrls,
      stage2: retryOutputUrl,
    });

    if (
      finalizedStageUrls.stage1A &&
      finalizedStageUrls.stage2 &&
      finalizedStageUrls.stage1A === finalizedStageUrls.stage2
    ) {
      console.error("🚨 INVALID RETRY: stage2 equals stage1A", {
        stage1A: finalizedStageUrls.stage1A,
        stage2: finalizedStageUrls.stage2,
        retryOutputUrl,
      });

      throw new Error("Retry produced invalid stage mapping (stage collapse)");
    }

    nLog("[RETRY_STAGE_URLS_FINAL]", {
      stage1A: finalizedStageUrls.stage1A,
      stage2: finalizedStageUrls.stage2,
      same: finalizedStageUrls.stage1A === finalizedStageUrls.stage2,
    });
  }

  // FIX 1: ATOMIC completion write - all fields in single updateJob call
  // This prevents race conditions where status API sees partial state
  await safeWriteJobStatus(payload.jobId, {
    // Core completion flags (written atomically)
    status: "complete",
    success: true,
    completed: true,
    stageCompleted: committedFinalStageLabel,
    stage2Skipped: stage2Skipped || undefined,
    stage2SkipReason: stage2Skipped ? stage2SkipReason : undefined,
    completionReason: stage2Skipped && stage2SkipReason ? stage2SkipReason : undefined,
    currentStage: "finalizing",
    finalStage: committedFinalStageLabel,
    resultStage: committedFinalStageLabel,
    
    // URLs (all written together, no partial state possible)
    originalUrl: publishedOriginal?.url,
    finalOutputUrl: committedResultUrl,
    resultUrl: committedResultUrl,
    imageUrl: committedResultUrl,
    latestRetryUrl: isManualRetryCompletion ? committedResultUrl : undefined,
    retryLatestUrl: isManualRetryCompletion ? committedResultUrl : undefined,
    retryLatestJobId: isManualRetryCompletion ? payload.jobId : undefined,
    retryOutputs: nextRetryOutputs,
    stageUrls: normalizeStageUrls(finalizedStageUrls),
    
    // Stage outputs
    stageOutputs: {
      "1A": path1A,
      "1B": stage1BReady ? path1B : undefined,
      "2": stage2ArtifactReady ? stage2CandidatePath : undefined
    },
    
    // Version tracking
    resultVersionId: finalPathVersion?.versionId || undefined,
    
    // Metadata
    meta,
    parentJobId: (payload as any).retryParentJobId || undefined,
    retryInfo,
    
    // FIX 6: Lifecycle timestamps (for observability)
    timestamps: {
      queued: timestamps.queued,
      stage1AStart: timestamps.stage1AStart,
      stage1AEnd: timestamps.stage1AEnd,
      stage1BStart: timestamps.stage1BStart,
      stage1BEnd: timestamps.stage1BEnd,
      stage2Start: timestamps.stage2Start,
      stage2End: timestamps.stage2End,
      completed: timestamps.completed
    },
    
    // FIX 4: Timeout metadata
    stage2TimedOut: stage2TimedOut || undefined,
    
    // Validation results
    validation: (() => {
      const normalizedFlag = unifiedValidation?.normalized;
      if (unifiedValidation) {
        return {
          hardFail: finalHardFail,
          warnings: unifiedValidation.warnings,
          normalized: normalizedFlag,
          modeConfigured: structureValidatorMode,
          modeEffective: VALIDATION_BLOCKING_ENABLED ? "block" : "log",
          localBlockingEnabled: VALIDATION_BLOCKING_ENABLED,
          geminiConfirmationEnabled: GEMINI_CONFIRMATION_ENABLED,
          blockedStage: stage2Blocked ? "2" : undefined,
          fallbackStage: stage2Blocked ? stage2FallbackStage : undefined,
          note: stage2Blocked ? (stage2BlockedReason || "Stage 2 blocked") : undefined,
        };
      }
      if (stage2Blocked) {
        return {
          hardFail: finalHardFail,
          warnings: stage2BlockedReason ? [stage2BlockedReason] : [],
          normalized: normalizedFlag,
          modeConfigured: structureValidatorMode,
          modeEffective: VALIDATION_BLOCKING_ENABLED ? "block" : "log",
          localBlockingEnabled: VALIDATION_BLOCKING_ENABLED,
          geminiConfirmationEnabled: GEMINI_CONFIRMATION_ENABLED,
          blockedStage: "2",
          fallbackStage: stage2FallbackStage,
          note: stage2BlockedReason,
        };
      }
      return undefined;
    })(),
    
    // Attempt tracking
    attempts: stage2AttemptsUsed || stage2MaxAttempts
      ? { current: stage2AttemptsUsed || undefined, max: stage2MaxAttempts || undefined }
      : undefined,
    fallbackUsed,
    blockedStage: stage2Blocked ? "2" : undefined,
    fallbackStage: stage2Blocked ? stage2FallbackStage : undefined,
    validationNote: stage2Blocked ? (stage2BlockedReason || "Stage 2 blocked") : undefined
  }, "final_complete");

  nLog("[worker] ✅ ATOMIC completion write completed", {
    jobId: payload.jobId,
    status: "complete",
    resultUrl: committedResultUrl,
    finalStage: committedFinalStageLabel,
    stage2TimedOut,
    timestamps: {
      total: timestamps.completed - timestamps.queued,
      stage1A: timestamps.stage1AEnd && timestamps.stage1AStart ? timestamps.stage1AEnd - timestamps.stage1AStart : null,
      stage2: timestamps.stage2End && timestamps.stage2Start ? timestamps.stage2End - timestamps.stage2Start : null
    }
  });

  // Stamp parent job with latestRetryUrl so client can display retry output on the original card
  if (isManualRetryCompletion && committedResultUrl) {
    const retryParentJobIdForStamp = String((payload as any).retryParentJobId || "").trim();
    if (retryParentJobIdForStamp) {
      await updateJob(retryParentJobIdForStamp, {
        latestRetryUrl: committedResultUrl,
        retryLatestUrl: committedResultUrl,
        retryLatestJobId: payload.jobId,
      }).catch(() => {});
    }
  }
  if (stage2Skipped) {
    nLog("[PIPELINE] Job completed at Stage-1A", {
      jobId: payload.jobId,
      stageCompleted: "1A",
      stage2Skipped: true,
      reason: stage2SkipReason,
    });
  }

  // ===== POST-COMPLETION OPERATIONS (BEST-EFFORT, NON-BLOCKING) =====
  // These run AFTER marking the job complete to ensure the user sees results even if these fail

  // ===== RESERVATION FINALIZATION =====
  // Finalize reservation based on actual stage completion
  // IMPORTANT: These signals must be derived from published output URLs (execution reality),
  // NOT from routing intent flags (declutterMode, routingSnapshot.stage1BRequired, etc.).
  const billingStage1ASuccess = !!(pub1AUrl || pub1BUrl);
  const billingStage1BSuccess = (finalStageLabel === "1B" || finalStageLabel === "2")
    ? !!pub1BUrl
    : false;
  const billingStage2Success = committedFinalStageLabel === "2" ? !!committedStage2Url : false;

  // ===== USAGE TRACKING =====
  // Record usage from authoritative terminal job state only.
  const finalizedJob = await getJob(payload.jobId);
  const finalizedStatus = String((finalizedJob as any)?.status || "").toLowerCase();
  const isTerminalComplete = finalizedStatus === "complete" || finalizedStatus === "completed";
  const hasUsableFinalOutput = typeof committedResultUrl === "string" && committedResultUrl.length > 0;
  const billableFinalSuccess = isTerminalComplete && hasUsableFinalOutput;
  const isEnhancementJob = (payload as any).type === "enhance";
  const isFreeManualRetry = (payload as any).retryType === "manual_retry";

  try {
    const agencyId = (payload as any).agencyId || null;
    const imagesUsed = billableFinalSuccess && !isFreeManualRetry && isEnhancementJob ? 1 : 0;
    await recordEnhanceBundleUsage(payload, imagesUsed, agencyId);
  } catch (usageErr) {
    // Usage tracking must never block job completion
    nLog("[USAGE] Failed to record usage (non-blocking):", (usageErr as any)?.message || usageErr);
  }
  // Stage1B is billing-effective only when user explicitly selected declutter OR Gemini confirmed furniture.
  // Gate-triggered light-declutter on clutter-only empty rooms runs the stage but does not escalate billing.
  const billingEffectiveStage1B =
    billingStage1BSuccess &&
    (originalUserDeclutter || (frozenRoutingSnapshot?.geminiHasFurniture === true));

  // Staged image = 2 credits (BILLING_DECLUTTER_STAGE_EXTRA_CREDIT on) when
  // the staged image was delivered, with or without declutter; anything else
  // that was delivered costs 1. The quote shown before submit is the most
  // that is charged (an older client's quote of 1 stays 1).
  const quotedCredits = Number((payload.options as any)?.quotedCredits);
  const actualCharge = deliveredImageCharge({
    billable: billableFinalSuccess && !isFreeManualRetry && isEnhancementJob,
    sceneType: String(sceneLabel || "interior"),
    stagedDelivered: billingStage2Success,
    quotedCredits: Number.isFinite(quotedCredits) ? quotedCredits : null,
  });

  nLog("[BILLING_CHARGE_TELEMETRY]", {
    jobId: payload.jobId,
    imageId: payload.imageId,
    stage1ASuccess: billingStage1ASuccess,
    stage1BSuccess: billingStage1BSuccess,
    stage2Success: billingStage2Success,
    finalCharge: actualCharge,
    path: "main_pipeline",
    stage1BUserSelected: originalUserDeclutter,
    geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? null,
    billingEffectiveStage1B,
    quotedCredits: Number.isFinite(quotedCredits) ? quotedCredits : null,
    billableFinalSuccess,
    completedStatus: finalizedStatus,
    isEnhancementJob,
    freeRetryNoAdditionalCharge: isFreeManualRetry,
  });

  try {
    await finalizeReservationFromWorker({
      jobId: payload.jobId,
      stage12Success,
      stage2Success,
      actualCharge,
    });
    nLog(`[BILLING] Finalized reservation for ${payload.jobId}: stage12=${stage12Success}, stage2=${stage2Success}`);
  } catch (billingErr) {
    // Billing must never block job completion, but log error for reconciliation
    nLog("[BILLING] Failed to finalize reservation (non-blocking):", (billingErr as any)?.message || billingErr);
    // In production, you might want to queue this for retry or manual reconciliation
  }

  // ✅ BILLING FINALIZATION: Compute final charge based on final output
  // This runs AFTER job is marked complete to ensure idempotent charging
  if (!isFreeManualRetry && isEnhancementJob) {
    try {
      await finalizeImageChargeFromWorker({
        jobId: payload.jobId,
        stage1ASuccess: billingStage1ASuccess,
        stage1BSuccess: billingStage1BSuccess,
        stage2Success: billingStage2Success,
        sceneType: sceneLabel || "interior",
        completionType: billingStage2Success
          ? "full_success"
          : billingStage1BSuccess
            ? "fallback_1b"
            : "full_success",
        finalDeliveredStage: billingStage2Success
          ? "2"
          : billingStage1BSuccess
            ? "1B"
            : "1A",
        requestedBeyond1A: !!(payload.options?.declutter || payload.options?.virtualStage),
        stage1BUserSelected: originalUserDeclutter,
        geminiHasFurniture: frozenRoutingSnapshot?.geminiHasFurniture ?? undefined,
      });
    } catch (chargeErr) {
      // Billing errors must not crash the worker
      nLog("[BILLING] Failed to finalize charge (non-blocking):", (chargeErr as any)?.message || chargeErr);
    }
  } else {
    nLog(`[BILLING] Skipping charge finalization for non-billable job type or free manual retry: ${payload.jobId}`);
  }

  // Persist finalized metadata with longer history TTL
  try {
    const existingMeta = await getJobMetadata(payload.jobId);
    const existingStageUrls = normalizeStageUrls((existingMeta?.stageUrls || {}) as Record<string, string | null | undefined>);
    const stageUrlsMeta = isManualRetryCompletion
      ? normalizeStageUrls(finalizedStageUrls)
      : normalizeStageUrls(mergeStageUrls(existingStageUrls, {
          stage1A: pub1AUrl || null,
          stage1B: pub1BUrl || null,
          stage2: committedStage2Url,
        }));
    const stageUrlsMetadataShape = {
      ...(stageUrlsMeta.stage1A ? { stage1a: stageUrlsMeta.stage1A } : {}),
      ...(stageUrlsMeta.stage1B ? { stage1b: stageUrlsMeta.stage1B } : {}),
      ...(stageUrlsMeta.stage2 ? { stage2: stageUrlsMeta.stage2 } : {}),
    };
    const resolvedResultFallback =
      resolveStageUrl(stageUrlsMeta, "2")
      || resolveStageUrl(stageUrlsMeta, "1B")
      || resolveStageUrl(stageUrlsMeta, "1A");
    const stage2ModeUsed: "refresh" | "empty" | undefined = hasStage2
      ? ((payload as any).options?.stagingPreference === "refresh"
        ? "refresh"
        : (payload as any).options?.stagingPreference === "full"
          ? "empty"
          : undefined)
      : undefined;

    const debugMeta = {
      ...(existingMeta?.debug || {}),
      stage2ModeUsed,
      structuralConsensusDistribution: {
        CASE_A_COUNT: stage2ConsensusCaseACount,
        CASE_B_COUNT: stage2ConsensusCaseBCount,
        CASE_C_COUNT: stage2ConsensusCaseCCount,
      },
      finalHardFail,
      validatorSummary: unifiedValidation || (stage2Blocked ? { blocked: true, reason: stage2BlockedReason } : undefined),
    };

    const mergedMeta: JobOwnershipMetadata = {
      userId: existingMeta?.userId || payload.userId,
      imageId: existingMeta?.imageId || payload.imageId,
      jobId: payload.jobId,
      createdAt: existingMeta?.createdAt || payload.createdAt || new Date().toISOString(),
      requestedStages: existingMeta?.requestedStages || buildRequestedStages(),
      stageUrls: stageUrlsMetadataShape,
      resultUrl: pubFinalUrl || existingMeta?.resultUrl || resolvedResultFallback || undefined,
      s3: existingMeta?.s3,
      warnings: existingMeta?.warnings,
      debug: debugMeta,
    };

    await Promise.all([
      updateJob(payload.jobId, { metadata: mergedMeta }),
      saveJobMetadata(mergedMeta, JOB_META_TTL_HISTORY_SECONDS),
    ]);
  } catch (metaFinalizeErr: any) {
    nLog(`[JOB_META_WARN] Failed to persist finalized metadata for job ${payload.jobId}: ${metaFinalizeErr?.message || metaFinalizeErr}`);
  }

  const finalWarningCount = unifiedValidation?.warnings?.length || 0;
  nLog(`[JOB_FINAL][job=${payload.jobId}] status=complete hardFail=${finalHardFail} warnings=${finalWarningCount} normalized=${unifiedValidation?.normalized ?? false}`);
  nLog("[STRUCTURAL_CONSENSUS_DISTRIBUTION]", {
    jobId: payload.jobId,
    CASE_A_COUNT: stage2ConsensusCaseACount,
    CASE_B_COUNT: stage2ConsensusCaseBCount,
    CASE_C_COUNT: stage2ConsensusCaseCCount,
  });
  emitJobAttemptSummary(stage2Blocked ? "EXHAUSTED" : "SUCCESS");

  // Record enhanced image for "Previously Enhanced Images" history
  // FAIL-SAFE: Non-blocking - if this fails, job still completes successfully
  if (payload.agencyId && pubFinalUrl) {
    const stagesCompleted: string[] = ['1A'];
    if (payload.options.declutter && pub1BUrl) stagesCompleted.push('1B');
    if (hasStage2 && pub2Url) stagesCompleted.push('2');

    const auditRef = generateAuditRef();
    const traceId = generateTraceId(payload.jobId);
    const originalKey = (payload as any).remoteOriginalKey || extractStorageKeyFromUrl((payload as any).remoteOriginalUrl || publishedOriginal?.url || null);
    const enhancedKey = extractStorageKeyFromUrl(pubFinalUrl || null);
    const thumbnail = await resolveGalleryThumbnailDerivative({
      sourcePath: finalBasePath,
      published: {
        url: pubFinalUrl,
        kind: publishedFinal?.kind || "s3",
        key: publishedFinal?.key || enhancedKey || undefined,
      },
      context: "final",
    });

    recordEnhancedImageHistory({
      agencyId: payload.agencyId,
      userId: payload.userId,
      jobId: payload.jobId,
      propertyId: (payload as any).propertyId || null,
      parentImageId: (payload as any).galleryParentImageId || null,
      source: 'stage2',
      stagesCompleted,
      completionType: 'full_success',
      publicUrl: pubFinalUrl,
      thumbnailUrl: thumbnail.thumbnailUrl,
      originalUrl: publishedOriginal?.url || (payload as any).remoteOriginalUrl || null,
      originalS3Key: originalKey,
      enhancedS3Key: enhancedKey,
      thumbS3Key: thumbnail.thumbS3Key,
      auditRef,
      traceId,
    }).catch((err) => {
      // Log but don't throw - this is not critical for job completion
      nLog(`[enhanced-images] Failed to record image: ${err}`);
    });
  }

  // Return value for BullMQ status consumers
  const returnValue = {
    ok: true,
    imageId: payload.imageId,
    jobId: payload.jobId,
    finalPath: finalBasePath,
    originalUrl: publishedOriginal?.url || null,
    finalOutputUrl: pubFinalUrl || null,
    resultUrl: pubFinalUrl || null,
    stageUrls: {
      "1A": pub1AUrl || null,
      "1B": pub1BUrl || null,
      "2": hasStage2 ? (pub2Url || null) : null
    },
    meta
  };
  
  // Log the return value for debugging
  nLog('\n[WORKER] ═══════════ JOB RETURN VALUE ═══════════\n');
  nLog(`[WORKER] imageId: ${returnValue.imageId}\n`);
  nLog(`[WORKER] originalUrl: ${returnValue.originalUrl ? (String(returnValue.originalUrl).substring(0, 80) + '...') : 'NULL'}\n`);
  nLog(`[WORKER] resultUrl: ${returnValue.resultUrl ? (String(returnValue.resultUrl).substring(0, 80) + '...') : 'NULL'}\n`);
  nLog(`[WORKER] stageUrls.2: ${returnValue.stageUrls["2"] ? (String(returnValue.stageUrls["2"]).substring(0, 80) + '...') : 'NULL'}\n`);
  nLog('═══════════════════════════════════════════════\n\n');
  
  // End memory tracking and log memory usage for this job
  const memoryReport = endMemoryTracking(payload.jobId);
  nLog(`[MEMORY] Job ${payload.jobId} completed - ${memoryReport}`);
  
  return returnValue;
}

// handle "edit" pipeline
async function handleEditJob(payload: any) {

  // 1) Download the enhanced image we’re editing
  const { jobId, baseImageUrl, maskBase64, userInstruction, userId, imageId } = payload;
  nLog("[worker-edit] Downloading base from:", baseImageUrl);
  const basePath = await downloadToTemp(baseImageUrl, `${jobId}-base`);
  nLog("[worker-edit] Base downloaded to:", basePath);

  // 2) Decode maskBase64 to Buffer
  let mask: Buffer | undefined = undefined;
  if (maskBase64) {
    try {
      const normalizedMask = normalizeMaskBase64(maskBase64);
      mask = await normalizeMaskBufferToPng(normalizedMask);
    } catch (maskErr: any) {
      nLog("[worker-edit] Mask decode failed:", maskErr?.message || String(maskErr));
      await safeWriteJobStatus(jobId, { status: "failed", errorMessage: "Invalid mask provided for edit" }, "edit_invalid_mask");
      return;
    }
  }
  if (!mask) {
    nLog("[worker-edit] No mask provided, aborting edit.");
    await safeWriteJobStatus(jobId, { status: "failed", errorMessage: "No mask provided for edit" }, "edit_no_mask");
    return;
  }

  // 3) Call applyEdit – this will talk to Gemini & composite with mask
  const editPath = await applyEdit({
    jobId,
    imageId,
    baseImagePath: basePath,
    mask,
    mode: "Add", // Default to "Add"; adjust as needed if mode is in payload
    instruction: userInstruction || "",
    // restoreFromPath: undefined, // Add if needed
  });

  // 4) Publish edited image
  const deliveryEditPath = await prepareDeliveryExport(editPath, "edit");
  const pub = await publishImage(deliveryEditPath);
  nLog("[worker-edit] Published edit URL:", pub.url);

  // 5) Record history in Redis
  await recordEnhancedImageRedis({
    userId,
    imageId,
    publicUrl: pub.url,
    baseKey: pub.url.split("?")[0].split("/").pop() || "",
    versionId: "",
    stage: "edit",
  });

  // Also record in enhanced_images gallery history (non-blocking)
  if ((payload as any).agencyId && pub.url) {
    const auditRef = generateAuditRef();
    const traceId = generateTraceId(jobId);
    const originalKey = extractStorageKeyFromUrl(baseImageUrl || null);
    const enhancedKey = extractStorageKeyFromUrl(pub.url || null);
    const thumbnail = await resolveGalleryThumbnailDerivative({
      sourcePath: deliveryEditPath,
      published: pub,
      context: "edit",
    });
    recordEnhancedImageHistory({
      agencyId: (payload as any).agencyId,
      userId,
      jobId,
      propertyId: (payload as any).propertyId || null,
      parentImageId: (payload as any).sourceImageId || null,
      source: 'region-edit',
      stagesCompleted: ["edit"],
      completionType: 'full_success',
      publicUrl: pub.url,
      thumbnailUrl: thumbnail.thumbnailUrl,
      originalUrl: baseImageUrl || null,
      originalS3Key: originalKey,
      enhancedS3Key: enhancedKey,
      thumbS3Key: thumbnail.thumbS3Key,
      auditRef,
      traceId,
    }).catch((err) => {
      nLog(`[enhanced-images] Failed to record edit image: ${err}`);
    });
  }

  // 6) Record usage tracking (best-effort, non-blocking)
  try {
    const agencyId = (payload as any).agencyId || null;
    await recordEditUsage(payload, agencyId);
  } catch (usageErr) {
    nLog("[USAGE] Failed to record edit usage (non-blocking):", (usageErr as any)?.message || usageErr);
  }

  // 7) Update job – IMPORTANT: don't hard-fail on compliance
  if (await checkStage2AlreadyFinal(jobId, "edit")) return;

  // Completion guard — edit jobs have no validator result
  const editJob = await getJob(jobId);
  const editGuard = canMarkJobComplete(editJob as any, null, {
    outputUrl: pub.url,
    finalStageRan: "edit",
    expectedFinalStage: "edit",
  });
  logCompletionGuard(jobId, editGuard);
  if (!editGuard.ok) {
    await safeWriteJobStatus(jobId, { status: "failed", errorMessage: `completion_guard_block: ${editGuard.reason}` }, "completion_guard_block");
    return;
  }

  // ===== EDIT FORK SAFETY =====
  // Edit jobs must never overwrite parent outputs — they always create a new
  // output record.  parentJobId + baselineStageUsed are stored for lineage.
  const editParentJobId = (payload as any).parentJobId || (payload as any).sourceJobId || undefined;
  const baselineStageUsed: string = (payload as any).baselineStage || "unknown";
  const existingEditOutputs = Array.isArray((editJob as any)?.editOutputs)
    ? ((editJob as any).editOutputs as any[]).filter((v) => typeof v === "string" && v.trim().length > 0)
    : [];
  const nextEditOutputs = existingEditOutputs.includes(pub.url)
    ? existingEditOutputs
    : [...existingEditOutputs, pub.url];

  nLog(`[edit] parentJobId=${editParentJobId ?? "none"} baselineStage=${baselineStageUsed}`);

  // Bug D fix: inherit stageUrls from the source/parent job so that:
  // 1. Client stage tabs (1A/1B/2) survive page reloads after an edit
  // 2. Retry-of-edit can resolve a valid baseline without walking further up the chain
  // We shallow-copy to avoid sharing a reference with the parent record.
  let inheritedStageUrls: Record<string, string | null> = {};
  if (editParentJobId) {
    try {
      const sourceJob = await getJob(editParentJobId);
      if (sourceJob?.stageUrls && typeof sourceJob.stageUrls === "object") {
        inheritedStageUrls = { ...(sourceJob.stageUrls as Record<string, string | null>) };
        nLog(`[edit] inherited stageUrls from parent ${editParentJobId}: keys=${Object.keys(inheritedStageUrls).join(",")}`);
      }
    } catch (err) {
      nLog(`[edit] failed to inherit stageUrls from parent ${editParentJobId} (non-blocking):`, (err as any)?.message || err);
    }
  }

  // Guard: if pub.key collides with a parent output key, generate a new one
  // (in practice this never happens because publishImage uses Date.now() keys)
  if (pub.key && editParentJobId) {
    nLog(`[edit] output key=${pub.key} (unique per-publish, no overwrite risk)`);
  }

  await safeWriteJobStatus(
    jobId,
    {
      status: "complete",
      success: true,
      finalOutputUrl: pub.url,
      resultUrl: pub.url,
      imageUrl: pub.url,
      latestEditUrl: pub.url,
      editLatestUrl: pub.url,
      editLatestJobId: jobId,
      editOutputs: nextEditOutputs,
      stageUrls: inheritedStageUrls,
      meta: {
        ...payload,
        parentJobId: editParentJobId,
        baselineStageUsed,
        jobType: "edit",
      },
    },
    "edit_complete"
  );

  // Bug E fix: stamp the parent job with editLatestUrl so the Edit tab
  // survives page reloads. This intentionally writes only the edit pointer
  // and does NOT touch resultUrl, stageUrls, or any other parent output.
  if (editParentJobId) {
    try {
      await updateJob(editParentJobId, {
        latestEditUrl: pub.url,
        editLatestUrl: pub.url,
        editLatestJobId: jobId,
      });
      nLog(`[edit] stamped parent ${editParentJobId} with editLatestUrl`);
    } catch (err) {
      nLog(`[edit] failed to stamp parent ${editParentJobId} with editLatestUrl (non-blocking):`, (err as any)?.message || err);
    }
  }
}


// Determine Redis URL with preference for private/internal in hosted environments
const REDIS_URL = process.env.REDIS_PRIVATE_URL || process.env.REDIS_URL || "redis://localhost:6379";

// DEPLOYMENT VERIFICATION
const BUILD_VERSION = "2025-11-07_16:00_S3_VERBOSE_LOGS";
logEvent("SYSTEM_START", {
  build: BUILD_VERSION,
  queue: JOB_QUEUE_NAME,
  validatorLogsFocus: VALIDATOR_LOGS_FOCUS ? "1" : "0",
  productionLogMode: PRODUCTION_LOG_MODE ? "true" : "false",
  signAllStageOutputs: SIGN_ALL_STAGE_OUTPUTS_ENABLED ? "1" : "0",
  signedUrlTtlSeconds: STAGE_OUTPUT_SIGNED_URL_TTL_SECONDS,
});
nLog('╔════════════════════════════════════════════════════════════════╗');
nLog('║                   WORKER STARTING                              ║');
nLog('╚════════════════════════════════════════════════════════════════╝');
nLog(`[WORKER] BUILD: ${BUILD_VERSION}`);
nLog(`[WORKER] Queue: ${JOB_QUEUE_NAME}`);
nLog(`[WORKER] Redis: ${REDIS_URL}`);
nLog('\n'); // Force flush

// Log S3 configuration on startup
nLog('╔════════════════════════════════════════════════════════════════╗');
nLog('║                   S3 CONFIGURATION                             ║');
nLog('╚════════════════════════════════════════════════════════════════╝');
nLog('  S3_BUCKET:', process.env.S3_BUCKET || '❌ NOT SET');
nLog('  AWS_REGION:', process.env.AWS_REGION || '❌ NOT SET');
nLog('  AWS_ACCESS_KEY_ID:', process.env.AWS_ACCESS_KEY_ID ? `✅ SET (${process.env.AWS_ACCESS_KEY_ID.substring(0, 8)}...)` : '❌ NOT SET');
nLog('  AWS_SECRET_ACCESS_KEY:', process.env.AWS_SECRET_ACCESS_KEY ? '✅ SET' : '❌ NOT SET');
nLog('  S3_PUBLIC_BASEURL:', process.env.S3_PUBLIC_BASEURL || 'NOT SET (will use S3 direct URLs)');
const s3Enabled = !!(process.env.S3_BUCKET && process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY);
nLog('  📊 Status:', s3Enabled ? '✅ ENABLED - Images will upload to S3' : '❌ DISABLED - Will use data URLs');
nLog('  SIGN_ALL_STAGE_OUTPUTS:', process.env.SIGN_ALL_STAGE_OUTPUTS === '1' ? '1 (enabled)' : `${process.env.SIGN_ALL_STAGE_OUTPUTS || '0'} (disabled)`);
nLog('  STAGE_OUTPUT_SIGNED_URL_TTL_SECONDS:', String(STAGE_OUTPUT_SIGNED_URL_TTL_SECONDS));
nLog('╚════════════════════════════════════════════════════════════════╝');
nLog('\n'); // Force flush

if (process.env.DEBUG_INVARIANT_REPLAY === "true") {
  debugRunInvariantReplay()
    .then(() => console.log("Invariant replay complete"))
    .catch((err) => console.error("Invariant replay error:", err));
}

// Log validator configuration on startup
logValidationModes();
// Warn about Railway variables still naming a retiring Gemini model (Dec 2026).
auditModelEnvVars((message) => nLog(message));
nLog('\n'); // Force flush

void logSceneOnnxStartupStatus((message) => nLog(message));

// Keep billing eventually consistent via non-blocking ledger retries.
startBillingFinalizationRetryLoop();
startStaleCommittedReservationSweepLoop();

// BullMQ stalled detection instrumentation.
_queueEventsRef = new QueueEvents(JOB_QUEUE_NAME, {
  connection: { url: REDIS_URL },
});
_queueEventsRef.on("stalled", ({ jobId }) => {
  nLog(`[BULLMQ_STALLED] jobId=${jobId || "unknown"}`);
  logEvent("SYSTEM_ERROR", { phase: "bullmq_stalled", jobId: jobId || null });
});
_queueEventsRef.on("error", (err) => {
  nLog("[BULLMQ_QUEUE_EVENTS_ERROR]", (err as any)?.message || String(err));
});

// QueueScheduler is available in BullMQ v4; BullMQ v5 handles stalled checks within Worker.
const QueueSchedulerCtor = (BullMQ as any).QueueScheduler;
if (typeof QueueSchedulerCtor === "function") {
  _queueSchedulerRef = new QueueSchedulerCtor(JOB_QUEUE_NAME, {
    connection: { url: REDIS_URL },
  });
} else {
  // Best-effort compatibility bootstrap for BullMQ v5.
  const schedulerCompatQueue = new Queue(JOB_QUEUE_NAME, { connection: { url: REDIS_URL } });
  _queueSchedulerRef = schedulerCompatQueue as any;
  nLog("[BULLMQ] QueueScheduler not exported by this BullMQ version; using Worker stalled recovery.");
}

// BullMQ worker
async function ensureEnhancedImagesCompletionTypeContract(): Promise<void> {
  const completionConstraintRes = await workerDbPool.query(
    `
      SELECT pg_get_constraintdef(oid) AS definition
      FROM pg_constraint
      WHERE conname = 'enhanced_images_completion_type_check'
      LIMIT 1
    `
  );

  const completionConstraintDefinition = String(
    completionConstraintRes.rows[0]?.definition || ""
  );

  const completionTypeMatches = ENHANCED_IMAGE_COMPLETION_TYPES.every((value) =>
    completionConstraintDefinition.includes(`'${value}'`)
  );

  if (!completionTypeMatches) {
    throw new Error(
      `[worker-startup] completion type contract mismatch: expected=${ENHANCED_IMAGE_COMPLETION_TYPES.join(",")} definition=${completionConstraintDefinition || "missing"}`
    );
  }

  const enumRows = await workerDbPool.query(
    `
      SELECT t.typname AS enum_name, e.enumlabel AS enum_label
      FROM pg_type t
      JOIN pg_enum e ON t.oid = e.enumtypid
      WHERE t.typname IN (
        'enhanced_image_user_outcome_enum',
        'enhanced_image_execution_mode_enum',
        'enhanced_image_persistence_status_enum'
      )
    `
  );
  const enumMap = new Map<string, Set<string>>();
  for (const row of enumRows.rows) {
    const key = String(row.enum_name);
    const label = String(row.enum_label);
    if (!enumMap.has(key)) enumMap.set(key, new Set());
    enumMap.get(key)!.add(label);
  }

  const outcomeEnumMatches = ENHANCED_IMAGE_USER_OUTCOMES.every((v) =>
    enumMap.get('enhanced_image_user_outcome_enum')?.has(v)
  );
  const executionEnumMatches = ENHANCED_IMAGE_EXECUTION_MODES.every((v) =>
    enumMap.get('enhanced_image_execution_mode_enum')?.has(v)
  );
  const persistenceEnumMatches = ENHANCED_IMAGE_PERSISTENCE_STATUSES.every((v) =>
    enumMap.get('enhanced_image_persistence_status_enum')?.has(v)
  );

  if (!outcomeEnumMatches || !executionEnumMatches || !persistenceEnumMatches) {
    throw new Error(
      `[worker-startup] semantic enum contract mismatch: outcome=${outcomeEnumMatches} execution=${executionEnumMatches} persistence=${persistenceEnumMatches}`
    );
  }
}

const worker = new Worker(
  JOB_QUEUE_NAME,
  async (job: Job) => {
    const payload = job.data as AnyJobPayload;
    const jobId = (payload as any).jobId;
    const userId = String((payload as any)?.userId || "").trim();
    let fairSlotAcquired = false;
    let jobProcessingLockToken: string | null = null;

    logger.info("JOB_START", jobLogContext(job, {
      event: "JOB_START",
      stage: "worker_dispatch",
    }));

    const existingJob = await getJob(jobId);
    const existingStatus = String((existingJob as any)?.status || "").toLowerCase();
    if (existingStatus === "awaiting_payment") {
      nLog("[WORKER] Skipping awaiting_payment job execution", {
        jobId,
        status: existingStatus,
      });
      return;
    }
    if (existingStatus === "failed" || existingStatus === "complete" || existingStatus === "completed" || existingStatus === "cancelled") {
      nLog("[WORKER] Skipping terminal job execution", {
        jobId,
        status: existingStatus,
      });
      return;
    }

    // C3 fix (RealEnhance audit): BullMQ's own built-in stalled-job
    // reassignment can hand this exact jobId to a second worker while the
    // first is still genuinely alive (a missed lock renewal under load —
    // this codebase has independently observed event-loop congestion via
    // [MEMORY_PHASE_PEAK_WARNING]). The terminal-status guard above does
    // nothing for a job whose status is still "processing", so without
    // this, two workers could run the same job's real pipeline (API
    // calls, S3 writes) concurrently. See utils/jobProcessingLock.ts.
    //
    // Fails OPEN (proceeds with processing) on any infrastructure error —
    // e.g. no REDIS_URL configured, or a test/mock Redis client that
    // doesn't implement NX/eval — so a problem with the lock mechanism
    // itself can only ever fall back to today's existing behavior, never
    // block a job that should legitimately run.
    if (jobId) {
      try {
        const lockToken = `${jobId}:${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        const acquired = await acquireJobProcessingLock(getRedis() as any, jobId, lockToken);
        if (!acquired) {
          nLog("[WORKER] Skipping duplicate-in-progress job execution", {
            jobId,
            reason: "job_processing_lock_held",
          });
          return;
        }
        jobProcessingLockToken = lockToken;
      } catch (lockErr) {
        nLog("[WORKER] job processing lock check failed (proceeding anyway — fail-open)", {
          jobId,
          error: (lockErr as any)?.message || String(lockErr),
        });
      }
    }

    try {
      if (FAIR_SCHEDULER_ENABLED && userId) {
        const fairDecision = await evaluateFairShare(userId);
        nLog(
          `[FAIR-SCHEDULER] userId=${userId} activeUsers=${fairDecision.activeUsers} maxJobsPerUser=${fairDecision.maxJobsPerUser} userActiveJobs=${fairDecision.userActiveJobs}`
        );

        if (!fairDecision.canStart) {
          logJobErrorAndThrow(payload, "fair-share-limit", {
            stage: "worker_dispatch",
          });
        }

        await markJobStarted(userId);
        fairSlotAcquired = true;
      }

      beginBatchForensicForJob(payload as any);

      await safeWriteJobStatus(jobId, { status: "processing" }, "job_start");

      if (typeof payload === "object" && payload && "type" in payload) {
        if (payload.type === "enhance") {
          return await handleEnhanceJob(payload as EnhanceJobPayload);
        } else if (payload.type === "edit") {
          return await handleEditJob(payload as EditJobPayload);
        } else if (payload.type === "region-edit") {
          const regionPayload = payload as RegionEditJobPayload;
          const regionAny = regionPayload as any;
          const editParentJobId = String(regionAny.parentJobId || "").trim() || undefined;
          let editParentJob: any = null;
          const editSourceJobId = String(regionAny.sourceJobId || "").trim() || undefined;
          const editVisibleCardJobId = String(regionAny.currentCardJobId || "").trim() || undefined;
          const editPromotionTargetJobIds = Array.from(
            new Set(
              [editParentJobId, editSourceJobId, editVisibleCardJobId].filter(
                (value): value is string => !!value,
              ),
            ),
          );
          const editPromotionPrimaryJobId = editPromotionTargetJobIds[0];
          const sourceJobId = String(regionAny.sourceJobId || "").trim() || null;
          nLog("EDIT_LINEAGE", {
            parentJobId: editParentJobId || null,
            sourceJobId,
            currentCardJobId: editVisibleCardJobId || null,
            promotionTargets: editPromotionTargetJobIds,
          });
          if (!editParentJobId) {
            logJobErrorAndThrow(regionPayload, "Missing parentJobId for region-edit lineage", {
              stage: "region-edit",
              sourceJobId,
            });
          }
          const sourceImageId = String(regionAny.sourceImageId || "").trim();
          let parentImageId = "";
          if (editParentJobId) {
            try {
              editParentJob = await getJob(editParentJobId);
              parentImageId = String((editParentJob as any)?.imageId || "").trim();
            } catch (err: any) {
              nLog("[worker-region-edit] parent image lookup failed (non-blocking):", err?.message || String(err));
            }
          }

          nLog("[IMAGE_ID_CHAIN]", {
            imageId: String(regionPayload.imageId || "").trim() || null,
            sourceImageId: sourceImageId || null,
            parentImageId: parentImageId || null,
            parentJobId: editParentJobId || null,
          });

          if (sourceImageId && parentImageId && sourceImageId !== parentImageId) {
            logPipelineContextEvent(
              {
                jobId: regionPayload.jobId,
                imageId: String(regionPayload.imageId || "").trim(),
                stage: "lineage",
                attempt: 1,
              },
              "IMAGE_ID_CHAIN_MISMATCH",
              {
                incomingImageId: String(regionPayload.imageId || "").trim() || null,
                parentImageId: parentImageId || null,
                sourceImageId: sourceImageId || null,
                jobId: regionPayload.jobId,
                parentJobId: editParentJobId || null,
              },
            );
            logJobErrorAndThrow(regionPayload, "region_edit_image_id_chain_mismatch", {
              stage: "region-edit",
              sourceImageId,
              parentImageId,
              parentJobId: editParentJobId || null,
            });
          }

          const canonicalRegionImageId = sourceImageId || parentImageId || String(regionPayload.imageId || "").trim();
          if (!canonicalRegionImageId) {
            logJobErrorAndThrow(regionPayload, "Missing canonical imageId for region-edit job", {
              stage: "region-edit",
            });
          }
          if (String(regionPayload.imageId || "").trim() !== canonicalRegionImageId) {
            nLog("[IMAGE_ID_CHAIN_NORMALIZED]", {
              jobId: regionPayload.jobId,
              from: regionPayload.imageId || null,
              to: canonicalRegionImageId,
              sourceImageId: sourceImageId || null,
              parentImageId: parentImageId || null,
              parentJobId: editParentJobId || null,
            });
          }
          regionPayload.imageId = canonicalRegionImageId;
          regionAny.imageId = canonicalRegionImageId;

          const baselineStageUsed: string = regionAny.baselineStage || "unknown";
          const normalizeRegionSourceStage = (value: string | null | undefined): "stage1A" | "stage1B" | "stage2" | null => {
            const normalized = String(value || "").trim().toLowerCase();
            if (!normalized) return null;
            if (normalized === "stage2" || normalized === "2") return "stage2";
            if (normalized === "stage1b" || normalized === "1b") return "stage1B";
            if (normalized === "stage1a" || normalized === "1a") return "stage1A";
            return null;
          };
          const executionSourceStage = String(regionAny.executionSourceStage || "").trim() || null;
          const regionSourceStage = normalizeRegionSourceStage(regionAny.sourceStage || regionAny.editSourceStage);
          const regionStageUrls = ((regionAny.stageUrls || {}) as Record<string, string | null | undefined>);
          if (!regionSourceStage) {
            logJobErrorAndThrow(regionPayload, "Missing sourceStage for region-edit job", {
              stage: "region-edit",
            });
          }
          const selectedOutputUrl = String(regionAny.currentImageUrl || "").trim();
          if (!selectedOutputUrl) {
            logJobErrorAndThrow(regionPayload, "No valid source for edit — cannot resolve stage", {
              stage: "region-edit",
              executionSourceStage,
            });
          }
          // ✅ ADD DETAILED DEBUG LOGGING
          nLog("[worker-region-edit] Received payload:", JSON.stringify({
            type: regionPayload.type,
            jobId: regionPayload.jobId,
            hasBaseImageUrl: !!regionAny.baseImageUrl,
            hasCurrentImageUrl: !!regionAny.currentImageUrl,
            hasImageUrl: !!regionAny.imageUrl,
            hasMask: !!regionAny.mask,
            allKeys: Object.keys(regionAny),
            baseImageUrl: regionAny.baseImageUrl,
            currentImageUrl: regionAny.currentImageUrl,
            imageUrl: regionAny.imageUrl,
            maskLength: regionAny.mask ? regionAny.mask.length : 0,
          }, null, 2));
          nLog("[worker-region-edit] Processing job:", {
            jobId: regionPayload.jobId,
            mode: regionAny.mode,
            hasBaseImageUrl: !!regionAny.baseImageUrl,
            hasMask: !!regionAny.mask,
          });
          nLog("[WORKER_REGION_LINEAGE_INPUT]", {
            jobId: regionPayload.jobId,
            sourceStage: regionSourceStage,
            executionSourceStage,
            baselineStage: regionAny.baselineStage || null,
            sourceUrl: selectedOutputUrl,
            stageUrls: regionStageUrls,
          });
          logEvent("SOURCE_RESOLVED", {
            jobId: regionPayload.jobId,
            imageId: regionPayload.imageId,
            sourceStage: regionSourceStage,
            sourceUrl: selectedOutputUrl,
            uiSelectedTab: executionSourceStage || regionAny.sourceStage || regionAny.editSourceStage || null,
          });

          const baseImageUrl = selectedOutputUrl;

          if (!baseImageUrl) {
            nLog("[worker-region-edit] No base image URL found in payload:", {
              jobId: regionPayload.jobId,
              payloadKeys: Object.keys(regionAny),
            });
            logJobErrorAndThrow(regionPayload, "Missing base image URL for region-edit job", {
              stage: "region-edit",
            });
          }

          nLog("[worker-region-edit] Downloading base from:", baseImageUrl);
          const basePath = await downloadToTemp(baseImageUrl, regionPayload.jobId + "-base");
          nLog("[worker-region-edit] Downloaded to:", basePath);

          // ✅ FIX: Get mask from payload (it's a base64 string)
          const maskBase64 = regionAny.mask;
          if (!maskBase64) {
            nLog("[worker-region-edit] No mask data in payload");
            logJobErrorAndThrow(regionPayload, "Missing mask data for region-edit job", {
              stage: "region-edit",
            });
          }

          // Convert mask base64 to Buffer
          let maskBuf: Buffer;
          try {
            const normalizedMask = normalizeMaskBase64(maskBase64);
            maskBuf = await normalizeMaskBufferToPng(normalizedMask);
          } catch (maskErr: any) {
            nLog("[worker-region-edit] Mask decode failed:", maskErr?.message || String(maskErr));
            logJobErrorAndThrow(regionPayload, "Invalid mask data for region-edit job", {
              stage: "region-edit",
            });
          }
          nLog("[worker-region-edit] Mask buffer size:", maskBuf.length);

          // Get the instruction/prompt
          const prompt = regionAny.prompt || regionAny.instruction || "";

          // Normalize mode to capitalized form ("add" -> "Add", "remove" -> "Remove", etc.)
          const rawMode = regionAny.mode || "replace";
          const mode = rawMode.charAt(0).toUpperCase() + rawMode.slice(1).toLowerCase();
          const isReinstateMode = mode === "Reinstate";
          const isStrictEditMode = mode !== "Restore" && !isReinstateMode;

          if (isStrictEditMode) {
            nLog("[STRICT_EDIT_MODE] active for image", {
              imageId: regionPayload.imageId,
              jobId: regionPayload.jobId,
              mode,
            });
          }

          nLog("[worker-region-edit] Calling applyEdit with mode:", mode);

          // Extract roomType/sceneType from payload for prompt context
          const regionRoomType: string | undefined = String(regionAny.roomType || "").trim() || undefined;
          const regionSceneType: "interior" | "exterior" | undefined =
            (String(regionAny.sceneType || "").trim().toLowerCase() === "exterior" ? "exterior" : undefined)
            || (String(regionAny.sceneType || "").trim().toLowerCase() === "interior" ? "interior" : undefined);
          const editContext = resolveRegionEditContext({
            regionPayload: regionAny,
            parentJob: editParentJob,
            fallbackRoomType: regionRoomType,
          });

          nLog("[EDIT_CONTEXT_LOG]", {
            jobId: regionPayload.jobId,
            roomType: editContext.roomType || null,
            stagingStyle: editContext.stagingStyle || null,
            layoutHints: (editContext.layoutHints || []).slice(0, 5),
            anchorConstraints: (editContext.anchorConstraints || []).slice(0, 5),
          });

          const openingProtectedPromptSuffix =
            "Additional constraint:\nDo not modify windows, doors, or architectural openings.";
          const anchorCorrectionPromptSuffix =
            "ADDITIONAL CORRECTION:\nEnsure the object is placed within the masked region and not relocated elsewhere in the room.";

          // Download restore source if provided (for pixel-level restoration)
          let restoreFromPath: string | undefined;
          if (mode === "Restore" && regionAny.restoreFromUrl) {
            nLog("[worker-region-edit] Downloading restore source from:", regionAny.restoreFromUrl);
            restoreFromPath = await downloadToTemp(regionAny.restoreFromUrl, regionPayload.jobId + "-restore");
            nLog("[worker-region-edit] Restore source downloaded to:", restoreFromPath);
          }

          let inheritedStageUrls: Record<string, string | null> = {};
          if (editParentJobId) {
            try {
              const parentJob = editParentJob || await getJob(editParentJobId);
              editParentJob = parentJob;
              const parentStageUrls = (parentJob as any)?.stageUrls || (parentJob as any)?.stageOutputs || null;
              if (parentStageUrls && typeof parentStageUrls === "object") {
                inheritedStageUrls = { ...(parentStageUrls as Record<string, string | null>) };
              }
            } catch (err) {
              nLog("[worker-region-edit] Failed to load parent job lineage (non-blocking):", (err as any)?.message || err);
            }
          }

          let stage1AReferencePath: string | undefined;
          if (regionAny.stage1AReferenceUrl) {
            try {
              nLog("[worker-region-edit] Downloading Stage-1A reference from:", regionAny.stage1AReferenceUrl);
              stage1AReferencePath = await downloadToTemp(regionAny.stage1AReferenceUrl, regionPayload.jobId + "-stage1a-reference");
              nLog("[worker-region-edit] Stage-1A reference downloaded to:", stage1AReferencePath);
            } catch (err) {
              nLog("[worker-region-edit] Failed to download Stage-1A reference (non-blocking):", (err as any)?.message || err);
            }
          }

          const isDeterministicBaselineMode = !!stage1AReferencePath && (mode === "Remove" || mode === "Reinstate");

          let outPath: string;
          let openingsValidationSummary: any = null;
          let openingsValidationRequiredForPublish = false;
          let openingsValidationPassedForPublish = mode === "Restore";

          if (mode === "Restore") {
            // Restore mode intentionally remains pixel restoration with no model retry loop.
            outPath = await applyEdit({
              jobId: regionPayload.jobId,
              imageId: regionPayload.imageId,
              baseImagePath: basePath,
              mask: maskBuf,
              mode: mode as any,
              instruction: prompt,
              restoreFromPath: restoreFromPath || basePath,
              stage1AReferencePath,
              reinstateConfig: regionAny.reinstateConfig,
              roomType: regionRoomType,
              editContext,
              sceneType: regionSceneType,
            });
          } else {
            const lowerMode = String(rawMode || "").toLowerCase();
            const isAddMode = lowerMode === "add";
            const runEditOpeningsValidation = mode !== "Reinstate";
            openingsValidationRequiredForPublish = false;
            let attempt = 1;
            const maxAttempts = (isStrictEditMode || isDeterministicBaselineMode) ? 1 : 2;
            let lastSummary: any = null;
            const editRetryInfo: { anchorFail: boolean } = { anchorFail: false };

            while (true) {
              const retrySuffixes: string[] = [];
              if (attempt > 1) {
                retrySuffixes.push(openingProtectedPromptSuffix);
                if (editRetryInfo.anchorFail) {
                  retrySuffixes.push(anchorCorrectionPromptSuffix);
                }
              }
              const attemptInstruction = retrySuffixes.length > 0
                ? `${prompt}\n\n${retrySuffixes.join("\n\n")}`
                : prompt;

              let anchorPassed: boolean | undefined;
              let anchorOverlapPct: number | undefined;

              outPath = await applyEdit({
                jobId: regionPayload.jobId,
                imageId: regionPayload.imageId,
                baseImagePath: basePath,
                mask: maskBuf,
                mode: mode as any,
                instruction: attemptInstruction,
                restoreFromPath: restoreFromPath || basePath,
                stage1AReferencePath,
                reinstateConfig: regionAny.reinstateConfig,
                onAnchorValidation: (result) => {
                  if (!isStrictEditMode) {
                    anchorPassed = result.passed;
                    anchorOverlapPct = result.overlapPct;
                  }
                },
                roomType: regionRoomType,
                editContext,
                sceneType: regionSceneType,
              });

              const outsideMaskChangedPct = await computeOutsideMaskChangedPct({
                baseImagePath: basePath,
                editedImagePath: outPath,
                mask: maskBuf,
              });
              const outsideMaskLeakSeverity = classifyOutsideLeakPct(outsideMaskChangedPct);
              const anchorFail = !isStrictEditMode && isAddMode && anchorPassed === false;

              logger.info("EDIT_OPENINGS_VALIDATION", jobLogContext(regionPayload, {
                event: "EDIT_OPENINGS_VALIDATION",
                mode,
                bypassed: !runEditOpeningsValidation,
              }));

              let openingsResult: any = null;
              let openingFail = false;
              if (runEditOpeningsValidation) {
                const comparedAgainst = "edit_input";
                const validationBaselinePath = basePath;
                if (!String(validationBaselinePath || "").trim() || !String(outPath || "").trim()) {
                  throw new Error("VALIDATION_INPUT_MISSING");
                }

                openingsResult = await runEditOpeningsValidator(
                  validationBaselinePath,
                  outPath,
                  maskBuf,
                  comparedAgainst,
                  {
                    jobId: regionPayload.jobId,
                    imageId: regionPayload.imageId,
                    attempt,
                    mode,
                    validationMode: isReinstateMode ? "reinstate" : "preserve",
                    referenceImagePath: isReinstateMode ? stage1AReferencePath : undefined,
                    reinstateConfig: isReinstateMode ? regionAny.reinstateConfig : undefined,
                  },
                );
                openingsValidationSummary = {
                  ...openingsResult,
                  mode,
                };
                openingFail = mode === "Reinstate" && openingsResult?.passed !== true;
                if (!openingFail && openingsValidationRequiredForPublish) {
                  openingsValidationPassedForPublish = true;
                }
              } else {
                openingsValidationSummary = {
                  validator: "edit_openings",
                  passed: true,
                  comparedAgainst: "edit_input",
                  bypassed: true,
                  reason: mode === "Reinstate"
                    ? "reinstate_validation_skipped"
                    : "non_reinstate_mode_skip_opening_validation",
                  mode,
                };
                openingsValidationPassedForPublish = true;
              }

              lastSummary = openingsValidationSummary;

              regionEditRolloutTelemetry.total += 1;
              if (openingFail) {
                regionEditRolloutTelemetry.openingsFail += 1;
              } else {
                regionEditRolloutTelemetry.openingsPass += 1;
              }

              nLog("[region-edit-telemetry] sample", {
                jobId: regionPayload.jobId,
                attempt,
                mode,
                outsideMaskChangedPct,
                outsideMaskLeakSeverity,
                openingFail,
                anchorFail,
                anchorOverlapPct,
                openingSummary: openingsValidationSummary,
                totals: {
                  total: regionEditRolloutTelemetry.total,
                  pass: regionEditRolloutTelemetry.openingsPass,
                  fail: regionEditRolloutTelemetry.openingsFail,
                  retryRate:
                    regionEditRolloutTelemetry.total > 0
                      ? Number(((regionEditRolloutTelemetry.retries / regionEditRolloutTelemetry.total) * 100).toFixed(2))
                      : 0,
                  passRate:
                    regionEditRolloutTelemetry.total > 0
                      ? Number(((regionEditRolloutTelemetry.openingsPass / regionEditRolloutTelemetry.total) * 100).toFixed(2))
                      : 0,
                },
              });

              if (!openingFail && !anchorFail) {
                break;
              }

              if (attempt >= maxAttempts) {
                let failedReviewUrl: string | null = null;
                let failedMaskUrl: string | null = null;
                try {
                  const failedPub = await publishImage(outPath);
                  failedReviewUrl = failedPub.url || null;
                } catch (publishErr) {
                  nLog("[worker-region-edit] Failed to publish failed attempt image (non-blocking):", (publishErr as any)?.message || publishErr);
                }
                try {
                  const failedMaskPath = `/tmp/${regionPayload.jobId}-mask-failed.png`;
                  await sharp(maskBuf).toFile(failedMaskPath);
                  const failedMaskPub = await publishImage(failedMaskPath);
                  failedMaskUrl = failedMaskPub.url || null;
                } catch (maskPublishErr) {
                  nLog("[worker-region-edit] Failed to publish failed attempt mask (non-blocking):", (maskPublishErr as any)?.message || maskPublishErr);
                }

                const regionEditErr: any = new Error(
                  `region_edit_validation_failed: openings=${openingFail ? "true" : "false"},anchor=${anchorFail ? "true" : "false"},reason=${String((mode === "Reinstate" ? openingsResult?.reason : openingsValidationSummary?.reason) || "unknown")}`
                );
                regionEditErr.regionEditReview = {
                  resultUrl: failedReviewUrl,
                  imageUrl: failedReviewUrl,
                  finalOutputUrl: failedReviewUrl,
                  reviewUrl: failedReviewUrl,
                  maskUrl: failedMaskUrl,
                  openingSummary: openingsValidationSummary,
                  anchorSummary: {
                    passed: anchorPassed,
                    overlapPct: anchorOverlapPct,
                  },
                  attempt,
                };
                throw regionEditErr;
              }

              regionEditRolloutTelemetry.retries += 1;
              editRetryInfo.anchorFail = anchorFail;
              nLog("[worker-region-edit] Openings validation failed, retrying with reinforced prompt", {
                jobId: regionPayload.jobId,
                attempt,
                nextAttempt: attempt + 1,
                openingFail,
                anchorFail,
              });
              attempt += 1;
            }

            if (runEditOpeningsValidation) {
              openingsValidationSummary = openingsValidationSummary || lastSummary;
            }
          }

          if (openingsValidationRequiredForPublish && !openingsValidationPassedForPublish) {
            logJobErrorAndThrow(regionPayload, "region_edit_publish_blocked: openings_validation_not_passed", {
              stage: "region-edit",
            });
          }

          nLog("[worker-region-edit] Edit complete, publishing:", outPath);

          // Publish the result
          const pub = await publishImage(outPath);

          nLog("[worker-region-edit] Published to:", pub.url);

          // Publish the mask for reference
          const maskPath = `/tmp/${regionPayload.jobId}-mask.png`;
          await sharp(maskBuf).toFile(maskPath);
          const pubMask = await publishImage(maskPath);
          nLog("[worker-region-edit] Mask published to:", pubMask.url);

          // Record in Redis for image history lookups (enables future edits on this result)
          try {
            await recordEnhancedImageRedis({
              userId: regionPayload.userId,
              imageId: regionAny.imageId || regionPayload.userId, // Use userId as fallback if imageId missing
              publicUrl: pub.url,
              baseKey: pub.url.split("?")[0].split("/").pop() || "",
              versionId: "", // Region edits don't have version IDs
              stage: "edit", // ✅ PATCH 6: Mark as edit stage
              family: "edit" as any, // ✅ PATCH 6: Separate edit lineage from stage pipeline
            });
            nLog("[worker-region-edit] Redis image history recorded");
          } catch (err) {
            nLog("[worker-region-edit] Failed to record image history in Redis:", (err as any)?.message || err);
          }

          // Also record in enhanced_images gallery history (non-blocking)
          if ((regionPayload as any).agencyId && pub.url) {
            const extractKey = (url?: string | null) => {
              if (!url) return null;
              try {
                const u = new URL(url);
                return u.pathname.startsWith('/') ? u.pathname.slice(1) : u.pathname;
              } catch {
                return null;
              }
            };
            const auditRef = generateAuditRef();
            const traceId = generateTraceId(regionPayload.jobId);
            const originalKey = extractStorageKeyFromUrl(baseImageUrl || null);
            const enhancedKey = extractStorageKeyFromUrl(pub.url || null);
            const thumbnail = await resolveGalleryThumbnailDerivative({
              sourcePath: outPath,
              published: pub,
              context: "region-edit",
            });
            recordEnhancedImageHistory({
              agencyId: (regionPayload as any).agencyId,
              userId: regionPayload.userId,
              jobId: regionPayload.jobId,
              propertyId: (regionPayload as any).propertyId || null,
              parentImageId: (regionPayload as any).galleryParentImageId || null,
              source: 'region-edit',
              stagesCompleted: ["edit"],
              completionType: 'full_success',
              publicUrl: pub.url,
              thumbnailUrl: thumbnail.thumbnailUrl,
              originalUrl: baseImageUrl || null,
              originalS3Key: originalKey,
              enhancedS3Key: enhancedKey,
              thumbS3Key: thumbnail.thumbS3Key,
              auditRef,
              traceId,
            }).catch((err) => {
              nLog(`[enhanced-images] Failed to record region-edit image: ${err}`);
            });
          }

          // Record usage tracking (best-effort, non-blocking)
          try {
            const agencyId = (regionPayload as any).agencyId || null;
            await recordRegionEditUsage(regionPayload, agencyId);
          } catch (usageErr) {
            nLog("[USAGE] Failed to record region-edit usage (non-blocking):", (usageErr as any)?.message || usageErr);
          }

          // Update job status with all required fields (matches enhance job format for /api/status/batch)
          if (await checkStage2AlreadyFinal(regionPayload.jobId, "region-edit")) return;

          // Completion guard — region-edit jobs have no validator result
          const reJob = await getJob(regionPayload.jobId);
          const reGuard = canMarkJobComplete(reJob as any, null, {
            outputUrl: pub.url,
            finalStageRan: "edit",
            expectedFinalStage: "edit",
          });
          logCompletionGuard(regionPayload.jobId, reGuard);
          if (!reGuard.ok) {
            await safeWriteJobStatus(regionPayload.jobId, { status: "failed", errorMessage: `completion_guard_block: ${reGuard.reason}` }, "completion_guard_block");
            return;
          }

          const existingEditOutputs = Array.isArray((reJob as any)?.editOutputs)
            ? ((reJob as any).editOutputs as any[]).filter((v) => typeof v === "string" && v.trim().length > 0)
            : [];
          const nextEditOutputs = existingEditOutputs.includes(pub.url)
            ? existingEditOutputs
            : [...existingEditOutputs, pub.url];

          nLog("STAGE WRITE CHECK", {
            before: (reJob as any)?.stageUrls || null,
            after: {
              ...(((reJob as any)?.stageUrls || {}) as Record<string, string | null | undefined>),
            },
          });

          await safeWriteJobStatus(
            regionPayload.jobId,
            {
              status: "complete",
              success: true,
              finalOutputUrl: pub.url,
              resultUrl: pub.url, // Primary result URL (checked by status endpoint)
              imageUrl: pub.url, // Fallback field
              latestEditUrl: pub.url,
              editLatestUrl: pub.url,
              editLatestJobId: regionPayload.jobId,
              editOutputs: nextEditOutputs,
              stageUrls: inheritedStageUrls,
              originalUrl: baseImageUrl, // Return the original input URL
              maskUrl: pubMask.url, // Return the published mask URL
              imageId: regionPayload.imageId, // Include imageId for tracking
              parentJobId: editPromotionPrimaryJobId,
              mode: regionAny.mode, // Include original mode from payload (add/remove/replace/restore)
              meta: {
                type: "region-edit",
                mode: mode, // Normalized mode (Add/Remove/Replace/Restore)
                instruction: prompt,
                openingsValidation: openingsValidationSummary,
                // ✅ PATCH 3: Tag edit jobs explicitly to prevent billing/retry confusion
                jobType: "region_edit",
                retryEligible: false, // Edit outputs cannot be retry baselines
                consumesCredits: false, // Edits are always FREE
                // Edit fork metadata
                parentJobId: editPromotionPrimaryJobId,
                baselineStageUsed,
              },
            },
            "region_edit_complete"
          );
          let promotionAttached = false;
          let lastPromotionError: unknown = null;
          for (const targetJobId of editPromotionTargetJobIds) {
            try {
              await updateJob(targetJobId, {
                latestEditUrl: pub.url,
                editLatestUrl: pub.url,
                editLatestJobId: regionPayload.jobId,
              });
              promotionAttached = true;
              nLog(`[worker-region-edit] stamped parent ${targetJobId} with editLatestUrl`);
              break;
            } catch (err) {
              lastPromotionError = err;
              nLog(`[worker-region-edit] Failed to stamp promotion target ${targetJobId}:`, (err as any)?.message || err);
            }
          }
          if (!promotionAttached) {
            throw new Error(
              `region_edit_promotion_failed: no writable promotion target (${editPromotionTargetJobIds.join(",") || "none"})` +
              `${lastPromotionError ? `: ${(lastPromotionError as any)?.message || lastPromotionError}` : ""}`
            );
          }
          nLog(`[edit] parentJobId=${editPromotionPrimaryJobId ?? "none"} baselineStage=${baselineStageUsed}`);
          nLog('[worker-region-edit] updateJob called', {
            jobId: regionPayload.jobId,
            imageUrl: pub.url,
            maskUrl: pubMask.url,
          });

          return {
            ok: true,
            resultUrl: pub.url,
            imageUrl: pub.url,
            originalUrl: baseImageUrl,
            maskUrl: pubMask.url,
          };
        } else {
          await safeWriteJobStatus((payload as any).jobId, { status: "failed", errorMessage: "unknown job type" }, "unknown_job_type");
        }
      } else {
        logJobErrorAndThrow(payload, "Job payload missing 'type' property or is not an object", {
          stage: "worker_dispatch",
        });
      }
    } catch (err: any) {
      if (FAIR_SCHEDULER_ENABLED && (err as any)?.message === "fair-share-limit") {
        nLog("[FAIR-SCHEDULER] delaying job due to per-user share", {
          jobId,
          userId,
          delayMs: 2000,
        });
        await job.moveToDelayed(Date.now() + 2000);
        return;
      }

      nLog("[worker] job failed", err);
      logger.error("JOB_ERROR", jobLogContext(payload, {
        event: "JOB_ERROR",
        stage: "worker_dispatch",
        reason: err?.message || "unhandled worker error",
      }));

      // Do not downgrade a job that already reached terminal completion.
      // This protects successful Stage 1A/1B outcomes from late non-critical errors.
      try {
        const latest = jobId ? await getJob(jobId) : null;
        const latestStatus = String((latest as any)?.status || "").toLowerCase();
        if (latestStatus === "complete" || latestStatus === "completed") {
          nLog("[worker] ignoring late error after completion", {
            jobId,
            status: latestStatus,
            error: err?.message || String(err),
          });
          return;
        }
      } catch (statusErr) {
        nLog("[worker] failed to read latest job status in catch (continuing fail path)", {
          jobId,
          error: (statusErr as any)?.message || String(statusErr),
        });
      }
      
      // ✅ CHECK 1: Release reservation on job failure to prevent credit leaks
      // If job fails before reaching finalization, refund the reserved credits
      try {
        await finalizeReservationFromWorker({
          jobId,
          stage12Success: false, // Job failed - refund Stage 1/2 credits
          stage2Success: false,  // Job failed - refund Stage 2 credits
        });
        nLog(`[BILLING] Released reservation for failed job: ${jobId}`);
      } catch (billingErr) {
        nLog("[BILLING] Failed to release reservation on job failure (non-blocking):", (billingErr as any)?.message || billingErr);
      }
      
      const regionEditReview = (err as any)?.regionEditReview as
        | {
            resultUrl?: string | null;
            imageUrl?: string | null;
            finalOutputUrl?: string | null;
            reviewUrl?: string | null;
            maskUrl?: string | null;
            openingSummary?: any;
            attempt?: number;
          }
        | undefined;

      const failedStatusPayload: any = {
        status: "failed",
        errorMessage: err?.message || "unhandled worker error",
      };

      if (regionEditReview) {
        if (regionEditReview.resultUrl) {
          failedStatusPayload.resultUrl = regionEditReview.resultUrl;
          failedStatusPayload.imageUrl = regionEditReview.imageUrl || regionEditReview.resultUrl;
          failedStatusPayload.finalOutputUrl = regionEditReview.finalOutputUrl || regionEditReview.resultUrl;
          failedStatusPayload.reviewUrl = regionEditReview.reviewUrl || regionEditReview.resultUrl;
        }
        if (regionEditReview.maskUrl) {
          failedStatusPayload.maskUrl = regionEditReview.maskUrl;
        }
        failedStatusPayload.meta = {
          type: "region-edit",
          failedReview: true,
          attempt: regionEditReview.attempt,
          openingsValidation: regionEditReview.openingSummary,
        };
      }

      await safeWriteJobStatus(jobId, failedStatusPayload, "worker_error");
      throw err;
    } finally {
      if (fairSlotAcquired && userId) {
        try {
          await markJobFinished(userId);
        } catch (fairErr) {
          nLog("[FAIR-SCHEDULER] failed to release active slot (non-blocking)", {
            jobId,
            userId,
            error: (fairErr as any)?.message || String(fairErr),
          });
        }
      }

      try {
        if (jobId) {
          await finalizeBatchForensicForJob(jobId, payload as any);
        }
      } catch (forensicErr) {
        nLog("[BATCH_FORENSIC] finalize failed (non-blocking)", {
          jobId,
          error: (forensicErr as any)?.message || String(forensicErr),
        });
      }

      // Best-effort temp file cleanup — prevents /tmp from filling up
      try {
        if (jobId) cleanupTempFiles(jobId);
      } catch { /* ignore */ }

      // C2: evict this job's wall-visibility cache entry now that the job
      // has finished (success or failure) — see clearWallVisibilityCacheForJob's
      // doc comment for why this is needed in addition to the module's own
      // size-capped eviction.
      try {
        if (jobId) clearWallVisibilityCacheForJob(jobId);
      } catch { /* ignore */ }

      // C3: release the advisory processing lock now that this job has
      // finished (success or failure), so a genuinely queued re-run of the
      // same jobId isn't blocked waiting on this lock's TTL. Best-effort —
      // a failure to release is not fatal; the lock's own TTL is the
      // backstop (see utils/jobProcessingLock.ts).
      if (jobProcessingLockToken) {
        try {
          await releaseJobProcessingLock(getRedis() as any, jobId, jobProcessingLockToken);
        } catch (lockReleaseErr) {
          nLog("[WORKER] job processing lock release failed (non-blocking)", {
            jobId,
            error: (lockReleaseErr as any)?.message || String(lockReleaseErr),
          });
        }
      }
    }
  },
  {
    connection: { url: REDIS_URL },
    concurrency: Number(process.env.WORKER_CONCURRENCY || 2),
    lockDuration: Number(process.env.BULLMQ_LOCK_DURATION_MS || 300_000), // 5 min — jobs run 2–5 min
    autorun: false,
  }
);

void (async () => {
  try {
    await ensureEnhancedImagesCompletionTypeContract();
    nLog("[worker-startup] completion type contract confirmed");
    // Fast lane for the website's furniture pre-check (runs alongside the
    // main job worker, so pre-checks never wait behind photos being staged).
    try {
      startFurniturePrecheckWorker(REDIS_URL);
    } catch (precheckErr) {
      console.error("[worker-startup] furniture pre-check worker failed to start", precheckErr);
    }
    await worker.run();
  } catch (err) {
    console.error("[worker-startup] completion type contract check failed", err);
    process.exit(1);
  }
})();

// Wire up shutdown handler reference
_workerRef = worker;

// Show readiness (optional in BullMQ v5)
(async () => {
  try {
    // @ts-ignore
    await worker.waitUntilReady?.();
    nLog("[worker] ready and listening");
    logEvent("SYSTEM_START", { phase: "ready" });
  } catch (e) {
    logEvent("SYSTEM_ERROR", { phase: "ready", error: (e as any)?.message || String(e) });
    nLog("[worker] failed to initialize", e);
  }
})();

worker.on("error", (err) => {
  logEvent("SYSTEM_ERROR", { phase: "worker_event", error: (err as any)?.message || String(err) });
  nLog(`[worker] ERROR event:`, err);
});

worker.on("completed", (job, result: any) => {
  const url =
    result && (result as any).resultUrl
      ? String((result as any).resultUrl).slice(0, 120)
      : undefined;

  nLog(
    `[worker] completed job ${job.id}${url ? ` -> ${url}` : ""}`
  );
});

worker.on("failed", (job, err) => {
  nLog(`[worker] failed job ${job?.id}`, err);
  const failedJobId = String(job?.id || "").trim();
  if (!failedJobId) return;
  void (async () => {
    try {
      await finalizeReservationFromWorker({
        jobId: failedJobId,
        stage12Success: false,
        stage2Success: false,
      });
      nLog(`[BILLING] Failed-event reservation release attempted for ${failedJobId}`);
    } catch (releaseErr) {
      nLog("[BILLING] Failed-event reservation release failed (non-blocking):", (releaseErr as any)?.message || releaseErr);
    }
  })();
});
