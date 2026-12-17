import { z } from 'zod';

import { cache } from '@prairielearn/cache';
import { logger } from '@prairielearn/logger';
import * as sqldb from '@prairielearn/postgres';
import { IdSchema } from '@prairielearn/zod';

import { scheduleDebouncedIntegrityAnalysis } from './assessment-integrity.js';
import { type CraftStatus, getCraftGuidanceForStudent } from './integrity/craft-eligibility.js';
import {
  type DetectedConstructEntry,
  type QuestionConstructOverridesMap,
  QuestionConstructOverridesMapSchema,
  type SyllabusViolationItem,
  matchSyllabusViolations,
  resolveEffectiveDisallowedConstructs,
} from './integrity/syllabus-constructs.js';

const sql = sqldb.loadSqlEquiv(import.meta.url);

const EFFICIENCY_CACHE_MS = 60 * 1000;
const MIN_PERCENTILE_COHORT = 5;
const MIN_CROWN_COHORT = 3;

export type CodeCraftQuality = 'excellent' | 'good' | 'refactor';

export interface EfficiencyHistogramBin {
  count: number;
  heightPerc: number;
  isUserBin: boolean;
  rangeLabel: string;
}

export interface EfficiencyPersonalImprovement {
  runtimeGainPerc: number | null;
  prevRuntimeMs: number | null;
  bestRuntimeMs: number | null;
  nestingReducedBy: number | null;
}

export interface CleanScoreBreakdown {
  ccTerm: number;
  nestingTerm: number;
  slocTerm: number;
  stylePenaltyTerm: number;
  kudosBonus: number;
  totalScore: number;
}

export interface UserQuestionCraftStatus {
  status: CraftStatus;
  reasonCode: string | null;
  reasonFa: string | null;
  actionFa: string | null;
  tone: 'warning' | 'info' | 'neutral';
  requiresCraftForCrowns: boolean;
  scoringPreset: string;
}

export interface QuestionEfficiencyComparison {
  runtimeMs: number | null;
  cpuMs: number | null;
  peakMemoryKb: number | null;
  speedBeatsPerc: number | null;
  memoryBeatsPerc: number | null;
  speedCohortCount: number;
  memoryCohortCount: number;
  speedIsBaselineTier: boolean;
  memoryIsBaselineTier: boolean;
  speedRank: number | null;
  speedMedianMs: number | null;
  speedBestMs: number | null;
  speedGapToCrownMs: number | null;
  speedMarginOverSecondMs: number | null;
  isSpeedCrownHolder: boolean;
  memoryRank: number | null;
  memoryMedianKb: number | null;
  memoryBestKb: number | null;
  memoryGapToCrownKb: number | null;
  isMemoryCrownHolder: boolean;
  myCleanScore: number | null;
  bestCleanScore: number | null;
  cleanRank: number | null;
  cleanCohortCount: number;
  cleanGapToCrown: number | null;
  isCleanCrownHolder: boolean;
  cleanIneligibleTooShort: boolean;
  cleanScoreBreakdown: CleanScoreBreakdown | null;
  beatsCrownButIneligible: ('speed' | 'memory' | 'clean')[];
  nextActionHintFa: string | null;
  metricsVersion: number;
  stylePenalty: number;
  codeHints: string[];
  detectedConstructs: DetectedConstructEntry[];
  speedHistogram: EfficiencyHistogramBin[] | null;
  personalImprovement: EfficiencyPersonalImprovement | null;
  sloc: number | null;
  cyclomaticComplexity: number | null;
  maxNestingDepth: number | null;
  astNodeCount: number | null;
  functionCount: number | null;
  craftQuality: CodeCraftQuality;
  craftLabelFa: string;
  craftHintFa: string;
}

export interface QuestionCrownWinner {
  userId: string;
  displayName: string;
  metricValue: number;
  metricLabel: string;
}

export interface QuestionEfficiencyCrowns {
  speedCrown: QuestionCrownWinner | null;
  memoryCrown: QuestionCrownWinner | null;
  cleanCrown: QuestionCrownWinner | null;
}

export interface EfficiencyLeaderboardEntry {
  rank: number;
  userId: string;
  displayName: string;
  avatarPreset: string;
  avatarColor: string;
  avatarVersion: string | null;
  speedCrowns: number;
  memoryCrowns: number;
  cleanCrowns: number;
  totalCrowns: number;
  codedSolvedCount: number;
  avgSpeedPercentile: number | null;
  avgComplexityScore: number | null;
}

const GradingContextRowSchema = z.object({
  submission_id: IdSchema,
  assessment_id: IdSchema,
  course_instance_id: IdSchema,
  assessment_question_id: IdSchema,
  user_id: IdSchema,
  grading_method: z.string(),
  submitted_files: z.unknown().nullable(),
});

const CohortMetricRowSchema = z.object({
  submission_id: IdSchema.default('0'),
  user_id: IdSchema,
  is_real_student: z.boolean(),
  question_id: IdSchema.default('0'),
  require_verified_craft_for_crowns: z.boolean().default(false),
  allowed_constructs_json: z.array(z.string()).default([]),
  disallowed_constructs_json: z.array(z.string()).default([]),
  question_construct_overrides_json: QuestionConstructOverridesMapSchema.default({}),
  craft_verified: z.boolean().default(false),
  review_status: z.string().default('none'),
  runtime_ms: z.coerce.number().nullable(),
  cpu_ms: z.coerce.number().nullable(),
  peak_memory_kb: z.coerce.number().int().nullable(),
  sloc: z.coerce.number().int().nullable(),
  cyclomatic_complexity: z.coerce.number().int().nullable(),
  max_nesting_depth: z.coerce.number().int().nullable(),
  ast_node_count: z.coerce.number().int().nullable(),
  function_count: z.coerce.number().int().nullable(),
  metrics_version: z.coerce.number().int().default(1),
  style_penalty: z.coerce.number().int().default(0),
  code_hints: z.unknown().default([]),
  detected_constructs: z.unknown().default([]),
  created_at: z.date().default(() => new Date(0)),
  has_clean_kudos: z.boolean().default(false),
});

const UserHistoryRowSchema = z.object({
  submission_id: IdSchema,
  metrics_version: z.coerce.number().int(),
  runtime_ms: z.coerce.number().nullable(),
  peak_memory_kb: z.coerce.number().int().nullable(),
  cyclomatic_complexity: z.coerce.number().int().nullable(),
  max_nesting_depth: z.coerce.number().int().nullable(),
  style_penalty: z.coerce.number().int(),
  created_at: z.date(),
});

const CourseAcceptedMetricRowSchema = z.object({
  assessment_question_id: IdSchema,
  submission_id: IdSchema,
  user_id: IdSchema,
  question_id: IdSchema.default('0'),
  display_name: z.string(),
  avatar_preset: z.string(),
  avatar_color: z.string(),
  avatar_version: z.string().nullable(),
  runtime_ms: z.coerce.number().nullable(),
  peak_memory_kb: z.coerce.number().int().nullable(),
  sloc: z.coerce.number().int().nullable(),
  cyclomatic_complexity: z.coerce.number().int().nullable(),
  max_nesting_depth: z.coerce.number().int().nullable(),
  metrics_version: z.coerce.number().int().default(1),
  style_penalty: z.coerce.number().int().default(0),
  detected_constructs: z.unknown().default([]),
  created_at: z.date(),
  require_verified_craft_for_crowns: z.boolean().default(false),
  allowed_constructs_json: z.array(z.string()).default([]),
  disallowed_constructs_json: z.array(z.string()).default([]),
  question_construct_overrides_json: QuestionConstructOverridesMapSchema.default({}),
  craft_verified: z.boolean().default(false),
  review_status: z.string().default('none'),
  has_clean_kudos: z.boolean(),
});

const UserCraftStatusRowSchema = z.object({
  latest_accepted_submission_id: z.string().nullable(),
  signal_submission_id: z.string().nullable(),
  craft_verified: z.boolean(),
  craft_ineligible_reason: z.string().nullable(),
  review_status: z.string(),
  require_verified_craft_for_crowns: z.boolean(),
  scoring_preset: z.string(),
});

function toNullablePositiveFloat(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return Math.round(raw * 1000) / 1000;
}

function toNullableNonNegFloat(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
  return Math.round(raw * 1000) / 1000;
}

function toNullablePositiveInt(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return Math.round(raw);
}

function toNullableNonNegInt(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return null;
  return Math.round(raw);
}

function computeFallbackSlocFromSubmittedFiles(submittedFilesRaw: unknown): number | null {
  const parsed = z
    .array(z.object({ name: z.string().optional(), contents: z.string().optional() }))
    .safeParse(submittedFilesRaw);
  if (!parsed.success) return null;

  let sloc = 0;
  let foundPy = false;
  for (const file of parsed.data) {
    if (!file.name?.endsWith('.py') || !file.contents) continue;
    foundPy = true;
    try {
      const text = Buffer.from(file.contents, 'base64').toString('utf8');
      for (const line of text.split(/\r\n|\r|\n/)) {
        const t = line.trim();
        if (t.length > 0 && !t.startsWith('#')) sloc += 1;
      }
    } catch {
      // Ignore malformed base64
    }
  }
  return foundPy ? sloc : null;
}

export function formatRuntimeMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 10) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatMemoryKb(kb: number): string {
  if (!Number.isFinite(kb) || kb <= 0) return '—';
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function isSpeedSpreadMeaningful(values: number[], metricsVersion: number): boolean {
  if (values.length < 2) return false;
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  if (metricsVersion >= 2) {
    return maxVal - minVal >= 2.0 && maxVal / Math.max(0.05, minVal) >= 1.2;
  }
  return maxVal - minVal >= 20.0 && maxVal / Math.max(0.1, minVal) >= 1.2;
}

export function isMemorySpreadMeaningful(values: number[], metricsVersion: number): boolean {
  if (values.length < 2) return false;
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  if (metricsVersion >= 2) {
    return maxVal - minVal >= 16;
  }
  return maxVal - minVal >= 256;
}

export function computeDistributionHistogram(
  myValue: number,
  allValues: number[],
  formatVal: (v: number) => string,
  numBins = 6,
): EfficiencyHistogramBin[] {
  if (allValues.length === 0 || numBins < 2) return [];
  const minVal = Math.min(...allValues);
  const maxVal = Math.max(...allValues);
  const span = Math.max(1e-9, maxVal - minVal);
  const step = span / numBins;

  const counts = Array.from({ length: numBins }, () => 0);
  for (const val of allValues) {
    const idx = Math.min(numBins - 1, Math.max(0, Math.floor((val - minVal) / step)));
    counts[idx] += 1;
  }

  const userBin = Math.min(numBins - 1, Math.max(0, Math.floor((myValue - minVal) / step)));
  const maxCount = Math.max(1, ...counts);

  return counts.map((count, idx) => {
    const lo = minVal + idx * step;
    const hi = idx === numBins - 1 ? maxVal : minVal + (idx + 1) * step;
    const heightPerc = count === 0 ? 10 : Math.max(18, Math.round((count / maxCount) * 100));
    return {
      count,
      heightPerc,
      isUserBin: idx === userBin,
      rangeLabel: `${formatVal(lo)} تا ${formatVal(hi)}`,
    };
  });
}

/**
 * Computes tie-fair percentile ("percent of peers this student beats or half-ties").
 * Ties earn 0.5 credit so equal fastest solutions don't collapse to 0%.
 */
export function computeTieFairPercentile(myValue: number, peerValues: number[]): number {
  if (peerValues.length === 0) return 100;
  let slowerCount = 0;
  let tiedCount = 0;
  for (const v of peerValues) {
    if (v > myValue) {
      slowerCount += 1;
    } else if (Math.abs(v - myValue) <= 1e-6) {
      tiedCount += 1;
    }
  }
  const raw = ((slowerCount + 0.5 * tiedCount) / peerValues.length) * 100;
  return Math.max(1, Math.min(99, Math.round(raw)));
}

export function evaluateCodeCraft(params: {
  sloc: number | null;
  cyclomaticComplexity: number | null;
  maxNestingDepth: number | null;
  stylePenalty?: number;
}): {
  craftQuality: CodeCraftQuality;
  craftLabelFa: string;
  craftHintFa: string;
} {
  const cc = params.cyclomaticComplexity ?? 0;
  const depth = params.maxNestingDepth ?? 0;
  const stylePenalty = params.stylePenalty ?? 0;
  if (depth >= 4 || cc >= 12 || stylePenalty >= 10) {
    let craftHintFa = 'تعداد شاخه‌های شرطی زیاد است؛ شکستن منطق به توابع کوچک‌تر کد را ساده‌تر می‌کند.';
    if (depth >= 4) {
      craftHintFa =
        'عمق شرط‌ها/حلقه‌های تودرتو بالاست؛ استفاده از بازگشت زودهنگام خوانایی را بهتر می‌کند.';
    } else if (stylePenalty >= 10 && cc < 12) {
      craftHintFa = 'بهتر است دستورات در خطوط مجزا نوشته شوند و متغیرهای اضافه حذف گردند.';
    }
    return {
      craftQuality: 'refactor',
      craftLabelFa: 'قابل ساده‌سازی',
      craftHintFa,
    };
  }
  if (depth <= 2 && cc > 0 && cc <= 5 && stylePenalty < 6) {
    return {
      craftQuality: 'excellent',
      craftLabelFa: 'عالی و تمیز',
      craftHintFa: 'ساختار ساده با عمق کم و بدون شاخه‌های پیچیده.',
    };
  }
  return {
    craftQuality: 'good',
    craftLabelFa: 'خوب و متعادل',
    craftHintFa: 'ساختار قابل قبول؛ امکان ساده‌تر شدن بخش‌های شرطی وجود دارد.',
  };
}

export async function invalidateCourseEfficiencyCache(courseInstanceId: string): Promise<void> {
  try {
    await cache.del(`sh-efficiency-bundle:${courseInstanceId}`);
  } catch {
    // Ignore cache invalidation errors
  }
}

export async function recordSubmissionEfficiencyMetrics({
  gradingJobId,
  feedback,
  score,
  gradable,
}: {
  gradingJobId: string;
  feedback: Record<string, any> | null | undefined;
  score: number | null | undefined;
  gradable: boolean;
}): Promise<void> {
  try {
    const ctx = await sqldb.queryOptionalRow(
      sql.select_grading_job_efficiency_context,
      { grading_job_id: gradingJobId },
      GradingContextRowSchema,
    );
    if (ctx?.grading_method !== 'External') return;

    const results =
      feedback && typeof feedback.results === 'object' && feedback.results !== null
        ? (feedback.results as Record<string, unknown>)
        : null;
    const codeMetrics =
      results && typeof results.code_metrics === 'object' && results.code_metrics !== null
        ? (results.code_metrics as Record<string, unknown>)
        : null;

    const runtimeMs = toNullablePositiveFloat(results?.runtime_ms);
    const cpuMs = toNullableNonNegFloat(results?.cpu_ms);
    const peakMemoryKb = toNullablePositiveInt(results?.peak_memory_kb);
    const metricsVersion = toNullablePositiveInt(results?.metrics_version) ?? 1;

    const sloc =
      toNullableNonNegInt(codeMetrics?.sloc) ??
      computeFallbackSlocFromSubmittedFiles(ctx.submitted_files);
    const cyclomaticComplexity = toNullableNonNegInt(codeMetrics?.cyclomatic_complexity);
    const maxNestingDepth = toNullableNonNegInt(codeMetrics?.max_nesting_depth);
    const astNodeCount = toNullableNonNegInt(codeMetrics?.ast_node_count);
    const functionCount = toNullableNonNegInt(codeMetrics?.function_count);
    const stylePenalty = Math.min(30, toNullableNonNegInt(codeMetrics?.style_penalty) ?? 0);
    const parsedHints = z.array(z.string()).safeParse(codeMetrics?.hints);
    const codeHints = parsedHints.success
      ? parsedHints.data
          .map((h) => h.trim())
          .filter((h) => h.length > 0)
          .slice(0, 3)
      : [];
    const parsedConstructs = z
      .array(
        z.object({
          code: z.string(),
          line: z.coerce.number().int().default(1),
        }),
      )
      .safeParse(codeMetrics?.detected_constructs);
    const detectedConstructs = parsedConstructs.success ? parsedConstructs.data : [];

    const hasAnyMetric =
      runtimeMs !== null ||
      cpuMs !== null ||
      peakMemoryKb !== null ||
      sloc !== null ||
      cyclomaticComplexity !== null ||
      detectedConstructs.length > 0;
    if (!hasAnyMetric) return;

    const isAccepted = gradable && typeof score === 'number' && score >= 0.9999;

    await sqldb.execute(sql.upsert_submission_efficiency_metrics, {
      submission_id: ctx.submission_id,
      course_instance_id: ctx.course_instance_id,
      assessment_question_id: ctx.assessment_question_id,
      user_id: ctx.user_id,
      runtime_ms: runtimeMs,
      cpu_ms: cpuMs,
      peak_memory_kb: peakMemoryKb,
      sloc,
      cyclomatic_complexity: cyclomaticComplexity,
      max_nesting_depth: maxNestingDepth,
      ast_node_count: astNodeCount,
      function_count: functionCount,
      metrics_version: metricsVersion,
      style_penalty: stylePenalty,
      code_hints: JSON.stringify(codeHints),
      detected_constructs: JSON.stringify(detectedConstructs),
      is_accepted: isAccepted,
    });

    if (isAccepted) {
      await invalidateCourseEfficiencyCache(ctx.course_instance_id);
      scheduleDebouncedIntegrityAnalysis(ctx.assessment_id);
    }
  } catch (err) {
    logger.warn('Failed to record submission efficiency metrics', { gradingJobId, err });
  }
}

function parseDetectedConstructs(raw: unknown): DetectedConstructEntry[] {
  const parsed = z
    .array(
      z.object({
        code: z.string(),
        line: z.coerce.number().int().default(1),
      }),
    )
    .safeParse(raw);
  return parsed.success ? parsed.data : [];
}

function computeMedian(sortedValues: number[]): number | null {
  if (sortedValues.length === 0) return null;
  const mid = Math.floor(sortedValues.length / 2);
  return sortedValues.length % 2 === 1
    ? sortedValues[mid]
    : (sortedValues[mid - 1] + sortedValues[mid]) / 2;
}

export function computeCleanCodeScoreBreakdown(params: {
  cyclomaticComplexity: number | null;
  maxNestingDepth: number | null;
  sloc: number | null;
  stylePenalty: number;
  hasCleanKudos?: boolean;
}): CleanScoreBreakdown | null {
  if (
    params.cyclomaticComplexity === null ||
    params.maxNestingDepth === null ||
    params.sloc === null
  ) {
    return null;
  }
  const ccTerm = params.cyclomaticComplexity * 3;
  const nestingTerm = params.maxNestingDepth * 2;
  const slocTerm = Math.floor(params.sloc / 15);
  const stylePenaltyTerm = params.stylePenalty * 2;
  const kudosBonus = params.hasCleanKudos ? 10 : 0;
  return {
    ccTerm,
    nestingTerm,
    slocTerm,
    stylePenaltyTerm,
    kudosBonus,
    totalScore: ccTerm + nestingTerm + slocTerm + stylePenaltyTerm - kudosBonus,
  };
}

function hasSubmissionSyllabusViolation(params: {
  detectedConstructs: unknown;
  allowedConstructs: string[];
  disallowedConstructs: string[];
  overrides: QuestionConstructOverridesMap;
  questionId: string;
}): boolean {
  const detected = parseDetectedConstructs(params.detectedConstructs);
  if (detected.length === 0) return false;
  const effectiveDisallowed = resolveEffectiveDisallowedConstructs(
    params.allowedConstructs,
    params.disallowedConstructs,
    params.overrides[params.questionId] ?? null,
  );
  return matchSyllabusViolations(detected, effectiveDisallowed).length > 0;
}

function isRowCrownEligible(r: {
  review_status?: string;
  require_verified_craft_for_crowns?: boolean;
  craft_verified?: boolean;
  detected_constructs?: unknown;
  allowed_constructs_json?: string[];
  disallowed_constructs_json?: string[];
  question_construct_overrides_json?: QuestionConstructOverridesMap;
  question_id?: string;
}): boolean {
  const reviewStatus = r.review_status ?? 'none';
  if (
    reviewStatus === 'confirmed' ||
    reviewStatus === 'suspicious' ||
    reviewStatus === 'oral_invited'
  ) {
    return false;
  }
  if (
    hasSubmissionSyllabusViolation({
      detectedConstructs: r.detected_constructs ?? [],
      allowedConstructs: r.allowed_constructs_json ?? [],
      disallowedConstructs: r.disallowed_constructs_json ?? [],
      overrides: r.question_construct_overrides_json ?? {},
      questionId: r.question_id ?? '0',
    })
  ) {
    return false;
  }
  if (r.require_verified_craft_for_crowns && !r.craft_verified) {
    return false;
  }
  return true;
}

export async function getQuestionEfficiencyComparison({
  courseInstanceId,
  assessmentQuestionId,
  userId,
}: {
  courseInstanceId: string;
  assessmentQuestionId: string;
  userId: string;
}): Promise<QuestionEfficiencyComparison | null> {
  const allAcceptedRows = await sqldb.queryRows(
    sql.select_question_efficiency_cohort,
    {
      course_instance_id: courseInstanceId,
      assessment_question_id: assessmentQuestionId,
    },
    CohortMetricRowSchema,
  );

  // Pick viewer's best accepted submission (preferring crown-eligible & latest metrics version).
  const viewerRows = allAcceptedRows.filter((r) => r.user_id === userId);
  if (viewerRows.length === 0) return null;
  const sortSubmissionPreference = (
    a: z.infer<typeof CohortMetricRowSchema>,
    b: z.infer<typeof CohortMetricRowSchema>,
  ) => {
    const eligA = isRowCrownEligible(a) ? 1 : 0;
    const eligB = isRowCrownEligible(b) ? 1 : 0;
    if (eligB !== eligA) return eligB - eligA;
    if (b.metrics_version !== a.metrics_version) return b.metrics_version - a.metrics_version;
    const rtA = a.runtime_ms ?? Number.MAX_SAFE_INTEGER;
    const rtB = b.runtime_ms ?? Number.MAX_SAFE_INTEGER;
    if (rtA !== rtB) return rtA - rtB;
    const memA = a.peak_memory_kb ?? Number.MAX_SAFE_INTEGER;
    const memB = b.peak_memory_kb ?? Number.MAX_SAFE_INTEGER;
    if (memA !== memB) return memA - memB;
    return a.created_at.getTime() - b.created_at.getTime();
  };
  const viewer = [...viewerRows].sort(sortSubmissionPreference)[0];
  const viewerEligible = isRowCrownEligible(viewer);

  // Build one canonical representative row per real student (matching bundle crown logic).
  const rowsByStudent = new Map<string, z.infer<typeof CohortMetricRowSchema>[]>();
  for (const r of allAcceptedRows) {
    if (!r.is_real_student || r.user_id === userId) continue;
    const list = rowsByStudent.get(r.user_id) ?? [];
    list.push(r);
    rowsByStudent.set(r.user_id, list);
  }
  const canonicalPeers: z.infer<typeof CohortMetricRowSchema>[] = [];
  for (const sRows of rowsByStudent.values()) {
    const eligibleRows = sRows.filter((r) => isRowCrownEligible(r));
    const pool = eligibleRows.length > 0 ? eligibleRows : sRows;
    canonicalPeers.push([...pool].sort(sortSubmissionPreference)[0]);
  }

  const eligibleCohort: z.infer<typeof CohortMetricRowSchema>[] = [
    ...canonicalPeers.filter((p) => isRowCrownEligible(p)),
    ...(viewer.is_real_student && viewerEligible ? [viewer] : []),
  ];

  // For class percentile distribution & histogram, include all real students matching metrics_version
  // (excluding confirmed/suspicious), while crown winners strictly come from `eligibleCohort`.
  const percentileCohort = [
    ...canonicalPeers.filter(
      (p) =>
        p.metrics_version === viewer.metrics_version &&
        p.review_status !== 'confirmed' &&
        p.review_status !== 'suspicious',
    ),
    ...(viewer.is_real_student ? [viewer] : []),
  ];

  const versionPeers = percentileCohort.filter((p) => p.user_id !== userId);
  const runtimePeers = versionPeers
    .map((p) => p.runtime_ms)
    .filter((v): v is number => v !== null && v > 0);
  const memoryPeers = versionPeers
    .map((p) => p.peak_memory_kb)
    .filter((v): v is number => v !== null && v > 0);

  const totalRuntimeCohort =
    runtimePeers.length + (viewer.is_real_student && viewer.runtime_ms !== null ? 1 : 0);
  const totalMemoryCohort =
    memoryPeers.length + (viewer.is_real_student && viewer.peak_memory_kb !== null ? 1 : 0);

  let speedBeatsPerc: number | null = null;
  let speedIsBaselineTier = false;
  let speedHistogram: EfficiencyHistogramBin[] | null = null;

  if (
    viewer.runtime_ms !== null &&
    viewer.runtime_ms > 0 &&
    totalRuntimeCohort >= MIN_PERCENTILE_COHORT &&
    runtimePeers.length > 0
  ) {
    const allRuntimes = [...runtimePeers, viewer.runtime_ms];
    if (isSpeedSpreadMeaningful(allRuntimes, viewer.metrics_version)) {
      speedBeatsPerc = computeTieFairPercentile(viewer.runtime_ms, runtimePeers);
      speedHistogram = computeDistributionHistogram(
        viewer.runtime_ms,
        allRuntimes,
        formatRuntimeMs,
      );
    } else {
      speedIsBaselineTier = true;
    }
  }

  let memoryBeatsPerc: number | null = null;
  let memoryIsBaselineTier = false;

  if (
    viewer.peak_memory_kb !== null &&
    viewer.peak_memory_kb > 0 &&
    totalMemoryCohort >= MIN_PERCENTILE_COHORT &&
    memoryPeers.length > 0
  ) {
    const allMemories = [...memoryPeers, viewer.peak_memory_kb];
    if (isMemorySpreadMeaningful(allMemories, viewer.metrics_version)) {
      memoryBeatsPerc = computeTieFairPercentile(viewer.peak_memory_kb, memoryPeers);
    } else {
      memoryIsBaselineTier = true;
    }
  }

  // Class Speed Rank / Median / Gap-to-Crown (computed across eligible crown cohort)
  const crownActiveVersion =
    eligibleCohort.length > 0
      ? Math.max(...eligibleCohort.map((r) => r.metrics_version))
      : viewer.metrics_version;
  const crownVersionRows = eligibleCohort.filter((r) => r.metrics_version === crownActiveVersion);
  const eligibleSpeedRows = crownVersionRows
    .filter((r) => r.runtime_ms !== null && r.runtime_ms > 0)
    .sort((a, b) => {
      if (a.runtime_ms! !== b.runtime_ms!) return a.runtime_ms! - b.runtime_ms!;
      const memA = a.peak_memory_kb ?? Number.MAX_SAFE_INTEGER;
      const memB = b.peak_memory_kb ?? Number.MAX_SAFE_INTEGER;
      if (memA !== memB) return memA - memB;
      return a.created_at.getTime() - b.created_at.getTime();
    });
  const eligibleSpeedMeaningful =
    eligibleSpeedRows.length >= MIN_CROWN_COHORT &&
    isSpeedSpreadMeaningful(
      eligibleSpeedRows.map((r) => r.runtime_ms!),
      crownActiveVersion,
    );
  const sortedRuntimesAsc = percentileCohort
    .map((r) => r.runtime_ms)
    .filter((v): v is number => v !== null && v > 0)
    .sort((a, b) => a - b);
  const speedMedianMs = computeMedian(sortedRuntimesAsc);
  const speedWinner = eligibleSpeedMeaningful ? eligibleSpeedRows[0] : null;
  const speedBestMs = speedWinner?.runtime_ms ?? null;
  const isSpeedCrownHolder = speedWinner?.user_id === userId;
  const speedRank =
    viewer.runtime_ms !== null && viewer.runtime_ms > 0 && sortedRuntimesAsc.length > 0
      ? sortedRuntimesAsc.filter((v) => v < viewer.runtime_ms! - 1e-6).length + 1
      : null;
  const speedGapToCrownMs =
    speedBestMs !== null &&
    viewer.runtime_ms !== null &&
    viewer.metrics_version === crownActiveVersion &&
    !isSpeedCrownHolder &&
    viewer.runtime_ms > speedBestMs
      ? Math.round((viewer.runtime_ms - speedBestMs) * 1000) / 1000
      : null;
  const speedMarginOverSecondMs =
    isSpeedCrownHolder && eligibleSpeedRows.length >= 2
      ? Math.max(0, Math.round((eligibleSpeedRows[1].runtime_ms! - speedBestMs!) * 1000) / 1000)
      : null;

  // Class Memory Rank / Median / Gap-to-Crown
  const eligibleMemRows = crownVersionRows
    .filter((r) => r.peak_memory_kb !== null && r.peak_memory_kb > 0)
    .sort((a, b) => {
      if (a.peak_memory_kb! !== b.peak_memory_kb!) return a.peak_memory_kb! - b.peak_memory_kb!;
      return a.created_at.getTime() - b.created_at.getTime();
    });
  const eligibleMemMeaningful =
    eligibleMemRows.length >= MIN_CROWN_COHORT &&
    isMemorySpreadMeaningful(
      eligibleMemRows.map((r) => r.peak_memory_kb!),
      crownActiveVersion,
    );
  const sortedMemoriesAsc = percentileCohort
    .map((r) => r.peak_memory_kb)
    .filter((v): v is number => v !== null && v > 0)
    .sort((a, b) => a - b);
  const memoryMedianKb = computeMedian(sortedMemoriesAsc);
  const memoryWinner = eligibleMemMeaningful ? eligibleMemRows[0] : null;
  const memoryBestKb = memoryWinner?.peak_memory_kb ?? null;
  const isMemoryCrownHolder = memoryWinner?.user_id === userId;
  const memoryRank =
    viewer.peak_memory_kb !== null && viewer.peak_memory_kb > 0 && sortedMemoriesAsc.length > 0
      ? sortedMemoriesAsc.filter((v) => v < viewer.peak_memory_kb!).length + 1
      : null;
  const memoryGapToCrownKb =
    memoryBestKb !== null &&
    viewer.peak_memory_kb !== null &&
    viewer.metrics_version === crownActiveVersion &&
    !isMemoryCrownHolder &&
    viewer.peak_memory_kb > memoryBestKb
      ? viewer.peak_memory_kb - memoryBestKb
      : null;

  // Class Clean Code Score Rank / Best / Gap-to-Crown
  const cleanScoreBreakdown = computeCleanCodeScoreBreakdown({
    cyclomaticComplexity: viewer.cyclomatic_complexity,
    maxNestingDepth: viewer.max_nesting_depth,
    sloc: viewer.sloc,
    stylePenalty: viewer.style_penalty,
    hasCleanKudos: viewer.has_clean_kudos,
  });
  const myCleanScore = cleanScoreBreakdown?.totalScore ?? null;
  const cleanIneligibleTooShort = viewer.sloc !== null && viewer.sloc < 3;

  const eligibleCleanScored = eligibleCohort
    .map((r) => ({
      row: r,
      breakdown: computeCleanCodeScoreBreakdown({
        cyclomaticComplexity: r.cyclomatic_complexity,
        maxNestingDepth: r.max_nesting_depth,
        sloc: r.sloc,
        stylePenalty: r.style_penalty,
        hasCleanKudos: r.has_clean_kudos,
      }),
    }))
    .filter(
      (
        item,
      ): item is {
        row: z.infer<typeof CohortMetricRowSchema>;
        breakdown: CleanScoreBreakdown;
      } => (item.row.sloc ?? 0) >= 3 && item.breakdown !== null,
    )
    .sort((a, b) => {
      if (a.breakdown.totalScore !== b.breakdown.totalScore) {
        return a.breakdown.totalScore - b.breakdown.totalScore;
      }
      return a.row.created_at.getTime() - b.row.created_at.getTime();
    });
  const cleanCohortCount = eligibleCleanScored.length;
  const cleanWinner =
    cleanCohortCount >= MIN_CROWN_COHORT ? (eligibleCleanScored.at(0) ?? null) : null;
  const firstCleanEntry = eligibleCleanScored.at(0) ?? null;
  const bestCleanScore = cleanWinner
    ? cleanWinner.breakdown.totalScore
    : firstCleanEntry
      ? firstCleanEntry.breakdown.totalScore
      : null;
  const isCleanCrownHolder = cleanWinner?.row.user_id === userId;
  const cleanRank =
    myCleanScore !== null && !cleanIneligibleTooShort && eligibleCleanScored.length > 0
      ? eligibleCleanScored.filter((item) => item.breakdown.totalScore < myCleanScore).length + 1
      : null;
  const cleanGapToCrown =
    myCleanScore !== null &&
    bestCleanScore !== null &&
    !cleanIneligibleTooShort &&
    !isCleanCrownHolder
      ? Math.max(0, myCleanScore - bestCleanScore)
      : null;

  const beatsCrownButIneligible: ('speed' | 'memory' | 'clean')[] = [];
  if (!viewerEligible) {
    if (
      speedBestMs !== null &&
      viewer.runtime_ms !== null &&
      viewer.metrics_version === crownActiveVersion &&
      viewer.runtime_ms <= speedBestMs
    ) {
      beatsCrownButIneligible.push('speed');
    }
    if (
      memoryBestKb !== null &&
      viewer.peak_memory_kb !== null &&
      viewer.metrics_version === crownActiveVersion &&
      viewer.peak_memory_kb <= memoryBestKb
    ) {
      beatsCrownButIneligible.push('memory');
    }
    if (
      bestCleanScore !== null &&
      myCleanScore !== null &&
      !cleanIneligibleTooShort &&
      myCleanScore <= bestCleanScore
    ) {
      beatsCrownButIneligible.push('clean');
    }
  }

  const parsedViewerHints = z.array(z.string()).safeParse(viewer.code_hints);
  const codeHints = parsedViewerHints.success
    ? parsedViewerHints.data
        .map((h) => h.trim())
        .filter((h) => h.length > 0)
        .slice(0, 3)
    : [];
  const detectedConstructs = parseDetectedConstructs(viewer.detected_constructs);

  let personalImprovement: EfficiencyPersonalImprovement | null = null;
  try {
    const historyRows = await sqldb.queryRows(
      sql.select_user_question_accepted_history,
      {
        course_instance_id: courseInstanceId,
        assessment_question_id: assessmentQuestionId,
        user_id: userId,
      },
      UserHistoryRowSchema,
    );
    const sameVersionHistory = historyRows.filter(
      (h) => h.metrics_version === viewer.metrics_version,
    );
    if (sameVersionHistory.length >= 2) {
      const first = sameVersionHistory[0];
      let runtimeGainPerc: number | null = null;
      if (
        first.runtime_ms !== null &&
        viewer.runtime_ms !== null &&
        first.runtime_ms - viewer.runtime_ms >= 0.1
      ) {
        const gain = Math.round(((first.runtime_ms - viewer.runtime_ms) / first.runtime_ms) * 100);
        if (gain >= 10) {
          runtimeGainPerc = gain;
        }
      }
      const nestingReducedBy =
        first.max_nesting_depth !== null &&
        viewer.max_nesting_depth !== null &&
        first.max_nesting_depth - viewer.max_nesting_depth >= 1
          ? first.max_nesting_depth - viewer.max_nesting_depth
          : null;

      if (runtimeGainPerc !== null || nestingReducedBy !== null) {
        personalImprovement = {
          runtimeGainPerc,
          prevRuntimeMs: first.runtime_ms,
          bestRuntimeMs: viewer.runtime_ms,
          nestingReducedBy,
        };
      }
    }
  } catch {
    // Non-critical historical delta lookup
  }

  const craft = evaluateCodeCraft({
    sloc: viewer.sloc,
    cyclomaticComplexity: viewer.cyclomatic_complexity,
    maxNestingDepth: viewer.max_nesting_depth,
    stylePenalty: viewer.style_penalty,
  });

  let nextActionHintFa: string | null = null;
  if (viewerEligible && !isCleanCrownHolder && !isSpeedCrownHolder && !isMemoryCrownHolder) {
    if (cleanGapToCrown !== null && cleanGapToCrown > 0 && cleanGapToCrown <= 6) {
      if (viewer.style_penalty > 0) {
        nextActionHintFa = `فقط ${cleanGapToCrown} امتیاز تا رکورد تمیزترین کد فاصله دارید؛ برطرف کردن تذکرهای خوانایی می‌تواند تا ${Math.min(cleanGapToCrown, viewer.style_penalty * 2)} امتیاز کمک کند.`;
      } else if ((viewer.max_nesting_depth ?? 0) >= 2) {
        nextActionHintFa = `فقط ${cleanGapToCrown} امتیاز تا رکورد تمیزترین کد فاصله دارید؛ کم کردن عمق شرط‌های تودرتو می‌تواند جایگاه شما را به نفر اول برساند.`;
      } else {
        nextActionHintFa = `فقط ${cleanGapToCrown} امتیاز ساختار تا رکورد تمیزترین کد فاصله دارید.`;
      }
    } else if (speedGapToCrownMs !== null && speedGapToCrownMs > 0) {
      nextActionHintFa = `برای رسیدن به رکورد سرعت کلاس حدود ${formatRuntimeMs(speedGapToCrownMs)} جای بهبود وجود دارد.`;
    }
  }

  return {
    runtimeMs: viewer.runtime_ms,
    cpuMs: viewer.cpu_ms,
    peakMemoryKb: viewer.peak_memory_kb,
    speedBeatsPerc,
    memoryBeatsPerc,
    speedCohortCount: totalRuntimeCohort,
    memoryCohortCount: totalMemoryCohort,
    speedIsBaselineTier,
    memoryIsBaselineTier,
    speedRank,
    speedMedianMs,
    speedBestMs,
    speedGapToCrownMs,
    speedMarginOverSecondMs,
    isSpeedCrownHolder,
    memoryRank,
    memoryMedianKb,
    memoryBestKb,
    memoryGapToCrownKb,
    isMemoryCrownHolder,
    myCleanScore,
    bestCleanScore,
    cleanRank,
    cleanCohortCount,
    cleanGapToCrown,
    isCleanCrownHolder,
    cleanIneligibleTooShort,
    cleanScoreBreakdown,
    beatsCrownButIneligible,
    nextActionHintFa,
    metricsVersion: viewer.metrics_version,
    stylePenalty: viewer.style_penalty,
    codeHints,
    detectedConstructs,
    speedHistogram,
    personalImprovement,
    sloc: viewer.sloc,
    cyclomaticComplexity: viewer.cyclomatic_complexity,
    maxNestingDepth: viewer.max_nesting_depth,
    astNodeCount: viewer.ast_node_count,
    functionCount: viewer.function_count,
    ...craft,
  };
}

export async function getUserQuestionCraftStatus({
  assessmentId,
  assessmentQuestionId,
  questionId,
  userId,
  syllabusWarnings = [],
}: {
  assessmentId: string;
  assessmentQuestionId: string;
  questionId: string;
  userId: string;
  syllabusWarnings?: SyllabusViolationItem[];
}): Promise<UserQuestionCraftStatus> {
  const row = await sqldb.queryOptionalRow(
    sql.select_user_question_craft_status,
    {
      assessment_id: assessmentId,
      assessment_question_id: assessmentQuestionId,
      question_id: questionId,
      user_id: userId,
    },
    UserCraftStatusRowSchema,
  );

  if (!row) {
    const guidance = getCraftGuidanceForStudent('unsolved');
    return {
      status: 'ineligible',
      reasonCode: 'unsolved',
      reasonFa: guidance.summaryFa,
      actionFa: guidance.actionFa,
      tone: guidance.tone,
      requiresCraftForCrowns: true,
      scoringPreset: 'standard_homework',
    };
  }

  if (syllabusWarnings.length > 0) {
    const guidance = getCraftGuidanceForStudent('syllabus_violation');
    const itemsText = syllabusWarnings
      .map((w) => `${w.label} (خط ${w.line.toLocaleString('fa-IR', { useGrouping: false })})`)
      .join('، ');
    return {
      status: 'ineligible',
      reasonCode: 'syllabus_violation',
      reasonFa: `در این ارسال از ساختارهای خارج از مباحث مجاز استفاده شده است: ${itemsText}.`,
      actionFa: guidance.actionFa,
      tone: guidance.tone,
      requiresCraftForCrowns: row.require_verified_craft_for_crowns,
      scoringPreset: row.scoring_preset,
    };
  }

  if (
    row.review_status === 'confirmed' ||
    row.review_status === 'suspicious' ||
    row.review_status === 'oral_invited'
  ) {
    const guidance = getCraftGuidanceForStudent('review_flagged');
    return {
      status: 'ineligible',
      reasonCode: 'review_flagged',
      reasonFa: guidance.summaryFa,
      actionFa: guidance.actionFa,
      tone: guidance.tone,
      requiresCraftForCrowns: row.require_verified_craft_for_crowns,
      scoringPreset: row.scoring_preset,
    };
  }

  if (!row.latest_accepted_submission_id) {
    const guidance = getCraftGuidanceForStudent('unsolved');
    return {
      status: 'ineligible',
      reasonCode: 'unsolved',
      reasonFa: guidance.summaryFa,
      actionFa: guidance.actionFa,
      tone: guidance.tone,
      requiresCraftForCrowns: row.require_verified_craft_for_crowns,
      scoringPreset: row.scoring_preset,
    };
  }

  const latestIdNum = Number(row.latest_accepted_submission_id);
  const signalIdNum = row.signal_submission_id ? Number(row.signal_submission_id) : 0;
  if (!row.signal_submission_id || latestIdNum > signalIdNum) {
    return {
      status: 'pending',
      reasonCode: null,
      reasonFa:
        'روند نگارش در VS Code پس از ثبت این ارسال به‌صورت خودکار ظرف حدود ۲ دقیقه بررسی می‌شود.',
      actionFa: null,
      tone: 'info',
      requiresCraftForCrowns: row.require_verified_craft_for_crowns,
      scoringPreset: row.scoring_preset,
    };
  }

  if (row.craft_verified) {
    return {
      status: 'verified',
      reasonCode: null,
      reasonFa: null,
      actionFa: null,
      tone: 'neutral',
      requiresCraftForCrowns: row.require_verified_craft_for_crowns,
      scoringPreset: row.scoring_preset,
    };
  }

  const reasonCode = row.craft_ineligible_reason ?? 'insufficient_snapshots';
  const guidance = getCraftGuidanceForStudent(reasonCode);
  return {
    status: 'ineligible',
    reasonCode,
    reasonFa: guidance.summaryFa,
    actionFa: guidance.actionFa,
    tone: guidance.tone,
    requiresCraftForCrowns: row.require_verified_craft_for_crowns,
    scoringPreset: row.scoring_preset,
  };
}

export interface CourseEfficiencyBundle {
  crownsByAqId: Record<string, QuestionEfficiencyCrowns>;
  leaderboard: EfficiencyLeaderboardEntry[];
}

export type CourseAcceptedMetricInput = z.input<typeof CourseAcceptedMetricRowSchema>;

export function computeCourseEfficiencyBundleFromRows(
  rawRows: CourseAcceptedMetricInput[],
): CourseEfficiencyBundle {
  const rows = rawRows.map((r) => CourseAcceptedMetricRowSchema.parse(r));
  const allByAqStudent = new Map<string, z.infer<typeof CourseAcceptedMetricRowSchema>[]>();
  for (const r of rows) {
    const key = `${r.assessment_question_id}:${r.user_id}`;
    const list = allByAqStudent.get(key) ?? [];
    list.push(r);
    allByAqStudent.set(key, list);
  }

  const byAq = new Map<string, z.infer<typeof CourseAcceptedMetricRowSchema>[]>();
  const userMeta = new Map<
    string,
    {
      displayName: string;
      avatarPreset: string;
      avatarColor: string;
      avatarVersion: string | null;
      speedCrowns: number;
      memoryCrowns: number;
      cleanCrowns: number;
      codedSolvedCount: number;
      percentiles: number[];
      complexities: number[];
    }
  >();

  for (const aqStudentRows of allByAqStudent.values()) {
    const eligibleRows = aqStudentRows.filter((r) => isRowCrownEligible(r));
    const rep = eligibleRows[0] ?? aqStudentRows[0];

    let meta = userMeta.get(rep.user_id);
    if (!meta) {
      meta = {
        displayName: rep.display_name,
        avatarPreset: rep.avatar_preset,
        avatarColor: rep.avatar_color,
        avatarVersion: rep.avatar_version,
        speedCrowns: 0,
        memoryCrowns: 0,
        cleanCrowns: 0,
        codedSolvedCount: 0,
        percentiles: [],
        complexities: [],
      };
      userMeta.set(rep.user_id, meta);
    }
    meta.codedSolvedCount += 1;

    if (eligibleRows.length === 0) continue;
    const list = byAq.get(rep.assessment_question_id) ?? [];
    list.push(eligibleRows[0]);
    byAq.set(rep.assessment_question_id, list);

    const breakdown = computeCleanCodeScoreBreakdown({
      cyclomaticComplexity: eligibleRows[0].cyclomatic_complexity,
      maxNestingDepth: eligibleRows[0].max_nesting_depth,
      sloc: eligibleRows[0].sloc,
      stylePenalty: eligibleRows[0].style_penalty,
    });
    if (breakdown) {
      meta.complexities.push(breakdown.totalScore);
    }
  }

  const crownsByAqId: Record<string, QuestionEfficiencyCrowns> = {};

  for (const [aqId, aqRows] of byAq.entries()) {
    if (aqRows.length < MIN_CROWN_COHORT) continue;

    const activeVersion = Math.max(...aqRows.map((r) => r.metrics_version));
    const activeVersionRows = aqRows.filter((r) => r.metrics_version === activeVersion);

    // Runtime percentiles & Speed Crown (isolated to activeVersion + meaningful spread only)
    const runtimeEligible = activeVersionRows.filter(
      (r) => r.runtime_ms !== null && r.runtime_ms > 0,
    );
    const speedMeaningful =
      runtimeEligible.length >= MIN_CROWN_COHORT &&
      isSpeedSpreadMeaningful(
        runtimeEligible.map((r) => r.runtime_ms!),
        activeVersion,
      );

    if (speedMeaningful) {
      for (const r of runtimeEligible) {
        const peerVals = runtimeEligible
          .filter((p) => p.user_id !== r.user_id)
          .map((p) => p.runtime_ms!);
        if (peerVals.length > 0) {
          userMeta
            .get(r.user_id)
            ?.percentiles.push(computeTieFairPercentile(r.runtime_ms!, peerVals));
        }
      }
    }

    // 1. Speed Crown
    let speedCrown: QuestionCrownWinner | null = null;
    if (speedMeaningful) {
      const sortedSpeed = [...runtimeEligible].sort((a, b) => {
        if (a.runtime_ms! !== b.runtime_ms!) return a.runtime_ms! - b.runtime_ms!;
        const memA = a.peak_memory_kb ?? Number.MAX_SAFE_INTEGER;
        const memB = b.peak_memory_kb ?? Number.MAX_SAFE_INTEGER;
        if (memA !== memB) return memA - memB;
        return a.created_at.getTime() - b.created_at.getTime();
      });
      const w = sortedSpeed[0];
      speedCrown = {
        userId: w.user_id,
        displayName: w.display_name,
        metricValue: w.runtime_ms!,
        metricLabel: formatRuntimeMs(w.runtime_ms!),
      };
      const meta = userMeta.get(w.user_id);
      if (meta) meta.speedCrowns += 1;
    }

    // 2. Memory Crown (isolated to activeVersion + meaningful spread only)
    let memoryCrown: QuestionCrownWinner | null = null;
    const memEligible = activeVersionRows.filter(
      (r) => r.peak_memory_kb !== null && r.peak_memory_kb > 0,
    );
    if (
      memEligible.length >= MIN_CROWN_COHORT &&
      isMemorySpreadMeaningful(
        memEligible.map((r) => r.peak_memory_kb!),
        activeVersion,
      )
    ) {
      const sortedMem = [...memEligible].sort((a, b) => {
        if (a.peak_memory_kb! !== b.peak_memory_kb!) return a.peak_memory_kb! - b.peak_memory_kb!;
        return a.created_at.getTime() - b.created_at.getTime();
      });
      const w = sortedMem[0];
      memoryCrown = {
        userId: w.user_id,
        displayName: w.display_name,
        metricValue: w.peak_memory_kb!,
        metricLabel: formatMemoryKb(w.peak_memory_kb!),
      };
      const meta = userMeta.get(w.user_id);
      if (meta) meta.memoryCrowns += 1;
    }

    // 3. Clean Code Crown (with anti-code-golf style_penalty)
    let cleanCrown: QuestionCrownWinner | null = null;
    const cleanEligible = aqRows.filter(
      (r) => (r.sloc ?? 0) >= 3 && r.cyclomatic_complexity !== null && r.max_nesting_depth !== null,
    );
    if (cleanEligible.length >= MIN_CROWN_COHORT) {
      const scoreFn = (r: z.infer<typeof CourseAcceptedMetricRowSchema>) =>
        computeCleanCodeScoreBreakdown({
          cyclomaticComplexity: r.cyclomatic_complexity,
          maxNestingDepth: r.max_nesting_depth,
          sloc: r.sloc,
          stylePenalty: r.style_penalty,
          hasCleanKudos: r.has_clean_kudos,
        })?.totalScore ?? Number.MAX_SAFE_INTEGER;
      const sortedClean = [...cleanEligible].sort((a, b) => {
        const sA = scoreFn(a);
        const sB = scoreFn(b);
        if (sA !== sB) return sA - sB;
        return a.created_at.getTime() - b.created_at.getTime();
      });
      const w = sortedClean[0];
      cleanCrown = {
        userId: w.user_id,
        displayName: w.display_name,
        metricValue: w.cyclomatic_complexity!,
        metricLabel: `CC ${w.cyclomatic_complexity}`,
      };
      const meta = userMeta.get(w.user_id);
      if (meta) meta.cleanCrowns += 1;
    }

    if (speedCrown || memoryCrown || cleanCrown) {
      crownsByAqId[aqId] = { speedCrown, memoryCrown, cleanCrown };
    }
  }

  const leaderboardRaw = Array.from(userMeta.entries())
    .map(([userId, meta]) => {
      const totalCrowns = meta.speedCrowns + meta.memoryCrowns + meta.cleanCrowns;
      const avgSpeedPercentile =
        meta.percentiles.length > 0
          ? Math.round(meta.percentiles.reduce((a, b) => a + b, 0) / meta.percentiles.length)
          : null;
      const avgComplexityScore =
        meta.complexities.length > 0
          ? Math.round(
              (meta.complexities.reduce((a, b) => a + b, 0) / meta.complexities.length) * 10,
            ) / 10
          : null;
      return {
        userId,
        displayName: meta.displayName,
        avatarPreset: meta.avatarPreset,
        avatarColor: meta.avatarColor,
        avatarVersion: meta.avatarVersion,
        speedCrowns: meta.speedCrowns,
        memoryCrowns: meta.memoryCrowns,
        cleanCrowns: meta.cleanCrowns,
        totalCrowns,
        codedSolvedCount: meta.codedSolvedCount,
        avgSpeedPercentile,
        avgComplexityScore,
      };
    })
    .filter((u) => u.codedSolvedCount > 0)
    .sort((a, b) => {
      if (b.totalCrowns !== a.totalCrowns) return b.totalCrowns - a.totalCrowns;
      const percA = a.avgSpeedPercentile ?? -1;
      const percB = b.avgSpeedPercentile ?? -1;
      if (percB !== percA) return percB - percA;
      if (b.codedSolvedCount !== a.codedSolvedCount) return b.codedSolvedCount - a.codedSolvedCount;
      return a.displayName.localeCompare(b.displayName, 'fa');
    });

  const leaderboard: EfficiencyLeaderboardEntry[] = leaderboardRaw.map((u, idx) => ({
    rank: idx + 1,
    ...u,
  }));

  return { crownsByAqId, leaderboard };
}

export async function getCourseEfficiencyBundle(
  courseInstanceId: string,
): Promise<CourseEfficiencyBundle> {
  const key = `sh-efficiency-bundle:${courseInstanceId}`;
  try {
    const cached = await cache.get<CourseEfficiencyBundle>(key);
    if (cached) return cached;
  } catch {
    // Ignore cache read error
  }

  const rows = await sqldb.queryRows(
    sql.select_course_efficiency_accepted_rows,
    { course_instance_id: courseInstanceId },
    CourseAcceptedMetricRowSchema,
  );
  const bundle = computeCourseEfficiencyBundleFromRows(rows);
  try {
    cache.set(key, bundle, EFFICIENCY_CACHE_MS);
  } catch {
    // Ignore cache write error
  }
  return bundle;
}
