-- BLOCK select_grading_job_efficiency_context
SELECT
  s.id::text AS submission_id,
  ai.assessment_id::text AS assessment_id,
  a.course_instance_id::text AS course_instance_id,
  iq.assessment_question_id::text AS assessment_question_id,
  COALESCE(v.user_id, ai.user_id)::text AS user_id,
  q.grading_method,
  (s.submitted_answer -> '_files') AS submitted_files
FROM
  grading_jobs AS gj
  JOIN submissions AS s ON s.id = gj.submission_id
  JOIN variants AS v ON v.id = s.variant_id
  JOIN instance_questions AS iq ON iq.id = v.instance_question_id
  JOIN assessment_questions AS aq ON aq.id = iq.assessment_question_id
  JOIN questions AS q ON q.id = aq.question_id
  JOIN assessment_instances AS ai ON ai.id = iq.assessment_instance_id
  JOIN assessments AS a ON a.id = ai.assessment_id
WHERE
  gj.id = $grading_job_id
  AND gj.deleted_at IS NULL
  AND COALESCE(s.broken, FALSE) IS FALSE
  AND COALESCE(v.broken, FALSE) IS FALSE
LIMIT
  1;

-- BLOCK upsert_submission_efficiency_metrics
INSERT INTO
  submission_efficiency_metrics (
    submission_id,
    course_instance_id,
    assessment_question_id,
    user_id,
    runtime_ms,
    cpu_ms,
    peak_memory_kb,
    sloc,
    cyclomatic_complexity,
    max_nesting_depth,
    ast_node_count,
    function_count,
    metrics_version,
    style_penalty,
    code_hints,
    detected_constructs,
    is_accepted
  )
VALUES
  (
    $submission_id,
    $course_instance_id,
    $assessment_question_id,
    $user_id,
    $runtime_ms,
    $cpu_ms,
    $peak_memory_kb,
    $sloc,
    $cyclomatic_complexity,
    $max_nesting_depth,
    $ast_node_count,
    $function_count,
    $metrics_version,
    $style_penalty,
    $code_hints::jsonb,
    $detected_constructs::jsonb,
    $is_accepted
  )
ON CONFLICT (submission_id) DO UPDATE
SET
  runtime_ms = EXCLUDED.runtime_ms,
  cpu_ms = EXCLUDED.cpu_ms,
  peak_memory_kb = EXCLUDED.peak_memory_kb,
  sloc = EXCLUDED.sloc,
  cyclomatic_complexity = EXCLUDED.cyclomatic_complexity,
  max_nesting_depth = EXCLUDED.max_nesting_depth,
  ast_node_count = EXCLUDED.ast_node_count,
  function_count = EXCLUDED.function_count,
  metrics_version = EXCLUDED.metrics_version,
  style_penalty = EXCLUDED.style_penalty,
  code_hints = EXCLUDED.code_hints,
  detected_constructs = EXCLUDED.detected_constructs,
  is_accepted = EXCLUDED.is_accepted;

-- BLOCK select_question_efficiency_cohort
WITH
  real_students AS (
    SELECT
      e.user_id
    FROM
      enrollments AS e
      JOIN course_instances AS ci ON ci.id = e.course_instance_id
    WHERE
      e.course_instance_id = $course_instance_id
      AND e.status = 'joined'
      AND e.user_id IS NOT NULL
      AND NOT EXISTS (
        SELECT
          1
        FROM
          course_permissions AS cp
        WHERE
          cp.user_id = e.user_id
          AND cp.course_id = ci.course_id
          AND cp.course_role <> 'None'
      )
  ),
  latest_completed_run AS (
    SELECT
      MAX(ir.id) AS run_id
    FROM
      assessment_integrity_runs AS ir
      JOIN assessment_questions AS aq ON aq.assessment_id = ir.assessment_id
    WHERE
      aq.id = $assessment_question_id
      AND ir.status = 'completed'
  ),
  confirmed_cheaters AS (
    SELECT DISTINCT
      iss.user_id
    FROM
      integrity_student_signals AS iss
      JOIN latest_completed_run AS lcr ON lcr.run_id = iss.run_id
      JOIN assessment_questions AS aq ON aq.id = $assessment_question_id
    WHERE
      iss.question_id = aq.question_id
      AND iss.review_status = 'confirmed'
  ),
  best_user_accepted AS (
    SELECT DISTINCT
      ON (sem.user_id) sem.user_id,
      sem.runtime_ms,
      sem.cpu_ms,
      sem.peak_memory_kb,
      sem.sloc,
      sem.cyclomatic_complexity,
      sem.max_nesting_depth,
      sem.ast_node_count,
      sem.function_count,
      sem.metrics_version,
      sem.style_penalty,
      sem.code_hints,
      sem.detected_constructs,
      sem.created_at
    FROM
      submission_efficiency_metrics AS sem
    WHERE
      sem.course_instance_id = $course_instance_id
      AND sem.assessment_question_id = $assessment_question_id
      AND sem.is_accepted IS TRUE
      AND NOT EXISTS (
        SELECT
          1
        FROM
          confirmed_cheaters AS cc
        WHERE
          cc.user_id = sem.user_id
      )
    ORDER BY
      sem.user_id,
      sem.metrics_version DESC,
      sem.runtime_ms ASC NULLS LAST,
      sem.peak_memory_kb ASC NULLS LAST,
      (
        COALESCE(sem.cyclomatic_complexity, 0) + COALESCE(sem.max_nesting_depth, 0) + COALESCE(sem.style_penalty, 0)
      ) ASC,
      sem.created_at ASC,
      sem.submission_id ASC
  )
SELECT
  bua.user_id::text,
  EXISTS (
    SELECT
      1
    FROM
      real_students AS rs
    WHERE
      rs.user_id = bua.user_id
  ) AS is_real_student,
  bua.runtime_ms,
  bua.cpu_ms,
  bua.peak_memory_kb,
  bua.sloc,
  bua.cyclomatic_complexity,
  bua.max_nesting_depth,
  bua.ast_node_count,
  bua.function_count,
  bua.metrics_version,
  bua.style_penalty,
  bua.code_hints,
  bua.detected_constructs
FROM
  best_user_accepted AS bua;

-- BLOCK select_user_question_accepted_history
SELECT
  sem.submission_id::text,
  sem.metrics_version,
  sem.runtime_ms,
  sem.peak_memory_kb,
  sem.cyclomatic_complexity,
  sem.max_nesting_depth,
  sem.style_penalty,
  sem.created_at
FROM
  submission_efficiency_metrics AS sem
WHERE
  sem.course_instance_id = $course_instance_id
  AND sem.assessment_question_id = $assessment_question_id
  AND sem.user_id = $user_id
  AND sem.is_accepted IS TRUE
ORDER BY
  sem.created_at ASC,
  sem.submission_id ASC
LIMIT
  20;

-- BLOCK select_course_efficiency_accepted_rows
WITH
  real_students AS (
    SELECT
      e.user_id
    FROM
      enrollments AS e
      JOIN course_instances AS ci ON ci.id = e.course_instance_id
    WHERE
      e.course_instance_id = $course_instance_id
      AND e.status = 'joined'
      AND e.user_id IS NOT NULL
      AND NOT EXISTS (
        SELECT
          1
        FROM
          course_permissions AS cp
        WHERE
          cp.user_id = e.user_id
          AND cp.course_id = ci.course_id
          AND cp.course_role <> 'None'
      )
  ),
  visible_hw AS (
    SELECT
      a.id
    FROM
      assessments AS a
      LEFT JOIN assessment_modules AS am ON am.id = a.assessment_module_id
      LEFT JOIN assessment_sets AS aset ON aset.id = a.assessment_set_id
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
      AND a.type = 'Homework'
      AND COALESCE(am.name, '') <> 'STAFF'
      AND COALESCE(aset.name, '') <> 'الگو'
  ),
  latest_run_per_assessment AS (
    SELECT DISTINCT
      ON (ir.assessment_id) ir.assessment_id,
      ir.id AS run_id
    FROM
      assessment_integrity_runs AS ir
      JOIN visible_hw AS vh ON vh.id = ir.assessment_id
    WHERE
      ir.status = 'completed'
    ORDER BY
      ir.assessment_id,
      ir.id DESC
  ),
  confirmed_flags AS (
    SELECT DISTINCT
      lr.assessment_id,
      iss.question_id,
      iss.user_id
    FROM
      latest_run_per_assessment AS lr
      JOIN integrity_student_signals AS iss ON iss.run_id = lr.run_id
    WHERE
      iss.review_status = 'confirmed'
  ),
  best_user_aq_accepted AS (
    SELECT DISTINCT
      ON (sem.assessment_question_id, sem.user_id) sem.assessment_question_id,
      sem.submission_id,
      sem.user_id,
      sem.runtime_ms,
      sem.cpu_ms,
      sem.peak_memory_kb,
      sem.sloc,
      sem.cyclomatic_complexity,
      sem.max_nesting_depth,
      sem.metrics_version,
      sem.style_penalty,
      sem.created_at
    FROM
      submission_efficiency_metrics AS sem
      JOIN assessment_questions AS aq ON aq.id = sem.assessment_question_id
      AND aq.deleted_at IS NULL
      JOIN questions AS q ON q.id = aq.question_id
      AND q.grading_method = 'External'
      JOIN visible_hw AS vh ON vh.id = aq.assessment_id
      JOIN real_students AS rs ON rs.user_id = sem.user_id
    WHERE
      sem.course_instance_id = $course_instance_id
      AND sem.is_accepted IS TRUE
      AND NOT EXISTS (
        SELECT
          1
        FROM
          confirmed_flags AS cf
        WHERE
          cf.assessment_id = aq.assessment_id
          AND cf.question_id = aq.question_id
          AND cf.user_id = sem.user_id
      )
    ORDER BY
      sem.assessment_question_id,
      sem.user_id,
      sem.metrics_version DESC,
      sem.runtime_ms ASC NULLS LAST,
      sem.peak_memory_kb ASC NULLS LAST,
      (
        COALESCE(sem.cyclomatic_complexity, 0) + COALESCE(sem.max_nesting_depth, 0) + COALESCE(sem.style_penalty, 0)
      ) ASC,
      sem.created_at ASC,
      sem.submission_id ASC
  )
SELECT
  bua.assessment_question_id::text,
  bua.submission_id::text,
  bua.user_id::text,
  COALESCE(NULLIF(BTRIM(u.name), ''), split_part(u.uid, '@', 1)) AS display_name,
  COALESCE(spp.avatar_preset, 'initials') AS avatar_preset,
  COALESCE(spp.avatar_color, 'cobalt') AS avatar_color,
  CASE
    WHEN spp.avatar_updated_at IS NOT NULL THEN FLOOR(
      EXTRACT(
        EPOCH
        FROM
          spp.avatar_updated_at
      ) * 1000
    )::bigint::text
    ELSE NULL
  END AS avatar_version,
  bua.runtime_ms,
  bua.peak_memory_kb,
  bua.sloc,
  bua.cyclomatic_complexity,
  bua.max_nesting_depth,
  bua.metrics_version,
  bua.style_penalty,
  bua.created_at,
  EXISTS (
    SELECT
      1
    FROM
      student_submission_kudos AS k
    WHERE
      k.submission_id = bua.submission_id
      AND k.kudos_type = 'clean_code'
  ) AS has_clean_kudos
FROM
  best_user_aq_accepted AS bua
  JOIN users AS u ON u.id = bua.user_id
  LEFT JOIN student_public_profiles AS spp ON spp.user_id = u.id;

-- BLOCK check_verified_craft_for_question
WITH
  latest_completed_run AS (
    SELECT
      MAX(ir.id) AS run_id
    FROM
      assessment_integrity_runs AS ir
    WHERE
      ir.assessment_id = $assessment_id
      AND ir.status = 'completed'
  ),
  latest_signal AS (
    SELECT
      iss.review_status,
      iss.risk_score,
      iss.total_pasted_chars
    FROM
      integrity_student_signals AS iss
      JOIN latest_completed_run AS lcr ON lcr.run_id = iss.run_id
    WHERE
      iss.question_id = $question_id
      AND iss.user_id = $user_id
    LIMIT
      1
  ),
  ws_activity AS (
    SELECT
      COUNT(DISTINCT wcs.id)::int AS snap_count,
      COALESCE(MAX(wte.typed_chars), 0)::int AS max_typed
    FROM
      variants AS v
      JOIN instance_questions AS iq ON iq.id = v.instance_question_id
      LEFT JOIN workspace_code_snapshots AS wcs ON wcs.workspace_id = v.workspace_id
      LEFT JOIN workspace_telemetry_events AS wte ON wte.workspace_id = v.workspace_id
    WHERE
      iq.assessment_question_id = $assessment_question_id
      AND COALESCE(v.user_id, $user_id) = $user_id
  )
SELECT
  COALESCE(
    (
      SELECT
        review_status
      FROM
        latest_signal
    ),
    'none'
  ) AS review_status,
  (
    SELECT
      risk_score
    FROM
      latest_signal
  ) AS risk_score,
  (
    SELECT
      snap_count
    FROM
      ws_activity
  ) AS snap_count,
  (
    SELECT
      max_typed
    FROM
      ws_activity
  ) AS max_typed;
