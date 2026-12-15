import { z } from 'zod';

import { cache } from '@prairielearn/cache';
import { logger } from '@prairielearn/logger';
import * as sqldb from '@prairielearn/postgres';
import { IdSchema } from '@prairielearn/zod';

import type { DetectedConstructEntry } from './integrity/syllabus-constructs.js';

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
  user_id: IdSchema,
  is_real_student: z.boolean(),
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
  created_at: z.date(),
  has_clean_kudos: z.boolean(),
});

const VerifiedCraftRowSchema = z.object({
  review_status: z.string(),
  risk_score: z.coerce.number().nullable(),
  snap_count: z.coerce.number().int(),
  max_typed: z.coerce.number().int(),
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
    let craftHintFa =
      'تعداد شاخه‌های شرطی زیاد است؛ شکستن منطق به توابع کوچک‌تر کد را ساده‌تر می‌کند.';
    if (depth >= 4) {
      craftHintFa = 'عمق شرط‌ها/حلقه‌های تودرتو بالاست؛ استفاده از بازگشت زودهنگام خوانایی را بهتر می‌کند.';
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
    }
  } catch (err) {
    logger.warn('Failed to record submission efficiency metrics', { gradingJobId, err });
  }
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
  const rows = await sqldb.queryRows(
    sql.select_question_efficiency_cohort,
    {
      course_instance_id: courseInstanceId,
      assessment_question_id: assessmentQuestionId,
    },
    CohortMetricRowSchema,
  );

  const viewer = rows.find((r) => r.user_id === userId);
  if (!viewer) return null;

  const versionPeers = rows.filter(
    (r) =>
      r.is_real_student && r.user_id !== userId && r.metrics_version === viewer.metrics_version,
  );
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

  const parsedViewerHints = z.array(z.string()).safeParse(viewer.code_hints);
  const codeHints = parsedViewerHints.success
    ? parsedViewerHints.data
        .map((h) => h.trim())
        .filter((h) => h.length > 0)
        .slice(0, 3)
    : [];
  const parsedDetectedConstructs = z
    .array(
      z.object({
        code: z.string(),
        line: z.coerce.number().int().default(1),
      }),
    )
    .safeParse(viewer.detected_constructs);
  const detectedConstructs = parsedDetectedConstructs.success
    ? parsedDetectedConstructs.data
    : [];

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

export async function isUserQuestionVerifiedCraft({
  assessmentId,
  assessmentQuestionId,
  questionId,
  userId,
}: {
  assessmentId: string;
  assessmentQuestionId: string;
  questionId: string;
  userId: string;
}): Promise<boolean> {
  const row = await sqldb.queryOptionalRow(
    sql.check_verified_craft_for_question,
    {
      assessment_id: assessmentId,
      assessment_question_id: assessmentQuestionId,
      question_id: questionId,
      user_id: userId,
    },
    VerifiedCraftRowSchema,
  );
  if (!row) return false;
  if (row.review_status === 'confirmed' || row.review_status === 'suspicious') return false;
  if (row.review_status === 'cleared') return true;
  if (row.risk_score !== null && row.risk_score >= 40) return false;
  return row.snap_count >= 2 || row.max_typed >= 25;
}

export interface CourseEfficiencyBundle {
  crownsByAqId: Record<string, QuestionEfficiencyCrowns>;
  leaderboard: EfficiencyLeaderboardEntry[];
}

export function computeCourseEfficiencyBundleFromRows(
  rows: z.infer<typeof CourseAcceptedMetricRowSchema>[],
): CourseEfficiencyBundle {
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

  for (const r of rows) {
    const list = byAq.get(r.assessment_question_id) ?? [];
    list.push(r);
    byAq.set(r.assessment_question_id, list);

    let meta = userMeta.get(r.user_id);
    if (!meta) {
      meta = {
        displayName: r.display_name,
        avatarPreset: r.avatar_preset,
        avatarColor: r.avatar_color,
        avatarVersion: r.avatar_version,
        speedCrowns: 0,
        memoryCrowns: 0,
        cleanCrowns: 0,
        codedSolvedCount: 0,
        percentiles: [],
        complexities: [],
      };
      userMeta.set(r.user_id, meta);
    }
    meta.codedSolvedCount += 1;
    if (r.cyclomatic_complexity !== null && r.max_nesting_depth !== null && r.sloc !== null) {
      meta.complexities.push(
        r.cyclomatic_complexity * 3 +
          r.max_nesting_depth * 2 +
          Math.floor(r.sloc / 15) +
          r.style_penalty * 2,
      );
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
          userMeta.get(r.user_id)?.percentiles.push(computeTieFairPercentile(r.runtime_ms!, peerVals));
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
      (r) =>
        (r.sloc ?? 0) >= 3 &&
        r.cyclomatic_complexity !== null &&
        r.max_nesting_depth !== null,
    );
    if (cleanEligible.length >= MIN_CROWN_COHORT) {
      const scoreFn = (r: z.infer<typeof CourseAcceptedMetricRowSchema>) =>
        r.cyclomatic_complexity! * 3 +
        r.max_nesting_depth! * 2 +
        Math.floor((r.sloc ?? 0) / 15) +
        r.style_penalty * 2 -
        (r.has_clean_kudos ? 10 : 0);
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
          ? Math.round((meta.complexities.reduce((a, b) => a + b, 0) / meta.complexities.length) * 10) /
            10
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
