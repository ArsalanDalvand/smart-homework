-- BLOCK select_assessment_module_name
SELECT
  am.name AS module_name,
  a.course_instance_id,
  ci.course_id,
  COALESCE(ais.is_baseline, FALSE) AS is_baseline
FROM
  assessments AS a
  JOIN course_instances AS ci ON (ci.id = a.course_instance_id)
  LEFT JOIN assessment_modules AS am ON (am.id = a.assessment_module_id)
  LEFT JOIN assessment_integrity_settings AS ais ON (ais.assessment_id = a.id)
WHERE
  a.id = $assessment_id;

-- BLOCK upsert_assessment_baseline
INSERT INTO
  assessment_integrity_settings (assessment_id, is_baseline, updated_by_user_id)
VALUES
  ($assessment_id, $is_baseline, $updated_by_user_id)
ON CONFLICT (assessment_id) DO UPDATE
SET
  is_baseline = EXCLUDED.is_baseline,
  updated_by_user_id = EXCLUDED.updated_by_user_id,
  updated_at = CURRENT_TIMESTAMP;

-- BLOCK select_student_baseline_profiles
WITH
  baseline_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
      JOIN assessment_integrity_settings AS ais ON (ais.assessment_id = a.id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND ais.is_baseline = TRUE
      AND a.id != $assessment_id
      AND a.deleted_at IS NULL
    ORDER BY
      r.assessment_id,
      r.created_at DESC,
      r.id DESC
  )
SELECT
  s.user_id,
  s.stylometry_json,
  s.solve_seconds
FROM
  integrity_student_signals AS s
  JOIN baseline_runs AS br ON (br.run_id = s.run_id);

-- BLOCK select_archived_question_fingerprints
SELECT
  iqf.question_id,
  ci.short_name AS course_instance_name,
  a.tid AS assessment_tid,
  u.uid,
  iqf.fp_hashes
FROM
  integrity_question_fingerprints AS iqf
  JOIN course_instances AS ci ON (ci.id = iqf.course_instance_id)
  JOIN assessments AS a ON (a.id = iqf.assessment_id)
  JOIN users AS u ON (u.id = iqf.user_id)
WHERE
  iqf.course_id = $course_id
  AND iqf.course_instance_id != $course_instance_id
  AND iqf.question_id = ANY ($question_ids::bigint[])
ORDER BY
  iqf.updated_at DESC
LIMIT
  2000;

-- BLOCK upsert_question_fingerprint
INSERT INTO
  integrity_question_fingerprints (
    course_id,
    course_instance_id,
    assessment_id,
    question_id,
    user_id,
    submission_id,
    fp_hashes
  )
VALUES
  (
    $course_id,
    $course_instance_id,
    $assessment_id,
    $question_id,
    $user_id,
    $submission_id,
    $fp_hashes
  )
ON CONFLICT (course_instance_id, assessment_id, question_id, user_id) DO UPDATE
SET
  submission_id = EXCLUDED.submission_id,
  fp_hashes = EXCLUDED.fp_hashes,
  updated_at = CURRENT_TIMESTAMP;

-- BLOCK select_assessment_code_submissions
SELECT DISTINCT
  ON (q.id, u.id) q.id AS question_id,
  q.qid,
  q.title AS question_title,
  q.directory AS question_directory,
  q.workspace_graded_files,
  u.id AS user_id,
  u.uid,
  u.name AS user_name,
  v.id AS variant_id,
  v.workspace_id,
  w.version AS workspace_version,
  s.id AS submission_id,
  s.score,
  iq.number_attempts,
  s.date AS submitted_at,
  v.date AS variant_created_at,
  EXTRACT(
    EPOCH
    FROM
      (s.date - v.date)
  )::integer AS solve_seconds,
  s.submitted_answer -> '_files' AS submitted_files
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
  JOIN questions AS q ON (q.id = aq.question_id)
  JOIN variants AS v ON (v.instance_question_id = iq.id)
  LEFT JOIN workspaces AS w ON (w.id = v.workspace_id)
  JOIN submissions AS s ON (s.variant_id = v.id)
  JOIN users AS u ON (u.id = ai.user_id)
WHERE
  a.id = $assessment_id
  AND q.deleted_at IS NULL
  AND aq.deleted_at IS NULL
  AND s.submitted_answer ? '_files'
  AND NOT users_is_instructor_in_course_instance (u.id, a.course_instance_id)
ORDER BY
  q.id,
  u.id,
  s.score DESC NULLS LAST,
  s.date DESC;

-- BLOCK select_failed_submission_hashes
SELECT
  q.id AS question_id,
  u.id AS user_id,
  md5(LEFT(COALESCE(gj.output, ''), 500)) AS error_hash
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
  JOIN questions AS q ON (q.id = aq.question_id)
  JOIN variants AS v ON (v.instance_question_id = iq.id)
  LEFT JOIN workspaces AS w ON (w.id = v.workspace_id)
  JOIN submissions AS s ON (s.variant_id = v.id)
  JOIN grading_jobs AS gj ON (gj.submission_id = s.id)
  JOIN users AS u ON (u.id = ai.user_id)
WHERE
  a.id = $assessment_id
  AND COALESCE(s.score, 0) < 1
  AND gj.output IS NOT NULL
  AND LENGTH(gj.output) > 40
  AND NOT users_is_instructor_in_course_instance (u.id, a.course_instance_id);

-- BLOCK select_workspace_telemetry_summary
SELECT
  v.id AS variant_id,
  v.workspace_id,
  COALESCE(
    SUM(te.pasted_chars) FILTER (
      WHERE
        te.event_type = 'paste'
    ),
    0
  )::integer AS total_pasted_chars,
  COALESCE(
    MAX(te.pasted_chars) FILTER (
      WHERE
        te.event_type = 'paste'
    ),
    0
  )::integer AS max_single_paste_chars,
  COALESCE(
    SUM(te.pasted_chars) FILTER (
      WHERE
        te.event_type = 'internal_paste'
    ),
    0
  )::integer AS internal_pasted_chars,
  COALESCE(
    SUM(te.typed_chars) FILTER (
      WHERE
        te.source_area = 'editor'
    ),
    0
  )::integer AS total_typed_chars,
  COALESCE(
    SUM(te.backspace_count) FILTER (
      WHERE
        te.source_area = 'editor'
    ),
    0
  )::integer AS total_backspaces,
  COALESCE(
    SUM(te.undo_count) FILTER (
      WHERE
        te.source_area = 'editor'
    ),
    0
  )::integer AS total_undos,
  COALESCE(
    SUM(te.cursor_nav_count) FILTER (
      WHERE
        te.source_area = 'editor'
    ),
    0
  )::integer AS total_cursor_navs,
  COALESCE(
    SUM(te.pause_count_5s) FILTER (
      WHERE
        te.source_area = 'editor'
    ),
    0
  )::integer AS total_pauses_5s,
  COALESCE(snap.snapshot_count, 0)::integer AS snapshot_count,
  COALESCE(snap.snapshot_max_chars, 0)::integer AS snapshot_max_chars,
  COALESCE(snap.max_snapshot_jump, 0)::integer AS max_snapshot_jump
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN variants AS v ON (v.instance_question_id = iq.id)
  LEFT JOIN workspace_telemetry_events AS te ON (te.workspace_id = v.workspace_id)
  LEFT JOIN LATERAL (
    SELECT
      COUNT(*)::integer AS snapshot_count,
      COALESCE(MAX(s_ord.char_count), 0)::integer AS snapshot_max_chars,
      COALESCE(
        MAX(
          CASE
            WHEN s_ord.rn > 1
            AND s_ord.trigger_source != 'initial' THEN GREATEST(s_ord.char_delta, 0)
            ELSE 0
          END
        ),
        0
      )::integer AS max_snapshot_jump
    FROM
      (
        SELECT
          wcs.char_count,
          wcs.char_delta,
          wcs.trigger_source,
          ROW_NUMBER() OVER (
            PARTITION BY
              wcs.file_name,
              wcs.workspace_version
            ORDER BY
              wcs.created_at ASC,
              wcs.id ASC
          ) AS rn
        FROM
          workspace_code_snapshots AS wcs
        WHERE
          wcs.workspace_id = v.workspace_id
      ) AS s_ord
  ) AS snap ON TRUE
WHERE
  a.id = $assessment_id
  AND v.workspace_id IS NOT NULL
GROUP BY
  v.id,
  v.workspace_id,
  snap.snapshot_count,
  snap.snapshot_max_chars,
  snap.max_snapshot_jump;

-- BLOCK select_assessment_external_paste_events
SELECT
  v.id AS variant_id,
  te.pasted_chars,
  te.created_at
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN variants AS v ON (v.instance_question_id = iq.id)
  JOIN workspace_telemetry_events AS te ON (te.workspace_id = v.workspace_id)
WHERE
  a.id = $assessment_id
  AND te.event_type = 'paste'
  AND te.pasted_chars > 0
ORDER BY
  v.id ASC,
  te.created_at ASC;

-- BLOCK select_assessment_snapshot_texts_for_append_check
WITH
  ranked AS (
    SELECT
      v.id AS variant_id,
      wcs.file_name,
      wcs.content_text,
      wcs.created_at,
      wcs.id AS snap_id,
      ROW_NUMBER() OVER (
        PARTITION BY
          v.id,
          wcs.file_name
        ORDER BY
          wcs.created_at DESC,
          wcs.id DESC
      ) AS rn_desc
    FROM
      assessments AS a
      JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
      JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
      JOIN variants AS v ON (v.instance_question_id = iq.id)
      JOIN workspace_code_snapshots AS wcs ON (wcs.workspace_id = v.workspace_id)
    WHERE
      a.id = $assessment_id
      AND wcs.file_name LIKE '%.py'
  )
SELECT
  variant_id,
  file_name,
  content_text
FROM
  ranked
WHERE
  rn_desc <= 25
ORDER BY
  variant_id ASC,
  file_name ASC,
  created_at ASC,
  snap_id ASC;

-- BLOCK select_prior_reviewed_pairs
SELECT DISTINCT
  ON (
    p.question_id,
    LEAST(p.user_id_a, p.user_id_b),
    GREATEST(p.user_id_a, p.user_id_b)
  ) p.question_id,
  LEAST(p.user_id_a, p.user_id_b) AS user_id_a,
  GREATEST(p.user_id_a, p.user_id_b) AS user_id_b,
  CASE
    WHEN p.user_id_a <= p.user_id_b THEN p.submission_id_a
    ELSE p.submission_id_b
  END AS submission_id_a,
  CASE
    WHEN p.user_id_a <= p.user_id_b THEN p.submission_id_b
    ELSE p.submission_id_a
  END AS submission_id_b,
  p.review_status,
  p.reviewer_notes,
  p.reviewed_by_user_id,
  p.reviewed_at
FROM
  integrity_similarity_pairs AS p
WHERE
  p.assessment_id = $assessment_id
  AND (
    p.review_status != 'unreviewed'
    OR p.reviewer_notes IS NOT NULL
  )
ORDER BY
  p.question_id,
  LEAST(p.user_id_a, p.user_id_b),
  GREATEST(p.user_id_a, p.user_id_b),
  p.reviewed_at DESC NULLS LAST,
  p.id DESC;

-- BLOCK insert_integrity_run
INSERT INTO
  assessment_integrity_runs (
    assessment_id,
    authn_user_id,
    status,
    threshold_pct,
    summary_json
  )
VALUES
  (
    $assessment_id,
    $authn_user_id,
    'completed',
    $threshold_pct,
    $summary_json
  )
RETURNING
  id,
  created_at;

-- BLOCK insert_similarity_pair
INSERT INTO
  integrity_similarity_pairs (
    run_id,
    assessment_id,
    question_id,
    user_id_a,
    user_id_b,
    submission_id_a,
    submission_id_b,
    ast_similarity,
    containment,
    cluster_id,
    shared_bug_signal,
    time_gap_seconds,
    matched_lines_json,
    review_status,
    review_stale,
    reviewer_notes,
    reviewed_by_user_id,
    reviewed_at
  )
VALUES
  (
    $run_id,
    $assessment_id,
    $question_id,
    $user_id_a,
    $user_id_b,
    $submission_id_a,
    $submission_id_b,
    $ast_similarity,
    $containment,
    $cluster_id,
    $shared_bug_signal,
    $time_gap_seconds,
    $matched_lines_json,
    $review_status,
    $review_stale,
    $reviewer_notes,
    $reviewed_by_user_id,
    $reviewed_at
  );

-- BLOCK insert_student_signal
INSERT INTO
  integrity_student_signals (
    run_id,
    assessment_id,
    question_id,
    user_id,
    variant_id,
    workspace_id,
    submission_id,
    risk_score,
    max_similarity,
    total_pasted_chars,
    max_single_paste_chars,
    total_typed_chars,
    snapshot_count,
    terminal_runs,
    terminal_suspicious_cmds,
    unexplained_chars,
    solve_seconds,
    solution_similarity,
    ai_canary_similarity,
    cross_term_similarity,
    cross_term_match_json,
    foreign_watermark_uids,
    process_metrics_json,
    stylometry_json,
    ai_signals_json,
    reasons_json
  )
VALUES
  (
    $run_id,
    $assessment_id,
    $question_id,
    $user_id,
    $variant_id,
    $workspace_id,
    $submission_id,
    $risk_score,
    $max_similarity,
    $total_pasted_chars,
    $max_single_paste_chars,
    $total_typed_chars,
    $snapshot_count,
    $terminal_runs,
    $terminal_suspicious_cmds,
    $unexplained_chars,
    $solve_seconds,
    $solution_similarity,
    $ai_canary_similarity,
    $cross_term_similarity,
    $cross_term_match_json,
    $foreign_watermark_uids,
    $process_metrics_json,
    $stylometry_json,
    $ai_signals_json,
    $reasons_json
  );

-- BLOCK select_latest_integrity_run
SELECT
  r.id,
  r.assessment_id,
  r.status,
  r.threshold_pct,
  r.summary_json,
  r.created_at
FROM
  assessment_integrity_runs AS r
WHERE
  r.assessment_id = $assessment_id
ORDER BY
  r.created_at DESC,
  r.id DESC
LIMIT
  1;

-- BLOCK select_student_signals_for_run
SELECT
  s.id,
  s.question_id,
  q.qid,
  q.title AS question_title,
  s.user_id,
  u.uid,
  u.name AS user_name,
  s.variant_id,
  s.workspace_id,
  s.submission_id,
  s.risk_score,
  s.max_similarity,
  s.total_pasted_chars,
  s.max_single_paste_chars,
  s.total_typed_chars,
  s.snapshot_count,
  s.terminal_runs,
  s.terminal_suspicious_cmds,
  s.unexplained_chars,
  s.solve_seconds,
  s.solution_similarity,
  s.ai_canary_similarity,
  s.cross_term_similarity,
  s.cross_term_match_json,
  s.foreign_watermark_uids,
  s.process_metrics_json,
  s.stylometry_json,
  s.ai_signals_json,
  s.reasons_json
FROM
  integrity_student_signals AS s
  JOIN users AS u ON (u.id = s.user_id)
  JOIN questions AS q ON (q.id = s.question_id)
WHERE
  s.run_id = $run_id
ORDER BY
  s.risk_score DESC,
  s.max_similarity DESC,
  u.uid ASC;

-- BLOCK select_similarity_pairs_for_run
SELECT
  p.id,
  p.question_id,
  q.qid,
  q.title AS question_title,
  p.user_id_a,
  ua.uid AS uid_a,
  ua.name AS name_a,
  p.user_id_b,
  ub.uid AS uid_b,
  ub.name AS name_b,
  p.submission_id_a,
  p.submission_id_b,
  p.ast_similarity,
  p.containment,
  p.cluster_id,
  p.shared_bug_signal,
  p.time_gap_seconds,
  p.matched_lines_json,
  p.review_status,
  p.review_stale,
  p.reviewer_notes
FROM
  integrity_similarity_pairs AS p
  JOIN questions AS q ON (q.id = p.question_id)
  JOIN users AS ua ON (ua.id = p.user_id_a)
  JOIN users AS ub ON (ub.id = p.user_id_b)
WHERE
  p.run_id = $run_id
ORDER BY
  p.ast_similarity DESC,
  p.containment DESC;

-- BLOCK select_pair_for_diff
SELECT
  p.id,
  p.user_id_a,
  p.user_id_b,
  p.ast_similarity,
  p.containment,
  p.matched_lines_json,
  p.review_status,
  p.review_stale,
  p.reviewer_notes,
  q.qid,
  q.title AS question_title,
  ua.uid AS uid_a,
  ua.name AS name_a,
  ub.uid AS uid_b,
  ub.name AS name_b,
  sa.date AS submitted_at_a,
  sb.date AS submitted_at_b,
  sa.submitted_answer -> '_files' AS files_a,
  sb.submitted_answer -> '_files' AS files_b
FROM
  integrity_similarity_pairs AS p
  JOIN questions AS q ON (q.id = p.question_id)
  JOIN users AS ua ON (ua.id = p.user_id_a)
  JOIN users AS ub ON (ub.id = p.user_id_b)
  JOIN submissions AS sa ON (sa.id = p.submission_id_a)
  JOIN submissions AS sb ON (sb.id = p.submission_id_b)
WHERE
  p.id = $pair_id
  AND p.assessment_id = $assessment_id;

-- BLOCK update_similarity_pair_review
UPDATE integrity_similarity_pairs
SET
  review_status = $review_status,
  review_stale = FALSE,
  reviewer_notes = $reviewer_notes,
  reviewed_by_user_id = $reviewed_by_user_id,
  reviewed_at = CURRENT_TIMESTAMP
WHERE
  id = $pair_id
  AND assessment_id = $assessment_id;

-- BLOCK select_workspace_belongs_to_assessment
SELECT
  EXISTS (
    SELECT
      1
    FROM
      variants AS v
      JOIN instance_questions AS iq ON (iq.id = v.instance_question_id)
      JOIN assessment_instances AS ai ON (ai.id = iq.assessment_instance_id)
    WHERE
      v.workspace_id = $workspace_id
      AND ai.assessment_id = $assessment_id
  ) AS allowed;

-- BLOCK select_workspace_snapshots
WITH
  ranked AS (
    SELECT
      id,
      workspace_version,
      file_name,
      content_text,
      char_count,
      line_count,
      char_delta,
      line_delta,
      is_submit,
      trigger_source,
      created_at,
      ROW_NUMBER() OVER (
        PARTITION BY
          file_name
        ORDER BY
          created_at ASC,
          id ASC
      ) AS rn_first,
      ROW_NUMBER() OVER (
        ORDER BY
          created_at DESC,
          id DESC
      ) AS rn_desc
    FROM
      workspace_code_snapshots
    WHERE
      workspace_id = $workspace_id
  )
SELECT
  id,
  workspace_version,
  file_name,
  content_text,
  char_count,
  line_count,
  char_delta,
  line_delta,
  is_submit,
  trigger_source,
  created_at
FROM
  ranked
WHERE
  rn_first = 1
  OR is_submit = TRUE
  OR trigger_source = 'submit'
  OR rn_desc <= 400
ORDER BY
  created_at ASC,
  id ASC;

-- BLOCK select_workspace_paste_events
SELECT
  id,
  event_type,
  source_area,
  pasted_chars,
  pasted_lines,
  typed_chars,
  active_seconds,
  created_at
FROM
  (
    SELECT
      id,
      event_type,
      source_area,
      pasted_chars,
      pasted_lines,
      typed_chars,
      active_seconds,
      created_at
    FROM
      workspace_telemetry_events
    WHERE
      workspace_id = $workspace_id
      AND event_type IN ('paste', 'internal_paste')
    ORDER BY
      created_at DESC,
      id DESC
    LIMIT
      300
  ) AS recent
ORDER BY
  created_at ASC,
  id ASC;

-- BLOCK select_class_error_heatmap
WITH
  student_iqs AS (
    SELECT
      q.id AS question_id,
      q.qid,
      q.title AS question_title,
      iq.id AS instance_question_id,
      iq.number_attempts,
      iq.highest_submission_score,
      EXTRACT(
        EPOCH
        FROM
          iq.duration
      )::integer AS duration_sec
    FROM
      assessments AS a
      JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
      JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
      JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
      JOIN questions AS q ON (q.id = aq.question_id)
    WHERE
      a.id = $assessment_id
      AND aq.deleted_at IS NULL
      AND q.deleted_at IS NULL
      AND NOT users_is_instructor_in_course_instance (ai.user_id, a.course_instance_id)
  ),
  error_counts AS (
    SELECT
      q.id AS question_id,
      CASE
        WHEN gj.output ILIKE '%SyntaxError%' THEN 'SyntaxError'
        WHEN gj.output ILIKE '%ValueError%' THEN 'ValueError'
        WHEN gj.output ILIKE '%TypeError%' THEN 'TypeError'
        WHEN gj.output ILIKE '%NameError%' THEN 'NameError'
        WHEN gj.output ILIKE '%IndexError%' THEN 'IndexError'
        WHEN gj.output ILIKE '%ZeroDivisionError%' THEN 'ZeroDivisionError'
        WHEN gj.output ILIKE '%فایل کد ارسالی پیدا نشد%'
        OR gj.output ILIKE '%پیدا نشد%' THEN 'فایل خالی / ذخیره‌نشده'
        WHEN gj.output ILIKE '%زمان اجرای برنامه%'
        OR gj.output ILIKE '%Timeout%' THEN 'Timeout (حلقه بی‌نهایت)'
        ELSE 'خروجی نادرست (AssertionError)'
      END AS error_kind,
      COUNT(*)::integer AS cnt
    FROM
      assessments AS a
      JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
      JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
      JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
      JOIN questions AS q ON (q.id = aq.question_id)
      JOIN variants AS v ON (v.instance_question_id = iq.id)
      JOIN submissions AS s ON (s.variant_id = v.id)
      JOIN grading_jobs AS gj ON (gj.submission_id = s.id)
    WHERE
      a.id = $assessment_id
      AND COALESCE(s.score, 0) < 1
      AND gj.output IS NOT NULL
      AND NOT users_is_instructor_in_course_instance (ai.user_id, a.course_instance_id)
    GROUP BY
      q.id,
      error_kind
  )
SELECT
  s.question_id,
  s.qid,
  s.question_title,
  COUNT(*)::integer AS total_students,
  COUNT(*) FILTER (
    WHERE
      COALESCE(s.highest_submission_score, 0) >= 1
  )::integer AS passed_students,
  COALESCE(ROUND(AVG(s.number_attempts)::numeric, 1), 0)::double precision AS avg_attempts,
  COALESCE(
    PERCENTILE_CONT(0.5) WITHIN GROUP (
      ORDER BY
        s.duration_sec
    ),
    0
  )::integer AS median_duration_sec,
  COALESCE(
    (
      SELECT
        JSONB_AGG(
          JSONB_BUILD_OBJECT('kind', ec.error_kind, 'count', ec.cnt)
          ORDER BY
            ec.cnt DESC
        )
      FROM
        error_counts AS ec
      WHERE
        ec.question_id = s.question_id
    ),
    '[]'::jsonb
  ) AS top_errors
FROM
  student_iqs AS s
GROUP BY
  s.question_id,
  s.qid,
  s.question_title
ORDER BY
  s.qid ASC;

-- BLOCK select_test_case_failure_breakdown
SELECT
  q.id AS question_id,
  q.qid,
  COALESCE(t ->> 'name', t ->> 'test_id', 'تست بدون نام') AS test_name,
  COUNT(*)::integer AS total_runs,
  COUNT(*) FILTER (
    WHERE
      (t ->> 'outcome') != 'passed'
      AND COALESCE((t ->> 'points_frac')::double precision, 0) < 1
  )::integer AS fail_count
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
  JOIN questions AS q ON (q.id = aq.question_id)
  JOIN variants AS v ON (v.instance_question_id = iq.id)
  LEFT JOIN workspaces AS w ON (w.id = v.workspace_id)
  JOIN submissions AS s ON (s.variant_id = v.id)
  CROSS JOIN LATERAL JSONB_ARRAY_ELEMENTS(
    CASE
      WHEN JSONB_TYPEOF(s.feedback -> 'results' -> 'tests') = 'array' THEN s.feedback -> 'results' -> 'tests'
      ELSE '[]'::jsonb
    END
  ) AS t
WHERE
  a.id = $assessment_id
  AND q.deleted_at IS NULL
  AND aq.deleted_at IS NULL
  AND NOT users_is_instructor_in_course_instance (ai.user_id, a.course_instance_id)
GROUP BY
  q.id,
  q.qid,
  test_name
ORDER BY
  q.qid ASC,
  fail_count DESC;

-- BLOCK select_struggling_students
SELECT
  u.id AS user_id,
  u.uid,
  u.name AS user_name,
  q.id AS question_id,
  q.qid,
  q.title AS question_title,
  iq.number_attempts,
  COALESCE(iq.highest_submission_score, 0)::double precision AS highest_score,
  EXTRACT(
    EPOCH
    FROM
      iq.duration
  )::integer AS duration_sec,
  (
    SELECT
      v.workspace_id
    FROM
      variants AS v
    WHERE
      v.instance_question_id = iq.id
      AND v.workspace_id IS NOT NULL
    ORDER BY
      v.id DESC
    LIMIT
      1
  ) AS workspace_id
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
  JOIN questions AS q ON (q.id = aq.question_id)
  JOIN users AS u ON (u.id = ai.user_id)
WHERE
  a.id = $assessment_id
  AND aq.deleted_at IS NULL
  AND q.deleted_at IS NULL
  AND iq.number_attempts >= 4
  AND COALESCE(iq.highest_submission_score, 0) < 1
  AND NOT users_is_instructor_in_course_instance (u.id, a.course_instance_id)
ORDER BY
  iq.number_attempts DESC,
  duration_sec DESC
LIMIT
  100;

-- BLOCK select_cross_assessment_repeat_pairs
WITH
  latest_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id,
      a.tid AS assessment_tid,
      a.title AS assessment_title
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
    WHERE
      a.course_instance_id = (
        SELECT
          course_instance_id
        FROM
          assessments
        WHERE
          id = $assessment_id
      )
      AND a.deleted_at IS NULL
    ORDER BY
      r.assessment_id,
      r.created_at DESC,
      r.id DESC
  ),
  normalized_pairs AS (
    SELECT
      LEAST(p.user_id_a, p.user_id_b) AS user_a,
      GREATEST(p.user_id_a, p.user_id_b) AS user_b,
      lr.assessment_id,
      lr.assessment_tid,
      MAX(p.ast_similarity) AS max_sim
    FROM
      integrity_similarity_pairs AS p
      JOIN latest_runs AS lr ON (lr.run_id = p.run_id)
    WHERE
      p.review_status != 'cleared'
      AND NOT EXISTS (
        SELECT
          1
        FROM
          integrity_whitelisted_pairs AS wp
          JOIN assessments AS wa ON (wa.id = $assessment_id)
        WHERE
          wp.course_instance_id = wa.course_instance_id
          AND wp.user_id_a = LEAST(p.user_id_a, p.user_id_b)
          AND wp.user_id_b = GREATEST(p.user_id_a, p.user_id_b)
      )
    GROUP BY
      user_a,
      user_b,
      lr.assessment_id,
      lr.assessment_tid
  )
SELECT
  np.user_a AS user_id_a,
  ua.uid AS uid_a,
  ua.name AS name_a,
  np.user_b AS user_id_b,
  ub.uid AS uid_b,
  ub.name AS name_b,
  COUNT(DISTINCT np.assessment_id)::integer AS assessment_count,
  ROUND(AVG(np.max_sim)::numeric, 1)::double precision AS avg_similarity,
  ARRAY_AGG(
    np.assessment_tid
    ORDER BY
      np.assessment_id
  ) AS assessment_tids
FROM
  normalized_pairs AS np
  JOIN users AS ua ON (ua.id = np.user_a)
  JOIN users AS ub ON (ub.id = np.user_b)
GROUP BY
  np.user_a,
  ua.uid,
  ua.name,
  np.user_b,
  ub.uid,
  ub.name
HAVING
  COUNT(DISTINCT np.assessment_id) >= 2
ORDER BY
  assessment_count DESC,
  avg_similarity DESC
LIMIT
  50;

-- BLOCK select_submission_for_oral_defense
SELECT
  s.id AS submission_id,
  q.qid,
  u.uid,
  u.name AS user_name,
  s.submitted_answer -> '_files' AS submitted_files
FROM
  submissions AS s
  JOIN variants AS v ON (v.id = s.variant_id)
  JOIN instance_questions AS iq ON (iq.id = v.instance_question_id)
  JOIN assessment_instances AS ai ON (ai.id = iq.assessment_instance_id)
  JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
  JOIN questions AS q ON (q.id = aq.question_id)
  JOIN users AS u ON (u.id = ai.user_id)
WHERE
  s.id = $submission_id
  AND ai.assessment_id = $assessment_id;

-- BLOCK select_submission_hour_timeline
SELECT
  (DATE_TRUNC('hour', s.date AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS hour_bucket,
  COUNT(*)::integer AS total_submissions,
  COUNT(*) FILTER (
    WHERE
      COALESCE(s.score, 0) >= 1
  )::integer AS passed_submissions
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN variants AS v ON (v.instance_question_id = iq.id)
  JOIN submissions AS s ON (s.variant_id = v.id)
WHERE
  a.id = $assessment_id
  AND NOT users_is_instructor_in_course_instance (ai.user_id, a.course_instance_id)
GROUP BY
  1
ORDER BY
  1 ASC
LIMIT
  72;

-- BLOCK insert_clean_code_kudos
INSERT INTO
  student_submission_kudos (
    course_instance_id,
    submission_id,
    assessment_question_id,
    student_user_id,
    awarded_by_user_id,
    kudos_type,
    note
  )
SELECT
  a.course_instance_id,
  s.id,
  iq.assessment_question_id,
  ai.user_id,
  $awarded_by_user_id,
  'clean_code',
  $note
FROM
  submissions AS s
  JOIN variants AS v ON (v.id = s.variant_id)
  JOIN instance_questions AS iq ON (iq.id = v.instance_question_id)
  JOIN assessment_instances AS ai ON (ai.id = iq.assessment_instance_id)
  JOIN assessments AS a ON (a.id = ai.assessment_id)
WHERE
  s.id = $submission_id
  AND a.id = $assessment_id
ON CONFLICT (submission_id, kudos_type) DO NOTHING;

-- BLOCK select_student_stylometry_history
WITH
  latest_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id,
      a.tid AS assessment_tid,
      a.title AS assessment_title
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
    ORDER BY
      r.assessment_id,
      r.created_at DESC,
      r.id DESC
  )
SELECT
  lr.assessment_tid,
  lr.assessment_title,
  q.qid,
  s.risk_score,
  s.max_similarity,
  s.total_pasted_chars,
  s.total_typed_chars,
  s.snapshot_count,
  s.terminal_runs,
  s.stylometry_json
FROM
  integrity_student_signals AS s
  JOIN latest_runs AS lr ON (lr.run_id = s.run_id)
  JOIN questions AS q ON (q.id = s.question_id)
WHERE
  s.user_id = $user_id
ORDER BY
  lr.assessment_id ASC,
  q.qid ASC;

-- BLOCK select_users_by_ids
SELECT
  id,
  uid,
  name
FROM
  users
WHERE
  id = ANY ($user_ids::bigint[]);

-- BLOCK select_whitelisted_pairs
SELECT
  wp.id,
  wp.user_id_a,
  ua.uid AS uid_a,
  ua.name AS name_a,
  wp.user_id_b,
  ub.uid AS uid_b,
  ub.name AS name_b,
  wp.reason,
  wp.created_at
FROM
  integrity_whitelisted_pairs AS wp
  JOIN assessments AS a ON (a.course_instance_id = wp.course_instance_id)
  JOIN users AS ua ON (ua.id = wp.user_id_a)
  JOIN users AS ub ON (ub.id = wp.user_id_b)
WHERE
  a.id = $assessment_id
ORDER BY
  wp.created_at DESC;

-- BLOCK upsert_whitelisted_pair
INSERT INTO
  integrity_whitelisted_pairs (
    course_instance_id,
    user_id_a,
    user_id_b,
    reason,
    created_by_user_id
  )
SELECT
  a.course_instance_id,
  LEAST($user_id_a::bigint, $user_id_b::bigint),
  GREATEST($user_id_a::bigint, $user_id_b::bigint),
  $reason,
  $created_by_user_id
FROM
  assessments AS a
WHERE
  a.id = $assessment_id
ON CONFLICT (course_instance_id, user_id_a, user_id_b) DO UPDATE
SET
  reason = EXCLUDED.reason,
  created_by_user_id = EXCLUDED.created_by_user_id,
  created_at = CURRENT_TIMESTAMP;

-- BLOCK delete_whitelisted_pair
DELETE FROM integrity_whitelisted_pairs AS wp USING assessments AS a
WHERE
  a.id = $assessment_id
  AND wp.course_instance_id = a.course_instance_id
  AND wp.user_id_a = LEAST($user_id_a::bigint, $user_id_b::bigint)
  AND wp.user_id_b = GREATEST($user_id_a::bigint, $user_id_b::bigint);

-- BLOCK select_submission_for_reference_diff
SELECT
  s.id AS submission_id,
  q.qid,
  q.title AS question_title,
  q.directory AS question_directory,
  u.id AS user_id,
  u.uid,
  u.name AS user_name,
  s.submitted_answer -> '_files' AS submitted_files
FROM
  submissions AS s
  JOIN variants AS v ON (v.id = s.variant_id)
  JOIN instance_questions AS iq ON (iq.id = v.instance_question_id)
  JOIN assessment_instances AS ai ON (ai.id = iq.assessment_instance_id)
  JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
  JOIN questions AS q ON (q.id = aq.question_id)
  JOIN users AS u ON (u.id = ai.user_id)
WHERE
  s.id = $submission_id
  AND ai.assessment_id = $assessment_id;

-- BLOCK select_cluster_pairs_for_latest_run
WITH
  latest_run AS (
    SELECT
      id
    FROM
      assessment_integrity_runs
    WHERE
      assessment_id = $assessment_id
    ORDER BY
      created_at DESC,
      id DESC
    LIMIT
      1
  )
SELECT
  p.id,
  p.question_id,
  q.qid,
  q.title AS question_title,
  p.user_id_a,
  ua.uid AS uid_a,
  ua.name AS name_a,
  p.user_id_b,
  ub.uid AS uid_b,
  ub.name AS name_b,
  p.submission_id_a,
  p.submission_id_b,
  sa.date AS submitted_at_a,
  sb.date AS submitted_at_b,
  va.workspace_id AS workspace_id_a,
  vb.workspace_id AS workspace_id_b,
  p.ast_similarity,
  p.containment,
  p.review_status,
  p.reviewer_notes,
  p.shared_bug_signal,
  p.time_gap_seconds
FROM
  integrity_similarity_pairs AS p
  JOIN latest_run AS lr ON (lr.id = p.run_id)
  JOIN questions AS q ON (q.id = p.question_id)
  JOIN users AS ua ON (ua.id = p.user_id_a)
  JOIN users AS ub ON (ub.id = p.user_id_b)
  JOIN submissions AS sa ON (sa.id = p.submission_id_a)
  JOIN submissions AS sb ON (sb.id = p.submission_id_b)
  JOIN variants AS va ON (va.id = sa.variant_id)
  JOIN variants AS vb ON (vb.id = sb.variant_id)
WHERE
  p.question_id = $question_id
  AND p.cluster_id = $cluster_id
ORDER BY
  p.ast_similarity DESC;

-- BLOCK select_workspaces_snapshots_batch
SELECT
  workspace_id,
  char_count,
  char_delta,
  trigger_source,
  created_at
FROM
  workspace_code_snapshots
WHERE
  workspace_id = ANY ($workspace_ids::bigint[])
ORDER BY
  workspace_id ASC,
  created_at ASC,
  id ASC;

-- BLOCK select_workspaces_paste_events_batch
SELECT
  workspace_id,
  pasted_chars,
  created_at
FROM
  workspace_telemetry_events
WHERE
  workspace_id = ANY ($workspace_ids::bigint[])
  AND event_type = 'paste'
  AND pasted_chars > 0
ORDER BY
  workspace_id ASC,
  created_at ASC,
  id ASC;


