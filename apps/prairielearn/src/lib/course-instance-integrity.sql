-- BLOCK select_assessment_integrity_overview
WITH
  latest_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id,
      r.created_at,
      r.summary_json
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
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
  a.id AS assessment_id,
  a.tid,
  a.title,
  COALESCE(ais.is_baseline, FALSE) AS is_baseline,
  lr.created_at AS last_run_at,
  COALESCE((lr.summary_json ->> 'total_submissions')::integer, 0) AS total_submissions,
  COALESCE((lr.summary_json ->> 'high_risk_count')::integer, 0) AS high_risk_count,
  COALESCE((lr.summary_json ->> 'medium_risk_count')::integer, 0) AS medium_risk_count,
  COALESCE((lr.summary_json ->> 'flagged_pairs')::integer, 0) AS flagged_pairs,
  COALESCE((lr.summary_json ->> 'scoring_version')::integer, 1) AS scoring_version,
  COALESCE(lr.summary_json ->> 'scoring_preset', ais.scoring_preset, 'standard_homework') AS scoring_preset
FROM
  assessments AS a
  LEFT JOIN assessment_integrity_settings AS ais ON (ais.assessment_id = a.id)
  LEFT JOIN latest_runs AS lr ON (lr.assessment_id = a.id)
WHERE
  a.course_instance_id = $course_instance_id
  AND a.deleted_at IS NULL
ORDER BY
  a.order_by ASC,
  a.id ASC;

-- BLOCK select_course_instance_repeat_pairs
WITH
  latest_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id,
      a.tid AS assessment_tid
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
    WHERE
      a.course_instance_id = $course_instance_id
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
        WHERE
          wp.course_instance_id = $course_instance_id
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

-- BLOCK select_chronically_struggling_students
SELECT
  u.id AS user_id,
  u.uid,
  u.name AS user_name,
  COUNT(DISTINCT a.id)::integer AS struggled_assessments,
  COUNT(DISTINCT iq.id)::integer AS struggled_questions,
  SUM(iq.number_attempts)::integer AS total_attempts,
  ARRAY_AGG(
    DISTINCT a.tid
    ORDER BY
      a.tid
  ) AS assessment_tids
FROM
  assessments AS a
  JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
  JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
  JOIN users AS u ON (u.id = ai.user_id)
WHERE
  a.course_instance_id = $course_instance_id
  AND a.deleted_at IS NULL
  AND iq.number_attempts >= 4
  AND COALESCE(iq.highest_submission_score, 0) < 1
  AND NOT users_is_instructor_in_course_instance (u.id, a.course_instance_id)
GROUP BY
  u.id,
  u.uid,
  u.name
HAVING
  COUNT(DISTINCT a.id) >= 2
ORDER BY
  struggled_assessments DESC,
  struggled_questions DESC,
  total_attempts DESC
LIMIT
  50;

-- BLOCK select_question_health_diagnostics
WITH
  latest_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
      AND r.status = 'completed'
    ORDER BY
      r.assessment_id,
      r.created_at DESC,
      r.id DESC
  ),
  q_perf AS (
    SELECT
      a.id AS assessment_id,
      a.tid AS assessment_tid,
      q.id AS question_id,
      q.qid,
      q.title AS question_title,
      COUNT(DISTINCT ai.user_id)::integer AS total_students,
      COUNT(DISTINCT ai.user_id) FILTER (
        WHERE
          COALESCE(iq.highest_submission_score, 0) >= 1
      )::integer AS passed_students,
      COALESCE(ROUND(AVG(iq.number_attempts)::numeric, 1), 0)::double precision AS avg_attempts
    FROM
      assessments AS a
      JOIN assessment_instances AS ai ON (ai.assessment_id = a.id)
      JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
      JOIN assessment_questions AS aq ON (aq.id = iq.assessment_question_id)
      JOIN questions AS q ON (q.id = aq.question_id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
      AND aq.deleted_at IS NULL
      AND q.deleted_at IS NULL
      AND NOT users_is_instructor_in_course_instance (ai.user_id, a.course_instance_id)
    GROUP BY
      a.id,
      a.tid,
      q.id,
      q.qid,
      q.title
  ),
  q_integrity AS (
    SELECT
      s.assessment_id,
      s.question_id,
      COUNT(*) FILTER (
        WHERE
          s.risk_score >= 65
          AND s.review_status != 'cleared'
      )::integer AS high_risk_count,
      COALESCE(ROUND(AVG(s.total_pasted_chars)::numeric, 0), 0)::integer AS avg_pasted_chars
    FROM
      integrity_student_signals AS s
      JOIN latest_runs AS lr ON (lr.run_id = s.run_id)
    GROUP BY
      s.assessment_id,
      s.question_id
  )
SELECT
  qp.assessment_id,
  qp.assessment_tid,
  qp.question_id,
  qp.qid,
  qp.question_title,
  qp.total_students,
  qp.passed_students,
  qp.avg_attempts,
  COALESCE(qi.high_risk_count, 0)::integer AS high_risk_count,
  COALESCE(qi.avg_pasted_chars, 0)::integer AS avg_pasted_chars
FROM
  q_perf AS qp
  LEFT JOIN q_integrity AS qi ON (
    qi.assessment_id = qp.assessment_id
    AND qi.question_id = qp.question_id
  )
WHERE
  qp.total_students >= 3
ORDER BY
  (
    CASE
      WHEN qp.total_students > 0 THEN (qp.passed_students::double precision / qp.total_students)
      ELSE 1
    END
  ) ASC,
  qp.avg_attempts DESC
LIMIT
  40;

-- BLOCK select_clean_code_leaderboard
SELECT
  u.id AS user_id,
  u.uid,
  u.name AS user_name,
  COUNT(*)::integer AS kudos_count
FROM
  student_submission_kudos AS k
  JOIN users AS u ON (u.id = k.student_user_id)
WHERE
  k.course_instance_id = $course_instance_id
GROUP BY
  u.id,
  u.uid,
  u.name
ORDER BY
  kudos_count DESC,
  u.uid ASC
LIMIT
  25;

-- BLOCK select_signal_precision_stats
WITH
  latest_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
      AND r.status = 'completed'
    ORDER BY
      r.assessment_id,
      r.created_at DESC,
      r.id DESC
  ),
  reviewed_factors AS (
    SELECT
      f ->> 'code' AS signal_code,
      s.review_status
    FROM
      integrity_student_signals AS s
      JOIN latest_runs AS lr ON (lr.run_id = s.run_id)
      CROSS JOIN LATERAL JSONB_ARRAY_ELEMENTS(
        CASE
          WHEN JSONB_TYPEOF(s.process_metrics_json -> 'factors') = 'array' THEN s.process_metrics_json -> 'factors'
          ELSE '[]'::jsonb
        END
      ) AS f
    WHERE
      s.review_status IN ('confirmed', 'cleared')
      AND COALESCE((f ->> 'delta')::integer, 0) > 0
  )
SELECT
  signal_code,
  COUNT(*) FILTER (
    WHERE
      review_status = 'confirmed'
  )::integer AS confirmed_count,
  COUNT(*) FILTER (
    WHERE
      review_status = 'cleared'
  )::integer AS cleared_count,
  COUNT(*)::integer AS total_reviewed
FROM
  reviewed_factors
WHERE
  signal_code IS NOT NULL
GROUP BY
  signal_code
HAVING
  COUNT(*) >= 5
ORDER BY
  (
    COUNT(*) FILTER (
      WHERE
        review_status = 'confirmed'
    )::double precision / GREATEST(1, COUNT(*))
  ) DESC,
  total_reviewed DESC
LIMIT
  20;

-- BLOCK select_snapshot_storage_stats
SELECT
  COUNT(wcs.id)::integer AS total_snapshots,
  COALESCE(SUM(OCTET_LENGTH(wcs.content_text)), 0)::bigint AS total_bytes,
  COUNT(wcs.id) FILTER (
    WHERE
      wcs.trigger_source = 'heartbeat'
      AND wcs.created_at < CURRENT_TIMESTAMP - ($retention_days::integer * INTERVAL '1 day')
  )::integer AS prunable_candidates
FROM
  workspace_code_snapshots AS wcs
  JOIN variants AS v ON (v.workspace_id = wcs.workspace_id)
WHERE
  v.course_instance_id = $course_instance_id;

-- BLOCK prune_healthy_intermediate_snapshots
WITH
  protected_workspaces AS (
    SELECT DISTINCT
      s.workspace_id
    FROM
      integrity_student_signals AS s
      JOIN assessments AS a ON (a.id = s.assessment_id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND s.workspace_id IS NOT NULL
      AND (
        s.risk_score >= 35
        OR s.review_status IN ('oral_invited', 'suspicious', 'confirmed')
      )
    UNION
    SELECT DISTINCT
      v.workspace_id
    FROM
      integrity_similarity_pairs AS p
      JOIN assessments AS a ON (a.id = p.assessment_id)
      JOIN submissions AS sub ON (
        sub.id = p.submission_id_a
        OR sub.id = p.submission_id_b
      )
      JOIN variants AS v ON (v.id = sub.variant_id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND v.workspace_id IS NOT NULL
      AND p.review_status != 'cleared'
      AND p.is_suppressed = FALSE
  ),
  ranked AS (
    SELECT
      wcs.id,
      wcs.workspace_id,
      wcs.trigger_source,
      wcs.created_at,
      ROW_NUMBER() OVER (
        PARTITION BY
          wcs.workspace_id,
          wcs.file_name
        ORDER BY
          wcs.created_at ASC,
          wcs.id ASC
      ) AS rn_first,
      ROW_NUMBER() OVER (
        PARTITION BY
          wcs.workspace_id,
          wcs.file_name
        ORDER BY
          wcs.created_at DESC,
          wcs.id DESC
      ) AS rn_last
    FROM
      workspace_code_snapshots AS wcs
      JOIN variants AS v ON (v.workspace_id = wcs.workspace_id)
    WHERE
      v.course_instance_id = $course_instance_id
  ),
  to_delete AS (
    SELECT
      r.id
    FROM
      ranked AS r
    WHERE
      r.trigger_source = 'heartbeat'
      AND r.rn_first > 1
      AND r.rn_last > 1
      AND r.created_at < CURRENT_TIMESTAMP - ($retention_days::integer * INTERVAL '1 day')
      AND r.workspace_id NOT IN (
        SELECT
          workspace_id
        FROM
          protected_workspaces
      )
  )
DELETE FROM workspace_code_snapshots
WHERE
  id IN (
    SELECT
      id
    FROM
      to_delete
  )
RETURNING
  id;
