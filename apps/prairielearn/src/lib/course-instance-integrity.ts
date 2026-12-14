import { z } from 'zod';

import * as sqldb from '@prairielearn/postgres';
import { DateFromISOString, IdSchema } from '@prairielearn/zod';

import { type RepeatPairRow, RepeatPairRowSchema } from './assessment-integrity.js';
import { buildDeterministicBlindMap, escapeCsvCellSafe } from './integrity-blind.shared.js';

const sql = sqldb.loadSqlEquiv(import.meta.url);

const AssessmentOverviewDbSchema = z.object({
  assessment_id: IdSchema,
  tid: z.string().nullable(),
  title: z.string().nullable(),
  is_baseline: z.boolean(),
  last_run_at: DateFromISOString.nullable(),
  total_submissions: z.number().int(),
  high_risk_count: z.number().int(),
  medium_risk_count: z.number().int(),
  flagged_pairs: z.number().int(),
  scoring_version: z.number().int().default(1),
  scoring_preset: z.string().default('standard_homework'),
});

export interface AssessmentOverviewRow {
  assessment_id: string;
  tid: string | null;
  title: string | null;
  is_baseline: boolean;
  last_run_at: string | null;
  total_submissions: number;
  high_risk_count: number;
  medium_risk_count: number;
  flagged_pairs: number;
  scoring_version: number;
  scoring_preset: string;
}

export const ChronicallyStrugglingRowSchema = z.object({
  user_id: IdSchema,
  uid: z.string(),
  user_name: z.string().nullable(),
  struggled_assessments: z.number().int(),
  struggled_questions: z.number().int(),
  total_attempts: z.number().int(),
  assessment_tids: z.array(z.string()),
});
export type ChronicallyStrugglingRow = z.infer<typeof ChronicallyStrugglingRowSchema>;

export const QuestionHealthRowSchema = z.object({
  assessment_id: IdSchema,
  assessment_tid: z.string().nullable(),
  question_id: IdSchema,
  qid: z.string(),
  question_title: z.string().nullable(),
  total_students: z.number().int(),
  passed_students: z.number().int(),
  avg_attempts: z.number(),
  high_risk_count: z.number().int(),
  avg_pasted_chars: z.number().int(),
});
export type QuestionHealthRow = z.infer<typeof QuestionHealthRowSchema>;

export const CleanCodeLeaderRowSchema = z.object({
  user_id: IdSchema,
  uid: z.string(),
  user_name: z.string().nullable(),
  kudos_count: z.number().int(),
});
export type CleanCodeLeaderRow = z.infer<typeof CleanCodeLeaderRowSchema>;

export const SignalPrecisionRowSchema = z.object({
  signal_code: z.string(),
  confirmed_count: z.number().int(),
  cleared_count: z.number().int(),
  total_reviewed: z.number().int(),
});
export type SignalPrecisionRow = z.infer<typeof SignalPrecisionRowSchema>;

export const SnapshotStorageStatsSchema = z.object({
  total_snapshots: z.number().int(),
  total_bytes: z.coerce.number(),
  prunable_candidates: z.number().int(),
});
export type SnapshotStorageStats = z.infer<typeof SnapshotStorageStatsSchema>;

export const TermStudentRiskRowSchema = z.object({
  user_id: IdSchema,
  uid: z.string(),
  user_name: z.string().nullable(),
  sum_risk: z.number().int(),
  max_risk: z.number().int(),
  flagged_assessments: z.number().int(),
  confirmed_count: z.number().int(),
  suspicious_count: z.number().int(),
  unreviewed_count: z.number().int(),
  cleared_count: z.number().int(),
  repeat_pair_count: z.number().int(),
  assessment_refs: z.array(z.string()),
});
export type TermStudentRiskRow = z.infer<typeof TermStudentRiskRowSchema>;

export async function loadCourseInstanceIntegrityOverview(
  courseInstanceId: string,
  retentionDays = 30,
): Promise<{
  assessments: AssessmentOverviewRow[];
  repeatPairs: RepeatPairRow[];
  chronicallyStruggling: ChronicallyStrugglingRow[];
  questionHealth: QuestionHealthRow[];
  cleanCodeLeaders: CleanCodeLeaderRow[];
  signalPrecision: SignalPrecisionRow[];
  storageStats: SnapshotStorageStats;
  termRiskRanking: TermStudentRiskRow[];
}> {
  const [
    rawAssessments,
    repeatPairs,
    chronicallyStruggling,
    questionHealth,
    cleanCodeLeaders,
    signalPrecision,
    storageStats,
    termRiskRanking,
  ] = await Promise.all([
    sqldb.queryRows(
      sql.select_assessment_integrity_overview,
      { course_instance_id: courseInstanceId },
      AssessmentOverviewDbSchema,
    ),
    sqldb.queryRows(
      sql.select_course_instance_repeat_pairs,
      { course_instance_id: courseInstanceId },
      RepeatPairRowSchema,
    ),
    sqldb.queryRows(
      sql.select_chronically_struggling_students,
      { course_instance_id: courseInstanceId },
      ChronicallyStrugglingRowSchema,
    ),
    sqldb.queryRows(
      sql.select_question_health_diagnostics,
      { course_instance_id: courseInstanceId },
      QuestionHealthRowSchema,
    ),
    sqldb.queryRows(
      sql.select_clean_code_leaderboard,
      { course_instance_id: courseInstanceId },
      CleanCodeLeaderRowSchema,
    ),
    sqldb.queryRows(
      sql.select_signal_precision_stats,
      { course_instance_id: courseInstanceId },
      SignalPrecisionRowSchema,
    ),
    sqldb.queryRow(
      sql.select_snapshot_storage_stats,
      { course_instance_id: courseInstanceId, retention_days: retentionDays },
      SnapshotStorageStatsSchema,
    ),
    sqldb.queryRows(
      sql.select_term_student_risk_ranking,
      { course_instance_id: courseInstanceId },
      TermStudentRiskRowSchema,
    ),
  ]);

  const assessments: AssessmentOverviewRow[] = rawAssessments.map((a) => ({
    ...a,
    last_run_at: a.last_run_at ? a.last_run_at.toISOString() : null,
  }));

  return {
    assessments,
    repeatPairs,
    chronicallyStruggling,
    questionHealth,
    cleanCodeLeaders,
    signalPrecision,
    storageStats,
    termRiskRanking,
  };
}

export function buildTermRiskRankingCsv({
  rows,
  blindMode = false,
}: {
  rows: TermStudentRiskRow[];
  blindMode?: boolean;
}): string {
  const blindMap = blindMode
    ? buildDeterministicBlindMap(rows.map((r) => r.user_id))
    : null;
  const header = [
    'رتبه',
    'نام دانشجو',
    'شناسه (UID)',
    'تخلف تاییدشده',
    'مشکوک/دعوت دفاع',
    'در انتظار بررسی',
    'تبرئه‌شده',
    'تکالیف پرچم‌خورده',
    'بیشینه ریسک',
    'مجموع ریسک',
    'هم‌تقلبی تکراری',
  ]
    .map(escapeCsvCellSafe)
    .join(',');

  const lines = rows.map((r, idx) => {
    const label = blindMap?.get(r.user_id);
    return [
      idx + 1,
      label ?? r.user_name ?? r.uid,
      label ?? r.uid,
      r.confirmed_count,
      r.suspicious_count,
      r.unreviewed_count,
      r.cleared_count,
      r.flagged_assessments,
      r.max_risk,
      r.sum_risk,
      r.repeat_pair_count,
    ]
      .map(escapeCsvCellSafe)
      .join(',');
  });

  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
}

export async function pruneHealthyIntermediateSnapshots(
  courseInstanceId: string,
  retentionDays = 30,
): Promise<number> {
  const deleted = await sqldb.queryRows(
    sql.prune_healthy_intermediate_snapshots,
    { course_instance_id: courseInstanceId, retention_days: retentionDays },
    z.object({ id: IdSchema }),
  );
  return deleted.length;
}
