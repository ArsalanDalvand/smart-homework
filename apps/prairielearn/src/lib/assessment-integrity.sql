-- BLOCK select_assessment_module_name
SELECT
  am.name AS module_name,
  am.number AS module_number,
  a.course_instance_id,
  ci.course_id,
  c.path AS course_path,
  COALESCE(ais.is_baseline, FALSE) AS is_baseline,
  COALESCE(ais.scoring_preset, 'standard_homework') AS scoring_preset,
  COALESCE(ais.auto_analysis_enabled, TRUE) AS auto_analysis_enabled,
  COALESCE(ais.require_verified_craft_for_crowns, TRUE) AS require_verified_craft_for_crowns,
  COALESCE(ais.allowed_constructs_json, '[]'::jsonb) AS allowed_constructs_json,
  COALESCE(ais.disallowed_constructs_json, '[]'::jsonb) AS disallowed_constructs_json,
  COALESCE(
    ais.question_construct_overrides_json,
    '{}'::jsonb
  ) AS question_construct_overrides_json
FROM
  assessments AS a
  JOIN course_instances AS ci ON (ci.id = a.course_instance_id)
  JOIN courses AS c ON (c.id = ci.course_id)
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

-- BLOCK upsert_assessment_integrity_settings
INSERT INTO
  assessment_integrity_settings (
    assessment_id,
    is_baseline,
    scoring_preset,
    auto_analysis_enabled,
    require_verified_craft_for_crowns,
    allowed_constructs_json,
    disallowed_constructs_json,
    question_construct_overrides_json,
    updated_by_user_id
  )
VALUES
  (
    $assessment_id,
    $is_baseline,
    $scoring_preset,
    $auto_analysis_enabled,
    $require_verified_craft_for_crowns,
    $allowed_constructs_json,
    $disallowed_constructs_json,
    $question_construct_overrides_json,
    $updated_by_user_id
  )
ON CONFLICT (assessment_id) DO UPDATE
SET
  is_baseline = EXCLUDED.is_baseline,
  scoring_preset = EXCLUDED.scoring_preset,
  auto_analysis_enabled = EXCLUDED.auto_analysis_enabled,
  require_verified_craft_for_crowns = EXCLUDED.require_verified_craft_for_crowns,
  allowed_constructs_json = EXCLUDED.allowed_constructs_json,
  disallowed_constructs_json = EXCLUDED.disallowed_constructs_json,
  question_construct_overrides_json = EXCLUDED.question_construct_overrides_json,
  updated_by_user_id = EXCLUDED.updated_by_user_id,
  updated_at = CURRENT_TIMESTAMP;

-- BLOCK select_course_instance_baseline_status
SELECT
  COUNT(*) FILTER (
    WHERE
      ais.is_baseline = TRUE
  )::integer AS baseline_assessments,
  COUNT(*) FILTER (
    WHERE
      ais.is_baseline = TRUE
      AND EXISTS (
        SELECT
          1
        FROM
          assessment_integrity_runs AS r
        WHERE
          r.assessment_id = a.id
          AND r.status = 'completed'
      )
  )::integer AS analyzed_baseline_assessments
FROM
  assessments AS a
  LEFT JOIN assessment_integrity_settings AS ais ON (ais.assessment_id = a.id)
WHERE
  a.course_instance_id = $course_instance_id
  AND a.deleted_at IS NULL;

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
      AND r.status = 'completed'
    ORDER BY
      r.assessment_id,
      r.created_at DESC,
      r.id DESC
  )
SELECT
  s.user_id,
  s.stylometry_json,
  s.active_solve_seconds,
  s.solve_seconds,
  s.process_metrics_json
FROM
  integrity_student_signals AS s
  JOIN baseline_runs AS br ON (br.run_id = s.run_id);

-- BLOCK select_student_clean_history_profiles
WITH
  clean_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
      LEFT JOIN assessment_integrity_settings AS ais ON (ais.assessment_id = a.id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND COALESCE(ais.is_baseline, FALSE) = FALSE
      AND a.id != $assessment_id
      AND a.deleted_at IS NULL
      AND r.status = 'completed'
    ORDER BY
      r.assessment_id,
      r.created_at DESC,
      r.id DESC
  )
SELECT
  s.user_id,
  s.stylometry_json,
  s.active_solve_seconds,
  s.solve_seconds,
  s.process_metrics_json
FROM
  integrity_student_signals AS s
  JOIN clean_runs AS cr ON (cr.run_id = s.run_id)
WHERE
  s.risk_score < 25
  AND s.total_pasted_chars < 40;

-- BLOCK select_student_experience_flags
SELECT
  user_id,
  prior_python_experience,
  note
FROM
  integrity_student_experience_flags
WHERE
  course_instance_id = $course_instance_id
  AND prior_python_experience = TRUE;

-- BLOCK select_student_experience_flag_for_user
SELECT
  prior_python_experience,
  note
FROM
  integrity_student_experience_flags
WHERE
  course_instance_id = $course_instance_id
  AND user_id = $user_id;

-- BLOCK upsert_student_experience_flag
INSERT INTO
  integrity_student_experience_flags (
    course_instance_id,
    user_id,
    prior_python_experience,
    note,
    updated_by_user_id
  )
VALUES
  (
    $course_instance_id,
    $user_id,
    $prior_python_experience,
    $note,
    $updated_by_user_id
  )
ON CONFLICT (course_instance_id, user_id) DO UPDATE
SET
  prior_python_experience = EXCLUDED.prior_python_experience,
  note = EXCLUDED.note,
  updated_by_user_id = EXCLUDED.updated_by_user_id,
  updated_at = CURRENT_TIMESTAMP;

-- BLOCK select_assessment_questions_for_references
SELECT DISTINCT
  q.id AS question_id,
  q.qid,
  q.title AS question_title,
  q.directory AS question_directory
FROM
  assessment_questions AS aq
  JOIN questions AS q ON (q.id = aq.question_id)
WHERE
  aq.assessment_id = $assessment_id
  AND aq.deleted_at IS NULL
  AND q.deleted_at IS NULL
ORDER BY
  q.qid ASC;

-- BLOCK select_question_references_for_assessment
SELECT
  r.id,
  r.question_id,
  q.qid,
  r.kind,
  r.label,
  r.code_text,
  r.updated_at
FROM
  integrity_question_references AS r
  JOIN questions AS q ON (q.id = r.question_id)
WHERE
  r.course_id = $course_id
  AND r.question_id = ANY ($question_ids::bigint[])
ORDER BY
  q.qid ASC,
  r.kind ASC,
  r.id ASC;

-- BLOCK insert_question_reference
INSERT INTO
  integrity_question_references (
    course_id,
    question_id,
    kind,
    label,
    code_text,
    created_by_user_id
  )
VALUES
  (
    $course_id,
    $question_id,
    $kind,
    $label,
    $code_text,
    $created_by_user_id
  )
RETURNING
  id;

-- BLOCK delete_question_reference
DELETE FROM integrity_question_references
WHERE
  id = $reference_id
  AND course_id = $course_id;

-- BLOCK select_archived_question_fingerprints
WITH
  ranked AS (
    SELECT
      iqf.question_id,
      ci.short_name AS course_instance_name,
      a.tid AS assessment_tid,
      iqf.user_id,
      u.uid,
      iqf.fp_hashes,
      iqf.fp_count,
      ROW_NUMBER() OVER (
        PARTITION BY
          iqf.question_id
        ORDER BY
          iqf.updated_at DESC,
          iqf.id DESC
      ) AS rn
    FROM
      integrity_question_fingerprints AS iqf
      JOIN course_instances AS ci ON (ci.id = iqf.course_instance_id)
      JOIN assessments AS a ON (a.id = iqf.assessment_id)
      JOIN users AS u ON (u.id = iqf.user_id)
    WHERE
      iqf.course_id = $course_id
      AND iqf.course_instance_id != $course_instance_id
      AND iqf.question_id = ANY ($question_ids::bigint[])
      AND iqf.algo_version = $algo_version
  )
SELECT
  question_id,
  course_instance_name,
  assessment_tid,
  user_id,
  uid,
  fp_hashes,
  fp_count
FROM
  ranked
WHERE
  rn <= 500;

-- BLOCK count_legacy_archived_fingerprints
SELECT
  COUNT(*)::integer AS legacy_count
FROM
  integrity_question_fingerprints
WHERE
  course_id = $course_id
  AND course_instance_id != $course_instance_id
  AND question_id = ANY ($question_ids::bigint[])
  AND algo_version < $algo_version;

-- BLOCK upsert_question_fingerprints_batch
INSERT INTO
  integrity_question_fingerprints (
    course_id,
    course_instance_id,
    assessment_id,
    question_id,
    user_id,
    submission_id,
    fp_hashes,
    algo_version,
    fp_count
  )
SELECT
  $course_id,
  $course_instance_id,
  $assessment_id,
  t.question_id,
  t.user_id,
  t.submission_id,
  t.fp_hashes,
  $algo_version,
  t.fp_count
FROM
  UNNEST(
    $question_ids::bigint[],
    $user_ids::bigint[],
    $submission_ids::bigint[],
    $fp_hashes_list::jsonb[],
    $fp_counts::integer[]
  ) AS t (
    question_id,
    user_id,
    submission_id,
    fp_hashes,
    fp_count
  )
ON CONFLICT (
  course_instance_id,
  assessment_id,
  question_id,
  user_id
) DO UPDATE
SET
  submission_id = EXCLUDED.submission_id,
  fp_hashes = EXCLUDED.fp_hashes,
  algo_version = EXCLUDED.algo_version,
  fp_count = EXCLUDED.fp_count,
  updated_at = CURRENT_TIMESTAMP;

-- BLOCK select_assessment_code_submissions
WITH
  ranked_subs AS (
    SELECT
      q.id AS question_id,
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
      s.submitted_answer -> '_files' AS submitted_files,
      ROW_NUMBER() OVER (
        PARTITION BY
          q.id,
          u.id
        ORDER BY
          s.score DESC NULLS LAST,
          s.date DESC,
          s.id DESC
      ) AS rn_best_latest,
      FIRST_VALUE(s.date) OVER (
        PARTITION BY
          q.id,
          u.id
        ORDER BY
          s.score DESC NULLS LAST,
          s.date ASC,
          s.id ASC
      ) AS first_best_submitted_at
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
  )
SELECT
  question_id,
  qid,
  question_title,
  question_directory,
  workspace_graded_files,
  user_id,
  uid,
  user_name,
  variant_id,
  workspace_id,
  workspace_version,
  submission_id,
  score,
  number_attempts,
  submitted_at,
  first_best_submitted_at,
  variant_created_at,
  EXTRACT(
    EPOCH
    FROM
      (first_best_submitted_at - variant_created_at)
  )::integer AS solve_seconds,
  submitted_files
FROM
  ranked_subs
WHERE
  rn_best_latest = 1;

-- BLOCK select_failed_submission_hashes
WITH
  failed_structured AS (
    SELECT
      q.id AS question_id,
      u.id AS user_id,
      s.id AS submission_id,
      STRING_AGG(
        COALESCE(t ->> 'name', t ->> 'test_id', '') || ':' || LEFT(
          REGEXP_REPLACE(
            COALESCE(t ->> 'message', t ->> 'output', ''),
            '(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}|/tmp/[^\s]+)',
            '',
            'g'
          ),
          140
        ),
        '|'
        ORDER BY
          COALESCE(t ->> 'name', t ->> 'test_id', '')
      ) FILTER (
        WHERE
          (t ->> 'outcome') != 'passed'
          AND COALESCE((t ->> 'points_frac')::double precision, 0) < 1
      ) AS failed_sig,
      COUNT(*) FILTER (
        WHERE
          (t ->> 'outcome') = 'passed'
          OR COALESCE((t ->> 'points_frac')::double precision, 0) >= 1
      )::integer AS passed_tests,
      gj.output AS raw_output
    FROM
      assessments AS a
      JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
      JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
      JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
      JOIN questions AS q ON (q.id = aq.question_id)
      JOIN variants AS v ON (v.instance_question_id = iq.id)
      JOIN submissions AS s ON (s.variant_id = v.id)
      LEFT JOIN grading_jobs AS gj ON (gj.submission_id = s.id)
      LEFT JOIN LATERAL JSONB_ARRAY_ELEMENTS(
        CASE
          WHEN JSONB_TYPEOF(s.feedback -> 'results' -> 'tests') = 'array' THEN s.feedback -> 'results' -> 'tests'
          ELSE '[]'::jsonb
        END
      ) AS t ON TRUE
      JOIN users AS u ON (u.id = ai.user_id)
    WHERE
      a.id = $assessment_id
      AND COALESCE(s.score, 0) < 1
      AND NOT users_is_instructor_in_course_instance (u.id, a.course_instance_id)
    GROUP BY
      q.id,
      u.id,
      s.id,
      gj.output
  )
SELECT DISTINCT
  question_id,
  user_id,
  md5(
    CASE
      WHEN failed_sig IS NOT NULL
      AND LENGTH(failed_sig) >= 12
      AND (
        passed_tests > 0
        OR POSITION(':' IN failed_sig) > 0
      ) THEN 'tests:' || failed_sig
      ELSE 'out:' || LEFT(
        REGEXP_REPLACE(
          COALESCE(raw_output, ''),
          '(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}|/tmp/[^\s]+)',
          '',
          'g'
        ),
        400
      )
    END
  ) AS error_hash
FROM
  failed_structured
WHERE
  (
    failed_sig IS NOT NULL
    AND LENGTH(failed_sig) >= 12
  )
  OR (
    raw_output IS NOT NULL
    AND LENGTH(raw_output) > 60
    AND raw_output NOT ILIKE '%فایل کد ارسالی پیدا نشد%'
    AND raw_output NOT ILIKE '%Timeout%'
  );

-- BLOCK select_workspace_telemetry_summary
SELECT
  v.id AS variant_id,
  v.workspace_id,
  COALESCE(
    SUM(te.pasted_chars) FILTER (
      WHERE
        te.event_type = 'paste'
        AND te.source_area != 'terminal'
        AND (
          fp.first_pass_at IS NULL
          OR te.created_at <= fp.first_pass_at + INTERVAL '5 seconds'
        )
    ),
    0
  )::integer AS total_pasted_chars,
  COALESCE(
    MAX(te.pasted_chars) FILTER (
      WHERE
        te.event_type = 'paste'
        AND te.source_area != 'terminal'
        AND (
          fp.first_pass_at IS NULL
          OR te.created_at <= fp.first_pass_at + INTERVAL '5 seconds'
        )
    ),
    0
  )::integer AS max_single_paste_chars,
  COALESCE(
    SUM(te.pasted_chars) FILTER (
      WHERE
        te.event_type = 'paste'
        AND te.source_area != 'terminal'
        AND fp.first_pass_at IS NOT NULL
        AND te.created_at > fp.first_pass_at + INTERVAL '5 seconds'
    ),
    0
  )::integer AS post_pass_pasted_chars,
  COALESCE(
    MAX(te.pasted_chars) FILTER (
      WHERE
        te.event_type = 'paste'
        AND te.source_area != 'terminal'
        AND fp.first_pass_at IS NOT NULL
        AND te.created_at > fp.first_pass_at + INTERVAL '5 seconds'
    ),
    0
  )::integer AS post_pass_max_single_paste,
  COALESCE(
    SUM(te.pasted_chars) FILTER (
      WHERE
        te.event_type = 'internal_paste'
        AND te.source_area != 'terminal'
    ),
    0
  )::integer AS internal_pasted_chars,
  COALESCE(
    SUM(te.typed_chars) FILTER (
      WHERE
        te.source_area IN ('editor', 'other')
    ),
    0
  )::integer AS total_typed_chars,
  COALESCE(
    SUM(te.backspace_count) FILTER (
      WHERE
        te.source_area IN ('editor', 'other')
    ),
    0
  )::integer AS total_backspaces,
  COALESCE(
    SUM(te.undo_count) FILTER (
      WHERE
        te.source_area IN ('editor', 'other')
    ),
    0
  )::integer AS total_undos,
  COALESCE(
    SUM(te.cursor_nav_count) FILTER (
      WHERE
        te.source_area IN ('editor', 'other')
    ),
    0
  )::integer AS total_cursor_navs,
  COALESCE(
    SUM(te.pause_count_5s) FILTER (
      WHERE
        te.source_area IN ('editor', 'other')
    ),
    0
  )::integer AS total_pauses_5s,
  COALESCE(
    SUM(te.focus_loss_count) FILTER (
      WHERE
        te.source_area IN ('editor', 'other')
    ),
    0
  )::integer AS total_focus_losses,
  COALESCE(
    SUM(te.blur_typing_cycles) FILTER (
      WHERE
        te.source_area IN ('editor', 'other')
    ),
    0
  )::integer AS total_blur_typing_cycles,
  COALESCE(SUM(te.active_seconds), 0)::integer AS total_active_seconds,
  COALESCE(snap.snapshot_count, 0)::integer AS snapshot_count,
  COALESCE(snap.snapshot_max_chars, 0)::integer AS snapshot_max_chars,
  COALESCE(snap.max_snapshot_jump, 0)::integer AS max_snapshot_jump,
  snap.first_edit_at
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN variants AS v ON (v.instance_question_id = iq.id)
  LEFT JOIN LATERAL (
    SELECT
      MIN(s.date) AS first_pass_at
    FROM
      submissions AS s
    WHERE
      s.variant_id = v.id
      AND COALESCE(s.score, 0) >= 0.9999
  ) AS fp ON TRUE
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
      )::integer AS max_snapshot_jump,
      MIN(s_ord.created_at) FILTER (
        WHERE
          s_ord.trigger_source != 'initial'
          AND s_ord.char_delta != 0
      ) AS first_edit_at
    FROM
      (
        SELECT
          wcs.char_count,
          wcs.char_delta,
          wcs.trigger_source,
          wcs.created_at,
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
  snap.max_snapshot_jump,
  snap.first_edit_at;

-- BLOCK select_assessment_external_paste_events
SELECT
  te.id,
  v.id AS variant_id,
  te.source_area,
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
  AND te.source_area != 'terminal'
  AND te.pasted_chars > 0
ORDER BY
  v.id ASC,
  te.created_at ASC,
  te.id ASC;

-- BLOCK select_assessment_snapshot_texts_for_append_check
WITH
  ranked AS (
    SELECT
      v.id AS variant_id,
      wcs.file_name,
      wcs.content_text,
      wcs.is_submit,
      wcs.created_at,
      wcs.id AS snap_id,
      ROW_NUMBER() OVER (
        PARTITION BY
          v.id,
          wcs.file_name
        ORDER BY
          wcs.created_at ASC,
          wcs.id ASC
      ) AS rn_first,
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
  content_text,
  is_submit,
  created_at
FROM
  ranked
WHERE
  rn_first = 1
  OR is_submit = TRUE
  OR rn_desc <= 250
ORDER BY
  variant_id ASC,
  file_name ASC,
  created_at ASC,
  snap_id ASC;

-- BLOCK select_prior_reviewed_pairs
WITH
  latest_completed_run AS (
    SELECT
      id
    FROM
      assessment_integrity_runs
    WHERE
      assessment_id = $assessment_id
      AND status = 'completed'
    ORDER BY
      created_at DESC,
      id DESC
    LIMIT
      1
  )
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
  JOIN latest_completed_run AS lcr ON (lcr.id = p.run_id)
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

-- BLOCK select_prior_reviewed_signals
WITH
  latest_completed_run AS (
    SELECT
      id
    FROM
      assessment_integrity_runs
    WHERE
      assessment_id = $assessment_id
      AND status = 'completed'
    ORDER BY
      created_at DESC,
      id DESC
    LIMIT
      1
  )
SELECT DISTINCT
  ON (s.question_id, s.user_id) s.question_id,
  s.user_id,
  s.submission_id,
  s.review_status,
  s.reviewer_notes,
  s.reviewed_by_user_id,
  s.reviewed_at
FROM
  integrity_student_signals AS s
  JOIN latest_completed_run AS lcr ON (lcr.id = s.run_id)
WHERE
  s.assessment_id = $assessment_id
  AND (
    s.review_status != 'unreviewed'
    OR s.reviewer_notes IS NOT NULL
  )
ORDER BY
  s.question_id,
  s.user_id,
  s.reviewed_at DESC NULLS LAST,
  s.id DESC;

-- BLOCK select_official_group_member_pairs
SELECT DISTINCT
  LEAST(tu1.user_id, tu2.user_id)::text AS user_id_a,
  GREATEST(tu1.user_id, tu2.user_id)::text AS user_id_b
FROM
  team_configs AS tc
  JOIN teams AS t ON (
    t.team_config_id = tc.id
    AND t.deleted_at IS NULL
  )
  JOIN team_users AS tu1 ON (tu1.team_id = t.id)
  JOIN team_users AS tu2 ON (
    tu2.team_id = t.id
    AND tu1.user_id < tu2.user_id
  )
WHERE
  tc.assessment_id = $assessment_id
  AND tc.deleted_at IS NULL;

-- BLOCK acquire_assessment_integrity_lock
SELECT
  pg_advisory_xact_lock(
    hashtextextended (
      'assessment-integrity-run:' || $assessment_id::text,
      0
    )
  );

-- BLOCK fail_stale_running_integrity_runs
UPDATE assessment_integrity_runs
SET
  status = 'failed',
  completed_at = CURRENT_TIMESTAMP,
  summary_json = summary_json || '{"error":"وقفه غیرمنتظره سرور — لطفاً مجدداً اجرا کنید"}'::jsonb
WHERE
  assessment_id = $assessment_id
  AND status = 'running'
  AND created_at < CURRENT_TIMESTAMP - INTERVAL '10 minutes';

-- BLOCK select_running_integrity_run
SELECT
  id,
  assessment_id,
  status,
  threshold_pct,
  summary_json,
  created_at,
  completed_at
FROM
  assessment_integrity_runs
WHERE
  assessment_id = $assessment_id
  AND status = 'running'
ORDER BY
  created_at DESC,
  id DESC
LIMIT
  1;

-- BLOCK insert_running_integrity_run
INSERT INTO
  assessment_integrity_runs (
    assessment_id,
    authn_user_id,
    status,
    trigger_source,
    threshold_pct,
    summary_json
  )
VALUES
  (
    $assessment_id,
    $authn_user_id,
    'running',
    $trigger_source,
    $threshold_pct,
    $summary_json
  )
RETURNING
  id,
  created_at;

-- BLOCK complete_integrity_run
UPDATE assessment_integrity_runs
SET
  status = 'completed',
  completed_at = CURRENT_TIMESTAMP,
  summary_json = $summary_json
WHERE
  id = $run_id;

-- BLOCK fail_integrity_run
UPDATE assessment_integrity_runs
SET
  status = 'failed',
  completed_at = CURRENT_TIMESTAMP,
  summary_json = $summary_json
WHERE
  id = $run_id;

-- BLOCK prune_old_auto_integrity_runs
DELETE FROM assessment_integrity_runs
WHERE
  assessment_id = $assessment_id
  AND status = 'completed'
  AND trigger_source IN ('auto_cron', 'debounce')
  AND id NOT IN (
    SELECT
      r.id
    FROM
      assessment_integrity_runs AS r
    WHERE
      r.assessment_id = $assessment_id
      AND r.status = 'completed'
    ORDER BY
      r.created_at DESC,
      r.id DESC
    LIMIT
      5
  );

-- BLOCK select_integrity_run_status
SELECT
  id,
  assessment_id,
  status,
  trigger_source,
  threshold_pct,
  summary_json,
  created_at,
  completed_at
FROM
  assessment_integrity_runs
WHERE
  id = $run_id
  AND assessment_id = $assessment_id;

-- BLOCK insert_similarity_pairs_batch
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
    shared_fp_count,
    is_suppressed,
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
SELECT
  $run_id,
  $assessment_id,
  t.question_id,
  t.user_id_a,
  t.user_id_b,
  t.submission_id_a,
  t.submission_id_b,
  t.ast_similarity,
  t.containment,
  t.shared_fp_count,
  t.is_suppressed,
  t.cluster_id,
  t.shared_bug_signal,
  t.time_gap_seconds,
  t.matched_lines_json,
  t.review_status,
  t.review_stale,
  t.reviewer_notes,
  t.reviewed_by_user_id,
  t.reviewed_at
FROM
  UNNEST(
    $question_ids::bigint[],
    $user_ids_a::bigint[],
    $user_ids_b::bigint[],
    $submission_ids_a::bigint[],
    $submission_ids_b::bigint[],
    $ast_similarities::double precision[],
    $containments::double precision[],
    $shared_fp_counts::integer[],
    $is_suppressed_list::boolean[],
    $cluster_ids::integer[],
    $shared_bug_signals::boolean[],
    $time_gap_seconds_list::integer[],
    $matched_lines_list::jsonb[],
    $review_statuses::text[],
    $review_stales::boolean[],
    $reviewer_notes_list::text[],
    $reviewed_by_user_ids::bigint[],
    $reviewed_ats::timestamptz[]
  ) AS t (
    question_id,
    user_id_a,
    user_id_b,
    submission_id_a,
    submission_id_b,
    ast_similarity,
    containment,
    shared_fp_count,
    is_suppressed,
    cluster_id,
    shared_bug_signal,
    time_gap_seconds,
    matched_lines_json,
    review_status,
    review_stale,
    reviewer_notes,
    reviewed_by_user_id,
    reviewed_at
  );

-- BLOCK insert_student_signals_batch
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
    raw_risk_score,
    submission_score,
    max_similarity,
    total_pasted_chars,
    max_single_paste_chars,
    total_typed_chars,
    snapshot_count,
    terminal_runs,
    terminal_suspicious_cmds,
    unexplained_chars,
    solve_seconds,
    active_solve_seconds,
    data_coverage,
    drift_score,
    solution_similarity,
    ai_canary_similarity,
    cross_term_similarity,
    cross_term_match_json,
    foreign_watermark_uids,
    process_metrics_json,
    stylometry_json,
    ai_signals_json,
    reasons_json,
    craft_verified,
    craft_ineligible_reason,
    review_status,
    review_stale,
    reviewer_notes,
    reviewed_by_user_id,
    reviewed_at
  )
SELECT
  $run_id,
  $assessment_id,
  t.question_id,
  t.user_id,
  t.variant_id,
  t.workspace_id,
  t.submission_id,
  t.risk_score,
  t.raw_risk_score,
  t.submission_score,
  t.max_similarity,
  t.total_pasted_chars,
  t.max_single_paste_chars,
  t.total_typed_chars,
  t.snapshot_count,
  t.terminal_runs,
  t.terminal_suspicious_cmds,
  t.unexplained_chars,
  t.solve_seconds,
  t.active_solve_seconds,
  t.data_coverage,
  t.drift_score,
  t.solution_similarity,
  t.ai_canary_similarity,
  t.cross_term_similarity,
  t.cross_term_match_json,
  t.foreign_watermark_uids,
  t.process_metrics_json,
  t.stylometry_json,
  t.ai_signals_json,
  t.reasons_json,
  t.craft_verified,
  t.craft_ineligible_reason,
  t.review_status,
  t.review_stale,
  t.reviewer_notes,
  t.reviewed_by_user_id,
  t.reviewed_at
FROM
  UNNEST(
    $question_ids::bigint[],
    $user_ids::bigint[],
    $variant_ids::bigint[],
    $workspace_ids::bigint[],
    $submission_ids::bigint[],
    $risk_scores::integer[],
    $raw_risk_scores::integer[],
    $submission_scores::double precision[],
    $max_similarities::double precision[],
    $total_pasted_chars_list::integer[],
    $max_single_paste_chars_list::integer[],
    $total_typed_chars_list::integer[],
    $snapshot_counts::integer[],
    $terminal_runs_list::integer[],
    $terminal_suspicious_cmds_list::integer[],
    $unexplained_chars_list::integer[],
    $solve_seconds_list::integer[],
    $active_solve_seconds_list::integer[],
    $data_coverages::text[],
    $drift_scores::integer[],
    $solution_similarities::double precision[],
    $ai_canary_similarities::double precision[],
    $cross_term_similarities::double precision[],
    $cross_term_match_list::jsonb[],
    $foreign_watermark_list::jsonb[],
    $process_metrics_list::jsonb[],
    $stylometry_list::jsonb[],
    $ai_signals_list::jsonb[],
    $reasons_list::jsonb[],
    $craft_verified_list::boolean[],
    $craft_ineligible_reasons::text[],
    $review_statuses::text[],
    $review_stales::boolean[],
    $reviewer_notes_list::text[],
    $reviewed_by_user_ids::bigint[],
    $reviewed_ats::timestamptz[]
  ) AS t (
    question_id,
    user_id,
    variant_id,
    workspace_id,
    submission_id,
    risk_score,
    raw_risk_score,
    submission_score,
    max_similarity,
    total_pasted_chars,
    max_single_paste_chars,
    total_typed_chars,
    snapshot_count,
    terminal_runs,
    terminal_suspicious_cmds,
    unexplained_chars,
    solve_seconds,
    active_solve_seconds,
    data_coverage,
    drift_score,
    solution_similarity,
    ai_canary_similarity,
    cross_term_similarity,
    cross_term_match_json,
    foreign_watermark_uids,
    process_metrics_json,
    stylometry_json,
    ai_signals_json,
    reasons_json,
    craft_verified,
    craft_ineligible_reason,
    review_status,
    review_stale,
    reviewer_notes,
    reviewed_by_user_id,
    reviewed_at
  );

-- BLOCK select_latest_integrity_run
SELECT
  r.id,
  r.assessment_id,
  r.status,
  r.trigger_source,
  r.threshold_pct,
  r.summary_json,
  r.created_at,
  r.completed_at
FROM
  assessment_integrity_runs AS r
WHERE
  r.assessment_id = $assessment_id
  AND r.status = 'completed'
ORDER BY
  r.created_at DESC,
  r.id DESC
LIMIT
  1;

-- BLOCK select_latest_non_completed_run
SELECT
  r.id,
  r.assessment_id,
  r.status,
  r.trigger_source,
  r.threshold_pct,
  r.summary_json,
  r.created_at,
  r.completed_at
FROM
  assessment_integrity_runs AS r
WHERE
  r.assessment_id = $assessment_id
ORDER BY
  r.created_at DESC,
  r.id DESC
LIMIT
  1;

-- BLOCK select_assessment_pending_changes_since_last_run
WITH
  last_run AS (
    SELECT
      COALESCE(r.completed_at, r.created_at) AS cutoff
    FROM
      assessment_integrity_runs AS r
    WHERE
      r.assessment_id = $assessment_id
      AND r.status = 'completed'
    ORDER BY
      r.created_at DESC,
      r.id DESC
    LIMIT
      1
  )
SELECT
  COUNT(*)::int AS new_submissions_count
FROM
  submissions AS s
  JOIN variants AS v ON v.id = s.variant_id
  JOIN instance_questions AS iq ON iq.id = v.instance_question_id
  JOIN assessment_instances AS ai ON ai.id = iq.assessment_instance_id
WHERE
  ai.assessment_id = $assessment_id
  AND COALESCE(s.broken, FALSE) IS FALSE
  AND COALESCE(v.broken, FALSE) IS FALSE
  AND s.date > COALESCE(
    (
      SELECT
        cutoff
      FROM
        last_run
    ),
    TO_TIMESTAMP(0)
  );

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
  s.raw_risk_score,
  s.submission_score,
  s.max_similarity,
  s.total_pasted_chars,
  s.max_single_paste_chars,
  s.total_typed_chars,
  s.snapshot_count,
  s.terminal_runs,
  s.terminal_suspicious_cmds,
  s.unexplained_chars,
  s.solve_seconds,
  s.active_solve_seconds,
  s.data_coverage,
  s.drift_score,
  s.solution_similarity,
  s.ai_canary_similarity,
  s.cross_term_similarity,
  s.cross_term_match_json,
  s.foreign_watermark_uids,
  s.process_metrics_json,
  s.stylometry_json,
  s.ai_signals_json,
  s.reasons_json,
  s.craft_verified,
  s.craft_ineligible_reason,
  s.review_status,
  s.review_stale,
  s.reviewer_notes,
  COALESCE(
    NULLIF(BTRIM(rev.name), ''),
    split_part(rev.uid, '@', 1)
  ) AS reviewed_by_name,
  s.reviewed_at
FROM
  integrity_student_signals AS s
  JOIN users AS u ON (u.id = s.user_id)
  JOIN questions AS q ON (q.id = s.question_id)
  LEFT JOIN users AS rev ON (rev.id = s.reviewed_by_user_id)
WHERE
  s.run_id = $run_id
ORDER BY
  s.risk_score DESC,
  s.raw_risk_score DESC,
  s.max_similarity DESC,
  u.uid ASC;

-- BLOCK select_student_signal_by_id_for_audit
SELECT
  s.id,
  a.course_instance_id,
  s.assessment_id,
  s.question_id,
  s.user_id,
  s.review_status,
  s.reviewer_notes
FROM
  integrity_student_signals AS s
  JOIN assessments AS a ON (a.id = s.assessment_id)
WHERE
  s.id = $signal_id
  AND s.assessment_id = $assessment_id;

-- BLOCK update_student_signal_review
UPDATE integrity_student_signals
SET
  review_status = $review_status,
  review_stale = FALSE,
  reviewer_notes = $reviewer_notes,
  reviewed_by_user_id = $reviewed_by_user_id,
  reviewed_at = CURRENT_TIMESTAMP
WHERE
  id = $signal_id
  AND assessment_id = $assessment_id;

-- BLOCK select_signal_for_craft_recalc
SELECT
  s.id,
  s.question_id,
  s.submission_score,
  s.risk_score,
  s.max_similarity,
  s.total_pasted_chars,
  s.max_single_paste_chars,
  s.total_typed_chars,
  s.snapshot_count,
  s.unexplained_chars,
  s.active_solve_seconds,
  s.foreign_watermark_uids,
  s.process_metrics_json,
  s.stylometry_json,
  s.review_status,
  COALESCE(
    r.summary_json -> 'mass_convergence_alerts',
    '[]'::jsonb
  ) AS mass_convergence_alerts,
  COALESCE(ais.scoring_preset, 'standard_homework') AS scoring_preset,
  COALESCE(ais.allowed_constructs_json, '[]'::jsonb) AS allowed_constructs_json,
  COALESCE(ais.disallowed_constructs_json, '[]'::jsonb) AS disallowed_constructs_json,
  COALESCE(
    ais.question_construct_overrides_json,
    '{}'::jsonb
  ) AS question_construct_overrides_json
FROM
  integrity_student_signals AS s
  JOIN assessment_integrity_runs AS r ON r.id = s.run_id
  LEFT JOIN assessment_integrity_settings AS ais ON ais.assessment_id = s.assessment_id
WHERE
  s.id = $signal_id
  AND s.assessment_id = $assessment_id;

-- BLOCK update_signal_craft_status
UPDATE integrity_student_signals
SET
  craft_verified = $craft_verified,
  craft_ineligible_reason = $craft_ineligible_reason
WHERE
  id = $signal_id
  AND assessment_id = $assessment_id;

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
  sa.date AS submitted_at_a,
  sb.date AS submitted_at_b,
  p.ast_similarity,
  p.containment,
  p.shared_fp_count,
  p.is_suppressed,
  p.cluster_id,
  p.shared_bug_signal,
  p.time_gap_seconds,
  p.matched_lines_json,
  p.review_status,
  p.review_stale,
  p.reviewer_notes,
  COALESCE(
    NULLIF(BTRIM(rev.name), ''),
    split_part(rev.uid, '@', 1)
  ) AS reviewed_by_name,
  p.reviewed_at
FROM
  integrity_similarity_pairs AS p
  JOIN questions AS q ON (q.id = p.question_id)
  JOIN users AS ua ON (ua.id = p.user_id_a)
  JOIN users AS ub ON (ub.id = p.user_id_b)
  JOIN submissions AS sa ON (sa.id = p.submission_id_a)
  JOIN submissions AS sb ON (sb.id = p.submission_id_b)
  LEFT JOIN users AS rev ON (rev.id = p.reviewed_by_user_id)
WHERE
  p.run_id = $run_id
ORDER BY
  p.is_suppressed ASC,
  p.ast_similarity DESC,
  p.containment DESC;

-- BLOCK select_similarity_pair_by_id_for_audit
SELECT
  p.id,
  a.course_instance_id,
  p.assessment_id,
  p.question_id,
  p.user_id_a,
  p.user_id_b,
  p.review_status,
  p.reviewer_notes
FROM
  integrity_similarity_pairs AS p
  JOIN assessments AS a ON (a.id = p.assessment_id)
WHERE
  p.id = $pair_id
  AND p.assessment_id = $assessment_id;

-- BLOCK insert_integrity_review_audit_log
INSERT INTO
  integrity_review_audit_logs (
    course_instance_id,
    assessment_id,
    entity_type,
    entity_id,
    question_id,
    user_id_a,
    user_id_b,
    previous_status,
    new_status,
    previous_notes,
    new_notes,
    changed_by_user_id
  )
VALUES
  (
    $course_instance_id,
    $assessment_id,
    $entity_type,
    $entity_id,
    $question_id,
    $user_id_a,
    $user_id_b,
    $previous_status,
    $new_status,
    $previous_notes,
    $new_notes,
    $changed_by_user_id
  );

-- BLOCK select_integrity_review_audit_logs_for_assessment
SELECT
  l.id::text,
  l.entity_type,
  l.entity_id::text,
  l.question_id::text,
  l.user_id_a::text,
  l.user_id_b::text,
  l.previous_status,
  l.new_status,
  l.previous_notes,
  l.new_notes,
  COALESCE(
    NULLIF(BTRIM(u.name), ''),
    split_part(u.uid, '@', 1),
    'سیستم'
  ) AS changed_by_name,
  l.created_at
FROM
  integrity_review_audit_logs AS l
  LEFT JOIN users AS u ON (u.id = l.changed_by_user_id)
WHERE
  l.assessment_id = $assessment_id
ORDER BY
  l.created_at DESC,
  l.id DESC
LIMIT
  500;

-- BLOCK select_pair_for_diff
SELECT
  p.id,
  p.user_id_a,
  p.user_id_b,
  p.ast_similarity,
  p.containment,
  p.shared_fp_count,
  p.is_suppressed,
  p.matched_lines_json,
  p.review_status,
  p.review_stale,
  p.reviewer_notes,
  q.qid,
  q.title AS question_title,
  q.workspace_graded_files,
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

-- BLOCK select_workspace_submissions_timeline
SELECT
  s.id,
  s.score,
  s.gradable,
  s.date AS submitted_at,
  LEFT(
    COALESCE(
      s.feedback -> 'results' ->> 'message',
      s.feedback ->> 'message',
      ''
    ),
    220
  ) AS error_summary
FROM
  variants AS v
  JOIN submissions AS s ON (s.variant_id = v.id)
WHERE
  v.workspace_id = $workspace_id
ORDER BY
  s.date ASC,
  s.id ASC;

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
        WHEN gj.output ILIKE '%IndentationError%'
        OR gj.output ILIKE '%TabError%' THEN 'IndentationError'
        WHEN gj.output ILIKE '%SyntaxError%' THEN 'SyntaxError'
        WHEN gj.output ILIKE '%EOFError%' THEN 'EOFError'
        WHEN gj.output ILIKE '%ValueError%' THEN 'ValueError'
        WHEN gj.output ILIKE '%TypeError%' THEN 'TypeError'
        WHEN gj.output ILIKE '%NameError%' THEN 'NameError'
        WHEN gj.output ILIKE '%IndexError%' THEN 'IndexError'
        WHEN gj.output ILIKE '%KeyError%' THEN 'KeyError'
        WHEN gj.output ILIKE '%AttributeError%' THEN 'AttributeError'
        WHEN gj.output ILIKE '%ZeroDivisionError%' THEN 'ZeroDivisionError'
        WHEN gj.output ILIKE '%RecursionError%' THEN 'RecursionError'
        WHEN gj.output ILIKE '%ModuleNotFoundError%'
        OR gj.output ILIKE '%ImportError%' THEN 'ModuleNotFoundError'
        WHEN gj.output ILIKE '%MemoryError%' THEN 'MemoryError'
        WHEN gj.output ILIKE '%فایل کد ارسالی پیدا نشد%'
        OR gj.output ILIKE '%پیدا نشد%' THEN 'فایل خالی / ذخیره‌نشده'
        WHEN gj.output ILIKE '%زمان اجرای برنامه%'
        OR gj.output ILIKE '%Timeout%' THEN 'Timeout (حلقه بی‌نهایت)'
        ELSE 'خروجی نادرست (AssertionError)'
      END AS error_kind,
      COUNT(*)::integer AS cnt,
      COUNT(DISTINCT ai.user_id)::integer AS affected_students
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
          JSONB_BUILD_OBJECT(
            'kind',
            ec.error_kind,
            'count',
            ec.cnt,
            'affected_students',
            ec.affected_students
          )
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
      (
        (t ->> 'outcome') IS NOT NULL
        AND (t ->> 'outcome') != 'passed'
      )
      OR (
        (t ->> 'outcome') IS NULL
        AND (
          COALESCE((t ->> 'points')::double precision, 0) < COALESCE((t ->> 'max_points')::double precision, 1.0)
          OR COALESCE((t ->> 'points_frac')::double precision, 1.0) < 1.0
        )
      )
  )::integer AS fail_count,
  COUNT(DISTINCT ai.user_id) FILTER (
    WHERE
      (
        (t ->> 'outcome') IS NOT NULL
        AND (t ->> 'outcome') != 'passed'
      )
      OR (
        (t ->> 'outcome') IS NULL
        AND (
          COALESCE((t ->> 'points')::double precision, 0) < COALESCE((t ->> 'max_points')::double precision, 1.0)
          OR COALESCE((t ->> 'points_frac')::double precision, 1.0) < 1.0
        )
      )
  )::integer AS distinct_failing_students
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
  JOIN questions AS q ON (q.id = aq.question_id)
  JOIN variants AS v ON (v.instance_question_id = iq.id)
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
      AND r.status = 'completed'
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
      MAX(GREATEST(p.ast_similarity, p.containment)) AS max_sim,
      COUNT(*)::integer AS q_pair_count,
      COUNT(*) FILTER (
        WHERE
          p.review_status = 'confirmed'
      )::integer AS confirmed_cnt,
      COUNT(*) FILTER (
        WHERE
          p.review_status = 'suspicious'
      )::integer AS suspicious_cnt
    FROM
      integrity_similarity_pairs AS p
      JOIN latest_runs AS lr ON (lr.run_id = p.run_id)
    WHERE
      p.review_status != 'cleared'
      AND p.is_suppressed = FALSE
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
  SUM(np.confirmed_cnt)::integer AS confirmed_count,
  SUM(np.suspicious_cnt)::integer AS suspicious_count,
  SUM(np.q_pair_count)::integer AS total_question_pairs,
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
  confirmed_count DESC,
  assessment_count DESC,
  avg_similarity DESC
LIMIT
  50;

-- BLOCK select_submission_for_oral_defense
SELECT
  s.id AS submission_id,
  q.qid,
  q.directory AS question_directory,
  q.workspace_graded_files,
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
WITH
  hourly_counts AS (
    SELECT
      (
        DATE_TRUNC('hour', s.date AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
      ) AS hour_bucket,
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
      1 DESC
    LIMIT
      72
  ),
  due_info AS (
    SELECT
      MAX(aacr.date_control_due_date) AS due_date
    FROM
      assessment_access_control_rules AS aacr
    WHERE
      aacr.assessment_id = $assessment_id
      AND aacr.number = 0
  )
SELECT
  hc.hour_bucket,
  hc.total_submissions,
  hc.passed_submissions,
  di.due_date
FROM
  hourly_counts AS hc
  CROSS JOIN due_info AS di
ORDER BY
  hc.hour_bucket ASC;

-- BLOCK delete_other_submission_kudos_type
DELETE FROM student_submission_kudos AS k USING assessments AS a
WHERE
  k.submission_id = $submission_id
  AND k.kudos_type <> $kudos_type
  AND a.id = $assessment_id
  AND k.course_instance_id = a.course_instance_id;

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
  $kudos_type,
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
ON CONFLICT (submission_id, kudos_type) DO UPDATE
SET
  note = EXCLUDED.note,
  awarded_by_user_id = EXCLUDED.awarded_by_user_id;

-- BLOCK delete_assessment_clean_code_kudos
DELETE FROM student_submission_kudos AS k USING assessments AS a
WHERE
  k.submission_id = $submission_id
  AND a.id = $assessment_id
  AND k.course_instance_id = a.course_instance_id
RETURNING
  k.student_user_id::text;

-- BLOCK select_assessment_clean_code_kudos
SELECT
  k.submission_id::text,
  k.student_user_id::text,
  k.kudos_type,
  k.note,
  k.created_at,
  COALESCE(
    NULLIF(BTRIM(u.name), ''),
    split_part(u.uid, '@', 1)
  ) AS awarded_by_name
FROM
  student_submission_kudos AS k
  JOIN submissions AS s ON (s.id = k.submission_id)
  JOIN variants AS v ON (v.id = s.variant_id)
  JOIN instance_questions AS iq ON (iq.id = v.instance_question_id)
  JOIN assessment_instances AS ai ON (ai.id = iq.assessment_instance_id)
  LEFT JOIN users AS u ON (u.id = k.awarded_by_user_id)
WHERE
  ai.assessment_id = $assessment_id;

-- BLOCK select_student_stylometry_history
WITH
  latest_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id,
      a.tid AS assessment_tid,
      a.title AS assessment_title,
      COALESCE(ais.is_baseline, FALSE) AS is_baseline
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
      LEFT JOIN assessment_integrity_settings AS ais ON (ais.assessment_id = a.id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
      AND r.status = 'completed'
    ORDER BY
      r.assessment_id,
      r.created_at DESC,
      r.id DESC
  )
SELECT
  lr.assessment_tid,
  lr.assessment_title,
  lr.is_baseline,
  q.qid,
  s.risk_score,
  s.max_similarity,
  s.total_pasted_chars,
  s.total_typed_chars,
  s.unexplained_chars,
  s.snapshot_count,
  s.terminal_runs,
  s.active_solve_seconds,
  s.drift_score,
  s.review_status,
  s.stylometry_json,
  s.ai_signals_json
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
  wp.assessment_id,
  CASE
    WHEN wp.assessment_id IS NULL THEN 'course_instance'
    ELSE 'assessment'
  END AS scope,
  wp.reason,
  COALESCE(
    NULLIF(BTRIM(cb.name), ''),
    split_part(cb.uid, '@', 1)
  ) AS created_by_name,
  wp.created_at
FROM
  integrity_whitelisted_pairs AS wp
  JOIN assessments AS a ON (a.course_instance_id = wp.course_instance_id)
  JOIN users AS ua ON (ua.id = wp.user_id_a)
  JOIN users AS ub ON (ub.id = wp.user_id_b)
  LEFT JOIN users AS cb ON (cb.id = wp.created_by_user_id)
WHERE
  a.id = $assessment_id
  AND (
    wp.assessment_id IS NULL
    OR wp.assessment_id = $assessment_id
  )
ORDER BY
  wp.created_at DESC;

-- BLOCK upsert_whitelisted_pair_global
INSERT INTO
  integrity_whitelisted_pairs (
    course_instance_id,
    assessment_id,
    user_id_a,
    user_id_b,
    reason,
    created_by_user_id
  )
SELECT
  a.course_instance_id,
  NULL,
  LEAST($user_id_a::bigint, $user_id_b::bigint),
  GREATEST($user_id_a::bigint, $user_id_b::bigint),
  $reason,
  $created_by_user_id
FROM
  assessments AS a
WHERE
  a.id = $assessment_id
ON CONFLICT (course_instance_id, user_id_a, user_id_b)
WHERE
  assessment_id IS NULL DO UPDATE
SET
  reason = EXCLUDED.reason,
  created_by_user_id = EXCLUDED.created_by_user_id,
  created_at = CURRENT_TIMESTAMP;

-- BLOCK upsert_whitelisted_pair_assessment
INSERT INTO
  integrity_whitelisted_pairs (
    course_instance_id,
    assessment_id,
    user_id_a,
    user_id_b,
    reason,
    created_by_user_id
  )
SELECT
  a.course_instance_id,
  $assessment_id::bigint,
  LEAST($user_id_a::bigint, $user_id_b::bigint),
  GREATEST($user_id_a::bigint, $user_id_b::bigint),
  $reason,
  $created_by_user_id
FROM
  assessments AS a
WHERE
  a.id = $assessment_id
ON CONFLICT (
  course_instance_id,
  assessment_id,
  user_id_a,
  user_id_b
)
WHERE
  assessment_id IS NOT NULL DO UPDATE
SET
  reason = EXCLUDED.reason,
  created_by_user_id = EXCLUDED.created_by_user_id,
  created_at = CURRENT_TIMESTAMP;

-- BLOCK delete_whitelisted_pair
DELETE FROM integrity_whitelisted_pairs AS wp USING assessments AS a
WHERE
  a.id = $assessment_id
  AND wp.course_instance_id = a.course_instance_id
  AND (
    wp.assessment_id IS NULL
    OR wp.assessment_id = $assessment_id
  )
  AND wp.user_id_a = LEAST($user_id_a::bigint, $user_id_b::bigint)
  AND wp.user_id_b = GREATEST($user_id_a::bigint, $user_id_b::bigint);

-- BLOCK select_submission_for_reference_diff
SELECT
  s.id AS submission_id,
  q.id AS question_id,
  q.qid,
  q.title AS question_title,
  q.directory AS question_directory,
  q.workspace_graded_files,
  ci.course_id,
  u.id AS user_id,
  u.uid,
  u.name AS user_name,
  s.submitted_answer -> '_files' AS submitted_files
FROM
  submissions AS s
  JOIN variants AS v ON (v.id = s.variant_id)
  JOIN instance_questions AS iq ON (iq.id = v.instance_question_id)
  JOIN assessment_instances AS ai ON (ai.id = iq.assessment_instance_id)
  JOIN assessments AS a ON (a.id = ai.assessment_id)
  JOIN course_instances AS ci ON (ci.id = a.course_instance_id)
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
      AND status = 'completed'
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
  AND p.is_suppressed = FALSE
ORDER BY
  p.ast_similarity DESC;

-- BLOCK select_workspaces_snapshots_batch
SELECT
  id,
  workspace_id,
  workspace_version,
  file_name,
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
  id,
  workspace_id,
  source_area,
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
