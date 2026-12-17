import { spawn } from 'node:child_process';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { cache } from '@prairielearn/cache';
import { logger } from '@prairielearn/logger';
import * as sqldb from '@prairielearn/postgres';
import { DateFromISOString, IdSchema } from '@prairielearn/zod';

import { config } from './config.js';
import { buildDeterministicBlindMap, escapeCsvCellSafe } from './integrity-blind.shared.js';
import {
  type CollusionRoleEvidence,
  type PairRenameEvidence,
  type PatientZeroResult,
  computePatientZeroByCluster,
  detectCanaryFreeAiClusters,
  extractAllPythonFiles,
  inferCollusionRoles,
} from './integrity/collusion-heuristics.js';
import { evaluateVerifiedCraftEligibility } from './integrity/craft-eligibility.js';
import {
  SCORING_VERSION,
  type ScoringPreset,
  computeActiveSolveBaselineStats,
  computeStudentIntegrityScore,
  computeUnexplainedChars,
} from './integrity/scoring.js';
import {
  type ProcessDriftSample,
  aggregateBaselineProfiles,
  computeStylometryDrift,
  computeWithinStudentProcessDrift,
} from './integrity/stylometry-drift.js';
import {
  type QuestionConstructOverridesMap,
  QuestionConstructOverridesMapSchema,
  matchSyllabusViolations,
  resolveEffectiveDisallowedConstructs,
} from './integrity/syllabus-constructs.js';
import {
  type PasteEventVerdict,
  analyzeSnapshotEvolution,
  analyzeStructuralProcess,
  computeAppendOnlyRatio,
  evaluateLinearTranscription,
  extractActiveCodeLines,
  verifyPasteEventsAgainstSnapshots,
} from './integrity/telemetry-heuristics.js';
import { decodeUserWatermarks } from './integrity/watermark.js';
import { invalidateStudentGamificationCache } from './student-gamification.js';

const sql = sqldb.loadSqlEquiv(import.meta.url);
const ANALYZER_SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'integrity',
  'analyze_assessment.py',
);
const ALGO_VERSION = 2;
const BATCH_CHUNK_SIZE = 250;
const ORAL_DEFENSE_CACHE_MAX = 500;

export interface OralDefenseQuestionItem {
  file_name?: string;
  line: number;
  snippet?: string;
  question: string;
  expected_answer?: string;
}

export interface OralDefenseResult {
  submission_id: string;
  qid: string;
  uid: string;
  user_name: string | null;
  questions: OralDefenseQuestionItem[];
}

const oralDefenseCache = new Map<string, OralDefenseResult>();

const SubmittedFileSchema = z.object({
  name: z.string(),
  contents: z.string(),
});

const ScoringPresetSchema = z.enum([
  'standard_homework',
  'local_ide_allowed',
  'week1_short_code',
  'ai_assisted_allowed',
]);

const SignalReviewStatusSchema = z.enum([
  'unreviewed',
  'oral_invited',
  'suspicious',
  'confirmed',
  'cleared',
]);
export type SignalReviewStatus = z.infer<typeof SignalReviewStatusSchema>;

const CodeSubmissionRowSchema = z.object({
  question_id: IdSchema,
  qid: z.string(),
  question_title: z.string().nullable(),
  question_directory: z.string(),
  workspace_graded_files: z.array(z.string()).nullable(),
  user_id: IdSchema,
  uid: z.string(),
  user_name: z.string().nullable(),
  variant_id: IdSchema,
  workspace_id: IdSchema.nullable(),
  workspace_version: z.coerce.number().int().nullable(),
  submission_id: IdSchema,
  score: z.number().nullable(),
  number_attempts: z.number().int().default(1),
  submitted_at: DateFromISOString,
  first_best_submitted_at: DateFromISOString,
  variant_created_at: DateFromISOString,
  solve_seconds: z.number().int().nullable(),
  submitted_files: z.array(SubmittedFileSchema).nullable(),
});

const FailedHashRowSchema = z.object({
  question_id: IdSchema,
  user_id: IdSchema,
  error_hash: z.string(),
});

const TelemetrySummaryRowSchema = z.object({
  variant_id: IdSchema,
  workspace_id: IdSchema,
  total_pasted_chars: z.number().int(),
  max_single_paste_chars: z.number().int(),
  post_pass_pasted_chars: z.number().int().default(0),
  post_pass_max_single_paste: z.number().int().default(0),
  internal_pasted_chars: z.number().int().default(0),
  total_typed_chars: z.number().int(),
  total_backspaces: z.number().int(),
  total_undos: z.number().int().default(0),
  total_cursor_navs: z.number().int().default(0),
  total_pauses_5s: z.number().int().default(0),
  total_focus_losses: z.number().int().default(0),
  total_blur_typing_cycles: z.number().int().default(0),
  total_active_seconds: z.number().int().default(0),
  snapshot_count: z.number().int(),
  snapshot_max_chars: z.number().int().default(0),
  max_snapshot_jump: z.number().int().default(0),
  first_edit_at: DateFromISOString.nullable().default(null),
});

const PriorReviewedPairSchema = z.object({
  question_id: IdSchema,
  user_id_a: IdSchema,
  user_id_b: IdSchema,
  submission_id_a: IdSchema,
  submission_id_b: IdSchema,
  review_status: z.enum(['unreviewed', 'suspicious', 'confirmed', 'cleared']),
  reviewer_notes: z.string().nullable(),
  reviewed_by_user_id: IdSchema.nullable(),
  reviewed_at: DateFromISOString.nullable(),
});

const PriorReviewedSignalSchema = z.object({
  question_id: IdSchema,
  user_id: IdSchema,
  submission_id: IdSchema.nullable(),
  review_status: SignalReviewStatusSchema,
  reviewer_notes: z.string().nullable(),
  reviewed_by_user_id: IdSchema.nullable(),
  reviewed_at: DateFromISOString.nullable(),
});

const AiSignalSchema = z.object({
  code: z.string(),
  label: z.string(),
  severity: z.enum(['strong', 'medium', 'weak']).optional(),
  line: z.number().int().optional(),
});

const StylometrySchema = z.object({
  var_count: z.number().int().default(0),
  avg_var_len: z.number().default(0),
  naming_style: z.string().default('unknown'),
  comment_lines: z.number().int().default(0),
  code_lines: z.number().int().default(0),
  comment_density: z.number().default(0),
  comment_lang: z.string().default('none'),
  pep8_spacing_ratio: z.number().default(0),
  quote_style: z.string().default('none'),
  string_format_style: z.string().default('none'),
  blank_line_ratio: z.number().default(0),
  input_idiom: z.string().default('other'),
  cyclomatic_complexity: z.number().int().default(0),
  max_nesting_depth: z.number().int().default(0),
  func_count: z.number().int().default(0),
  early_return_ratio: z.number().default(0),
  ast_node_count: z.number().int().default(0),
  construct_codes: z.array(z.string()).default([]),
});
export type StylometryMetrics = z.infer<typeof StylometrySchema>;

const StrategyClusterSchema = z.object({
  label: z.string(),
  count: z.number().int(),
  pct: z.number().int(),
});
export type StrategyCluster = z.infer<typeof StrategyClusterSchema>;

const CrossTermMatchSchema = z.object({
  similarity: z.number(),
  course_instance_name: z.string(),
  assessment_tid: z.string(),
  uid: z.string(),
  is_self_match: z.boolean().default(false),
});
export type CrossTermMatch = z.infer<typeof CrossTermMatchSchema>;

const MassConvergenceAlertSchema = z.object({
  question_id: IdSchema,
  converged_count: z.number().int(),
  total_count: z.number().int(),
  converged_pct: z.number().int(),
  dropped_fp_count: z.number().int(),
  median_ast_tokens: z.number().int(),
  largest_identical_group: z.number().int(),
});
export type MassConvergenceAlert = z.infer<typeof MassConvergenceAlertSchema>;

const PairRenameEvidenceSchema = z.object({
  bijection_consistency: z.number(),
  aligned_stmts: z.number().int(),
  renamed_var_count: z.number().int(),
  rename_map_sample: z.array(z.tuple([z.string(), z.string()])),
  preserved_rare_vars: z.array(z.string()),
  shared_fossil_count: z.number().int(),
  fossil_labels_fa: z.array(z.string()),
});

const PythonAnalyzerOutputSchema = z.object({
  algo_version: z.number().int().default(2),
  pairs: z.array(
    z.object({
      question_id: IdSchema,
      user_id_a: IdSchema,
      user_id_b: IdSchema,
      submission_id_a: IdSchema,
      submission_id_b: IdSchema,
      ast_similarity: z.number(),
      containment: z.number(),
      shared_fp_count: z.number().int().default(0),
      is_suppressed: z.boolean().default(false),
      cluster_id: z.number().int().nullable(),
      shared_bug_signal: z.boolean(),
      time_gap_seconds: z.number().int().nullable(),
      matched_lines: z.object({
        a: z.array(z.number().int()),
        b: z.array(z.number().int()),
        by_file: z
          .object({
            a: z.record(z.string(), z.array(z.number().int())),
            b: z.record(z.string(), z.array(z.number().int())),
          })
          .optional(),
        rename_evidence: PairRenameEvidenceSchema.optional(),
      }),
    }),
  ),
  ai_signals: z.record(z.string(), z.record(z.string(), z.array(AiSignalSchema))),
  stylometry: z.record(z.string(), z.record(z.string(), StylometrySchema)).default({}),
  canary_sims: z
    .record(
      z.string(),
      z.record(
        z.string(),
        z.object({
          solution_similarity: z.number(),
          ai_canary_similarity: z.number(),
          matched_canary_name: z.string().nullable().default(null),
          solution_id_jaccard: z.number().default(0),
          canary_id_jaccard: z.number().default(0),
        }),
      ),
    )
    .default({}),
  strategies: z.record(z.string(), z.array(StrategyClusterSchema)).default({}),
  submission_fps: z
    .record(
      z.string(),
      z.record(
        z.string(),
        z.object({
          hashes: z.array(z.string()),
          fp_count: z.number().int(),
        }),
      ),
    )
    .default({}),
  cross_term_matches: z.record(z.string(), z.record(z.string(), CrossTermMatchSchema)).default({}),
  mass_convergence_alerts: z.array(MassConvergenceAlertSchema).default([]),
  stats: z
    .object({
      dropped_common_fps: z.number().int().default(0),
      skipped_short_submissions: z.number().int().default(0),
      suppressed_pairs: z.number().int().default(0),
    })
    .default({ dropped_common_fps: 0, skipped_short_submissions: 0, suppressed_pairs: 0 }),
});

export type IntegrityRunTriggerSource = 'manual' | 'auto_cron' | 'post_deadline' | 'debounce';

export const IntegrityRunSchema = z.object({
  id: IdSchema,
  assessment_id: IdSchema,
  status: z.enum(['running', 'completed', 'failed']),
  trigger_source: z.enum(['manual', 'auto_cron', 'post_deadline', 'debounce']).default('manual'),
  threshold_pct: z.number(),
  summary_json: z.record(z.string(), z.unknown()),
  created_at: DateFromISOString,
  completed_at: DateFromISOString.nullable().default(null),
});

export const StudentSignalRowSchema = z.object({
  id: IdSchema,
  question_id: IdSchema,
  qid: z.string(),
  question_title: z.string().nullable(),
  user_id: IdSchema,
  uid: z.string(),
  user_name: z.string().nullable(),
  variant_id: IdSchema.nullable(),
  workspace_id: IdSchema.nullable(),
  submission_id: IdSchema.nullable(),
  risk_score: z.number().int(),
  raw_risk_score: z.number().int().default(0),
  submission_score: z.number().nullable().default(null),
  max_similarity: z.number(),
  total_pasted_chars: z.number().int(),
  max_single_paste_chars: z.number().int(),
  total_typed_chars: z.number().int(),
  snapshot_count: z.number().int(),
  terminal_runs: z.number().int().default(0),
  terminal_suspicious_cmds: z.number().int().default(0),
  unexplained_chars: z.number().int().default(0),
  solve_seconds: z.number().int().nullable(),
  active_solve_seconds: z.number().int().nullable().default(null),
  data_coverage: z.enum(['full', 'partial', 'code_only']).default('code_only'),
  drift_score: z.number().int().default(0),
  solution_similarity: z.number().default(0),
  ai_canary_similarity: z.number().default(0),
  cross_term_similarity: z.number().default(0),
  cross_term_match_json: CrossTermMatchSchema.nullable().default(null),
  foreign_watermark_uids: z.array(z.string()).default([]),
  process_metrics_json: z.record(z.string(), z.unknown()).default({}),
  stylometry_json: StylometrySchema.default({
    var_count: 0,
    avg_var_len: 0,
    naming_style: 'unknown',
    comment_lines: 0,
    code_lines: 0,
    comment_density: 0,
    comment_lang: 'none',
    pep8_spacing_ratio: 0,
    quote_style: 'none',
    string_format_style: 'none',
    blank_line_ratio: 0,
    input_idiom: 'other',
    cyclomatic_complexity: 0,
    max_nesting_depth: 0,
    func_count: 0,
    early_return_ratio: 0,
    ast_node_count: 0,
    construct_codes: [],
  }),
  ai_signals_json: z.array(AiSignalSchema),
  reasons_json: z.array(z.string()),
  craft_verified: z.boolean().default(false),
  craft_ineligible_reason: z.string().nullable().default(null),
  review_status: SignalReviewStatusSchema.default('unreviewed'),
  review_stale: z.boolean().default(false),
  reviewer_notes: z.string().nullable().default(null),
  reviewed_by_name: z.string().nullable().default(null),
  reviewed_at: DateFromISOString.nullable().default(null),
});
export type StudentSignalRow = z.infer<typeof StudentSignalRowSchema>;

const SimilarityPairDbRowSchema = z.object({
  id: IdSchema,
  question_id: IdSchema,
  qid: z.string(),
  question_title: z.string().nullable(),
  user_id_a: IdSchema,
  uid_a: z.string(),
  name_a: z.string().nullable(),
  user_id_b: IdSchema,
  uid_b: z.string(),
  name_b: z.string().nullable(),
  submission_id_a: IdSchema,
  submission_id_b: IdSchema,
  submitted_at_a: DateFromISOString,
  submitted_at_b: DateFromISOString,
  ast_similarity: z.number(),
  containment: z.number(),
  shared_fp_count: z.number().int().default(0),
  is_suppressed: z.boolean().default(false),
  cluster_id: z.number().int().nullable(),
  shared_bug_signal: z.boolean(),
  time_gap_seconds: z.number().int().nullable(),
  matched_lines_json: z.object({
    a: z.array(z.number().int()).default([]),
    b: z.array(z.number().int()).default([]),
    by_file: z
      .object({
        a: z.record(z.string(), z.array(z.number().int())),
        b: z.record(z.string(), z.array(z.number().int())),
      })
      .optional(),
    rename_evidence: PairRenameEvidenceSchema.optional(),
  }),
  review_status: z.enum(['unreviewed', 'suspicious', 'confirmed', 'cleared']),
  review_stale: z.boolean().default(false),
  reviewer_notes: z.string().nullable(),
  reviewed_by_name: z.string().nullable().default(null),
  reviewed_at: DateFromISOString.nullable().default(null),
});

export interface SimilarityPairRow {
  id: string;
  question_id: string;
  qid: string;
  question_title: string | null;
  user_id_a: string;
  uid_a: string;
  name_a: string | null;
  user_id_b: string;
  uid_b: string;
  name_b: string | null;
  submission_id_a: string;
  submission_id_b: string;
  submitted_at_a: string;
  submitted_at_b: string;
  ast_similarity: number;
  containment: number;
  shared_fp_count: number;
  is_suppressed: boolean;
  cluster_id: number | null;
  shared_bug_signal: boolean;
  time_gap_seconds: number | null;
  matched_lines_json: {
    a: number[];
    b: number[];
    by_file?: { a: Record<string, number[]>; b: Record<string, number[]> };
    rename_evidence?: PairRenameEvidence;
  };
  review_status: 'unreviewed' | 'suspicious' | 'confirmed' | 'cleared';
  review_stale: boolean;
  reviewer_notes: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
}

export const ErrorHeatmapRowSchema = z.object({
  question_id: IdSchema,
  qid: z.string(),
  question_title: z.string().nullable(),
  total_students: z.number().int(),
  passed_students: z.number().int(),
  avg_attempts: z.number(),
  median_duration_sec: z.number().int(),
  top_errors: z.array(
    z.object({
      kind: z.string(),
      count: z.number().int(),
      affected_students: z.number().int().optional(),
    }),
  ),
});
export type ErrorHeatmapRow = z.infer<typeof ErrorHeatmapRowSchema>;

export const TestCaseBreakdownRowSchema = z.object({
  question_id: IdSchema,
  qid: z.string(),
  test_name: z.string(),
  total_runs: z.number().int(),
  fail_count: z.number().int(),
  distinct_failing_students: z.number().int().default(0),
});
export type TestCaseBreakdownRow = z.infer<typeof TestCaseBreakdownRowSchema>;

export const StrugglingStudentRowSchema = z.object({
  user_id: IdSchema,
  uid: z.string(),
  user_name: z.string().nullable(),
  question_id: IdSchema,
  qid: z.string(),
  question_title: z.string().nullable(),
  number_attempts: z.number().int(),
  highest_score: z.number(),
  duration_sec: z.number().int().nullable(),
  workspace_id: IdSchema.nullable(),
});
export type StrugglingStudentRow = z.infer<typeof StrugglingStudentRowSchema>;

export const RepeatPairRowSchema = z.object({
  user_id_a: IdSchema,
  uid_a: z.string(),
  name_a: z.string().nullable(),
  user_id_b: IdSchema,
  uid_b: z.string(),
  name_b: z.string().nullable(),
  assessment_count: z.number().int(),
  avg_similarity: z.number(),
  confirmed_count: z.number().int().default(0),
  suspicious_count: z.number().int().default(0),
  total_question_pairs: z.number().int().default(0),
  assessment_tids: z.array(z.string()),
});
export type RepeatPairRow = z.infer<typeof RepeatPairRowSchema>;

export type PatientZeroInfo = PatientZeroResult;

const SubmissionHourTimelineDbRowSchema = z.object({
  hour_bucket: DateFromISOString,
  total_submissions: z.number().int(),
  passed_submissions: z.number().int(),
  due_date: DateFromISOString.nullable().default(null),
});

export interface SubmissionHourTimelineRow {
  hour_bucket: string;
  total_submissions: number;
  passed_submissions: number;
  due_date?: string | null;
}

const WhitelistedPairDbRowSchema = z.object({
  id: IdSchema,
  user_id_a: IdSchema,
  uid_a: z.string(),
  name_a: z.string().nullable(),
  user_id_b: IdSchema,
  uid_b: z.string(),
  name_b: z.string().nullable(),
  assessment_id: IdSchema.nullable().default(null),
  scope: z.enum(['assessment', 'course_instance']).default('course_instance'),
  reason: z.string().nullable(),
  created_by_name: z.string().nullable().default(null),
  created_at: DateFromISOString,
});

export interface WhitelistedPairRow {
  id: string;
  user_id_a: string;
  uid_a: string;
  name_a: string | null;
  user_id_b: string;
  uid_b: string;
  name_b: string | null;
  assessment_id: string | null;
  scope: 'assessment' | 'course_instance';
  reason: string | null;
  created_by_name: string | null;
  created_at: string;
}

const AuditLogDbRowSchema = z.object({
  id: z.string(),
  entity_type: z.enum(['pair', 'signal']),
  entity_id: z.string(),
  question_id: z.string(),
  user_id_a: z.string(),
  user_id_b: z.string().nullable(),
  previous_status: z.string().nullable(),
  new_status: z.string(),
  previous_notes: z.string().nullable(),
  new_notes: z.string().nullable(),
  changed_by_name: z.string(),
  created_at: DateFromISOString,
});

export interface IntegrityAuditLogRow {
  id: string;
  entity_type: 'pair' | 'signal';
  entity_id: string;
  question_id: string;
  user_id_a: string;
  user_id_b: string | null;
  previous_status: string | null;
  new_status: string;
  previous_notes: string | null;
  new_notes: string | null;
  changed_by_name: string;
  created_at: string;
}

const AssessmentCleanCodeKudosDbRowSchema = z.object({
  submission_id: z.string(),
  student_user_id: z.string(),
  kudos_type: z.enum(['clean_code', 'creative_solution']).default('clean_code'),
  note: z.string().nullable(),
  created_at: DateFromISOString,
  awarded_by_name: z.string().nullable(),
});

export interface AssessmentCleanCodeKudosRow {
  submission_id: string;
  student_user_id: string;
  kudos_type: 'clean_code' | 'creative_solution';
  note: string | null;
  created_at: string;
  awarded_by_name: string | null;
}

export interface QuestionReferenceRow {
  id: string;
  question_id: string;
  qid: string;
  kind: 'solution' | 'ai_canary';
  label: string;
  code_text: string;
  updated_at: string;
}

export interface AssessmentQuestionOption {
  question_id: string;
  qid: string;
  question_title: string | null;
}

export const StudentStylometryHistoryRowSchema = z.object({
  assessment_tid: z.string(),
  assessment_title: z.string().nullable(),
  is_baseline: z.boolean().default(false),
  qid: z.string(),
  risk_score: z.number().int(),
  max_similarity: z.number(),
  total_pasted_chars: z.number().int(),
  total_typed_chars: z.number().int(),
  unexplained_chars: z.number().int().default(0),
  snapshot_count: z.number().int(),
  terminal_runs: z.number().int(),
  active_solve_seconds: z.number().int().nullable().default(null),
  drift_score: z.number().int().default(0),
  review_status: SignalReviewStatusSchema.default('unreviewed'),
  stylometry_json: StylometrySchema.default({
    var_count: 0,
    avg_var_len: 0,
    naming_style: 'unknown',
    comment_lines: 0,
    code_lines: 0,
    comment_density: 0,
    comment_lang: 'none',
    pep8_spacing_ratio: 0,
    quote_style: 'none',
    string_format_style: 'none',
    blank_line_ratio: 0,
    input_idiom: 'other',
    cyclomatic_complexity: 0,
    max_nesting_depth: 0,
    func_count: 0,
    early_return_ratio: 0,
    ast_node_count: 0,
    construct_codes: [],
  }),
  ai_signals_json: z.array(AiSignalSchema).default([]),
});
export type StudentStylometryHistoryRow = z.infer<typeof StudentStylometryHistoryRowSchema>;

export const WorkspaceSnapshotRowSchema = z.object({
  id: IdSchema,
  workspace_version: z.number().int().default(1),
  file_name: z.string(),
  content_text: z.string(),
  char_count: z.number().int(),
  line_count: z.number().int(),
  char_delta: z.number().int(),
  line_delta: z.number().int(),
  is_submit: z.boolean().default(false),
  trigger_source: z.string(),
  created_at: DateFromISOString,
});
export type WorkspaceSnapshotRow = z.infer<typeof WorkspaceSnapshotRowSchema>;

export const WorkspaceTelemetryRowSchema = z.object({
  id: IdSchema,
  event_type: z.string(),
  source_area: z.string().default('editor'),
  pasted_chars: z.number().int(),
  pasted_lines: z.number().int(),
  typed_chars: z.number().int(),
  active_seconds: z.number().int(),
  created_at: DateFromISOString,
});
export type WorkspaceTelemetryRow = z.infer<typeof WorkspaceTelemetryRowSchema>;

function canonicalPairKey(a: string, b: string): string {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) {
    return na <= nb ? `${a}:${b}` : `${b}:${a}`;
  }
  return a <= b ? `${a}:${b}` : `${b}:${a}`;
}

function invokePythonScript<T>(
  args: string[],
  payload: unknown,
  schema: z.ZodType<T>,
  options: { timeoutMs?: number; maxStdoutBytes?: number; maxStderrBytes?: number } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxStdoutBytes = options.maxStdoutBytes ?? 50 * 1024 * 1024;
  const maxStderrBytes = options.maxStderrBytes ?? 256 * 1024;

  return new Promise((resolve, reject) => {
    const child = spawn('python3', [ANALYZER_SCRIPT, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let settled = false;
    const finish = (err: Error | null, val?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (err) reject(err);
      else resolve(val as T);
    };

    let killTimer: NodeJS.Timeout | null = null;
    const terminateChild = (reason: string) => {
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 3000);
      finish(new Error(reason));
    };

    const timer = setTimeout(() => {
      terminateChild(`Python integrity script timed out after ${timeoutMs}ms`);
    }, timeoutMs);

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdoutBytes) {
        terminateChild(`Python integrity output exceeded ${maxStdoutBytes} bytes`);
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes < maxStderrBytes) {
        stderrChunks.push(chunk.subarray(0, maxStderrBytes - stderrBytes));
        stderrBytes += chunk.length;
      }
    });

    child.stdin.on('error', () => {
      // Ignore EPIPE when child exits early
    });

    child.on('error', (err) => finish(err));

    child.on('close', (code) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code !== 0) {
        finish(
          new Error(`Python integrity script exited with code ${code}: ${stderr.slice(0, 500)}`),
        );
        return;
      }
      try {
        finish(null, schema.parse(JSON.parse(stdout)));
      } catch (err) {
        finish(new Error(`Failed to parse Python integrity output: ${String(err)}`));
      }
    });

    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

async function readTerminalTelemetryForWorkspace(
  workspaceId: string | null,
  workspaceVersion: number | null,
): Promise<{ terminalRuns: number; suspiciousCmds: number }> {
  if (!workspaceId || workspaceVersion == null) return { terminalRuns: 0, suspiciousCmds: 0 };
  const baseDir = path.join(
    config.workspaceHomeDirRoot,
    `workspace-${workspaceId}-${workspaceVersion}`,
    'current',
  );
  const countLines = async (fileName: string) => {
    try {
      const txt = await fsPromises.readFile(path.join(baseDir, fileName), 'utf8');
      return txt
        .split(/\r\n|\r|\n/)
        .map((l) => l.trim())
        .filter(Boolean).length;
    } catch {
      return 0;
    }
  };
  const [terminalRuns, suspiciousCmds] = await Promise.all([
    countLines('.pl_term_runs'),
    countLines('.pl_term_flags'),
  ]);
  return { terminalRuns, suspiciousCmds };
}

async function loadQuestionStarterFiles(
  coursePath: string,
  questionDirectory: string,
  workspaceGradedFiles: string[] | null,
): Promise<{ starterCodes: string[]; primaryStarterCharCount: number }> {
  const questionDir = path.join(coursePath, 'questions', questionDirectory);
  const testsDir = path.join(questionDir, 'tests');
  const workspaceDir = path.join(questionDir, 'workspace');
  const templateDir = path.join(questionDir, 'workspaceTemplates');

  const starterCodes: string[] = [];
  let primaryStarterCharCount = 0;

  const tryRead = async (filePath: string, isPrimaryCandidate = false) => {
    try {
      const content = await fsPromises.readFile(filePath, 'utf8');
      if (content.trim()) {
        starterCodes.push(content);
      }
      if (isPrimaryCandidate && primaryStarterCharCount === 0) {
        primaryStarterCharCount = content.length;
      }
    } catch {
      // Optional file does not exist.
    }
  };

  await tryRead(path.join(testsDir, 'initial_code.py'), false);

  const gradedPy = (workspaceGradedFiles ?? []).filter((f) => f.endsWith('.py'));
  const seenWsFiles = new Set<string>();
  for (const rel of gradedPy) {
    const resolved = path.resolve(workspaceDir, rel);
    if (!resolved.startsWith(`${path.resolve(workspaceDir)}${path.sep}`)) continue;
    seenWsFiles.add(resolved);
    await tryRead(resolved, true);
  }

  try {
    const wsEntries = await fsPromises.readdir(workspaceDir);
    for (const name of wsEntries.filter((f) => f.endsWith('.py')).slice(0, 5)) {
      const resolved = path.resolve(workspaceDir, name);
      if (seenWsFiles.has(resolved)) continue;
      seenWsFiles.add(resolved);
      await tryRead(resolved, name === 'vscode_solution.py' || primaryStarterCharCount === 0);
    }
  } catch {
    // Optional workspace/ folder does not exist.
  }

  try {
    const tmplEntries = await fsPromises.readdir(templateDir);
    for (const name of tmplEntries.filter((f) => /\.py(\.mustache)?$/i.test(f)).slice(0, 5)) {
      const raw = await fsPromises.readFile(path.join(templateDir, name), 'utf8');
      const cleaned = raw.replaceAll(/\{\{[^}]*\}\}/g, '0');
      if (cleaned.trim()) starterCodes.push(cleaned);
      if (primaryStarterCharCount === 0) primaryStarterCharCount = cleaned.length;
    }
  } catch {
    // Optional workspaceTemplates/ folder does not exist.
  }

  return {
    starterCodes,
    primaryStarterCharCount: primaryStarterCharCount > 0 ? primaryStarterCharCount + 32 : 0,
  };
}

async function loadDiskReferencesForQuestion(
  coursePath: string,
  questionDirectory: string,
): Promise<{ label: string; kind: 'solution' | 'ai_canary'; file_name: string; code: string }[]> {
  const testsDir = path.join(coursePath, 'questions', questionDirectory, 'tests');
  const refs: { label: string; kind: 'solution' | 'ai_canary'; file_name: string; code: string }[] =
    [];

  try {
    const solCode = await fsPromises.readFile(path.join(testsDir, 'solution.py'), 'utf8');
    if (solCode.trim()) {
      refs.push({
        label: 'راه‌حل مرجع استاد (solution.py)',
        kind: 'solution',
        file_name: 'tests/solution.py',
        code: solCode,
      });
    }
  } catch {
    // Optional solution.py
  }

  try {
    const canaryDir = path.join(testsDir, 'ai_canaries');
    const entries = await fsPromises.readdir(canaryDir);
    for (const name of entries.filter((f) => f.endsWith('.py')).slice(0, 10)) {
      const code = await fsPromises.readFile(path.join(canaryDir, name), 'utf8');
      if (code.trim()) {
        refs.push({
          label: `قناری AI (${name})`,
          kind: 'ai_canary',
          file_name: `tests/ai_canaries/${name}`,
          code,
        });
      }
    }
  } catch {
    // Optional tests/ai_canaries/
  }

  return refs;
}

async function executeAssessmentIntegrityRun({
  runId,
  assessmentId,
  coursePath,
  thresholdPct,
  maxDfRatio,
  triggerSource = 'manual',
}: {
  runId: string;
  assessmentId: string;
  coursePath: string;
  thresholdPct: number;
  maxDfRatio: number;
  triggerSource?: IntegrityRunTriggerSource;
}): Promise<{ carriedOverReviews: number; staleReviews: number }> {
  const [
    moduleRow,
    submissions,
    failedHashes,
    telemetryRows,
    priorReviewedPairs,
    priorReviewedSignals,
    whitelistedPairs,
    officialGroupPairs,
    externalPasteRows,
    snapshotTextRows,
  ] = await Promise.all([
    sqldb.queryOptionalRow(
      sql.select_assessment_module_name,
      { assessment_id: assessmentId },
      z.object({
        module_name: z.string().nullable(),
        module_number: z.number().int().nullable(),
        course_instance_id: IdSchema,
        course_id: IdSchema,
        course_path: z.string(),
        is_baseline: z.boolean().default(false),
        scoring_preset: ScoringPresetSchema.default('standard_homework'),
        auto_analysis_enabled: z.boolean().default(true),
        require_verified_craft_for_crowns: z.boolean().default(true),
        allowed_constructs_json: z.array(z.string()).default([]),
        disallowed_constructs_json: z.array(z.string()).default([]),
        question_construct_overrides_json: QuestionConstructOverridesMapSchema.default({}),
      }),
    ),
    sqldb.queryRows(
      sql.select_assessment_code_submissions,
      { assessment_id: assessmentId },
      CodeSubmissionRowSchema,
    ),
    sqldb.queryRows(
      sql.select_failed_submission_hashes,
      { assessment_id: assessmentId },
      FailedHashRowSchema,
    ),
    sqldb.queryRows(
      sql.select_workspace_telemetry_summary,
      { assessment_id: assessmentId },
      TelemetrySummaryRowSchema,
    ),
    sqldb.queryRows(
      sql.select_prior_reviewed_pairs,
      { assessment_id: assessmentId },
      PriorReviewedPairSchema,
    ),
    sqldb.queryRows(
      sql.select_prior_reviewed_signals,
      { assessment_id: assessmentId },
      PriorReviewedSignalSchema,
    ),
    sqldb.queryRows(
      sql.select_whitelisted_pairs,
      { assessment_id: assessmentId },
      WhitelistedPairDbRowSchema,
    ),
    sqldb.queryRows(
      sql.select_official_group_member_pairs,
      { assessment_id: assessmentId },
      z.object({ user_id_a: IdSchema, user_id_b: IdSchema }),
    ),
    sqldb.queryRows(
      sql.select_assessment_external_paste_events,
      { assessment_id: assessmentId },
      z.object({
        id: IdSchema,
        variant_id: IdSchema,
        source_area: z.string().default('editor'),
        pasted_chars: z.number().int(),
        created_at: DateFromISOString,
      }),
    ),
    sqldb.queryRows(
      sql.select_assessment_snapshot_texts_for_append_check,
      { assessment_id: assessmentId },
      z.object({
        variant_id: IdSchema,
        file_name: z.string(),
        content_text: z.string(),
        is_submit: z.boolean().default(false),
        created_at: DateFromISOString,
      }),
    ),
  ]);

  const externalPastesByVariant = new Map<
    string,
    { id: string; source_area: string; pasted_chars: number; created_at_ms: number }[]
  >();
  for (const row of externalPasteRows) {
    const arr = externalPastesByVariant.get(row.variant_id) ?? [];
    arr.push({
      id: row.id,
      source_area: row.source_area,
      pasted_chars: row.pasted_chars,
      created_at_ms: row.created_at.getTime(),
    });
    externalPastesByVariant.set(row.variant_id, arr);
  }

  const snapshotsByVariantFile = new Map<
    string,
    Map<string, { content: string; createdAtMs: number; isSubmit: boolean }[]>
  >();
  for (const row of snapshotTextRows) {
    let byFile = snapshotsByVariantFile.get(row.variant_id);
    if (!byFile) {
      byFile = new Map();
      snapshotsByVariantFile.set(row.variant_id, byFile);
    }
    const arr = byFile.get(row.file_name) ?? [];
    arr.push({
      content: row.content_text,
      createdAtMs: row.created_at.getTime(),
      isSubmit: row.is_submit,
    });
    byFile.set(row.file_name, arr);
  }

  const questionIds = [...new Set(submissions.map((s) => s.question_id))];
  const BaselineSampleDbSchema = z.object({
    user_id: IdSchema,
    stylometry_json: StylometrySchema.default({
      var_count: 0,
      avg_var_len: 0,
      naming_style: 'unknown',
      comment_lines: 0,
      code_lines: 0,
      comment_density: 0,
      comment_lang: 'none',
      pep8_spacing_ratio: 0,
      quote_style: 'none',
      string_format_style: 'none',
      blank_line_ratio: 0,
      input_idiom: 'other',
      cyclomatic_complexity: 0,
      max_nesting_depth: 0,
      func_count: 0,
      early_return_ratio: 0,
      ast_node_count: 0,
      construct_codes: [],
    }),
    active_solve_seconds: z.number().int().nullable().default(null),
    solve_seconds: z.number().int().nullable().default(null),
    process_metrics_json: z.record(z.string(), z.unknown()).default({}),
  });

  const [
    baselineRows,
    cleanHistoryRows,
    experienceFlagRows,
    dbRefRows,
    archivedFpRows,
    legacyArchiveRow,
  ] =
    moduleRow && questionIds.length > 0
      ? await Promise.all([
          moduleRow.is_baseline
            ? Promise.resolve([])
            : sqldb.queryRows(
                sql.select_student_baseline_profiles,
                {
                  course_instance_id: moduleRow.course_instance_id,
                  assessment_id: assessmentId,
                },
                BaselineSampleDbSchema,
              ),
          moduleRow.is_baseline
            ? Promise.resolve([])
            : sqldb.queryRows(
                sql.select_student_clean_history_profiles,
                {
                  course_instance_id: moduleRow.course_instance_id,
                  assessment_id: assessmentId,
                },
                BaselineSampleDbSchema,
              ),
          sqldb.queryRows(
            sql.select_student_experience_flags,
            { course_instance_id: moduleRow.course_instance_id },
            z.object({
              user_id: IdSchema,
              prior_python_experience: z.boolean(),
              note: z.string().nullable(),
            }),
          ),
          sqldb.queryRows(
            sql.select_question_references_for_assessment,
            { course_id: moduleRow.course_id, question_ids: questionIds },
            z.object({
              id: IdSchema,
              question_id: IdSchema,
              qid: z.string(),
              kind: z.enum(['solution', 'ai_canary']),
              label: z.string(),
              code_text: z.string(),
              updated_at: DateFromISOString,
            }),
          ),
          sqldb.queryRows(
            sql.select_archived_question_fingerprints,
            {
              course_id: moduleRow.course_id,
              course_instance_id: moduleRow.course_instance_id,
              question_ids: questionIds,
              algo_version: ALGO_VERSION,
            },
            z.object({
              question_id: IdSchema,
              course_instance_name: z.string(),
              assessment_tid: z.string(),
              user_id: IdSchema,
              uid: z.string(),
              fp_hashes: z.array(z.string()).default([]),
              fp_count: z.number().int().default(0),
            }),
          ),
          sqldb.queryRow(
            sql.count_legacy_archived_fingerprints,
            {
              course_id: moduleRow.course_id,
              course_instance_id: moduleRow.course_instance_id,
              question_ids: questionIds,
              algo_version: ALGO_VERSION,
            },
            z.object({ legacy_count: z.number().int() }),
          ),
        ])
      : [[], [], [], [], [], { legacy_count: 0 }];

  const baselineByUser = aggregateBaselineProfiles(baselineRows);
  const cleanHistoryByUser = aggregateBaselineProfiles(cleanHistoryRows);
  const experiencedUsers = new Set(
    experienceFlagRows.filter((r) => r.prior_python_experience).map((r) => r.user_id),
  );

  const dbRefsByQuestion = new Map<
    string,
    { label: string; kind: 'solution' | 'ai_canary'; code: string }[]
  >();
  for (const r of dbRefRows) {
    const arr = dbRefsByQuestion.get(r.question_id) ?? [];
    arr.push({ label: r.label, kind: r.kind, code: r.code_text });
    dbRefsByQuestion.set(r.question_id, arr);
  }

  const archivedByQuestion = new Map<
    string,
    {
      course_instance_name: string;
      assessment_tid: string;
      user_id: string;
      uid: string;
      fp_hashes: string[];
      fp_count: number;
    }[]
  >();
  for (const row of archivedFpRows) {
    const arr = archivedByQuestion.get(row.question_id) ?? [];
    arr.push({
      course_instance_name: row.course_instance_name,
      assessment_tid: row.assessment_tid,
      user_id: row.user_id,
      uid: row.uid,
      fp_hashes: row.fp_hashes,
      fp_count: row.fp_count,
    });
    archivedByQuestion.set(row.question_id, arr);
  }

  const priorReviewByKey = new Map(
    priorReviewedPairs.map((r) => [
      `${r.question_id}:${canonicalPairKey(r.user_id_a, r.user_id_b)}`,
      r,
    ]),
  );
  const priorSignalReviewByKey = new Map(
    priorReviewedSignals.map((r) => [`${r.question_id}:${r.user_id}`, r]),
  );
  const officialGroupPairKeySet = new Set(
    officialGroupPairs.map((gp) => canonicalPairKey(gp.user_id_a, gp.user_id_b)),
  );
  const whitelistedPairKeys = new Set([
    ...whitelistedPairs.map((wp) => canonicalPairKey(wp.user_id_a, wp.user_id_b)),
    ...officialGroupPairKeySet,
  ]);

  const failedHashMap = new Map<string, string[]>();
  for (const row of failedHashes) {
    const key = `${row.question_id}:${row.user_id}`;
    const list = failedHashMap.get(key) ?? [];
    list.push(row.error_hash);
    failedHashMap.set(key, list);
  }

  const telemetryByVariant = new Map(telemetryRows.map((r) => [r.variant_id, r]));

  // Pre-extract multi-file Python code per submission
  const extractedFilesBySubId = new Map<string, { name: string; code: string }[]>();
  for (const sub of submissions) {
    extractedFilesBySubId.set(
      sub.submission_id,
      extractAllPythonFiles(sub.submitted_files, sub.workspace_graded_files),
    );
  }

  // Group submissions by question
  const byQuestion = new Map<string, z.infer<typeof CodeSubmissionRowSchema>[]>();
  for (const sub of submissions) {
    const list = byQuestion.get(sub.question_id) ?? [];
    list.push(sub);
    byQuestion.set(sub.question_id, list);
  }

  // Compute active_solve_seconds per submission & cohort stats per question (passed only)
  const activeSolveBySubId = new Map<string, number | null>();
  const cohortActiveStatsByQuestion = new Map<
    string,
    ReturnType<typeof computeActiveSolveBaselineStats> & {
      medianTypedChars: number;
      medianSnapshots: number;
    }
  >();

  for (const [questionId, qSubs] of byQuestion.entries()) {
    const passedActiveSecs: number[] = [];
    const passedTypedChars: number[] = [];
    const passedSnapshots: number[] = [];
    for (const sub of qSubs) {
      const tel = telemetryByVariant.get(sub.variant_id);
      let activeSec: number | null = null;
      if (sub.workspace_id != null && tel) {
        const firstEditMs = tel.first_edit_at?.getTime() ?? null;
        const firstBestMs = sub.first_best_submitted_at.getTime();
        const spanSec =
          firstEditMs != null && firstBestMs >= firstEditMs
            ? Math.min(21_600, Math.round((firstBestMs - firstEditMs) / 1000))
            : null;
        if (tel.total_active_seconds > 0) {
          activeSec =
            spanSec != null && spanSec > 0
              ? Math.min(tel.total_active_seconds, Math.max(spanSec, 30))
              : tel.total_active_seconds;
        } else if (spanSec != null && spanSec > 0) {
          activeSec = spanSec;
        }
      }
      activeSolveBySubId.set(sub.submission_id, activeSec);
      if ((sub.score ?? 0) >= 1 && activeSec != null && activeSec > 0) {
        passedActiveSecs.push(activeSec);
      }
      if ((sub.score ?? 0) >= 1 && tel && tel.snapshot_count > 0) {
        passedTypedChars.push(tel.total_typed_chars);
        passedSnapshots.push(tel.snapshot_count);
      }
    }
    const timeStats = computeActiveSolveBaselineStats(passedActiveSecs);
    const typedStats = computeActiveSolveBaselineStats(passedTypedChars);
    const snapStats = computeActiveSolveBaselineStats(passedSnapshots);
    cohortActiveStatsByQuestion.set(questionId, {
      ...timeStats,
      medianTypedChars: typedStats.median,
      medianSnapshots: snapStats.median,
    });
  }

  const analyzerQuestions = [];
  const starterCharCountByQuestion = new Map<string, number>();

  for (const [questionId, qSubs] of byQuestion.entries()) {
    const first = qSubs[0];
    const [{ starterCodes, primaryStarterCharCount }, diskRefs] = await Promise.all([
      loadQuestionStarterFiles(coursePath, first.question_directory, first.workspace_graded_files),
      loadDiskReferencesForQuestion(coursePath, first.question_directory),
    ]);
    starterCharCountByQuestion.set(questionId, primaryStarterCharCount);

    const dbRefs = dbRefsByQuestion.get(questionId) ?? [];
    const solutionCodes = [
      ...diskRefs
        .filter((r) => r.kind === 'solution')
        .map((r) => ({ label: r.label, code: r.code })),
      ...dbRefs.filter((r) => r.kind === 'solution').map((r) => ({ label: r.label, code: r.code })),
    ];
    const aiCanaryCodes = [
      ...diskRefs
        .filter((r) => r.kind === 'ai_canary')
        .map((r) => ({ label: r.label, code: r.code })),
      ...dbRefs
        .filter((r) => r.kind === 'ai_canary')
        .map((r) => ({ label: r.label, code: r.code })),
    ];

    // Build excluded_pairs for this question (whitelisted + non-stale cleared pairs)
    const subIdByUser = new Map(qSubs.map((s) => [s.user_id, s.submission_id]));
    const excludedPairs = new Set<string>(whitelistedPairKeys);
    for (const prior of priorReviewedPairs) {
      if (prior.question_id !== questionId || prior.review_status !== 'cleared') continue;
      const curA = subIdByUser.get(prior.user_id_a);
      const curB = subIdByUser.get(prior.user_id_b);
      if (curA === prior.submission_id_a && curB === prior.submission_id_b) {
        excludedPairs.add(canonicalPairKey(prior.user_id_a, prior.user_id_b));
      }
    }

    analyzerQuestions.push({
      question_id: questionId,
      starter_codes: starterCodes,
      solution_codes: solutionCodes,
      ai_canary_codes: aiCanaryCodes,
      excluded_pairs: [...excludedPairs],
      archived_submissions: archivedByQuestion.get(questionId) ?? [],
      submissions: qSubs.map((s) => {
        const pyFiles = extractedFilesBySubId.get(s.submission_id) ?? [];
        return {
          user_id: s.user_id,
          uid: s.uid,
          submission_id: s.submission_id,
          score: s.score ?? 0,
          submitted_at_ts: Math.floor(s.submitted_at.getTime() / 1000),
          first_best_submitted_at_ts: Math.floor(s.first_best_submitted_at.getTime() / 1000),
          files: pyFiles,
          code: pyFiles[0]?.code ?? '',
          failed_error_hashes: failedHashMap.get(`${questionId}:${s.user_id}`) ?? [],
        };
      }),
    });
  }

  const analysis = await invokePythonScript(
    [],
    {
      threshold: thresholdPct / 100,
      max_df_ratio: maxDfRatio,
      module_name: moduleRow?.module_name ?? null,
      module_number: moduleRow?.module_number ?? null,
      allowed_constructs: moduleRow?.allowed_constructs_json ?? [],
      disallowed_constructs: moduleRow?.disallowed_constructs_json ?? [],
      question_construct_overrides: moduleRow?.question_construct_overrides_json ?? {},
      questions: analyzerQuestions,
    },
    PythonAnalyzerOutputSchema,
    { timeoutMs: 120_000, maxStdoutBytes: 50 * 1024 * 1024 },
  );

  // Track max similarity & shared-bug ONLY across non-suppressed pairs; guard containment on sparse matches.
  const maxSimByKey = new Map<
    string,
    { sim: number; sharedBug: boolean; maxSharedFpCount: number }
  >();
  for (const pair of analysis.pairs) {
    if (pair.is_suppressed) continue;
    const useContainment = pair.shared_fp_count >= 12 && pair.ast_similarity >= 55;
    const sim = useContainment
      ? Math.max(pair.ast_similarity, pair.containment)
      : pair.ast_similarity;
    for (const uid of [pair.user_id_a, pair.user_id_b]) {
      const key = `${pair.question_id}:${uid}`;
      const prev = maxSimByKey.get(key);
      const nextMaxSharedFp = Math.max(prev?.maxSharedFpCount ?? 0, pair.shared_fp_count);
      if (!prev || sim > prev.sim) {
        maxSimByKey.set(key, {
          sim,
          sharedBug: (prev?.sharedBug ?? false) || pair.shared_bug_signal,
          maxSharedFpCount: nextMaxSharedFp,
        });
      } else if (nextMaxSharedFp > prev.maxSharedFpCount) {
        prev.maxSharedFpCount = nextMaxSharedFp;
      }
    }
  }

  // Scan ALL submitted Python files for foreign student watermarks
  const foreignWmIdsBySub = new Map<string, string[]>();
  const allForeignIds = new Set<string>();
  for (const sub of submissions) {
    const pyFiles = extractedFilesBySubId.get(sub.submission_id) ?? [];
    const found = new Set<string>();
    for (const f of pyFiles) {
      for (const id of decodeUserWatermarks(f.code)) {
        if (id !== sub.user_id) found.add(id);
      }
    }
    if (found.size > 0) {
      const arr = [...found];
      foreignWmIdsBySub.set(sub.submission_id, arr);
      for (const id of arr) allForeignIds.add(id);
    }
  }

  const uidByUserId = new Map<string, string>();
  if (allForeignIds.size > 0) {
    const matchedUsers = await sqldb.queryRows(
      sql.select_users_by_ids,
      { user_ids: [...allForeignIds] },
      z.object({ id: IdSchema, uid: z.string(), name: z.string().nullable() }),
    );
    for (const u of matchedUsers) {
      uidByUserId.set(u.id, u.uid);
    }
  }

  const terminalTelemetryList = await Promise.all(
    submissions.map((sub) =>
      readTerminalTelemetryForWorkspace(sub.workspace_id, sub.workspace_version),
    ),
  );

  const scoringPreset: ScoringPreset = moduleRow?.scoring_preset ?? 'standard_homework';
  const isEarlyModule = moduleRow?.module_number != null ? moduleRow.module_number <= 2 : false;
  const massConvergenceQuestionIds = new Set(
    analysis.mass_convergence_alerts.map((a) => a.question_id),
  );
  const medianAstTokensByQuestion = new Map<string, number | null>();
  const medianCodeLinesByQuestion = new Map<string, number | null>();
  for (const questionId of questionIds) {
    const entries = Object.values(analysis.stylometry[questionId] ?? {});
    const counts = entries
      .map((st) => st.ast_node_count)
      .filter((n) => n > 0)
      .sort((a, b) => a - b);
    const lines = entries
      .map((st) => st.code_lines)
      .filter((n) => n > 0)
      .sort((a, b) => a - b);
    medianAstTokensByQuestion.set(
      questionId,
      counts.length >= 6 ? counts[Math.floor(counts.length / 2)] : null,
    );
    medianCodeLinesByQuestion.set(
      questionId,
      lines.length >= 6 ? lines[Math.floor(lines.length / 2)] : null,
    );
  }

  // Map best oriented rename & fossil evidence per (question_id, user_id) from non-suppressed pairs
  const renameEvidenceByKey = new Map<string, PairRenameEvidence>();
  const orientRenameEvidence = (
    raw: PairRenameEvidence,
    selfIsA: boolean,
  ): PairRenameEvidence => ({
    ...raw,
    // Orient rename pairs as [peerVar, selfVar]
    rename_map_sample: selfIsA
      ? raw.rename_map_sample.map(([va, vb]) => [vb, va] as [string, string])
      : raw.rename_map_sample,
  });

  for (const pair of analysis.pairs) {
    if (pair.is_suppressed || !pair.matched_lines.rename_evidence) continue;
    const evRaw = pair.matched_lines.rename_evidence;
    const entries: [string, boolean][] = [
      [`${pair.question_id}:${pair.user_id_a}`, true],
      [`${pair.question_id}:${pair.user_id_b}`, false],
    ];
    for (const [key, selfIsA] of entries) {
      const oriented = orientRenameEvidence(evRaw, selfIsA);
      const prev = renameEvidenceByKey.get(key);
      if (
        !prev ||
        oriented.shared_fossil_count > prev.shared_fossil_count ||
        (oriented.shared_fossil_count === prev.shared_fossil_count &&
          oriented.bijection_consistency > prev.bijection_consistency)
      ) {
        renameEvidenceByKey.set(key, oriented);
      }
    }
  }

  const basePrepared = submissions.map((sub, idx) => {
    const key = `${sub.question_id}:${sub.user_id}`;
    const simInfo = maxSimByKey.get(key);
    const maxSimilarity = simInfo?.sim ?? 0;
    const telemetry = telemetryByVariant.get(sub.variant_id);
    const rawTotalPasted = telemetry?.total_pasted_chars ?? 0;
    const rawMaxSinglePaste = telemetry?.max_single_paste_chars ?? 0;
    const internalPasted = telemetry?.internal_pasted_chars ?? 0;
    const totalTyped = telemetry?.total_typed_chars ?? 0;
    const totalBackspaces = telemetry?.total_backspaces ?? 0;
    const totalUndos = telemetry?.total_undos ?? 0;
    const totalCursorNavs = telemetry?.total_cursor_navs ?? 0;
    const totalPauses5s = telemetry?.total_pauses_5s ?? 0;
    const totalFocusLosses = telemetry?.total_focus_losses ?? 0;
    const totalBlurTypingCycles = telemetry?.total_blur_typing_cycles ?? 0;
    const snapshotCount = telemetry?.snapshot_count ?? 0;
    const snapshotMaxChars = telemetry?.snapshot_max_chars ?? 0;
    const maxSnapshotJump = telemetry?.max_snapshot_jump ?? 0;
    const isPassed = (sub.score ?? 0) >= 0.9999;
    const firstBestMs = sub.first_best_submitted_at.getTime();
    const rawPasteEvents = externalPastesByVariant.get(sub.variant_id) ?? [];

    const byFile = snapshotsByVariantFile.get(sub.variant_id);
    const primarySnapEntries =
      byFile?.get('vscode_solution.py') ??
      (byFile ? [...byFile.values()].sort((a, b) => b.length - a.length)[0] : undefined) ??
      [];

    const pasteVerification = verifyPasteEventsAgainstSnapshots(
      primarySnapEntries,
      rawPasteEvents.map((ev) => ({
        id: ev.id,
        pastedChars: ev.pasted_chars,
        createdAtMs: ev.created_at_ms,
        sourceArea: ev.source_area,
      })),
      isPassed ? firstBestMs : null,
    );

    const totalPasted = pasteVerification.verifiedPrePassTotalPasted;
    const maxSinglePaste = pasteVerification.verifiedPrePassMaxSinglePaste;
    const postPassPasted = pasteVerification.verifiedPostPassTotalPasted;
    const postPassMaxSinglePaste = pasteVerification.verifiedPostPassMaxSinglePaste;
    const maxBurstPaste60s = pasteVerification.verifiedPrePassBurst60s;
    const reclassifiedSelfPasteChars = pasteVerification.reclassifiedSelfPasteChars;

    const appendOnly = computeAppendOnlyRatio(primarySnapEntries.map((s) => s.content));
    const structuralProcess = analyzeStructuralProcess(
      primarySnapEntries,
      isPassed ? firstBestMs : null,
    );
    const snapEvolution = analyzeSnapshotEvolution(
      primarySnapEntries,
      isPassed ? firstBestMs : null,
    );
    const postPassNovelDump =
      snapEvolution.postPassMaxNovelJump >= 180 && postPassMaxSinglePaste >= 160;
    const { terminalRuns, suspiciousCmds } = terminalTelemetryList[idx] ?? {
      terminalRuns: 0,
      suspiciousCmds: 0,
    };

    const aiSignals = analysis.ai_signals[sub.question_id]?.[sub.user_id] ?? [];
    const stylometry = analysis.stylometry[sub.question_id]?.[sub.user_id] ?? {
      var_count: 0,
      avg_var_len: 0,
      naming_style: 'unknown',
      comment_lines: 0,
      code_lines: 0,
      comment_density: 0,
      comment_lang: 'none',
      pep8_spacing_ratio: 0,
      quote_style: 'none',
      string_format_style: 'none',
      blank_line_ratio: 0,
      input_idiom: 'other',
      cyclomatic_complexity: 0,
      max_nesting_depth: 0,
      func_count: 0,
      early_return_ratio: 0,
      ast_node_count: 0,
      construct_codes: [],
    };
    const canarySim = analysis.canary_sims[sub.question_id]?.[sub.user_id] ?? {
      solution_similarity: 0,
      ai_canary_similarity: 0,
      matched_canary_name: null,
      solution_id_jaccard: 0,
      canary_id_jaccard: 0,
    };

    const pyFiles = extractedFilesBySubId.get(sub.submission_id) ?? [];
    const codeLen = pyFiles.reduce((sum, f) => sum + f.code.length, 0);
    const activeCodeLen = pyFiles.reduce(
      (sum, f) =>
        sum + extractActiveCodeLines(f.code).reduce((lineSum, ln) => lineSum + ln.length, 0),
      0,
    );
    const starterCharCount = starterCharCountByQuestion.get(sub.question_id) ?? 0;

    const { netCodeGrowth, unexplainedChars, telemetryMissing } = computeUnexplainedChars({
      workspaceId: sub.workspace_id,
      snapshotCount,
      codeLen,
      snapshotMaxChars,
      starterCharCount,
      totalTyped,
      totalPasted,
      internalPasted,
      maxSnapshotJump,
    });

    const foreignWatermarkUids = (foreignWmIdsBySub.get(sub.submission_id) ?? [])
      .map((id) => uidByUserId.get(id))
      .filter((u): u is string => Boolean(u));

    const qCrossTerm = Object.hasOwn(analysis.cross_term_matches, sub.question_id)
      ? analysis.cross_term_matches[sub.question_id]
      : undefined;
    const crossTermMatch: CrossTermMatch | null =
      qCrossTerm && Object.hasOwn(qCrossTerm, sub.user_id) ? qCrossTerm[sub.user_id] : null;
    const crossTermSimilarity = crossTermMatch ? crossTermMatch.similarity : 0;

    const inClassBaseline = baselineByUser.get(sub.user_id);
    const cleanHistoryBaseline = cleanHistoryByUser.get(sub.user_id);
    const useInClass = Boolean(inClassBaseline && inClassBaseline.samples >= 2);
    const activeBaseline = useInClass ? inClassBaseline : cleanHistoryBaseline;
    const driftEval = computeStylometryDrift({
      current: stylometry,
      baseline: activeBaseline,
      source: useInClass ? 'in_class_baseline' : 'prior_clean_history',
      currentAttempts: sub.number_attempts,
      passed: (sub.score ?? 0) >= 1,
      netCodeGrowth,
    });

    const activeSolveSeconds = activeSolveBySubId.get(sub.submission_id) ?? null;
    const cohortSolveStats = cohortActiveStatsByQuestion.get(sub.question_id) ?? {
      count: 0,
      median: 0,
      p10: 0,
      mad: 0,
      medianTypedChars: 0,
      medianSnapshots: 0,
    };

    const effectiveDisallowed = resolveEffectiveDisallowedConstructs(
      moduleRow?.allowed_constructs_json ?? [],
      moduleRow?.disallowed_constructs_json ?? [],
      moduleRow?.question_construct_overrides_json[sub.question_id] ?? null,
    );
    const syllabusViolations = matchSyllabusViolations(
      stylometry.construct_codes.map((code) => ({ code, line: 1 })),
      effectiveDisallowed,
    );

    const selfCopyVerifiedClean =
      rawTotalPasted >= 60 &&
      snapEvolution.prePassMaxNovelJump < 145 &&
      totalTyped >= 350 &&
      (terminalRuns >= 15 || snapEvolution.selfCopiedJumpChars >= 80 || totalPasted === 0);

    const renameEvidence = renameEvidenceByKey.get(key) ?? null;

    return {
      key,
      sub,
      simInfo,
      maxSimilarity,
      totalPasted,
      maxSinglePaste,
      postPassPasted,
      postPassMaxSinglePaste,
      rawTotalPasted,
      rawMaxSinglePaste,
      reclassifiedSelfPasteChars,
      internalPasted,
      totalTyped,
      totalBackspaces,
      totalUndos,
      totalCursorNavs,
      totalPauses5s,
      totalFocusLosses,
      totalBlurTypingCycles,
      snapshotCount,
      maxSnapshotJump,
      maxBurstPaste60s,
      appendOnly,
      structuralProcess,
      snapEvolution,
      postPassNovelDump,
      terminalRuns,
      suspiciousCmds,
      aiSignals,
      stylometry,
      canarySim,
      codeLen,
      activeCodeLen,
      starterCharCount,
      netCodeGrowth,
      unexplainedChars,
      telemetryMissing,
      foreignWatermarkUids,
      crossTermMatch,
      crossTermSimilarity,
      inClassBaseline,
      driftEval,
      activeSolveSeconds,
      cohortSolveStats,
      syllabusViolations,
      selfCopyVerifiedClean,
      renameEvidence,
    };
  });

  // Collect clean per-student process samples from current run + prior clean history
  const cleanProcessSamplesByUser = new Map<string, ProcessDriftSample[]>();
  for (const row of [...baselineRows, ...cleanHistoryRows]) {
    const pm = row.process_metrics_json;
    const typed = Number(pm.total_typed_chars ?? 0);
    if (typed < 100) continue;
    const arr = cleanProcessSamplesByUser.get(row.user_id) ?? [];
    arr.push({
      questionId: `hist:${arr.length}`,
      codeLines: row.stylometry_json.code_lines,
      totalTyped: typed,
      totalBackspaces: Number(pm.total_backspaces ?? 0),
      majorDeletes: Number(pm.major_deletes ?? 0),
      structuralBacktracks: Number(pm.structural_backtracks ?? 0),
      numberAttempts: Number(pm.number_attempts ?? 1),
    });
    cleanProcessSamplesByUser.set(row.user_id, arr);
  }
  for (const p of basePrepared) {
    if (p.totalPasted < 40 && p.maxSimilarity < 70 && p.totalTyped >= 100) {
      const arr = cleanProcessSamplesByUser.get(p.sub.user_id) ?? [];
      arr.push({
        questionId: p.sub.question_id,
        codeLines: p.stylometry.code_lines,
        totalTyped: p.totalTyped,
        totalBackspaces: p.totalBackspaces,
        majorDeletes: p.structuralProcess.majorDeletes,
        structuralBacktracks: p.structuralProcess.structuralBacktracks,
        numberAttempts: p.sub.number_attempts,
      });
      cleanProcessSamplesByUser.set(p.sub.user_id, arr);
    }
  }

  const preparedSignals = basePrepared.map((p) => {
    const processDrift = computeWithinStudentProcessDrift({
      current: {
        questionId: p.sub.question_id,
        codeLines: p.stylometry.code_lines,
        totalTyped: p.totalTyped,
        totalBackspaces: p.totalBackspaces,
        majorDeletes: p.structuralProcess.majorDeletes,
        structuralBacktracks: p.structuralProcess.structuralBacktracks,
        numberAttempts: p.sub.number_attempts,
      },
      cleanSamples: cleanProcessSamplesByUser.get(p.sub.user_id) ?? [],
    });

    const linearEval = evaluateLinearTranscription({
      editorTypedChars: p.totalTyped,
      editorBackspaces: p.totalBackspaces,
      editorUndos: p.totalUndos,
      editorCursorNavs: p.totalCursorNavs,
      editorPauses5s: p.totalPauses5s,
      focusLosses: p.totalFocusLosses,
      blurTypingCycles: p.totalBlurTypingCycles,
      appendOnlyRatio: p.appendOnly.ratio,
      appendOnlyTransitions: p.appendOnly.transitions,
      structuralBacktracks: p.structuralProcess.structuralBacktracks,
      majorDeletes: p.structuralProcess.majorDeletes,
      syntaxDebugMismatch: p.structuralProcess.syntaxDebugMismatch,
      syntaxRepairSeconds: p.structuralProcess.syntaxRepairSeconds,
      maxSimilarity: p.maxSimilarity,
      maxSharedFpCount: p.simInfo?.maxSharedFpCount ?? 0,
      bijectionConsistency: p.renameEvidence?.bijection_consistency ?? 0,
      sharedFossilCount: p.renameEvidence?.shared_fossil_count ?? 0,
      processDriftFlagged: processDrift.flagged,
      codeLines: p.stylometry.code_lines,
      terminalRuns: p.terminalRuns,
      numberAttempts: p.sub.number_attempts,
      passed: (p.sub.score ?? 0) >= 1,
    });

    return {
      ...p,
      processDrift,
      linearEval,
    };
  });

  const collusionRoleByKey = inferCollusionRoles({
    pairs: analysis.pairs.map((pair) => {
      const prior = priorReviewByKey.get(
        `${pair.question_id}:${canonicalPairKey(pair.user_id_a, pair.user_id_b)}`,
      );
      return {
        question_id: pair.question_id,
        user_id_a: pair.user_id_a,
        user_id_b: pair.user_id_b,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        shared_fp_count: pair.shared_fp_count,
        is_suppressed: pair.is_suppressed,
        is_official_group: officialGroupPairKeySet.has(
          canonicalPairKey(pair.user_id_a, pair.user_id_b),
        ),
        review_status: prior?.review_status ?? 'unreviewed',
      };
    }),
    signals: preparedSignals.map((p) => ({
      question_id: p.sub.question_id,
      user_id: p.sub.user_id,
      uid: p.sub.uid,
      name: p.sub.user_name,
      matched_submitted_at_ms: p.sub.submitted_at.getTime(),
      first_best_submitted_at_ms: p.sub.first_best_submitted_at.getTime(),
      snapshot_count: p.snapshotCount,
      total_pasted_chars: p.totalPasted,
      max_single_paste_chars: p.maxSinglePaste,
      max_burst_paste_60s: p.maxBurstPaste60s,
      total_typed_chars: p.totalTyped,
      total_backspaces: p.totalBackspaces,
      total_undos: p.totalUndos,
      terminal_runs: p.terminalRuns,
      unexplained_chars: p.unexplainedChars,
      pre_pass_max_novel_jump: p.snapEvolution.prePassMaxNovelJump,
      append_only_ratio: p.appendOnly.ratio,
      net_code_growth: p.netCodeGrowth,
      ai_canary_similarity: p.canarySim.ai_canary_similarity,
      solution_similarity: p.canarySim.solution_similarity,
      foreign_watermark_uids: p.foreignWatermarkUids,
      self_copy_verified_clean: p.selfCopyVerifiedClean,
      linear_transcription_tier: p.linearEval.tier,
      structural_backtracks: p.structuralProcess.structuralBacktracks,
      major_deletes: p.structuralProcess.majorDeletes,
      syntax_debug_mismatch: p.structuralProcess.syntaxDebugMismatch,
      rename_bijection_consistency: p.renameEvidence?.bijection_consistency ?? 0,
      shared_fossil_count: p.renameEvidence?.shared_fossil_count ?? 0,
    })),
    medianAstTokensByQuestion,
    medianCodeLinesByQuestion,
  });

  let highRiskCount = 0;
  let mediumRiskCount = 0;

  const computedSignals = preparedSignals.map((p) => {
    const {
      key,
      sub,
      simInfo,
      maxSimilarity,
      totalPasted,
      maxSinglePaste,
      postPassPasted,
      postPassMaxSinglePaste,
      rawTotalPasted,
      reclassifiedSelfPasteChars,
      internalPasted,
      totalTyped,
      totalBackspaces,
      totalUndos,
      totalCursorNavs,
      totalPauses5s,
      totalFocusLosses,
      totalBlurTypingCycles,
      snapshotCount,
      maxSnapshotJump,
      maxBurstPaste60s,
      appendOnly,
      structuralProcess,
      snapEvolution,
      postPassNovelDump,
      terminalRuns,
      suspiciousCmds,
      aiSignals,
      stylometry,
      canarySim,
      codeLen,
      activeCodeLen,
      starterCharCount,
      netCodeGrowth,
      unexplainedChars,
      telemetryMissing,
      foreignWatermarkUids,
      crossTermMatch,
      crossTermSimilarity,
      inClassBaseline,
      driftEval,
      activeSolveSeconds,
      cohortSolveStats,
      syllabusViolations,
      selfCopyVerifiedClean,
      renameEvidence,
      processDrift,
      linearEval,
    } = p;

    const collusionRole: CollusionRoleEvidence | null = collusionRoleByKey.get(key) ?? null;

    const scoring = computeStudentIntegrityScore({
      preset: scoringPreset,
      thresholdPct,
      workspaceId: sub.workspace_id,
      passed: (sub.score ?? 0) >= 1,
      submissionScore: sub.score,
      numberAttempts: sub.number_attempts,
      codeLen,
      activeCodeLen,
      netCodeGrowth,
      unexplainedChars,
      telemetryMissing,
      totalTyped,
      totalPasted,
      maxSinglePaste,
      maxBurstPaste60s,
      postPassMaxSinglePaste,
      prePassMaxNovelJump: snapEvolution.prePassMaxNovelJump,
      postPassMaxNovelJump: snapEvolution.postPassMaxNovelJump,
      selfCopiedJumpChars: snapEvolution.selfCopiedJumpChars,
      internalPasted,
      questionMedianAstTokens: medianAstTokensByQuestion.get(sub.question_id) ?? null,
      questionMedianCodeLines: medianCodeLinesByQuestion.get(sub.question_id) ?? null,
      maxSharedFpCount: simInfo?.maxSharedFpCount ?? 0,
      syllabusViolationCount: syllabusViolations.length,
      totalBackspaces,
      totalUndos,
      totalCursorNavs,
      totalPauses5s,
      totalFocusLosses,
      totalBlurTypingCycles,
      reclassifiedSelfPasteChars,
      snapshotCount,
      appendOnlyRatio: appendOnly.ratio,
      appendOnlyTransitions: appendOnly.transitions,
      structuralBacktracks: structuralProcess.structuralBacktracks,
      majorDeletes: structuralProcess.majorDeletes,
      syntaxDebugMismatch: structuralProcess.syntaxDebugMismatch,
      syntaxRepairSeconds: structuralProcess.syntaxRepairSeconds,
      bijectionConsistency: renameEvidence?.bijection_consistency ?? 0,
      sharedFossilCount: renameEvidence?.shared_fossil_count ?? 0,
      processDriftFlagged: processDrift.flagged,
      terminalRuns,
      suspiciousCmds,
      activeSolveSeconds,
      cohortSolveStats,
      maxSimilarity,
      sharedBug: simInfo?.sharedBug ?? false,
      collusionRole,
      solutionSimilarity: canarySim.solution_similarity,
      solutionIdJaccard: canarySim.solution_id_jaccard,
      aiCanarySimilarity: canarySim.ai_canary_similarity,
      canaryIdJaccard: canarySim.canary_id_jaccard,
      matchedCanaryName: canarySim.matched_canary_name,
      crossTermSimilarity,
      crossTermIsSelf: crossTermMatch?.is_self_match ?? false,
      crossTermLabel: crossTermMatch?.course_instance_name ?? null,
      foreignWatermarkUids,
      aiSignals,
      baselineConstructs: inClassBaseline?.observedConstructs ?? new Set<string>(),
      priorPythonExperience: experiencedUsers.has(sub.user_id),
      driftScore: driftEval.driftScore,
      driftSource: driftEval.source,
      driftDetails: driftEval.details,
      capabilityJump: driftEval.capabilityJump,
      pep8SpacingRatio: stylometry.pep8_spacing_ratio,
      earlyReturnRatio: stylometry.early_return_ratio,
      funcCount: stylometry.func_count,
      codeLines: stylometry.code_lines,
      isEarlyModule,
    });

    const priorSigReview = priorSignalReviewByKey.get(key);
    const sigReviewStatus: SignalReviewStatus = priorSigReview?.review_status ?? 'unreviewed';
    const sigReviewStale = priorSigReview
      ? priorSigReview.submission_id !== sub.submission_id
      : false;

    const medCodeLines = medianCodeLinesByQuestion.get(sub.question_id) ?? null;
    const isHighConfidenceClone =
      maxSimilarity >= 90 && (simInfo?.maxSharedFpCount ?? 0) >= 25 && (medCodeLines ?? 0) >= 15;

    const craftEval = evaluateVerifiedCraftEligibility({
      submissionScore: sub.score,
      reviewStatus: sigReviewStatus,
      riskScore: scoring.riskScore,
      maxSimilarity,
      inMassConvergence: massConvergenceQuestionIds.has(sub.question_id),
      foreignWatermarkCount: foreignWatermarkUids.length,
      syllabusViolationCount: syllabusViolations.length,
      scoringPreset,
      codeLength: codeLen,
      activeCodeLen,
      netCodeGrowth,
      codeLines: stylometry.code_lines,
      totalTyped,
      totalPasted,
      maxSinglePaste,
      maxBurstPaste60s,
      totalBackspaces,
      maxSnapshotJump,
      prePassMaxNovelJump: snapEvolution.prePassMaxNovelJump,
      postPassNovelDump,
      selfCopyVerifiedClean,
      snapshotCount,
      unexplainedChars,
      activeSolveSeconds,
      familyScores: scoring.familyScores,
      collusionRole: collusionRole?.role,
      collusionConfidence: collusionRole?.confidence,
      isHighConfidenceClone,
      linearTranscriptionTier: linearEval.tier,
    });

    if (sigReviewStatus !== 'cleared') {
      if (scoring.riskScore >= 65) highRiskCount += 1;
      else if (scoring.riskScore >= 35) mediumRiskCount += 1;
    }

    return {
      sub,
      risk: scoring.riskScore,
      rawRisk: scoring.rawRiskScore,
      dataCoverage: scoring.dataCoverage,
      driftScore: driftEval.driftScore,
      activeSolveSeconds,
      maxSimilarity,
      totalPasted,
      maxSinglePaste,
      totalTyped,
      snapshotCount,
      terminalRuns,
      suspiciousCmds,
      unexplainedChars,
      solutionSimilarity: canarySim.solution_similarity,
      aiCanarySimilarity: canarySim.ai_canary_similarity,
      crossTermSimilarity,
      crossTermMatch,
      foreignWatermarkUids,
      processMetrics: {
        net_code_growth: netCodeGrowth,
        starter_char_count: starterCharCount,
        number_attempts: sub.number_attempts,
        first_best_submitted_at: sub.first_best_submitted_at.toISOString(),
        total_typed_chars: totalTyped,
        total_backspaces: totalBackspaces,
        total_undos: totalUndos,
        total_cursor_navs: totalCursorNavs,
        total_pauses_5s: totalPauses5s,
        total_focus_losses: totalFocusLosses,
        total_blur_typing_cycles: totalBlurTypingCycles,
        raw_total_pasted_chars: rawTotalPasted,
        reclassified_self_paste_chars: reclassifiedSelfPasteChars,
        append_only_ratio: appendOnly.ratio,
        structural_backtracks: structuralProcess.structuralBacktracks,
        major_deletes: structuralProcess.majorDeletes,
        syntax_debug_mismatch: structuralProcess.syntaxDebugMismatch,
        syntax_repair_seconds: structuralProcess.syntaxRepairSeconds,
        pause_density_per_100: linearEval.pauseDensityPer100,
        linear_transcription_tier: linearEval.tier,
        linear_corroborators: linearEval.corroborators,
        process_drift_flagged: processDrift.flagged,
        process_drift_summary: processDrift.summaryFa,
        pair_rename_evidence: renameEvidence,
        max_burst_paste_60s: maxBurstPaste60s,
        post_pass_pasted_chars: postPassPasted,
        post_pass_max_single_paste: postPassMaxSinglePaste,
        pre_pass_max_novel_jump: snapEvolution.prePassMaxNovelJump,
        post_pass_max_novel_jump: snapEvolution.postPassMaxNovelJump,
        post_pass_novel_dump: postPassNovelDump,
        self_copied_jump_chars: snapEvolution.selfCopiedJumpChars,
        self_copy_verified_clean: selfCopyVerifiedClean,
        max_shared_fp_count: simInfo?.maxSharedFpCount ?? 0,
        collusion_role: collusionRole,
        syllabus_violations: syllabusViolations.map((sv) => ({ code: sv.code, label: sv.label })),
        internal_paste_chars: internalPasted,
        max_snapshot_jump: maxSnapshotJump,
        telemetry_missing: telemetryMissing,
        matched_canary_name: canarySim.matched_canary_name,
        solution_id_jaccard: canarySim.solution_id_jaccard,
        canary_id_jaccard: canarySim.canary_id_jaccard,
        drift_details: driftEval.details,
        drift_source: driftEval.source,
        factors: scoring.factors,
        axes: scoring.axes,
        next_action: scoring.nextAction,
        family_scores: scoring.familyScores,
      },
      stylometry,
      aiSignals,
      reasons: scoring.reasons,
      craftVerified: craftEval.craftVerified,
      craftIneligibleReason: craftEval.reasonCode,
      reviewStatus: sigReviewStatus,
      reviewStale: sigReviewStale,
      reviewerNotes: priorSigReview?.reviewer_notes ?? null,
      reviewedByUserId: priorSigReview?.reviewed_by_user_id ?? null,
      reviewedAt: priorSigReview?.reviewed_at ?? null,
    };
  });

  let carriedOverReviews = 0;
  let staleReviews = 0;
  const enrichedPairs = analysis.pairs.map((pair) => {
    const prior = priorReviewByKey.get(
      `${pair.question_id}:${canonicalPairKey(pair.user_id_a, pair.user_id_b)}`,
    );
    if (!prior) {
      return {
        pair,
        reviewStatus: 'unreviewed' as const,
        reviewStale: false,
        reviewerNotes: null as string | null,
        reviewedByUserId: null as string | null,
        reviewedAt: null as Date | null,
      };
    }
    const sameSubmissions =
      prior.submission_id_a === pair.submission_id_a &&
      prior.submission_id_b === pair.submission_id_b;
    carriedOverReviews += 1;
    if (!sameSubmissions) staleReviews += 1;
    return {
      pair,
      reviewStatus: prior.review_status,
      reviewStale: !sameSubmissions,
      reviewerNotes: prior.reviewer_notes,
      reviewedByUserId: prior.reviewed_by_user_id,
      reviewedAt: prior.reviewed_at,
    };
  });

  const activeFlaggedPairs = analysis.pairs.filter((p) => !p.is_suppressed).length;
  const summary = {
    algo_version: analysis.algo_version,
    scoring_version: SCORING_VERSION,
    scoring_preset: scoringPreset,
    total_submissions: submissions.length,
    flagged_pairs: activeFlaggedPairs,
    suppressed_pairs: analysis.stats.suppressed_pairs,
    high_risk_count: highRiskCount,
    medium_risk_count: mediumRiskCount,
    max_df_ratio: maxDfRatio,
    dropped_common_fps: analysis.stats.dropped_common_fps,
    skipped_short_submissions: analysis.stats.skipped_short_submissions,
    carried_over_reviews: carriedOverReviews,
    stale_reviews: staleReviews,
    official_group_pairs: officialGroupPairs.length,
    legacy_archive_count: legacyArchiveRow.legacy_count,
    mass_convergence_alerts: analysis.mass_convergence_alerts,
    strategies: analysis.strategies,
  };

  await sqldb.runInTransactionAsync(async () => {
    // Batch UNNEST insert for similarity pairs
    for (let i = 0; i < enrichedPairs.length; i += BATCH_CHUNK_SIZE) {
      const chunk = enrichedPairs.slice(i, i + BATCH_CHUNK_SIZE);
      await sqldb.execute(sql.insert_similarity_pairs_batch, {
        run_id: runId,
        assessment_id: assessmentId,
        question_ids: chunk.map((c) => c.pair.question_id),
        user_ids_a: chunk.map((c) => c.pair.user_id_a),
        user_ids_b: chunk.map((c) => c.pair.user_id_b),
        submission_ids_a: chunk.map((c) => c.pair.submission_id_a),
        submission_ids_b: chunk.map((c) => c.pair.submission_id_b),
        ast_similarities: chunk.map((c) => c.pair.ast_similarity),
        containments: chunk.map((c) => c.pair.containment),
        shared_fp_counts: chunk.map((c) => c.pair.shared_fp_count),
        is_suppressed_list: chunk.map((c) => c.pair.is_suppressed),
        cluster_ids: chunk.map((c) => c.pair.cluster_id),
        shared_bug_signals: chunk.map((c) => c.pair.shared_bug_signal),
        time_gap_seconds_list: chunk.map((c) => c.pair.time_gap_seconds),
        matched_lines_list: chunk.map((c) => JSON.stringify(c.pair.matched_lines)),
        review_statuses: chunk.map((c) => c.reviewStatus),
        review_stales: chunk.map((c) => c.reviewStale),
        reviewer_notes_list: chunk.map((c) => c.reviewerNotes),
        reviewed_by_user_ids: chunk.map((c) => c.reviewedByUserId),
        reviewed_ats: chunk.map((c) => c.reviewedAt),
      });
    }

    // Batch UNNEST insert for student signals
    for (let i = 0; i < computedSignals.length; i += BATCH_CHUNK_SIZE) {
      const chunk = computedSignals.slice(i, i + BATCH_CHUNK_SIZE);
      await sqldb.execute(sql.insert_student_signals_batch, {
        run_id: runId,
        assessment_id: assessmentId,
        question_ids: chunk.map((s) => s.sub.question_id),
        user_ids: chunk.map((s) => s.sub.user_id),
        variant_ids: chunk.map((s) => s.sub.variant_id),
        workspace_ids: chunk.map((s) => s.sub.workspace_id),
        submission_ids: chunk.map((s) => s.sub.submission_id),
        risk_scores: chunk.map((s) => s.risk),
        raw_risk_scores: chunk.map((s) => s.rawRisk),
        submission_scores: chunk.map((s) => s.sub.score),
        max_similarities: chunk.map((s) => s.maxSimilarity),
        total_pasted_chars_list: chunk.map((s) => s.totalPasted),
        max_single_paste_chars_list: chunk.map((s) => s.maxSinglePaste),
        total_typed_chars_list: chunk.map((s) => s.totalTyped),
        snapshot_counts: chunk.map((s) => s.snapshotCount),
        terminal_runs_list: chunk.map((s) => s.terminalRuns),
        terminal_suspicious_cmds_list: chunk.map((s) => s.suspiciousCmds),
        unexplained_chars_list: chunk.map((s) => s.unexplainedChars),
        solve_seconds_list: chunk.map((s) => s.sub.solve_seconds),
        active_solve_seconds_list: chunk.map((s) => s.activeSolveSeconds),
        data_coverages: chunk.map((s) => s.dataCoverage),
        drift_scores: chunk.map((s) => s.driftScore),
        solution_similarities: chunk.map((s) => s.solutionSimilarity),
        ai_canary_similarities: chunk.map((s) => s.aiCanarySimilarity),
        cross_term_similarities: chunk.map((s) => s.crossTermSimilarity),
        cross_term_match_list: chunk.map((s) =>
          s.crossTermMatch ? JSON.stringify(s.crossTermMatch) : null,
        ),
        foreign_watermark_list: chunk.map((s) => JSON.stringify(s.foreignWatermarkUids)),
        process_metrics_list: chunk.map((s) => JSON.stringify(s.processMetrics)),
        stylometry_list: chunk.map((s) => JSON.stringify(s.stylometry)),
        ai_signals_list: chunk.map((s) => JSON.stringify(s.aiSignals)),
        reasons_list: chunk.map((s) => JSON.stringify(s.reasons)),
        craft_verified_list: chunk.map((s) => s.craftVerified),
        craft_ineligible_reasons: chunk.map((s) => s.craftIneligibleReason),
        review_statuses: chunk.map((s) => s.reviewStatus),
        review_stales: chunk.map((s) => s.reviewStale),
        reviewer_notes_list: chunk.map((s) => s.reviewerNotes),
        reviewed_by_user_ids: chunk.map((s) => s.reviewedByUserId),
        reviewed_ats: chunk.map((s) => s.reviewedAt),
      });
    }

    // Batch UNNEST upsert for cross-term question fingerprints (algo_version = 2)
    if (moduleRow) {
      const fpBatch: {
        question_id: string;
        user_id: string;
        submission_id: string;
        fp_hashes: string;
        fp_count: number;
      }[] = [];
      for (const sig of computedSignals) {
        const qSubFps = Object.hasOwn(analysis.submission_fps, sig.sub.question_id)
          ? analysis.submission_fps[sig.sub.question_id]
          : undefined;
        const entry =
          qSubFps && Object.hasOwn(qSubFps, sig.sub.user_id) ? qSubFps[sig.sub.user_id] : undefined;
        if (entry && entry.hashes.length >= 3) {
          fpBatch.push({
            question_id: sig.sub.question_id,
            user_id: sig.sub.user_id,
            submission_id: sig.sub.submission_id,
            fp_hashes: JSON.stringify(entry.hashes),
            fp_count: entry.fp_count,
          });
        }
      }
      for (let i = 0; i < fpBatch.length; i += BATCH_CHUNK_SIZE) {
        const chunk = fpBatch.slice(i, i + BATCH_CHUNK_SIZE);
        await sqldb.execute(sql.upsert_question_fingerprints_batch, {
          course_id: moduleRow.course_id,
          course_instance_id: moduleRow.course_instance_id,
          assessment_id: assessmentId,
          algo_version: ALGO_VERSION,
          question_ids: chunk.map((c) => c.question_id),
          user_ids: chunk.map((c) => c.user_id),
          submission_ids: chunk.map((c) => c.submission_id),
          fp_hashes_list: chunk.map((c) => c.fp_hashes),
          fp_counts: chunk.map((c) => c.fp_count),
        });
      }
    }

    await sqldb.execute(sql.complete_integrity_run, {
      run_id: runId,
      summary_json: JSON.stringify(summary),
    });

    if (triggerSource === 'auto_cron' || triggerSource === 'debounce') {
      await sqldb.execute(sql.prune_old_auto_integrity_runs, { assessment_id: assessmentId });
    }
  });

  if (moduleRow) {
    const uniqueUserIds = new Set(computedSignals.map((sig) => sig.sub.user_id));
    await Promise.all([
      cache.del(`sh-efficiency-bundle:${moduleRow.course_instance_id}`).catch(() => {}),
      ...[...uniqueUserIds].map((userId) =>
        invalidateStudentGamificationCache(moduleRow.course_instance_id, userId),
      ),
    ]);
  }

  return { carriedOverReviews, staleReviews };
}

async function acquireAndInsertIntegrityRun({
  assessmentId,
  authnUserId,
  triggerSource,
  thresholdPct,
  maxDfRatio,
}: {
  assessmentId: string;
  authnUserId: string | null;
  triggerSource: IntegrityRunTriggerSource;
  thresholdPct: number;
  maxDfRatio: number;
}): Promise<{ runId: string; alreadyRunning: boolean }> {
  return sqldb.runInTransactionAsync(async () => {
    await sqldb.execute(sql.acquire_assessment_integrity_lock, { assessment_id: assessmentId });
    await sqldb.execute(sql.fail_stale_running_integrity_runs, { assessment_id: assessmentId });

    const existing = await sqldb.queryOptionalRow(
      sql.select_running_integrity_run,
      { assessment_id: assessmentId },
      IntegrityRunSchema,
    );
    if (existing) {
      return { runId: existing.id, alreadyRunning: true };
    }

    const inserted = await sqldb.queryRow(
      sql.insert_running_integrity_run,
      {
        assessment_id: assessmentId,
        authn_user_id: authnUserId,
        trigger_source: triggerSource,
        threshold_pct: thresholdPct,
        summary_json: JSON.stringify({ max_df_ratio: maxDfRatio }),
      },
      z.object({ id: IdSchema, created_at: DateFromISOString }),
    );
    return { runId: inserted.id, alreadyRunning: false };
  });
}

export async function startAssessmentIntegrityAnalysis({
  assessmentId,
  authnUserId,
  coursePath,
  thresholdPct = 75,
  maxDfRatio = 0.45,
  triggerSource = 'manual',
}: {
  assessmentId: string;
  authnUserId: string | null;
  coursePath: string;
  thresholdPct?: number;
  maxDfRatio?: number;
  triggerSource?: IntegrityRunTriggerSource;
}): Promise<{ runId: string; alreadyRunning: boolean }> {
  const { runId, alreadyRunning } = await acquireAndInsertIntegrityRun({
    assessmentId,
    authnUserId,
    triggerSource,
    thresholdPct,
    maxDfRatio,
  });

  if (!alreadyRunning) {
    // Launch analysis asynchronously so large cohorts never hit HTTP reverse-proxy timeouts.
    void executeAssessmentIntegrityRun({
      runId,
      assessmentId,
      coursePath,
      thresholdPct,
      maxDfRatio,
      triggerSource,
    }).catch(async (err: unknown) => {
      const safeMsg = err instanceof Error ? err.message.slice(0, 400) : String(err).slice(0, 400);
      await sqldb
        .execute(sql.fail_integrity_run, {
          run_id: runId,
          summary_json: JSON.stringify({ error: safeMsg }),
        })
        .catch(() => {
          // Best-effort status update
        });
    });
  }

  return { runId, alreadyRunning };
}

export async function runAssessmentIntegrityAnalysisSync({
  assessmentId,
  authnUserId = null,
  coursePath,
  thresholdPct = 75,
  maxDfRatio = 0.45,
  triggerSource = 'auto_cron',
}: {
  assessmentId: string;
  authnUserId?: string | null;
  coursePath: string;
  thresholdPct?: number;
  maxDfRatio?: number;
  triggerSource?: IntegrityRunTriggerSource;
}): Promise<{ runId: string; alreadyRunning: boolean }> {
  const { runId, alreadyRunning } = await acquireAndInsertIntegrityRun({
    assessmentId,
    authnUserId,
    triggerSource,
    thresholdPct,
    maxDfRatio,
  });

  if (!alreadyRunning) {
    try {
      await executeAssessmentIntegrityRun({
        runId,
        assessmentId,
        coursePath,
        thresholdPct,
        maxDfRatio,
        triggerSource,
      });
    } catch (err: unknown) {
      const safeMsg = err instanceof Error ? err.message.slice(0, 400) : String(err).slice(0, 400);
      await sqldb
        .execute(sql.fail_integrity_run, {
          run_id: runId,
          summary_json: JSON.stringify({ error: safeMsg }),
        })
        .catch(() => {
          // Best-effort status update
        });
      throw err;
    }
  }

  return { runId, alreadyRunning };
}

const DEBOUNCE_INTEGRITY_DELAY_MS = 2 * 60 * 1000;
const debounceIntegrityTimers = new Map<string, NodeJS.Timeout>();

/**
 * Schedules an automated background integrity re-analysis ~2 minutes after an accepted submission
 * so students receive their Verified VS Code Craft status without manual TA intervention.
 */
export function scheduleDebouncedIntegrityAnalysis(assessmentId: string): void {
  const existing = debounceIntegrityTimers.get(assessmentId);
  if (existing) {
    clearTimeout(existing);
  }
  const timer = setTimeout(() => {
    debounceIntegrityTimers.delete(assessmentId);
    void (async () => {
      try {
        const meta = await sqldb.queryOptionalRow(
          sql.select_assessment_module_name,
          { assessment_id: assessmentId },
          z.object({
            course_path: z.string(),
            auto_analysis_enabled: z.boolean().default(true),
          }),
        );
        if (!meta?.auto_analysis_enabled) return;
        await startAssessmentIntegrityAnalysis({
          assessmentId,
          authnUserId: null,
          coursePath: meta.course_path,
          triggerSource: 'debounce',
        });
      } catch (err) {
        logger.warn('Failed debounced integrity analysis trigger', { assessmentId, err });
      }
    })();
  }, DEBOUNCE_INTEGRITY_DELAY_MS);
  timer.unref();
  debounceIntegrityTimers.set(assessmentId, timer);
}

export async function getIntegrityRunStatus(runId: string, assessmentId: string) {
  const row = await sqldb.queryOptionalRow(
    sql.select_integrity_run_status,
    { run_id: runId, assessment_id: assessmentId },
    IntegrityRunSchema,
  );
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    threshold_pct: row.threshold_pct,
    summary_json: row.summary_json,
    created_at: row.created_at.toISOString(),
    completed_at: row.completed_at ? row.completed_at.toISOString() : null,
  };
}

export async function setAssessmentBaselineFlag({
  assessmentId,
  isBaseline,
  updatedByUserId,
}: {
  assessmentId: string;
  isBaseline: boolean;
  updatedByUserId: string;
}): Promise<void> {
  await sqldb.execute(sql.upsert_assessment_baseline, {
    assessment_id: assessmentId,
    is_baseline: isBaseline,
    updated_by_user_id: updatedByUserId,
  });
}

export async function getAssessmentSyllabusPolicy(assessmentId: string): Promise<{
  allowedConstructs: string[];
  disallowedConstructs: string[];
  questionConstructOverrides: QuestionConstructOverridesMap;
}> {
  const row = await sqldb.queryOptionalRow(
    sql.select_assessment_module_name,
    { assessment_id: assessmentId },
    z.object({
      allowed_constructs_json: z.array(z.string()).default([]),
      disallowed_constructs_json: z.array(z.string()).default([]),
      question_construct_overrides_json: QuestionConstructOverridesMapSchema.default({}),
    }),
  );
  return {
    allowedConstructs: row?.allowed_constructs_json ?? [],
    disallowedConstructs: row?.disallowed_constructs_json ?? [],
    questionConstructOverrides: row?.question_construct_overrides_json ?? {},
  };
}

export async function saveAssessmentIntegritySettings({
  assessmentId,
  isBaseline,
  scoringPreset,
  autoAnalysisEnabled = true,
  requireVerifiedCraftForCrowns = true,
  allowedConstructs,
  disallowedConstructs,
  questionConstructOverrides,
  updatedByUserId,
}: {
  assessmentId: string;
  isBaseline: boolean;
  scoringPreset: ScoringPreset;
  autoAnalysisEnabled?: boolean;
  requireVerifiedCraftForCrowns?: boolean;
  allowedConstructs: string[];
  disallowedConstructs: string[];
  questionConstructOverrides: QuestionConstructOverridesMap;
  updatedByUserId: string;
}): Promise<void> {
  await sqldb.execute(sql.upsert_assessment_integrity_settings, {
    assessment_id: assessmentId,
    is_baseline: isBaseline,
    scoring_preset: scoringPreset,
    auto_analysis_enabled: autoAnalysisEnabled,
    require_verified_craft_for_crowns: requireVerifiedCraftForCrowns,
    allowed_constructs_json: JSON.stringify(allowedConstructs),
    disallowed_constructs_json: JSON.stringify(disallowedConstructs),
    question_construct_overrides_json: JSON.stringify(questionConstructOverrides),
    updated_by_user_id: updatedByUserId,
  });
}

export async function addQuestionReference({
  courseId,
  questionId,
  kind,
  label,
  codeText,
  createdByUserId,
}: {
  courseId: string;
  questionId: string;
  kind: 'solution' | 'ai_canary';
  label: string;
  codeText: string;
  createdByUserId: string;
}): Promise<string> {
  const row = await sqldb.queryRow(
    sql.insert_question_reference,
    {
      course_id: courseId,
      question_id: questionId,
      kind,
      label,
      code_text: codeText,
      created_by_user_id: createdByUserId,
    },
    z.object({ id: IdSchema }),
  );
  return row.id;
}

export async function deleteQuestionReference({
  referenceId,
  courseId,
}: {
  referenceId: string;
  courseId: string;
}): Promise<void> {
  await sqldb.execute(sql.delete_question_reference, {
    reference_id: referenceId,
    course_id: courseId,
  });
}

export async function updateStudentSignalReview({
  signalId,
  assessmentId,
  reviewStatus,
  reviewerNotes,
  reviewerUserId,
}: {
  signalId: string;
  assessmentId: string;
  reviewStatus: SignalReviewStatus;
  reviewerNotes: string | null;
  reviewerUserId: string;
}): Promise<{
  id: string;
  course_instance_id: string;
  assessment_id: string;
  question_id: string;
  user_id: string;
  review_status: string;
  reviewer_notes: string | null;
  craft_verified: boolean | null;
  craft_ineligible_reason: string | null;
} | null> {
  const prev = await sqldb.runInTransactionAsync(async () => {
    const existing = await sqldb.queryOptionalRow(
      sql.select_student_signal_by_id_for_audit,
      { signal_id: signalId, assessment_id: assessmentId },
      z.object({
        id: IdSchema,
        course_instance_id: IdSchema,
        assessment_id: IdSchema,
        question_id: IdSchema,
        user_id: IdSchema,
        review_status: z.string(),
        reviewer_notes: z.string().nullable(),
      }),
    );

    await sqldb.execute(sql.update_student_signal_review, {
      signal_id: signalId,
      assessment_id: assessmentId,
      review_status: reviewStatus,
      reviewer_notes: reviewerNotes,
      reviewed_by_user_id: reviewerUserId,
    });

    const recalcRow = await sqldb.queryOptionalRow(
      sql.select_signal_for_craft_recalc,
      { signal_id: signalId, assessment_id: assessmentId },
      z.object({
        id: IdSchema,
        question_id: IdSchema,
        submission_score: z.number().nullable(),
        risk_score: z.number().int(),
        max_similarity: z.number(),
        total_pasted_chars: z.number().int(),
        max_single_paste_chars: z.number().int(),
        total_typed_chars: z.number().int(),
        snapshot_count: z.number().int(),
        unexplained_chars: z.number().int(),
        active_solve_seconds: z.number().int().nullable(),
        foreign_watermark_uids: z.array(z.string()).default([]),
        process_metrics_json: z.record(z.string(), z.unknown()).default({}),
        stylometry_json: StylometrySchema.default({
          var_count: 0,
          avg_var_len: 0,
          naming_style: 'unknown',
          comment_lines: 0,
          code_lines: 0,
          comment_density: 0,
          comment_lang: 'none',
          pep8_spacing_ratio: 0,
          quote_style: 'none',
          string_format_style: 'none',
          blank_line_ratio: 0,
          input_idiom: 'other',
          cyclomatic_complexity: 0,
          max_nesting_depth: 0,
          func_count: 0,
          early_return_ratio: 0,
          ast_node_count: 0,
          construct_codes: [],
        }),
        review_status: SignalReviewStatusSchema,
        mass_convergence_alerts: z.array(z.object({ question_id: IdSchema })).default([]),
        scoring_preset: ScoringPresetSchema.default('standard_homework'),
        allowed_constructs_json: z.array(z.string()).default([]),
        disallowed_constructs_json: z.array(z.string()).default([]),
        question_construct_overrides_json: QuestionConstructOverridesMapSchema.default({}),
      }),
    );

    let recalcCraft: { craftVerified: boolean; reasonCode: string | null } | null = null;
    if (recalcRow) {
      const pmParsed = z
        .object({
          net_code_growth: z.number().optional(),
          total_backspaces: z.number().optional(),
          max_snapshot_jump: z.number().optional(),
          max_burst_paste_60s: z.number().optional(),
          pre_pass_max_novel_jump: z.number().optional(),
          post_pass_novel_dump: z.boolean().optional(),
          self_copy_verified_clean: z.boolean().optional(),
          max_shared_fp_count: z.number().optional(),
          linear_transcription_tier: z
            .enum(['none', 'corroborated_transcription', 'standalone_linear'])
            .optional(),
          collusion_role: z
            .object({
              role: z.enum([
                'none',
                'probable_source',
                'probable_copier',
                'shared_external_source',
                'ambiguous',
              ]),
              confidence: z.enum(['high', 'medium', 'low']),
            })
            .nullable()
            .optional(),
          family_scores: z
            .object({
              provenance: z.number().optional(),
              similarity: z.number().optional(),
              process: z.number().optional(),
              ai_style: z.number().optional(),
              timing: z.number().optional(),
            })
            .optional(),
        })
        .safeParse(recalcRow.process_metrics_json);
      const pm = pmParsed.success ? pmParsed.data : {};
      const effectiveDisallowed = resolveEffectiveDisallowedConstructs(
        recalcRow.allowed_constructs_json,
        recalcRow.disallowed_constructs_json,
        recalcRow.question_construct_overrides_json[recalcRow.question_id] ?? null,
      );
      const syllabusViolations = matchSyllabusViolations(
        recalcRow.stylometry_json.construct_codes.map((code) => ({ code, line: 1 })),
        effectiveDisallowed,
      );
      const netCodeGrowth =
        typeof pm.net_code_growth === 'number'
          ? pm.net_code_growth
          : recalcRow.total_typed_chars + recalcRow.total_pasted_chars;
      const inMassConvergence = recalcRow.mass_convergence_alerts.some(
        (a) => a.question_id === recalcRow.question_id,
      );
      const craftEval = evaluateVerifiedCraftEligibility({
        submissionScore: recalcRow.submission_score,
        reviewStatus: recalcRow.review_status,
        riskScore: recalcRow.risk_score,
        maxSimilarity: recalcRow.max_similarity,
        inMassConvergence,
        foreignWatermarkCount: recalcRow.foreign_watermark_uids.length,
        syllabusViolationCount: syllabusViolations.length,
        scoringPreset: recalcRow.scoring_preset,
        codeLength: netCodeGrowth,
        netCodeGrowth,
        codeLines: recalcRow.stylometry_json.code_lines,
        totalTyped: recalcRow.total_typed_chars,
        totalPasted: recalcRow.total_pasted_chars,
        maxSinglePaste: recalcRow.max_single_paste_chars,
        maxBurstPaste60s: pm.max_burst_paste_60s,
        totalBackspaces: pm.total_backspaces,
        maxSnapshotJump: pm.max_snapshot_jump,
        prePassMaxNovelJump: pm.pre_pass_max_novel_jump,
        postPassNovelDump: pm.post_pass_novel_dump,
        selfCopyVerifiedClean: pm.self_copy_verified_clean,
        snapshotCount: recalcRow.snapshot_count,
        unexplainedChars: recalcRow.unexplained_chars,
        activeSolveSeconds: recalcRow.active_solve_seconds,
        familyScores: pm.family_scores,
        collusionRole: pm.collusion_role?.role,
        collusionConfidence: pm.collusion_role?.confidence,
        isHighConfidenceClone:
          recalcRow.max_similarity >= 90 &&
          (pm.max_shared_fp_count ?? 0) >= 25 &&
          recalcRow.stylometry_json.code_lines >= 15,
        linearTranscriptionTier: pm.linear_transcription_tier,
      });
      recalcCraft = craftEval;
      await sqldb.execute(sql.update_signal_craft_status, {
        signal_id: signalId,
        assessment_id: assessmentId,
        craft_verified: craftEval.craftVerified,
        craft_ineligible_reason: craftEval.reasonCode,
      });
    }

    if (existing) {
      await sqldb.execute(sql.insert_integrity_review_audit_log, {
        course_instance_id: existing.course_instance_id,
        assessment_id: existing.assessment_id,
        entity_type: 'signal',
        entity_id: existing.id,
        question_id: existing.question_id,
        user_id_a: existing.user_id,
        user_id_b: null,
        previous_status: existing.review_status,
        new_status: reviewStatus,
        previous_notes: existing.reviewer_notes,
        new_notes: reviewerNotes,
        changed_by_user_id: reviewerUserId,
      });
    }

    return existing
      ? {
          ...existing,
          craft_verified: recalcCraft?.craftVerified ?? null,
          craft_ineligible_reason: recalcCraft?.reasonCode ?? null,
        }
      : null;
  });

  if (prev) {
    await Promise.all([
      cache.del(`sh-efficiency-bundle:${prev.course_instance_id}`).catch(() => {}),
      invalidateStudentGamificationCache(prev.course_instance_id, prev.user_id),
    ]);
  }
  return prev;
}

export async function loadStudentExperienceFlag(userId: string, courseInstanceId: string) {
  return sqldb.queryOptionalRow(
    sql.select_student_experience_flag_for_user,
    { user_id: userId, course_instance_id: courseInstanceId },
    z.object({
      prior_python_experience: z.boolean(),
      note: z.string().nullable(),
    }),
  );
}

export async function setStudentExperienceFlag({
  courseInstanceId,
  userId,
  priorPythonExperience,
  note,
  updatedByUserId,
}: {
  courseInstanceId: string;
  userId: string;
  priorPythonExperience: boolean;
  note: string | null;
  updatedByUserId: string;
}): Promise<void> {
  await sqldb.execute(sql.upsert_student_experience_flag, {
    course_instance_id: courseInstanceId,
    user_id: userId,
    prior_python_experience: priorPythonExperience,
    note,
    updated_by_user_id: updatedByUserId,
  });
}

export async function loadAssessmentIntegrityDashboard(assessmentId: string) {
  const [
    metaRow,
    latestRun,
    latestAnyRun,
    assessmentQuestions,
    errorHeatmap,
    testCaseBreakdown,
    strugglingStudents,
    repeatPairs,
    rawHourTimeline,
    rawWhitelistedPairs,
    rawAuditLogs,
    rawAwardedKudos,
    pendingChangesRow,
  ] = await Promise.all([
    sqldb.queryOptionalRow(
      sql.select_assessment_module_name,
      { assessment_id: assessmentId },
      z.object({
        module_name: z.string().nullable(),
        module_number: z.number().int().nullable(),
        course_instance_id: IdSchema,
        course_id: IdSchema,
        course_path: z.string(),
        is_baseline: z.boolean().default(false),
        scoring_preset: ScoringPresetSchema.default('standard_homework'),
        auto_analysis_enabled: z.boolean().default(true),
        require_verified_craft_for_crowns: z.boolean().default(true),
        allowed_constructs_json: z.array(z.string()).default([]),
        disallowed_constructs_json: z.array(z.string()).default([]),
        question_construct_overrides_json: QuestionConstructOverridesMapSchema.default({}),
      }),
    ),
    sqldb.queryOptionalRow(
      sql.select_latest_integrity_run,
      { assessment_id: assessmentId },
      IntegrityRunSchema,
    ),
    sqldb.queryOptionalRow(
      sql.select_latest_non_completed_run,
      { assessment_id: assessmentId },
      IntegrityRunSchema,
    ),
    sqldb.queryRows(
      sql.select_assessment_questions_for_references,
      { assessment_id: assessmentId },
      z.object({
        question_id: IdSchema,
        qid: z.string(),
        question_title: z.string().nullable(),
        question_directory: z.string(),
      }),
    ),
    sqldb.queryRows(
      sql.select_class_error_heatmap,
      { assessment_id: assessmentId },
      ErrorHeatmapRowSchema,
    ),
    sqldb.queryRows(
      sql.select_test_case_failure_breakdown,
      { assessment_id: assessmentId },
      TestCaseBreakdownRowSchema,
    ),
    sqldb.queryRows(
      sql.select_struggling_students,
      { assessment_id: assessmentId },
      StrugglingStudentRowSchema,
    ),
    sqldb.queryRows(
      sql.select_cross_assessment_repeat_pairs,
      { assessment_id: assessmentId },
      RepeatPairRowSchema,
    ),
    sqldb.queryRows(
      sql.select_submission_hour_timeline,
      { assessment_id: assessmentId },
      SubmissionHourTimelineDbRowSchema,
    ),
    sqldb.queryRows(
      sql.select_whitelisted_pairs,
      { assessment_id: assessmentId },
      WhitelistedPairDbRowSchema,
    ),
    sqldb.queryRows(
      sql.select_integrity_review_audit_logs_for_assessment,
      { assessment_id: assessmentId },
      AuditLogDbRowSchema,
    ),
    sqldb.queryRows(
      sql.select_assessment_clean_code_kudos,
      { assessment_id: assessmentId },
      AssessmentCleanCodeKudosDbRowSchema,
    ),
    sqldb.queryOptionalRow(
      sql.select_assessment_pending_changes_since_last_run,
      { assessment_id: assessmentId },
      z.object({ new_submissions_count: z.number().int().default(0) }),
    ),
  ]);

  const [baselineStatus, rawQuestionRefs] = metaRow
    ? await Promise.all([
        sqldb.queryRow(
          sql.select_course_instance_baseline_status,
          { course_instance_id: metaRow.course_instance_id },
          z.object({
            baseline_assessments: z.number().int(),
            analyzed_baseline_assessments: z.number().int(),
          }),
        ),
        assessmentQuestions.length > 0
          ? sqldb.queryRows(
              sql.select_question_references_for_assessment,
              {
                course_id: metaRow.course_id,
                question_ids: assessmentQuestions.map((q) => q.question_id),
              },
              z.object({
                id: IdSchema,
                question_id: IdSchema,
                qid: z.string(),
                kind: z.enum(['solution', 'ai_canary']),
                label: z.string(),
                code_text: z.string(),
                updated_at: DateFromISOString,
              }),
            )
          : Promise.resolve([]),
      ])
    : [{ baseline_assessments: 0, analyzed_baseline_assessments: 0 }, []];

  const questionReferences: QuestionReferenceRow[] = rawQuestionRefs.map((r) => ({
    ...r,
    updated_at: r.updated_at.toISOString(),
  }));

  const questionOptions: AssessmentQuestionOption[] = assessmentQuestions.map((q) => ({
    question_id: q.question_id,
    qid: q.qid,
    question_title: q.question_title,
  }));

  const hourTimeline: SubmissionHourTimelineRow[] = rawHourTimeline.map((row) => ({
    hour_bucket: row.hour_bucket.toISOString(),
    total_submissions: row.total_submissions,
    passed_submissions: row.passed_submissions,
    due_date: row.due_date ? row.due_date.toISOString() : null,
  }));

  const whitelistedPairs: WhitelistedPairRow[] = rawWhitelistedPairs.map((row) => ({
    ...row,
    created_at: row.created_at.toISOString(),
  }));

  const auditLogs: IntegrityAuditLogRow[] = rawAuditLogs.map((row) => ({
    ...row,
    created_at: row.created_at.toISOString(),
  }));

  const awardedKudos: AssessmentCleanCodeKudosRow[] = rawAwardedKudos.map((row) => ({
    ...row,
    created_at: row.created_at.toISOString(),
  }));

  const activeRun =
    latestAnyRun &&
    latestAnyRun.status !== 'completed' &&
    (!latestRun || latestAnyRun.created_at.getTime() >= latestRun.created_at.getTime())
      ? {
          id: latestAnyRun.id,
          status: latestAnyRun.status,
          summary_json: latestAnyRun.summary_json,
          created_at: latestAnyRun.created_at.toISOString(),
        }
      : null;

  if (!latestRun) {
    return {
      isBaseline: metaRow?.is_baseline ?? false,
      scoringPreset: metaRow?.scoring_preset ?? 'standard_homework',
      autoAnalysisEnabled: metaRow?.auto_analysis_enabled ?? true,
      requireVerifiedCraftForCrowns: metaRow?.require_verified_craft_for_crowns ?? true,
      pendingNewSubmissionsCount: pendingChangesRow?.new_submissions_count ?? 0,
      allowedConstructs: metaRow?.allowed_constructs_json ?? [],
      disallowedConstructs: metaRow?.disallowed_constructs_json ?? [],
      questionConstructOverrides: metaRow?.question_construct_overrides_json ?? {},
      baselineStatus,
      latestRun: null,
      activeRun,
      studentSignals: [] as StudentSignalRow[],
      similarityPairs: [] as SimilarityPairRow[],
      patientZeroByCluster: {} as Record<string, PatientZeroInfo>,
      canaryFreeAiClusters: {} as Record<string, boolean>,
      questionOptions,
      questionReferences,
      errorHeatmap,
      testCaseBreakdown,
      strugglingStudents,
      repeatPairs,
      hourTimeline,
      whitelistedPairs,
      auditLogs,
      awardedKudos,
    };
  }

  const [studentSignals, rawSimilarityPairs] = await Promise.all([
    sqldb.queryRows(
      sql.select_student_signals_for_run,
      { run_id: latestRun.id },
      StudentSignalRowSchema,
    ),
    sqldb.queryRows(
      sql.select_similarity_pairs_for_run,
      { run_id: latestRun.id },
      SimilarityPairDbRowSchema,
    ),
  ]);

  const similarityPairs: SimilarityPairRow[] = rawSimilarityPairs.map((p) => ({
    ...p,
    submitted_at_a: p.submitted_at_a.toISOString(),
    submitted_at_b: p.submitted_at_b.toISOString(),
    reviewed_at: p.reviewed_at ? p.reviewed_at.toISOString() : null,
  }));

  const patientZeroByCluster = computePatientZeroByCluster(similarityPairs, studentSignals);
  const canaryFreeAiClusters = detectCanaryFreeAiClusters(similarityPairs, studentSignals);

  return {
    isBaseline: metaRow?.is_baseline ?? false,
    scoringPreset: metaRow?.scoring_preset ?? 'standard_homework',
    autoAnalysisEnabled: metaRow?.auto_analysis_enabled ?? true,
    requireVerifiedCraftForCrowns: metaRow?.require_verified_craft_for_crowns ?? true,
    pendingNewSubmissionsCount: pendingChangesRow?.new_submissions_count ?? 0,
    allowedConstructs: metaRow?.allowed_constructs_json ?? [],
    disallowedConstructs: metaRow?.disallowed_constructs_json ?? [],
    questionConstructOverrides: metaRow?.question_construct_overrides_json ?? {},
    baselineStatus,
    latestRun,
    activeRun,
    studentSignals,
    similarityPairs,
    patientZeroByCluster,
    canaryFreeAiClusters,
    questionOptions,
    questionReferences,
    errorHeatmap,
    testCaseBreakdown,
    strugglingStudents,
    repeatPairs,
    hourTimeline,
    whitelistedPairs,
    auditLogs,
    awardedKudos,
  };
}

export async function loadPairDiffData(pairId: string, assessmentId: string) {
  const row = await sqldb.queryOptionalRow(
    sql.select_pair_for_diff,
    { pair_id: pairId, assessment_id: assessmentId },
    z.object({
      id: IdSchema,
      user_id_a: IdSchema,
      user_id_b: IdSchema,
      ast_similarity: z.number(),
      containment: z.number(),
      shared_fp_count: z.number().int().default(0),
      is_suppressed: z.boolean().default(false),
      matched_lines_json: z.object({
        a: z.array(z.number().int()).default([]),
        b: z.array(z.number().int()).default([]),
        by_file: z
          .object({
            a: z.record(z.string(), z.array(z.number().int())),
            b: z.record(z.string(), z.array(z.number().int())),
          })
          .optional(),
        rename_evidence: PairRenameEvidenceSchema.optional(),
      }),
      review_status: z.enum(['unreviewed', 'suspicious', 'confirmed', 'cleared']),
      review_stale: z.boolean().default(false),
      reviewer_notes: z.string().nullable(),
      qid: z.string(),
      question_title: z.string().nullable(),
      workspace_graded_files: z.array(z.string()).nullable(),
      uid_a: z.string(),
      name_a: z.string().nullable(),
      uid_b: z.string(),
      name_b: z.string().nullable(),
      submitted_at_a: DateFromISOString,
      submitted_at_b: DateFromISOString,
      files_a: z.array(SubmittedFileSchema).nullable(),
      files_b: z.array(SubmittedFileSchema).nullable(),
    }),
  );

  if (!row) return null;
  const filesA = extractAllPythonFiles(row.files_a, row.workspace_graded_files);
  const filesB = extractAllPythonFiles(row.files_b, row.workspace_graded_files);
  const primaryA = filesA[0] ?? { name: '', code: '' };
  const primaryB = filesB[0] ?? { name: '', code: '' };

  return {
    id: row.id,
    user_id_a: row.user_id_a,
    user_id_b: row.user_id_b,
    ast_similarity: row.ast_similarity,
    containment: row.containment,
    shared_fp_count: row.shared_fp_count,
    is_suppressed: row.is_suppressed,
    matched_lines: row.matched_lines_json,
    review_status: row.review_status,
    review_stale: row.review_stale,
    reviewer_notes: row.reviewer_notes,
    qid: row.qid,
    question_title: row.question_title,
    uid_a: row.uid_a,
    name_a: row.name_a,
    uid_b: row.uid_b,
    name_b: row.name_b,
    submitted_at_a: row.submitted_at_a.toISOString(),
    submitted_at_b: row.submitted_at_b.toISOString(),
    file_name_a: primaryA.name,
    code_a: primaryA.code,
    file_name_b: primaryB.name,
    code_b: primaryB.code,
    files_a: filesA,
    files_b: filesB,
  };
}

export async function updateSimilarityPairReview({
  pairId,
  assessmentId,
  reviewStatus,
  reviewerNotes,
  reviewerUserId,
}: {
  pairId: string;
  assessmentId: string;
  reviewStatus: 'unreviewed' | 'suspicious' | 'confirmed' | 'cleared';
  reviewerNotes: string | null;
  reviewerUserId: string;
}): Promise<void> {
  const prev = await sqldb.runInTransactionAsync(async () => {
    const existing = await sqldb.queryOptionalRow(
      sql.select_similarity_pair_by_id_for_audit,
      { pair_id: pairId, assessment_id: assessmentId },
      z.object({
        id: IdSchema,
        course_instance_id: IdSchema,
        assessment_id: IdSchema,
        question_id: IdSchema,
        user_id_a: IdSchema,
        user_id_b: IdSchema,
        review_status: z.string(),
        reviewer_notes: z.string().nullable(),
      }),
    );

    await sqldb.execute(sql.update_similarity_pair_review, {
      pair_id: pairId,
      assessment_id: assessmentId,
      review_status: reviewStatus,
      reviewer_notes: reviewerNotes,
      reviewed_by_user_id: reviewerUserId,
    });

    if (existing) {
      await sqldb.execute(sql.insert_integrity_review_audit_log, {
        course_instance_id: existing.course_instance_id,
        assessment_id: existing.assessment_id,
        entity_type: 'pair',
        entity_id: existing.id,
        question_id: existing.question_id,
        user_id_a: existing.user_id_a,
        user_id_b: existing.user_id_b,
        previous_status: existing.review_status,
        new_status: reviewStatus,
        previous_notes: existing.reviewer_notes,
        new_notes: reviewerNotes,
        changed_by_user_id: reviewerUserId,
      });
    }

    return existing;
  });

  if (prev) {
    await Promise.all([
      invalidateStudentGamificationCache(prev.course_instance_id, prev.user_id_a),
      invalidateStudentGamificationCache(prev.course_instance_id, prev.user_id_b),
    ]);
  }
}

export async function loadWorkspaceReplayData(workspaceId: string, assessmentId: string) {
  const ownership = await sqldb.queryRow(
    sql.select_workspace_belongs_to_assessment,
    { workspace_id: workspaceId, assessment_id: assessmentId },
    z.object({ allowed: z.boolean() }),
  );
  if (!ownership.allowed) return null;

  const [snapshots, telemetry, rawSubmissions] = await Promise.all([
    sqldb.queryRows(
      sql.select_workspace_snapshots,
      { workspace_id: workspaceId },
      WorkspaceSnapshotRowSchema,
    ),
    sqldb.queryRows(
      sql.select_workspace_paste_events,
      { workspace_id: workspaceId },
      WorkspaceTelemetryRowSchema,
    ),
    sqldb.queryRows(
      sql.select_workspace_submissions_timeline,
      { workspace_id: workspaceId },
      z.object({
        id: IdSchema,
        score: z.number().nullable(),
        gradable: z.boolean(),
        submitted_at: DateFromISOString,
        error_summary: z.string().default(''),
      }),
    ),
  ]);

  let firstPassAtMs: number | null = null;
  for (const s of rawSubmissions) {
    if (s.gradable && (s.score ?? 0) >= 0.9999) {
      const ts = s.submitted_at.getTime();
      if (firstPassAtMs === null || ts < firstPassAtMs) {
        firstPassAtMs = ts;
      }
    }
  }

  // Group snapshots by file and pick primary file for process verification
  const byFile = new Map<string, WorkspaceSnapshotRow[]>();
  for (const s of snapshots) {
    const arr = byFile.get(s.file_name) ?? [];
    arr.push(s);
    byFile.set(s.file_name, arr);
  }
  const primaryFileName = byFile.has('vscode_solution.py')
    ? 'vscode_solution.py'
    : ([...byFile.entries()].sort((a, b) => b[1].length - a[1].length)[0]?.[0] ??
      'vscode_solution.py');
  const primarySnaps = byFile.get(primaryFileName) ?? [];

  const primarySnapEntries = primarySnaps.map((s) => ({
    content: s.content_text,
    createdAtMs: s.created_at.getTime(),
    isSubmit: s.is_submit,
  }));

  const externalPasteInputs = telemetry
    .filter((t) => t.event_type === 'paste')
    .map((t) => ({
      id: t.id,
      pastedChars: t.pasted_chars,
      createdAtMs: t.created_at.getTime(),
      sourceArea: t.source_area,
    }));

  const pasteVerification = verifyPasteEventsAgainstSnapshots(
    primarySnapEntries,
    externalPasteInputs,
    firstPassAtMs,
  );
  const structuralProcess = analyzeStructuralProcess(primarySnapEntries, firstPassAtMs);

  const pasteVerdicts = pasteVerification.verdicts.map((v: PasteEventVerdict) => ({
    id: v.id,
    pasted_chars: v.pastedChars,
    effective_external_chars: v.effectiveExternalChars,
    created_at: new Date(v.createdAtMs).toISOString(),
    source_area: v.sourceArea,
    status: v.status,
    window_novel_chars: v.windowNovelChars,
    window_net_char_delta: v.windowNetCharDelta,
    matched_snapshot_id:
      v.matchedSnapshotIndex != null ? (primarySnaps[v.matchedSnapshotIndex]?.id ?? null) : null,
    added_preview: v.addedPreview,
  }));

  // Map each submission to its nearest snapshot on the primary file
  let markedFirstPass = false;
  const submissions = rawSubmissions.map((s) => {
    const subMs = s.submitted_at.getTime();
    let matchedSnapId: string | null = null;
    if (primarySnaps.length > 0) {
      let bestDist = Infinity;
      for (const ps of primarySnaps) {
        const d = Math.abs(ps.created_at.getTime() - subMs);
        if (d < bestDist) {
          bestDist = d;
          matchedSnapId = ps.id;
        }
      }
    }
    const isPass = s.gradable && (s.score ?? 0) >= 0.9999;
    const isFirstPass = isPass && !markedFirstPass;
    if (isFirstPass) markedFirstPass = true;
    return {
      id: s.id,
      score: s.score,
      gradable: s.gradable,
      submitted_at: s.submitted_at.toISOString(),
      error_summary: s.error_summary,
      matched_snapshot_id: matchedSnapId,
      is_first_pass: isFirstPass,
    };
  });

  // Partition workspace timeline into distinct coding sessions when gap >= 30 minutes
  const SESSION_GAP_MS = 30 * 60_000;
  interface ReplaySessionRaw {
    session_index: number;
    startMs: number;
    endMs: number;
    snapshot_count: number;
    verified_paste_count: number;
    verified_paste_chars: number;
    reclassified_paste_count: number;
    submit_count: number;
    best_score: number | null;
  }
  const sessionsRaw: ReplaySessionRaw[] = [];
  for (const snap of primarySnaps) {
    const ts = snap.created_at.getTime();
    const last = sessionsRaw.at(-1);
    if (last === undefined || ts - last.endMs >= SESSION_GAP_MS) {
      sessionsRaw.push({
        session_index: sessionsRaw.length + 1,
        startMs: ts,
        endMs: ts,
        snapshot_count: 1,
        verified_paste_count: 0,
        verified_paste_chars: 0,
        reclassified_paste_count: 0,
        submit_count: 0,
        best_score: null,
      });
    } else {
      last.endMs = ts;
      last.snapshot_count += 1;
    }
  }
  for (const v of pasteVerification.verdicts) {
    const target = sessionsRaw.find(
      (s) => v.createdAtMs >= s.startMs - 120_000 && v.createdAtMs <= s.endMs + 120_000,
    );
    if (!target) continue;
    if (v.effectiveExternalChars > 0) {
      target.verified_paste_count += 1;
      target.verified_paste_chars += v.effectiveExternalChars;
    } else {
      target.reclassified_paste_count += 1;
    }
  }
  for (const sub of rawSubmissions) {
    const subMs = sub.submitted_at.getTime();
    const target =
      sessionsRaw.find((s) => subMs >= s.startMs - 120_000 && subMs <= s.endMs + 120_000) ??
      sessionsRaw.at(-1);
    if (target === undefined) continue;
    target.submit_count += 1;
    if (sub.score != null && (target.best_score == null || sub.score > target.best_score)) {
      target.best_score = sub.score;
    }
  }
  const sessions = sessionsRaw.map((s) => ({
    session_index: s.session_index,
    start_at: new Date(s.startMs).toISOString(),
    end_at: new Date(s.endMs).toISOString(),
    duration_sec: Math.max(0, Math.round((s.endMs - s.startMs) / 1000)),
    snapshot_count: s.snapshot_count,
    verified_paste_count: s.verified_paste_count,
    verified_paste_chars: s.verified_paste_chars,
    reclassified_paste_count: s.reclassified_paste_count,
    submit_count: s.submit_count,
    best_score: s.best_score,
  }));

  // Detect undefined/foreign variable names pasted from another snippet or causing NameError
  const hintMap = new Map<string, { identifier: string; kind: string; detail_fa: string }>();
  const assignedVars = new Set<string>();
  const finalCode = primarySnaps[primarySnaps.length - 1]?.content_text ?? '';
  for (const line of finalCode.split(/\r\n|\r|\n/)) {
    const m = /^\s*([A-Za-z_]\w*)\s*=[^=]/.exec(line);
    if (m) assignedVars.add(m[1]);
  }
  for (const sub of rawSubmissions) {
    const ne = /NameError:\s*name\s+'([A-Za-z_]\w*)'\s+is not defined/i.exec(sub.error_summary);
    if (ne && !hintMap.has(ne[1])) {
      hintMap.set(ne[1], {
        identifier: ne[1],
        kind: 'name_error',
        detail_fa: `در ارسال دانشجو خطای متغیر تعریف‌نشده «${ne[1]}» رخ داده است`,
      });
    }
  }
  const PY_SAFE_ATTR_ROOTS = new Set([
    'sys',
    'math',
    're',
    'random',
    'json',
    'str',
    'int',
    'list',
    'dict',
    'set',
    'self',
  ]);
  for (const pv of pasteVerdicts) {
    if (pv.effective_external_chars <= 0 || !pv.added_preview) continue;
    for (const m of pv.added_preview.matchAll(/\b([A-Za-z_]\w*)\.(find|strip|split|replace|startswith|endswith|isdigit)\(/g)) {
      const id = m[1];
      if (!assignedVars.has(id) && !PY_SAFE_ATTR_ROOTS.has(id) && !hintMap.has(id)) {
        hintMap.set(id, {
          identifier: id,
          kind: 'undefined_pasted_var',
          detail_fa: `در Paste تاییدشده متغیر تعریف‌نشده «${id}» آمده است (احتمال کپی از کد با نام متغیر متفاوت)`,
        });
      }
    }
  }

  const verifiedExternalPastes = pasteVerdicts.filter((v) => v.effective_external_chars > 0);
  const reclassifiedPastes = pasteVerdicts.filter((v) => v.effective_external_chars === 0);
  const storyLinesFa: string[] = [];
  storyLinesFa.push(
    sessions.length >= 2
      ? `این فایل در ${sessions.length} جلسه جداگانه (${primarySnaps.length} اسنپ‌شات و ${submissions.length} ارسال) نوشته شده است.`
      : `این فایل در یک جلسه پیوسته (${primarySnaps.length} اسنپ‌شات و ${submissions.length} ارسال) شکل گرفته است.`,
  );
  if (structuralProcess.monotonicTransitions >= 3) {
    const monoPct = Math.round(structuralProcess.monotonicRatio * 100);
    storyLinesFa.push(
      `نسبت نگارش خطی (از بالا به پایین) پیش از ارسال اول ${monoPct}٪ با ${structuralProcess.structuralBacktracks} عقب‌گرد ساختاری و ${structuralProcess.majorDeletes} حذف بزرگ بوده است${structuralProcess.syntaxDebugMismatch ? ` و پس از ارسال اول ${Math.max(1, Math.round(structuralProcess.syntaxRepairSeconds / 60))} دقیقه صرف اصلاح خطای سینتکسی شده` : ''}.`,
    );
  }
  if (verifiedExternalPastes.length > 0 && reclassifiedPastes.length > 0) {
    storyLinesFa.push(
      `از میان رویدادهای Paste کلاینت، ${verifiedExternalPastes.length} مورد کد جدید واقعی (${pasteVerification.verifiedPrePassTotalPasted + pasteVerification.verifiedPostPassTotalPasted} کاراکتر) روی سرور تایید شد و ${reclassifiedPastes.length} مورد جابه‌جایی/تکرار کد خود دانشجو بود.`,
    );
  } else if (verifiedExternalPastes.length > 0) {
    storyLinesFa.push(
      `تعداد ${verifiedExternalPastes.length} رویداد Paste خارجی واقعی (${pasteVerification.verifiedPrePassTotalPasted + pasteVerification.verifiedPostPassTotalPasted} کاراکتر کد جدید) با تغییر اسنپ‌شات روی سرور تطبیق و تایید شد.`,
    );
  } else if (reclassifiedPastes.length > 0) {
    storyLinesFa.push(
      `تمامی ${reclassifiedPastes.length} رویداد Paste ثبت‌شده در مرورگر پس از تطبیق با اسنپ‌شات سرور جابه‌جایی یا تکرار کد خود دانشجو بودند (۰ کاراکتر کد جدید غریبه).`,
    );
  } else {
    storyLinesFa.push('هیچ رویداد Paste خارجی در این Workspace ثبت نشده است.');
  }

  return {
    snapshots: snapshots.map((s) => ({ ...s, created_at: s.created_at.toISOString() })),
    telemetry: telemetry.map((t) => ({ ...t, created_at: t.created_at.toISOString() })),
    submissions,
    paste_verdicts: pasteVerdicts,
    sessions,
    foreign_identifier_hints: [...hintMap.values()],
    process_summary: {
      primary_file: primaryFileName,
      first_pass_at: firstPassAtMs != null ? new Date(firstPassAtMs).toISOString() : null,
      monotonic_ratio: structuralProcess.monotonicRatio,
      monotonic_transitions: structuralProcess.monotonicTransitions,
      structural_backtracks: structuralProcess.structuralBacktracks,
      major_deletes: structuralProcess.majorDeletes,
      syntax_debug_mismatch: structuralProcess.syntaxDebugMismatch,
      syntax_repair_seconds: structuralProcess.syntaxRepairSeconds,
      verified_pre_pass_paste: pasteVerification.verifiedPrePassTotalPasted,
      verified_post_pass_paste: pasteVerification.verifiedPostPassTotalPasted,
      reclassified_self_paste: pasteVerification.reclassifiedSelfPasteChars,
      story_lines_fa: storyLinesFa,
    },
  };
}

export async function generateOralDefenseForSubmission(
  submissionId: string,
  assessmentId: string,
  coursePath: string,
): Promise<OralDefenseResult | null> {
  const cacheKey = `${submissionId}:${ALGO_VERSION}`;
  const cached = oralDefenseCache.get(cacheKey);
  if (cached) return cached;

  const row = await sqldb.queryOptionalRow(
    sql.select_submission_for_oral_defense,
    { submission_id: submissionId, assessment_id: assessmentId },
    z.object({
      submission_id: IdSchema,
      qid: z.string(),
      question_directory: z.string(),
      workspace_graded_files: z.array(z.string()).nullable(),
      uid: z.string(),
      user_name: z.string().nullable(),
      submitted_files: z.array(SubmittedFileSchema).nullable(),
    }),
  );
  if (!row) return null;

  const pyFiles = extractAllPythonFiles(row.submitted_files, row.workspace_graded_files);
  const code = pyFiles.map((f) => f.code).join('\n\n');
  const { starterCodes } = await loadQuestionStarterFiles(
    coursePath,
    row.question_directory,
    row.workspace_graded_files,
  );

  const parsed = await invokePythonScript(
    ['--oral-defense'],
    {
      code,
      files: pyFiles.map((f) => ({ name: f.name, code: f.code })),
      starter_codes: starterCodes,
    },
    z.object({
      questions: z.array(
        z.object({
          file_name: z.string().optional(),
          line: z.number().int(),
          snippet: z.string().optional(),
          question: z.string(),
          expected_answer: z.string().optional(),
        }),
      ),
    }),
    { timeoutMs: 15_000, maxStdoutBytes: 2 * 1024 * 1024 },
  );

  const result: OralDefenseResult = {
    submission_id: row.submission_id,
    qid: row.qid,
    uid: row.uid,
    user_name: row.user_name,
    questions: parsed.questions,
  };

  if (oralDefenseCache.size >= ORAL_DEFENSE_CACHE_MAX) {
    const oldestKey = oralDefenseCache.keys().next().value;
    if (oldestKey) oralDefenseCache.delete(oldestKey);
  }
  oralDefenseCache.set(cacheKey, result);
  return result;
}

export async function awardCleanCodeKudos({
  submissionId,
  assessmentId,
  awardedByUserId,
  kudosType = 'clean_code',
  note,
}: {
  submissionId: string;
  assessmentId: string;
  awardedByUserId: string;
  kudosType?: 'clean_code' | 'creative_solution';
  note: string | null;
}): Promise<void> {
  await sqldb.runInTransactionAsync(async () => {
    await sqldb.execute(sql.delete_other_submission_kudos_type, {
      submission_id: submissionId,
      assessment_id: assessmentId,
      kudos_type: kudosType,
    });
    await sqldb.execute(sql.insert_clean_code_kudos, {
      submission_id: submissionId,
      assessment_id: assessmentId,
      awarded_by_user_id: awardedByUserId,
      kudos_type: kudosType,
      note,
    });
  });
  const meta = await sqldb.queryOptionalRow(
    sql.select_assessment_module_name,
    { assessment_id: assessmentId },
    z.object({ course_instance_id: IdSchema }),
  );
  const target = await sqldb.queryOptionalRow(
    sql.select_submission_for_reference_diff,
    { submission_id: submissionId, assessment_id: assessmentId },
    z.object({ user_id: IdSchema }),
  );
  if (meta && target) {
    await invalidateStudentGamificationCache(meta.course_instance_id, target.user_id);
  }
}

export async function revokeCleanCodeKudos({
  submissionId,
  assessmentId,
}: {
  submissionId: string;
  assessmentId: string;
}): Promise<void> {
  const deleted = await sqldb.queryOptionalRow(
    sql.delete_assessment_clean_code_kudos,
    { submission_id: submissionId, assessment_id: assessmentId },
    z.object({ student_user_id: IdSchema }),
  );
  if (deleted) {
    const meta = await sqldb.queryOptionalRow(
      sql.select_assessment_module_name,
      { assessment_id: assessmentId },
      z.object({ course_instance_id: IdSchema }),
    );
    if (meta) {
      await invalidateStudentGamificationCache(meta.course_instance_id, deleted.student_user_id);
    }
  }
}

export async function decodeWatermarkUsers(text: string) {
  const userIds = decodeUserWatermarks(text);
  if (userIds.length === 0) return [];
  return sqldb.queryRows(
    sql.select_users_by_ids,
    { user_ids: userIds },
    z.object({
      id: IdSchema,
      uid: z.string(),
      name: z.string().nullable(),
    }),
  );
}

export async function loadStudentStylometryHistory(userId: string, courseInstanceId: string) {
  return sqldb.queryRows(
    sql.select_student_stylometry_history,
    { user_id: userId, course_instance_id: courseInstanceId },
    StudentStylometryHistoryRowSchema,
  );
}

export async function whitelistIntegrityPair({
  assessmentId,
  userIdA,
  userIdB,
  reason,
  createdByUserId,
  scope = 'course_instance',
}: {
  assessmentId: string;
  userIdA: string;
  userIdB: string;
  reason: string | null;
  createdByUserId: string;
  scope?: 'assessment' | 'course_instance';
}): Promise<void> {
  if (userIdA === userIdB) return;
  const query =
    scope === 'assessment'
      ? sql.upsert_whitelisted_pair_assessment
      : sql.upsert_whitelisted_pair_global;
  await sqldb.execute(query, {
    assessment_id: assessmentId,
    user_id_a: userIdA,
    user_id_b: userIdB,
    reason,
    created_by_user_id: createdByUserId,
  });
}

export async function removeWhitelistedIntegrityPair({
  assessmentId,
  userIdA,
  userIdB,
}: {
  assessmentId: string;
  userIdA: string;
  userIdB: string;
}): Promise<void> {
  await sqldb.execute(sql.delete_whitelisted_pair, {
    assessment_id: assessmentId,
    user_id_a: userIdA,
    user_id_b: userIdB,
  });
}

export async function loadSubmissionReferenceDiff(
  submissionId: string,
  assessmentId: string,
  coursePath: string,
) {
  const row = await sqldb.queryOptionalRow(
    sql.select_submission_for_reference_diff,
    { submission_id: submissionId, assessment_id: assessmentId },
    z.object({
      submission_id: IdSchema,
      question_id: IdSchema,
      qid: z.string(),
      question_title: z.string().nullable(),
      question_directory: z.string(),
      workspace_graded_files: z.array(z.string()).nullable(),
      course_id: IdSchema,
      user_id: IdSchema,
      uid: z.string(),
      user_name: z.string().nullable(),
      submitted_files: z.array(SubmittedFileSchema).nullable(),
    }),
  );
  if (!row) return null;

  const studentFiles = extractAllPythonFiles(row.submitted_files, row.workspace_graded_files);
  const primaryStudent = studentFiles[0] ?? { name: '', code: '' };

  const [{ starterCodes }, diskRefs, dbRefRows] = await Promise.all([
    loadQuestionStarterFiles(coursePath, row.question_directory, row.workspace_graded_files),
    loadDiskReferencesForQuestion(coursePath, row.question_directory),
    sqldb.queryRows(
      sql.select_question_references_for_assessment,
      { course_id: row.course_id, question_ids: [row.question_id] },
      z.object({
        id: IdSchema,
        question_id: IdSchema,
        qid: z.string(),
        kind: z.enum(['solution', 'ai_canary']),
        label: z.string(),
        code_text: z.string(),
        updated_at: DateFromISOString,
      }),
    ),
  ]);

  const rawRefs = [
    ...diskRefs,
    ...dbRefRows.map((r) => ({
      label: r.label,
      kind: r.kind,
      file_name: `db:${r.id}`,
      code: r.code_text,
    })),
  ];

  const diffOut =
    rawRefs.length > 0
      ? await invokePythonScript(
          ['--ref-diff'],
          {
            starter_codes: starterCodes,
            files: studentFiles,
            references: rawRefs.map((r) => ({ file_name: r.file_name, code: r.code })),
          },
          z.object({
            references: z.array(
              z.object({
                file_name: z.string(),
                ast_similarity: z.number(),
                containment: z.number(),
                shared_fp_count: z.number().int(),
                identifier_jaccard: z.number(),
                shared_identifiers: z.array(z.string()),
                matched_lines: z.object({
                  student: z.array(z.number().int()),
                  reference: z.array(z.number().int()),
                  by_file: z.record(z.string(), z.array(z.number().int())).optional(),
                }),
              }),
            ),
          }),
          { timeoutMs: 20_000, maxStdoutBytes: 5 * 1024 * 1024 },
        )
      : { references: [] };

  const diffByFileName = new Map(diffOut.references.map((d) => [d.file_name, d]));
  const references = rawRefs
    .map((r) => {
      const m = diffByFileName.get(r.file_name);
      return {
        ...r,
        ast_similarity: m?.ast_similarity ?? 0,
        containment: m?.containment ?? 0,
        shared_fp_count: m?.shared_fp_count ?? 0,
        identifier_jaccard: m?.identifier_jaccard ?? 0,
        shared_identifiers: m?.shared_identifiers ?? [],
        matched_lines: m?.matched_lines ?? { student: [], reference: [] },
      };
    })
    .sort(
      (a, b) =>
        Math.max(b.ast_similarity, b.containment, b.identifier_jaccard) -
        Math.max(a.ast_similarity, a.containment, a.identifier_jaccard),
    );

  return {
    submission_id: row.submission_id,
    qid: row.qid,
    question_title: row.question_title,
    user_id: row.user_id,
    uid: row.uid,
    user_name: row.user_name,
    file_name: primaryStudent.name,
    student_code: primaryStudent.code,
    student_files: studentFiles,
    references,
  };
}

export async function loadClusterTimelineData(
  assessmentId: string,
  questionId: string,
  clusterId: number,
) {
  const pairs = await sqldb.queryRows(
    sql.select_cluster_pairs_for_latest_run,
    { assessment_id: assessmentId, question_id: questionId, cluster_id: clusterId },
    z.object({
      id: IdSchema,
      question_id: IdSchema,
      qid: z.string(),
      question_title: z.string().nullable(),
      user_id_a: IdSchema,
      uid_a: z.string(),
      name_a: z.string().nullable(),
      user_id_b: IdSchema,
      uid_b: z.string(),
      name_b: z.string().nullable(),
      submission_id_a: IdSchema,
      submission_id_b: IdSchema,
      submitted_at_a: DateFromISOString,
      submitted_at_b: DateFromISOString,
      workspace_id_a: IdSchema.nullable(),
      workspace_id_b: IdSchema.nullable(),
      ast_similarity: z.number(),
      containment: z.number(),
      review_status: z.enum(['unreviewed', 'suspicious', 'confirmed', 'cleared']),
      reviewer_notes: z.string().nullable(),
      shared_bug_signal: z.boolean(),
      time_gap_seconds: z.number().int().nullable(),
    }),
  );

  if (pairs.length === 0) return null;

  const memberMap = new Map<
    string,
    {
      user_id: string;
      uid: string;
      name: string | null;
      submission_id: string;
      submitted_at: string;
      workspace_id: string | null;
    }
  >();

  for (const p of pairs) {
    if (!memberMap.has(p.user_id_a)) {
      memberMap.set(p.user_id_a, {
        user_id: p.user_id_a,
        uid: p.uid_a,
        name: p.name_a,
        submission_id: p.submission_id_a,
        submitted_at: p.submitted_at_a.toISOString(),
        workspace_id: p.workspace_id_a,
      });
    }
    if (!memberMap.has(p.user_id_b)) {
      memberMap.set(p.user_id_b, {
        user_id: p.user_id_b,
        uid: p.uid_b,
        name: p.name_b,
        submission_id: p.submission_id_b,
        submitted_at: p.submitted_at_b.toISOString(),
        workspace_id: p.workspace_id_b,
      });
    }
  }

  const workspaceIds = [
    ...new Set(
      [...memberMap.values()].map((m) => m.workspace_id).filter((id): id is string => id != null),
    ),
  ];

  const [snapRows, pasteRows] =
    workspaceIds.length > 0
      ? await Promise.all([
          sqldb.queryRows(
            sql.select_workspaces_snapshots_batch,
            { workspace_ids: workspaceIds },
            z.object({
              id: IdSchema,
              workspace_id: IdSchema,
              workspace_version: z.number().int().default(1),
              file_name: z.string(),
              char_count: z.number().int(),
              char_delta: z.number().int(),
              trigger_source: z.string(),
              created_at: DateFromISOString,
            }),
          ),
          sqldb.queryRows(
            sql.select_workspaces_paste_events_batch,
            { workspace_ids: workspaceIds },
            z.object({
              id: IdSchema,
              workspace_id: IdSchema,
              source_area: z.string().default('editor'),
              pasted_chars: z.number().int(),
              created_at: DateFromISOString,
            }),
          ),
        ])
      : [[], []];

  const snapsByWs = new Map<
    string,
    {
      id: string;
      workspace_version: number;
      file_name: string;
      char_count: number;
      char_delta: number;
      trigger_source: string;
      created_at: string;
    }[]
  >();
  for (const s of snapRows) {
    const arr = snapsByWs.get(s.workspace_id) ?? [];
    arr.push({
      id: s.id,
      workspace_version: s.workspace_version,
      file_name: s.file_name,
      char_count: s.char_count,
      char_delta: s.char_delta,
      trigger_source: s.trigger_source,
      created_at: s.created_at.toISOString(),
    });
    snapsByWs.set(s.workspace_id, arr);
  }

  const pastesByWs = new Map<
    string,
    { id: string; source_area: string; pasted_chars: number; created_at: string }[]
  >();
  for (const pe of pasteRows) {
    const arr = pastesByWs.get(pe.workspace_id) ?? [];
    arr.push({
      id: pe.id,
      source_area: pe.source_area,
      pasted_chars: pe.pasted_chars,
      created_at: pe.created_at.toISOString(),
    });
    pastesByWs.set(pe.workspace_id, arr);
  }

  const members = [...memberMap.values()]
    .sort((a, b) => a.submitted_at.localeCompare(b.submitted_at))
    .map((m) => ({
      ...m,
      snapshots: m.workspace_id ? (snapsByWs.get(m.workspace_id) ?? []) : [],
      paste_events: m.workspace_id ? (pastesByWs.get(m.workspace_id) ?? []) : [],
    }));

  return {
    question_id: questionId,
    qid: pairs[0].qid,
    question_title: pairs[0].question_title,
    cluster_id: clusterId,
    pairs: pairs.map((p) => ({
      id: p.id,
      user_id_a: p.user_id_a,
      uid_a: p.uid_a,
      name_a: p.name_a,
      user_id_b: p.user_id_b,
      uid_b: p.uid_b,
      name_b: p.name_b,
      submitted_at_a: p.submitted_at_a.toISOString(),
      submitted_at_b: p.submitted_at_b.toISOString(),
      ast_similarity: p.ast_similarity,
      containment: p.containment,
      review_status: p.review_status,
      reviewer_notes: p.reviewer_notes,
      shared_bug_signal: p.shared_bug_signal,
      time_gap_seconds: p.time_gap_seconds,
    })),
    members,
  };
}

const REVIEW_STATUS_FA: Record<string, string> = {
  unreviewed: 'بررسی‌نشده',
  oral_invited: 'دعوت به دفاع شفاهی',
  suspicious: 'مشکوک',
  confirmed: 'تخلف تأییدشده',
  cleared: 'تبرئه‌شده',
};

export interface IntegrityCsvOptions {
  blindMode?: boolean;
  persian?: boolean;
  questionId?: string;
  minRisk?: number;
  reviewStatus?: string;
  includeSuppressed?: boolean;
}

export async function buildIntegrityCsv(
  assessmentId: string,
  type: 'signals' | 'pairs',
  options: IntegrityCsvOptions = {},
): Promise<string> {
  const latestRun = await sqldb.queryOptionalRow(
    sql.select_latest_integrity_run,
    { assessment_id: assessmentId },
    IntegrityRunSchema,
  );
  const {
    blindMode = false,
    persian = false,
    questionId,
    minRisk = 0,
    reviewStatus,
    includeSuppressed = false,
  } = options;

  // Prefix UTF-8 BOM so Microsoft Excel renders Persian headers and names cleanly.
  const BOM = '\uFEFF';
  if (type === 'pairs') {
    const header = persian
      ? [
          'شناسه جفت',
          'خوشه',
          'سوال',
          'شناسه دانشجوی اول',
          'نام دانشجوی اول',
          'شناسه دانشجوی دوم',
          'نام دانشجوی دوم',
          'تشابه AST (٪)',
          'پوشش کد (٪)',
          'اثرانگشت مشترک',
          'نادیده‌گرفته‌شده',
          'باگ مشترک',
          'فاصله زمانی (ثانیه)',
          'وضعیت بررسی',
          'نیازمند بازبینی',
          'یادداشت بازبین',
        ]
      : [
          'pair_id',
          'cluster_id',
          'qid',
          'uid_a',
          'name_a',
          'uid_b',
          'name_b',
          'ast_similarity_pct',
          'containment_pct',
          'shared_fp_count',
          'is_suppressed',
          'shared_bug_signal',
          'time_gap_seconds',
          'review_status',
          'review_stale',
          'reviewer_notes',
        ];
    if (!latestRun) return `${BOM}${header.map(escapeCsvCellSafe).join(',')}\n`;
    let rows = await sqldb.queryRows(
      sql.select_similarity_pairs_for_run,
      { run_id: latestRun.id },
      SimilarityPairDbRowSchema,
    );
    if (!includeSuppressed) {
      rows = rows.filter((r) => !r.is_suppressed);
    }
    if (questionId && questionId !== 'all') {
      rows = rows.filter((r) => r.question_id === questionId);
    }
    if (reviewStatus && reviewStatus !== 'all') {
      rows = rows.filter((r) => r.review_status === reviewStatus);
    }
    const blindMap = blindMode
      ? buildDeterministicBlindMap(rows.flatMap((r) => [r.user_id_a, r.user_id_b]))
      : null;

    const lines = [
      header.map(escapeCsvCellSafe).join(','),
      ...rows.map((r) => {
        const labelA = blindMap?.get(r.user_id_a);
        const labelB = blindMap?.get(r.user_id_b);
        return [
          r.id,
          r.cluster_id ?? '',
          r.qid,
          labelA ?? r.uid_a,
          labelA ?? r.name_a ?? '',
          labelB ?? r.uid_b,
          labelB ?? r.name_b ?? '',
          r.ast_similarity,
          r.containment,
          r.shared_fp_count,
          r.is_suppressed,
          r.shared_bug_signal,
          r.time_gap_seconds ?? '',
          persian ? (REVIEW_STATUS_FA[r.review_status] ?? r.review_status) : r.review_status,
          r.review_stale,
          r.reviewer_notes ?? '',
        ]
          .map(escapeCsvCellSafe)
          .join(',');
      }),
    ];
    return `${BOM}${lines.join('\n')}\n`;
  }

  const header = persian
    ? [
        'سوال',
        'شناسه دانشجو',
        'نام دانشجو',
        'نمره ارسال',
        'امتیاز ریسک',
        'ریسک خام',
        'پوشش داده',
        'انحراف سبک',
        'بیشینه تشابه (٪)',
        'کل Paste',
        'بزرگ‌ترین Paste',
        'کل تایپ',
        'کاراکتر توضیح‌نداده',
        'تعداد اسنپ‌شات',
        'اجرای ترمینال',
        'دستور مشکوک',
        'زمان حل فعال (ثانیه)',
        'زمان کل (ثانیه)',
        'تشابه راه‌حل (٪)',
        'تشابه قناری AI (٪)',
        'واترمارک کپی‌شدگان',
        'محور تدریجی',
        'محور دیباگ',
        'محور هم‌راستایی',
        'محور استقلال',
        'وضعیت بررسی',
        'یادداشت بازبین',
        'دلایل و شواهد',
      ]
    : [
        'qid',
        'uid',
        'name',
        'submission_score',
        'risk_score',
        'raw_risk_score',
        'data_coverage',
        'drift_score',
        'max_similarity_pct',
        'total_pasted_chars',
        'max_single_paste_chars',
        'total_typed_chars',
        'unexplained_chars',
        'snapshot_count',
        'terminal_runs',
        'terminal_suspicious_cmds',
        'active_solve_seconds',
        'solve_seconds',
        'solution_similarity_pct',
        'ai_canary_similarity_pct',
        'foreign_watermark_uids',
        'axis_incremental',
        'axis_debug_cycle',
        'axis_telemetry_align',
        'axis_independence',
        'review_status',
        'reviewer_notes',
        'reasons',
      ];
  if (!latestRun) return `${BOM}${header.map(escapeCsvCellSafe).join(',')}\n`;
  let rows = await sqldb.queryRows(
    sql.select_student_signals_for_run,
    { run_id: latestRun.id },
    StudentSignalRowSchema,
  );
  if (questionId && questionId !== 'all') {
    rows = rows.filter((r) => r.question_id === questionId);
  }
  if (minRisk > 0) {
    rows = rows.filter((r) => r.risk_score >= minRisk);
  }
  if (reviewStatus && reviewStatus !== 'all') {
    rows = rows.filter((r) => r.review_status === reviewStatus);
  }
  const blindMap = blindMode ? buildDeterministicBlindMap(rows.map((r) => r.user_id)) : null;

  const lines = [
    header.map(escapeCsvCellSafe).join(','),
    ...rows.map((r) => {
      const rawAxes = Array.isArray(r.process_metrics_json.axes)
        ? (r.process_metrics_json.axes as { key?: string; score?: number | null }[])
        : [];
      const axisScore = (k: string) => {
        const found = rawAxes.find((a) => a.key === k);
        return found?.score != null ? found.score : '';
      };
      const label = blindMap?.get(r.user_id);
      return [
        r.qid,
        label ?? r.uid,
        label ?? r.user_name ?? '',
        r.submission_score ?? '',
        r.risk_score,
        r.raw_risk_score,
        r.data_coverage,
        r.drift_score,
        r.max_similarity,
        r.total_pasted_chars,
        r.max_single_paste_chars,
        r.total_typed_chars,
        r.unexplained_chars,
        r.snapshot_count,
        r.terminal_runs,
        r.terminal_suspicious_cmds,
        r.active_solve_seconds ?? '',
        r.solve_seconds ?? '',
        r.solution_similarity,
        r.ai_canary_similarity,
        blindMode ? '' : r.foreign_watermark_uids.join('; '),
        axisScore('incremental'),
        axisScore('debug_cycle'),
        axisScore('telemetry_align'),
        axisScore('independence'),
        persian ? (REVIEW_STATUS_FA[r.review_status] ?? r.review_status) : r.review_status,
        r.reviewer_notes ?? '',
        r.reasons_json.join(' | '),
      ]
        .map(escapeCsvCellSafe)
        .join(',');
    }),
  ];
  return `${BOM}${lines.join('\n')}\n`;
}
