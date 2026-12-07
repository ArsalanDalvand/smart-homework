import { spawn } from 'node:child_process';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import * as sqldb from '@prairielearn/postgres';
import { DateFromISOString, IdSchema } from '@prairielearn/zod';

import { config } from './config.js';
import {
  computeAppendOnlyRatio,
  computeMaxBurstPaste60s,
  evaluateLinearTranscription,
} from './integrity/telemetry-heuristics.js';
import { decodeUserWatermarks } from './integrity/watermark.js';

const sql = sqldb.loadSqlEquiv(import.meta.url);
const ANALYZER_SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'integrity',
  'analyze_assessment.py',
);

const SubmittedFileSchema = z.object({
  name: z.string(),
  contents: z.string(),
});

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
  internal_pasted_chars: z.number().int().default(0),
  total_typed_chars: z.number().int(),
  total_backspaces: z.number().int(),
  total_undos: z.number().int().default(0),
  total_cursor_navs: z.number().int().default(0),
  total_pauses_5s: z.number().int().default(0),
  snapshot_count: z.number().int(),
  snapshot_max_chars: z.number().int().default(0),
  max_snapshot_jump: z.number().int().default(0),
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

const AiSignalSchema = z.object({
  code: z.string(),
  label: z.string(),
});

const StylometrySchema = z.object({
  avg_var_len: z.number().default(0),
  naming_style: z.string().default('unknown'),
  comment_lines: z.number().int().default(0),
  ast_node_count: z.number().int().default(0),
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
});
export type CrossTermMatch = z.infer<typeof CrossTermMatchSchema>;

const PythonAnalyzerOutputSchema = z.object({
  pairs: z.array(
    z.object({
      question_id: IdSchema,
      user_id_a: IdSchema,
      user_id_b: IdSchema,
      submission_id_a: IdSchema,
      submission_id_b: IdSchema,
      ast_similarity: z.number(),
      containment: z.number(),
      cluster_id: z.number().int().nullable(),
      shared_bug_signal: z.boolean(),
      time_gap_seconds: z.number().int().nullable(),
      matched_lines: z.object({
        a: z.array(z.number().int()),
        b: z.array(z.number().int()),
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
        }),
      ),
    )
    .default({}),
  strategies: z.record(z.string(), z.array(StrategyClusterSchema)).default({}),
  submission_fps: z.record(z.string(), z.record(z.string(), z.array(z.string()))).default({}),
  cross_term_matches: z.record(z.string(), z.record(z.string(), CrossTermMatchSchema)).default({}),
  stats: z
    .object({
      dropped_common_fps: z.number().int().default(0),
      skipped_short_submissions: z.number().int().default(0),
    })
    .default({ dropped_common_fps: 0, skipped_short_submissions: 0 }),
});

export const IntegrityRunSchema = z.object({
  id: IdSchema,
  assessment_id: IdSchema,
  status: z.string(),
  threshold_pct: z.number(),
  summary_json: z.record(z.string(), z.unknown()),
  created_at: DateFromISOString,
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
  max_similarity: z.number(),
  total_pasted_chars: z.number().int(),
  max_single_paste_chars: z.number().int(),
  total_typed_chars: z.number().int(),
  snapshot_count: z.number().int(),
  terminal_runs: z.number().int().default(0),
  terminal_suspicious_cmds: z.number().int().default(0),
  unexplained_chars: z.number().int().default(0),
  solve_seconds: z.number().int().nullable(),
  solution_similarity: z.number().default(0),
  ai_canary_similarity: z.number().default(0),
  cross_term_similarity: z.number().default(0),
  cross_term_match_json: CrossTermMatchSchema.nullable().default(null),
  foreign_watermark_uids: z.array(z.string()).default([]),
  process_metrics_json: z.record(z.string(), z.unknown()).default({}),
  stylometry_json: StylometrySchema.default({
    avg_var_len: 0,
    naming_style: 'unknown',
    comment_lines: 0,
    ast_node_count: 0,
  }),
  ai_signals_json: z.array(AiSignalSchema),
  reasons_json: z.array(z.string()),
});
export type StudentSignalRow = z.infer<typeof StudentSignalRowSchema>;

export const SimilarityPairRowSchema = z.object({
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
  ast_similarity: z.number(),
  containment: z.number(),
  cluster_id: z.number().int().nullable(),
  shared_bug_signal: z.boolean(),
  time_gap_seconds: z.number().int().nullable(),
  matched_lines_json: z.object({
    a: z.array(z.number().int()).default([]),
    b: z.array(z.number().int()).default([]),
  }),
  review_status: z.enum(['unreviewed', 'suspicious', 'confirmed', 'cleared']),
  review_stale: z.boolean().default(false),
  reviewer_notes: z.string().nullable(),
});
export type SimilarityPairRow = z.infer<typeof SimilarityPairRowSchema>;

export const ErrorHeatmapRowSchema = z.object({
  question_id: IdSchema,
  qid: z.string(),
  question_title: z.string().nullable(),
  total_students: z.number().int(),
  passed_students: z.number().int(),
  avg_attempts: z.number(),
  median_duration_sec: z.number().int(),
  top_errors: z.array(z.object({ kind: z.string(), count: z.number().int() })),
});
export type ErrorHeatmapRow = z.infer<typeof ErrorHeatmapRowSchema>;

export const TestCaseBreakdownRowSchema = z.object({
  question_id: IdSchema,
  qid: z.string(),
  test_name: z.string(),
  total_runs: z.number().int(),
  fail_count: z.number().int(),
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
  assessment_tids: z.array(z.string()),
});
export type RepeatPairRow = z.infer<typeof RepeatPairRowSchema>;

export interface PatientZeroInfo {
  user_id: string;
  uid: string;
  name: string | null;
  reason: string;
}

const SubmissionHourTimelineDbRowSchema = z.object({
  hour_bucket: DateFromISOString,
  total_submissions: z.number().int(),
  passed_submissions: z.number().int(),
});

export interface SubmissionHourTimelineRow {
  hour_bucket: string;
  total_submissions: number;
  passed_submissions: number;
}

const WhitelistedPairDbRowSchema = z.object({
  id: IdSchema,
  user_id_a: IdSchema,
  uid_a: z.string(),
  name_a: z.string().nullable(),
  user_id_b: IdSchema,
  uid_b: z.string(),
  name_b: z.string().nullable(),
  reason: z.string().nullable(),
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
  reason: string | null;
  created_at: string;
}

export const StudentStylometryHistoryRowSchema = z.object({
  assessment_tid: z.string(),
  assessment_title: z.string().nullable(),
  qid: z.string(),
  risk_score: z.number().int(),
  max_similarity: z.number(),
  total_pasted_chars: z.number().int(),
  total_typed_chars: z.number().int(),
  snapshot_count: z.number().int(),
  terminal_runs: z.number().int(),
  stylometry_json: StylometrySchema.default({
    avg_var_len: 0,
    naming_style: 'unknown',
    comment_lines: 0,
    ast_node_count: 0,
  }),
});
export type StudentStylometryHistoryRow = z.infer<typeof StudentStylometryHistoryRowSchema>;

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
    // Add 32-char allowance for invisible student comment watermark overhead
    primaryStarterCharCount: primaryStarterCharCount > 0 ? primaryStarterCharCount + 32 : 0,
  };
}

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

function extractPrimaryPythonCode(files: z.infer<typeof SubmittedFileSchema>[] | null): {
  fileName: string;
  code: string;
} {
  if (!files?.length) return { fileName: '', code: '' };
  const preferred =
    files.find((f) => f.name.endsWith('vscode_solution.py')) ??
    files.find((f) => f.name.endsWith('.py')) ??
    files[0];
  const code = Buffer.from(preferred.contents, 'base64').toString('utf8');
  return { fileName: preferred.name, code };
}

function invokePythonAnalyzer(
  payload: unknown,
): Promise<z.infer<typeof PythonAnalyzerOutputSchema>> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [ANALYZER_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Python integrity analyzer exited with code ${code}: ${stderr}`));
        return;
      }
      try {
        resolve(PythonAnalyzerOutputSchema.parse(JSON.parse(stdout)));
      } catch (err) {
        reject(new Error(`Failed to parse analyzer output: ${String(err)}`));
      }
    });

    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export async function runAssessmentIntegrityAnalysis({
  assessmentId,
  authnUserId,
  coursePath,
  thresholdPct = 75,
  maxDfRatio = 0.45,
}: {
  assessmentId: string;
  authnUserId: string;
  coursePath: string;
  thresholdPct?: number;
  maxDfRatio?: number;
}): Promise<{ runId: string; carriedOverReviews: number; staleReviews: number }> {
  const [
    moduleRow,
    submissions,
    failedHashes,
    telemetryRows,
    priorReviewedPairs,
    externalPasteRows,
    snapshotTextRows,
  ] = await Promise.all([
    sqldb.queryOptionalRow(
      sql.select_assessment_module_name,
      { assessment_id: assessmentId },
      z.object({
        module_name: z.string().nullable(),
        course_instance_id: IdSchema,
        course_id: IdSchema,
        is_baseline: z.boolean().default(false),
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
      sql.select_assessment_external_paste_events,
      { assessment_id: assessmentId },
      z.object({
        variant_id: IdSchema,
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
      }),
    ),
  ]);

  const externalPastesByVariant = new Map<
    string,
    { pasted_chars: number; created_at_ms: number }[]
  >();
  for (const row of externalPasteRows) {
    const arr = externalPastesByVariant.get(row.variant_id) ?? [];
    arr.push({ pasted_chars: row.pasted_chars, created_at_ms: row.created_at.getTime() });
    externalPastesByVariant.set(row.variant_id, arr);
  }

  const snapshotsByVariantFile = new Map<string, Map<string, string[]>>();
  for (const row of snapshotTextRows) {
    let byFile = snapshotsByVariantFile.get(row.variant_id);
    if (!byFile) {
      byFile = new Map();
      snapshotsByVariantFile.set(row.variant_id, byFile);
    }
    const arr = byFile.get(row.file_name) ?? [];
    arr.push(row.content_text);
    byFile.set(row.file_name, arr);
  }

  // Load personal in-class baseline profiles & cross-term archived fingerprints
  const questionIds = [...new Set(submissions.map((s) => s.question_id))];
  const [baselineRows, archivedFpRows] =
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
                z.object({
                  user_id: IdSchema,
                  stylometry_json: StylometrySchema.default({
                    avg_var_len: 0,
                    naming_style: 'unknown',
                    comment_lines: 0,
                    ast_node_count: 0,
                  }),
                  solve_seconds: z.number().int().nullable(),
                }),
              ),
          sqldb.queryRows(
            sql.select_archived_question_fingerprints,
            {
              course_id: moduleRow.course_id,
              course_instance_id: moduleRow.course_instance_id,
              question_ids: questionIds,
            },
            z.object({
              question_id: IdSchema,
              course_instance_name: z.string(),
              assessment_tid: z.string(),
              uid: z.string(),
              fp_hashes: z.array(z.string()).default([]),
            }),
          ),
        ])
      : [[], []];

  // Aggregate personal baseline stylometry per student from in-class baseline assessments
  const baselineByUser = new Map<
    string,
    { dominantStyle: string; avgVarLen: number; samples: number }
  >();
  if (baselineRows.length > 0) {
    const grouped = new Map<string, { styles: Map<string, number>; varLens: number[] }>();
    for (const row of baselineRows) {
      const entry = grouped.get(row.user_id) ?? { styles: new Map(), varLens: [] };
      const st = row.stylometry_json.naming_style;
      if (st && st !== 'unknown' && st !== 'none') {
        entry.styles.set(st, (entry.styles.get(st) ?? 0) + 1);
      }
      if (row.stylometry_json.avg_var_len > 0) {
        entry.varLens.push(row.stylometry_json.avg_var_len);
      }
      grouped.set(row.user_id, entry);
    }
    for (const [uid, g] of grouped.entries()) {
      let dominantStyle = 'unknown';
      let maxCnt = 0;
      for (const [st, cnt] of g.styles.entries()) {
        if (cnt > maxCnt) {
          maxCnt = cnt;
          dominantStyle = st;
        }
      }
      const avgVarLen =
        g.varLens.length > 0 ? g.varLens.reduce((a, b) => a + b, 0) / g.varLens.length : 0;
      baselineByUser.set(uid, { dominantStyle, avgVarLen, samples: g.varLens.length });
    }
  }

  const archivedByQuestion = new Map<
    string,
    { course_instance_name: string; assessment_tid: string; uid: string; fp_hashes: string[] }[]
  >();
  for (const row of archivedFpRows) {
    const arr = archivedByQuestion.get(row.question_id) ?? [];
    arr.push({
      course_instance_name: row.course_instance_name,
      assessment_tid: row.assessment_tid,
      uid: row.uid,
      fp_hashes: row.fp_hashes,
    });
    archivedByQuestion.set(row.question_id, arr);
  }

  const priorReviewByKey = new Map(
    priorReviewedPairs.map((r) => [`${r.question_id}:${r.user_id_a}:${r.user_id_b}`, r]),
  );

  const failedHashMap = new Map<string, string[]>();
  for (const row of failedHashes) {
    const key = `${row.question_id}:${row.user_id}`;
    const list = failedHashMap.get(key) ?? [];
    list.push(row.error_hash);
    failedHashMap.set(key, list);
  }

  const telemetryByVariant = new Map(telemetryRows.map((r) => [r.variant_id, r]));

  // Group submissions by question
  const byQuestion = new Map<string, z.infer<typeof CodeSubmissionRowSchema>[]>();
  for (const sub of submissions) {
    const list = byQuestion.get(sub.question_id) ?? [];
    list.push(sub);
    byQuestion.set(sub.question_id, list);
  }

  const analyzerQuestions = [];
  const medianSolveByQuestion = new Map<string, number>();
  const starterCharCountByQuestion = new Map<string, number>();

  for (const [questionId, qSubs] of byQuestion.entries()) {
    const first = qSubs[0];
    const testsDir = path.join(coursePath, 'questions', first.question_directory, 'tests');
    const { starterCodes, primaryStarterCharCount } = await loadQuestionStarterFiles(
      coursePath,
      first.question_directory,
      first.workspace_graded_files,
    );
    starterCharCountByQuestion.set(questionId, primaryStarterCharCount);

    let solutionCode = '';
    try {
      solutionCode = await fsPromises.readFile(path.join(testsDir, 'solution.py'), 'utf8');
    } catch {
      // No reference solution file for this question.
    }

    const aiCanaryCodes: string[] = [];
    try {
      const canaryDir = path.join(testsDir, 'ai_canaries');
      const entries = await fsPromises.readdir(canaryDir);
      for (const name of entries.filter((f) => f.endsWith('.py')).slice(0, 10)) {
        aiCanaryCodes.push(await fsPromises.readFile(path.join(canaryDir, name), 'utf8'));
      }
    } catch {
      // Optional tests/ai_canaries/ folder does not exist.
    }

    const solveTimes = qSubs
      .map((s) => s.solve_seconds)
      .filter((v): v is number => v != null && v > 0);
    medianSolveByQuestion.set(questionId, computeMedian(solveTimes));

    analyzerQuestions.push({
      question_id: questionId,
      starter_codes: starterCodes,
      solution_code: solutionCode,
      ai_canary_codes: aiCanaryCodes,
      archived_submissions: archivedByQuestion.get(questionId) ?? [],
      submissions: qSubs.map((s) => ({
        user_id: s.user_id,
        submission_id: s.submission_id,
        score: s.score ?? 0,
        submitted_at_ts: Math.floor(s.submitted_at.getTime() / 1000),
        code: extractPrimaryPythonCode(s.submitted_files).code,
        failed_error_hashes: failedHashMap.get(`${questionId}:${s.user_id}`) ?? [],
      })),
    });
  }

  const analysis = await invokePythonAnalyzer({
    threshold: thresholdPct / 100,
    max_df_ratio: maxDfRatio,
    module_name: moduleRow?.module_name ?? 'S0',
    questions: analyzerQuestions,
  });

  // Track max similarity & shared-bug per (question_id, user_id)
  const maxSimByKey = new Map<string, { sim: number; sharedBug: boolean }>();
  for (const pair of analysis.pairs) {
    const sim = Math.max(pair.ast_similarity, pair.containment);
    for (const uid of [pair.user_id_a, pair.user_id_b]) {
      const key = `${pair.question_id}:${uid}`;
      const prev = maxSimByKey.get(key);
      if (!prev || sim > prev.sim) {
        maxSimByKey.set(key, {
          sim,
          sharedBug: (prev?.sharedBug ?? false) || pair.shared_bug_signal,
        });
      }
    }
  }

  // Scan all submitted Python files for foreign student watermarks (single batched user lookup)
  const foreignWmIdsBySub = new Map<string, string[]>();
  const allForeignIds = new Set<string>();
  for (const sub of submissions) {
    const code = extractPrimaryPythonCode(sub.submitted_files).code;
    const wmIds = decodeUserWatermarks(code).filter((id) => id !== sub.user_id);
    if (wmIds.length > 0) {
      foreignWmIdsBySub.set(sub.submission_id, wmIds);
      for (const id of wmIds) allForeignIds.add(id);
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

  let highRiskCount = 0;
  let mediumRiskCount = 0;
  const computedSignals = submissions.map((sub, idx) => {
    const key = `${sub.question_id}:${sub.user_id}`;
    const simInfo = maxSimByKey.get(key);
    const maxSimilarity = simInfo?.sim ?? 0;
    const telemetry = telemetryByVariant.get(sub.variant_id);
    const totalPasted = telemetry?.total_pasted_chars ?? 0;
    const maxSinglePaste = telemetry?.max_single_paste_chars ?? 0;
    const internalPasted = telemetry?.internal_pasted_chars ?? 0;
    const totalTyped = telemetry?.total_typed_chars ?? 0;
    const totalBackspaces = telemetry?.total_backspaces ?? 0;
    const totalUndos = telemetry?.total_undos ?? 0;
    const totalCursorNavs = telemetry?.total_cursor_navs ?? 0;
    const totalPauses5s = telemetry?.total_pauses_5s ?? 0;
    const snapshotCount = telemetry?.snapshot_count ?? 0;
    const snapshotMaxChars = telemetry?.snapshot_max_chars ?? 0;
    const maxSnapshotJump = telemetry?.max_snapshot_jump ?? 0;
    const maxBurstPaste60s = computeMaxBurstPaste60s(
      externalPastesByVariant.get(sub.variant_id) ?? [],
    );

    const byFile = snapshotsByVariantFile.get(sub.variant_id);
    const primarySnapList =
      byFile?.get('vscode_solution.py') ??
      (byFile ? [...byFile.values()].sort((a, b) => b.length - a.length)[0] : undefined) ??
      [];
    const appendOnly = computeAppendOnlyRatio(primarySnapList);
    const { terminalRuns, suspiciousCmds } = terminalTelemetryList[idx] ?? {
      terminalRuns: 0,
      suspiciousCmds: 0,
    };
    const aiSignals = analysis.ai_signals[sub.question_id]?.[sub.user_id] ?? [];
    const stylometry = analysis.stylometry[sub.question_id]?.[sub.user_id] ?? {
      avg_var_len: 0,
      naming_style: 'unknown',
      comment_lines: 0,
      ast_node_count: 0,
    };
    const canarySim = analysis.canary_sims[sub.question_id]?.[sub.user_id] ?? {
      solution_similarity: 0,
      ai_canary_similarity: 0,
    };
    const codeLen = extractPrimaryPythonCode(sub.submitted_files).code.length;
    const starterCharCount = starterCharCountByQuestion.get(sub.question_id) ?? 0;

    // Host-side Telemetry Gap detection (catches curl/drag-drop/JS-disabled bypasses)
    const netCodeGrowth = Math.max(0, Math.max(codeLen, snapshotMaxChars) - starterCharCount);
    const explainedInput = Math.round(totalTyped * 1.45) + totalPasted + 80;
    const rawGap = Math.max(0, netCodeGrowth - explainedInput);
    const hasTelemetryOrJump =
      totalTyped + totalPasted > 0 ||
      (snapshotCount >= 2 && maxSnapshotJump >= 180 && totalPasted < 50);
    const unexplainedChars =
      sub.workspace_id != null &&
      snapshotCount >= 1 &&
      netCodeGrowth >= 180 &&
      rawGap >= 160 &&
      hasTelemetryOrJump
        ? rawGap
        : 0;

    const foreignWatermarkUids = (foreignWmIdsBySub.get(sub.submission_id) ?? [])
      .map((id) => uidByUserId.get(id))
      .filter((u): u is string => Boolean(u));

    let risk = 0;
    const reasons: string[] = [];

    if (foreignWatermarkUids.length > 0) {
      risk += 40;
      reasons.push(`واترمارک فایل دانشجوی دیگر (${foreignWatermarkUids.join(', ')})`);
    }

    if (maxSinglePaste >= 120) {
      risk += 35;
      reasons.push(`Paste حجیم (${maxSinglePaste} کاراکتر)`);
    } else if (maxBurstPaste60s >= 120) {
      risk += 25;
      reasons.push(`Paste تکه‌تکه (${maxBurstPaste60s} کاراکتر در ۶۰ ثانیه)`);
    } else if (maxSinglePaste >= 60) {
      risk += 20;
      reasons.push(`Paste مشکوک (${maxSinglePaste} کاراکتر)`);
    }

    if (unexplainedChars >= 300) {
      risk += 25;
      reasons.push(`رشد کد بدون توضیح (${unexplainedChars} کاراکتر خارج از تایپ/Paste)`);
    } else if (unexplainedChars >= 160) {
      risk += 15;
      reasons.push(`رشد کد بدون توضیح (${unexplainedChars} کاراکتر)`);
    }

    if (suspiciousCmds > 0) {
      risk += 15;
      reasons.push(`دستور مشکوک در ترمینال (${suspiciousCmds} مورد)`);
    }

    const totalInput = totalTyped + totalPasted;
    if (totalInput > 0 && totalPasted >= 80 && totalPasted / totalInput >= 0.6) {
      risk += 10;
      reasons.push(`نسبت بالای Paste (${Math.round((totalPasted / totalInput) * 100)}٪)`);
    }

    // Upgraded linear transcription ("fake typing") heuristic incorporating Undo,
    // cursor navigation, thinking pauses, and host-side append-only snapshot ratio.
    const linearEval = evaluateLinearTranscription({
      editorTypedChars: totalTyped,
      editorBackspaces: totalBackspaces,
      editorUndos: totalUndos,
      editorCursorNavs: totalCursorNavs,
      editorPauses5s: totalPauses5s,
      appendOnlyRatio: appendOnly.ratio,
      appendOnlyTransitions: appendOnly.transitions,
      terminalRuns,
      numberAttempts: sub.number_attempts,
      passed: (sub.score ?? 0) >= 1,
    });
    if (linearEval.flagged && linearEval.reason) {
      risk += 15;
      reasons.push(linearEval.reason);
    }

    if (maxSimilarity >= 90) {
      risk += 35;
      reasons.push(`تشابه AST بسیار بالا (${maxSimilarity}٪)`);
    } else if (maxSimilarity >= thresholdPct) {
      risk += 25;
      reasons.push(`تشابه AST بالا (${maxSimilarity}٪)`);
    }

    if (simInfo?.sharedBug) {
      risk += 10;
      reasons.push('اشتراک خطای قبلی با هم‌کلاسی');
    }

    if (aiSignals.length > 0) {
      risk += Math.min(25, aiSignals.length * 10);
      reasons.push(`ردپای ساختار تدریس‌نشده/AI (${aiSignals.length} مورد)`);
    }

    const medianSec = medianSolveByQuestion.get(sub.question_id) ?? 0;
    if (
      medianSec >= 120 &&
      sub.solve_seconds != null &&
      sub.solve_seconds > 0 &&
      sub.solve_seconds < medianSec * 0.2 &&
      (sub.score ?? 0) >= 1
    ) {
      risk += 15;
      reasons.push(
        `حل فوق‌سریع (${sub.solve_seconds} ثانیه در برابر میانه ${Math.round(medianSec)} ثانیه)`,
      );
    }

    if ((sub.score ?? 0) >= 1 && snapshotCount <= 1 && codeLen >= 120 && totalPasted >= 60) {
      risk += 10;
      reasons.push('ارسال کامل بدون تاریخچه تدریجی کدنویسی');
    }

    if (canarySim.ai_canary_similarity >= thresholdPct) {
      risk += 25;
      reasons.push(`تشابه با کد نمونه AI (${canarySim.ai_canary_similarity}٪)`);
    }

    if (canarySim.solution_similarity >= 90 && codeLen >= 140) {
      risk += 15;
      reasons.push(`تشابه بسیار بالا با راه‌حل مرجع (${canarySim.solution_similarity}٪)`);
    }

    const qCrossTerm = Object.hasOwn(analysis.cross_term_matches, sub.question_id)
      ? analysis.cross_term_matches[sub.question_id]
      : undefined;
    const crossTermMatch: CrossTermMatch | null =
      qCrossTerm && Object.hasOwn(qCrossTerm, sub.user_id) ? qCrossTerm[sub.user_id] : null;
    const crossTermSimilarity = crossTermMatch ? crossTermMatch.similarity : 0;
    if (crossTermMatch) {
      risk += 30;
      reasons.push(
        `تشابه بین‌ترمی/بین‌سکشنی (${crossTermMatch.similarity}٪ — ${crossTermMatch.course_instance_name})`,
      );
    }

    const baseline = baselineByUser.get(sub.user_id);
    if (
      baseline &&
      baseline.dominantStyle !== 'unknown' &&
      stylometry.naming_style !== 'unknown' &&
      stylometry.naming_style !== 'none' &&
      stylometry.naming_style !== baseline.dominantStyle &&
      baseline.avgVarLen > 0 &&
      Math.abs(stylometry.avg_var_len - baseline.avgVarLen) >= 3.5
    ) {
      risk += 15;
      reasons.push(
        `انحراف از سبک تمرین کلاسی حضوری (${baseline.dominantStyle} ← ${stylometry.naming_style})`,
      );
    }

    risk = Math.min(100, risk);
    if (risk >= 65) highRiskCount += 1;
    else if (risk >= 35) mediumRiskCount += 1;

    return {
      sub,
      risk,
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
        total_backspaces: totalBackspaces,
        total_undos: totalUndos,
        total_cursor_navs: totalCursorNavs,
        total_pauses_5s: totalPauses5s,
        append_only_ratio: appendOnly.ratio,
        max_burst_paste_60s: maxBurstPaste60s,
        internal_paste_chars: internalPasted,
        max_snapshot_jump: maxSnapshotJump,
      },
      stylometry,
      aiSignals,
      reasons,
    };
  });

  // Compute carried-over TA review counts before persisting summary
  let carriedOverReviews = 0;
  let staleReviews = 0;
  const enrichedPairs = analysis.pairs.map((pair) => {
    const prior = priorReviewByKey.get(`${pair.question_id}:${pair.user_id_a}:${pair.user_id_b}`);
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

  const summary = {
    total_submissions: submissions.length,
    flagged_pairs: analysis.pairs.length,
    high_risk_count: highRiskCount,
    medium_risk_count: mediumRiskCount,
    max_df_ratio: maxDfRatio,
    dropped_common_fps: analysis.stats.dropped_common_fps,
    skipped_short_submissions: analysis.stats.skipped_short_submissions,
    carried_over_reviews: carriedOverReviews,
    stale_reviews: staleReviews,
    strategies: analysis.strategies,
  };

  const runId = await sqldb.runInTransactionAsync(async () => {
    const runRow = await sqldb.queryRow(
      sql.insert_integrity_run,
      {
        assessment_id: assessmentId,
        authn_user_id: authnUserId,
        threshold_pct: thresholdPct,
        summary_json: JSON.stringify(summary),
      },
      z.object({ id: IdSchema, created_at: DateFromISOString }),
    );

    for (const item of enrichedPairs) {
      const { pair } = item;
      await sqldb.execute(sql.insert_similarity_pair, {
        run_id: runRow.id,
        assessment_id: assessmentId,
        question_id: pair.question_id,
        user_id_a: pair.user_id_a,
        user_id_b: pair.user_id_b,
        submission_id_a: pair.submission_id_a,
        submission_id_b: pair.submission_id_b,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        cluster_id: pair.cluster_id,
        shared_bug_signal: pair.shared_bug_signal,
        time_gap_seconds: pair.time_gap_seconds,
        matched_lines_json: JSON.stringify(pair.matched_lines),
        review_status: item.reviewStatus,
        review_stale: item.reviewStale,
        reviewer_notes: item.reviewerNotes,
        reviewed_by_user_id: item.reviewedByUserId,
        reviewed_at: item.reviewedAt,
      });
    }

    for (const sig of computedSignals) {
      await sqldb.execute(sql.insert_student_signal, {
        run_id: runRow.id,
        assessment_id: assessmentId,
        question_id: sig.sub.question_id,
        user_id: sig.sub.user_id,
        variant_id: sig.sub.variant_id,
        workspace_id: sig.sub.workspace_id,
        submission_id: sig.sub.submission_id,
        risk_score: sig.risk,
        max_similarity: sig.maxSimilarity,
        total_pasted_chars: sig.totalPasted,
        max_single_paste_chars: sig.maxSinglePaste,
        total_typed_chars: sig.totalTyped,
        snapshot_count: sig.snapshotCount,
        terminal_runs: sig.terminalRuns,
        terminal_suspicious_cmds: sig.suspiciousCmds,
        unexplained_chars: sig.unexplainedChars,
        solve_seconds: sig.sub.solve_seconds,
        solution_similarity: sig.solutionSimilarity,
        ai_canary_similarity: sig.aiCanarySimilarity,
        cross_term_similarity: sig.crossTermSimilarity,
        cross_term_match_json: sig.crossTermMatch ? JSON.stringify(sig.crossTermMatch) : null,
        foreign_watermark_uids: JSON.stringify(sig.foreignWatermarkUids),
        process_metrics_json: JSON.stringify(sig.processMetrics),
        stylometry_json: JSON.stringify(sig.stylometry),
        ai_signals_json: JSON.stringify(sig.aiSignals),
        reasons_json: JSON.stringify(sig.reasons),
      });

      const qSubFps = Object.hasOwn(analysis.submission_fps, sig.sub.question_id)
        ? analysis.submission_fps[sig.sub.question_id]
        : undefined;
      const subFps =
        qSubFps && Object.hasOwn(qSubFps, sig.sub.user_id) ? qSubFps[sig.sub.user_id] : undefined;
      if (moduleRow && subFps && subFps.length >= 3) {
        await sqldb.execute(sql.upsert_question_fingerprint, {
          course_id: moduleRow.course_id,
          course_instance_id: moduleRow.course_instance_id,
          assessment_id: assessmentId,
          question_id: sig.sub.question_id,
          user_id: sig.sub.user_id,
          submission_id: sig.sub.submission_id,
          fp_hashes: JSON.stringify(subFps),
        });
      }
    }

    return runRow.id;
  });

  return { runId, carriedOverReviews, staleReviews };
}

function computePatientZeroByCluster(
  similarityPairs: SimilarityPairRow[],
  studentSignals: StudentSignalRow[],
): Record<string, PatientZeroInfo> {
  const signalByKey = new Map(studentSignals.map((s) => [`${s.question_id}:${s.user_id}`, s]));
  const clusterMembers = new Map<
    string,
    Map<string, { user_id: string; uid: string; name: string | null; submission_id: string }>
  >();

  for (const p of similarityPairs) {
    if (p.cluster_id == null) continue;
    const cKey = `${p.question_id}:${p.cluster_id}`;
    const members = clusterMembers.get(cKey) ?? new Map();
    members.set(p.user_id_a, {
      user_id: p.user_id_a,
      uid: p.uid_a,
      name: p.name_a,
      submission_id: p.submission_id_a,
    });
    members.set(p.user_id_b, {
      user_id: p.user_id_b,
      uid: p.uid_b,
      name: p.name_b,
      submission_id: p.submission_id_b,
    });
    clusterMembers.set(cKey, members);
  }

  const result: Record<string, PatientZeroInfo> = {};
  for (const [cKey, members] of clusterMembers.entries()) {
    const questionId = cKey.split(':')[0];
    let best: {
      member: { user_id: string; uid: string; name: string | null; submission_id: string };
      score: number;
      reason: string;
    } | null = null;

    for (const m of members.values()) {
      const sig = signalByKey.get(`${questionId}:${m.user_id}`);
      const snaps = sig?.snapshot_count ?? 0;
      const pasted = sig?.total_pasted_chars ?? 0;
      const typed = sig?.total_typed_chars ?? 0;
      // Higher authorship score: more snapshots, more typed chars, less paste, earlier submission ID
      const subIdNum = Number(m.submission_id) || 0;
      const authorshipScore = snaps * 5 + Math.min(typed, 600) / 30 - pasted / 30 - subIdNum / 1e7;

      const reasonParts: string[] = [];
      if (snaps > 0) reasonParts.push(`${snaps} اسنپ‌شات`);
      if (pasted === 0) reasonParts.push('بدون Paste');
      reasonParts.push(`ارسال #${m.submission_id}`);

      if (!best || authorshipScore > best.score) {
        best = {
          member: m,
          score: authorshipScore,
          reason: reasonParts.join('، '),
        };
      }
    }

    if (best) {
      result[cKey] = {
        user_id: best.member.user_id,
        uid: best.member.uid,
        name: best.member.name,
        reason: best.reason,
      };
    }
  }

  return result;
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

export async function loadAssessmentIntegrityDashboard(assessmentId: string) {
  const [
    metaRow,
    latestRun,
    errorHeatmap,
    testCaseBreakdown,
    strugglingStudents,
    repeatPairs,
    rawHourTimeline,
    rawWhitelistedPairs,
  ] = await Promise.all([
    sqldb.queryOptionalRow(
      sql.select_assessment_module_name,
      { assessment_id: assessmentId },
      z.object({
        module_name: z.string().nullable(),
        course_instance_id: IdSchema,
        course_id: IdSchema,
        is_baseline: z.boolean().default(false),
      }),
    ),
    sqldb.queryOptionalRow(
      sql.select_latest_integrity_run,
      { assessment_id: assessmentId },
      IntegrityRunSchema,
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
  ]);

  const hourTimeline: SubmissionHourTimelineRow[] = rawHourTimeline.map((row) => ({
    hour_bucket: row.hour_bucket.toISOString(),
    total_submissions: row.total_submissions,
    passed_submissions: row.passed_submissions,
  }));

  const whitelistedPairs: WhitelistedPairRow[] = rawWhitelistedPairs.map((row) => ({
    ...row,
    created_at: row.created_at.toISOString(),
  }));

  if (!latestRun) {
    return {
      isBaseline: metaRow?.is_baseline ?? false,
      latestRun: null,
      studentSignals: [] as StudentSignalRow[],
      similarityPairs: [] as SimilarityPairRow[],
      patientZeroByCluster: {} as Record<string, PatientZeroInfo>,
      errorHeatmap,
      testCaseBreakdown,
      strugglingStudents,
      repeatPairs,
      hourTimeline,
      whitelistedPairs,
    };
  }

  const [studentSignals, similarityPairs] = await Promise.all([
    sqldb.queryRows(
      sql.select_student_signals_for_run,
      { run_id: latestRun.id },
      StudentSignalRowSchema,
    ),
    sqldb.queryRows(
      sql.select_similarity_pairs_for_run,
      { run_id: latestRun.id },
      SimilarityPairRowSchema,
    ),
  ]);

  const patientZeroByCluster = computePatientZeroByCluster(similarityPairs, studentSignals);

  return {
    isBaseline: metaRow?.is_baseline ?? false,
    latestRun,
    studentSignals,
    similarityPairs,
    patientZeroByCluster,
    errorHeatmap,
    testCaseBreakdown,
    strugglingStudents,
    repeatPairs,
    hourTimeline,
    whitelistedPairs,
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
      matched_lines_json: z.object({
        a: z.array(z.number().int()).default([]),
        b: z.array(z.number().int()).default([]),
      }),
      review_status: z.enum(['unreviewed', 'suspicious', 'confirmed', 'cleared']),
      review_stale: z.boolean().default(false),
      reviewer_notes: z.string().nullable(),
      qid: z.string(),
      question_title: z.string().nullable(),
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
  const codeA = extractPrimaryPythonCode(row.files_a);
  const codeB = extractPrimaryPythonCode(row.files_b);

  return {
    id: row.id,
    user_id_a: row.user_id_a,
    user_id_b: row.user_id_b,
    ast_similarity: row.ast_similarity,
    containment: row.containment,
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
    file_name_a: codeA.fileName,
    code_a: codeA.code,
    file_name_b: codeB.fileName,
    code_b: codeB.code,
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
  await sqldb.execute(sql.update_similarity_pair_review, {
    pair_id: pairId,
    assessment_id: assessmentId,
    review_status: reviewStatus,
    reviewer_notes: reviewerNotes,
    reviewed_by_user_id: reviewerUserId,
  });
}

export async function loadWorkspaceReplayData(workspaceId: string, assessmentId: string) {
  const ownership = await sqldb.queryRow(
    sql.select_workspace_belongs_to_assessment,
    { workspace_id: workspaceId, assessment_id: assessmentId },
    z.object({ allowed: z.boolean() }),
  );
  if (!ownership.allowed) return null;

  const [snapshots, telemetry] = await Promise.all([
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
  ]);

  return {
    snapshots: snapshots.map((s) => ({ ...s, created_at: s.created_at.toISOString() })),
    telemetry: telemetry.map((t) => ({ ...t, created_at: t.created_at.toISOString() })),
  };
}

export async function generateOralDefenseForSubmission(submissionId: string, assessmentId: string) {
  const row = await sqldb.queryOptionalRow(
    sql.select_submission_for_oral_defense,
    { submission_id: submissionId, assessment_id: assessmentId },
    z.object({
      submission_id: IdSchema,
      qid: z.string(),
      uid: z.string(),
      user_name: z.string().nullable(),
      submitted_files: z.array(SubmittedFileSchema).nullable(),
    }),
  );
  if (!row) return null;

  const { code } = extractPrimaryPythonCode(row.submitted_files);
  const questions = await new Promise<{ line: number; snippet?: string; question: string }[]>(
    (resolve, reject) => {
      const child = spawn('python3', [ANALYZER_SCRIPT, '--oral-defense'], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer) => {
        stdout += c.toString('utf8');
      });
      child.stderr.on('data', (c: Buffer) => {
        stderr += c.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (exitCode) => {
        if (exitCode !== 0) {
          reject(new Error(`Oral defense generator failed (${exitCode}): ${stderr}`));
          return;
        }
        try {
          const parsed = z
            .object({
              questions: z.array(
                z.object({
                  line: z.number().int(),
                  snippet: z.string().optional(),
                  question: z.string(),
                }),
              ),
            })
            .parse(JSON.parse(stdout));
          resolve(parsed.questions);
        } catch (err) {
          reject(new Error(`Failed to parse oral defense output: ${String(err)}`));
        }
      });
      child.stdin.write(JSON.stringify({ code }));
      child.stdin.end();
    },
  );

  return {
    submission_id: row.submission_id,
    qid: row.qid,
    uid: row.uid,
    user_name: row.user_name,
    questions,
  };
}

export async function awardCleanCodeKudos({
  submissionId,
  assessmentId,
  awardedByUserId,
  note,
}: {
  submissionId: string;
  assessmentId: string;
  awardedByUserId: string;
  note: string | null;
}): Promise<void> {
  await sqldb.execute(sql.insert_clean_code_kudos, {
    submission_id: submissionId,
    assessment_id: assessmentId,
    awarded_by_user_id: awardedByUserId,
    note,
  });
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
}: {
  assessmentId: string;
  userIdA: string;
  userIdB: string;
  reason: string | null;
  createdByUserId: string;
}): Promise<void> {
  if (userIdA === userIdB) return;
  await sqldb.execute(sql.upsert_whitelisted_pair, {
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
      qid: z.string(),
      question_title: z.string().nullable(),
      question_directory: z.string(),
      user_id: IdSchema,
      uid: z.string(),
      user_name: z.string().nullable(),
      submitted_files: z.array(SubmittedFileSchema).nullable(),
    }),
  );
  if (!row) return null;

  const student = extractPrimaryPythonCode(row.submitted_files);
  const testsDir = path.join(coursePath, 'questions', row.question_directory, 'tests');
  const references: {
    label: string;
    kind: 'solution' | 'ai_canary';
    file_name: string;
    code: string;
  }[] = [];

  try {
    const solCode = await fsPromises.readFile(path.join(testsDir, 'solution.py'), 'utf8');
    if (solCode.trim()) {
      references.push({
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
        references.push({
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

  return {
    submission_id: row.submission_id,
    qid: row.qid,
    question_title: row.question_title,
    user_id: row.user_id,
    uid: row.uid,
    user_name: row.user_name,
    file_name: student.fileName,
    student_code: student.code,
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
              workspace_id: IdSchema,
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
              workspace_id: IdSchema,
              pasted_chars: z.number().int(),
              created_at: DateFromISOString,
            }),
          ),
        ])
      : [[], []];

  const snapsByWs = new Map<
    string,
    { char_count: number; char_delta: number; trigger_source: string; created_at: string }[]
  >();
  for (const s of snapRows) {
    const arr = snapsByWs.get(s.workspace_id) ?? [];
    arr.push({
      char_count: s.char_count,
      char_delta: s.char_delta,
      trigger_source: s.trigger_source,
      created_at: s.created_at.toISOString(),
    });
    snapsByWs.set(s.workspace_id, arr);
  }

  const pastesByWs = new Map<string, { pasted_chars: number; created_at: string }[]>();
  for (const pe of pasteRows) {
    const arr = pastesByWs.get(pe.workspace_id) ?? [];
    arr.push({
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

function escapeCsvCell(value: unknown): string {
  const str = value == null ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export async function buildIntegrityCsv(
  assessmentId: string,
  type: 'signals' | 'pairs',
): Promise<string> {
  const latestRun = await sqldb.queryOptionalRow(
    sql.select_latest_integrity_run,
    { assessment_id: assessmentId },
    IntegrityRunSchema,
  );

  // Prefix UTF-8 BOM so Microsoft Excel renders Persian headers and names cleanly.
  const BOM = '\uFEFF';
  if (type === 'pairs') {
    const header = [
      'pair_id',
      'cluster_id',
      'qid',
      'uid_a',
      'name_a',
      'uid_b',
      'name_b',
      'ast_similarity_pct',
      'containment_pct',
      'shared_bug_signal',
      'time_gap_seconds',
      'review_status',
      'review_stale',
      'reviewer_notes',
    ];
    if (!latestRun) return `${BOM}${header.join(',')}\n`;
    const rows = await sqldb.queryRows(
      sql.select_similarity_pairs_for_run,
      { run_id: latestRun.id },
      SimilarityPairRowSchema,
    );
    const lines = [
      header.join(','),
      ...rows.map((r) =>
        [
          r.id,
          r.cluster_id ?? '',
          r.qid,
          r.uid_a,
          r.name_a ?? '',
          r.uid_b,
          r.name_b ?? '',
          r.ast_similarity,
          r.containment,
          r.shared_bug_signal,
          r.time_gap_seconds ?? '',
          r.review_status,
          r.review_stale,
          r.reviewer_notes ?? '',
        ]
          .map(escapeCsvCell)
          .join(','),
      ),
    ];
    return `${BOM}${lines.join('\n')}\n`;
  }

  const header = [
    'qid',
    'uid',
    'name',
    'risk_score',
    'max_similarity_pct',
    'total_pasted_chars',
    'max_single_paste_chars',
    'total_typed_chars',
    'unexplained_chars',
    'snapshot_count',
    'terminal_runs',
    'terminal_suspicious_cmds',
    'solve_seconds',
    'solution_similarity_pct',
    'ai_canary_similarity_pct',
    'foreign_watermark_uids',
    'reasons',
  ];
  if (!latestRun) return `${BOM}${header.join(',')}\n`;
  const rows = await sqldb.queryRows(
    sql.select_student_signals_for_run,
    { run_id: latestRun.id },
    StudentSignalRowSchema,
  );
  const lines = [
    header.join(','),
    ...rows.map((r) =>
      [
        r.qid,
        r.uid,
        r.user_name ?? '',
        r.risk_score,
        r.max_similarity,
        r.total_pasted_chars,
        r.max_single_paste_chars,
        r.total_typed_chars,
        r.unexplained_chars,
        r.snapshot_count,
        r.terminal_runs,
        r.terminal_suspicious_cmds,
        r.solve_seconds ?? '',
        r.solution_similarity,
        r.ai_canary_similarity,
        r.foreign_watermark_uids.join('; '),
        r.reasons_json.join(' | '),
      ]
        .map(escapeCsvCell)
        .join(','),
    ),
  ];
  return `${BOM}${lines.join('\n')}\n`;
}
