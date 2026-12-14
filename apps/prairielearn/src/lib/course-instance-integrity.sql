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
    (
      1.0 - (
        qp.passed_students::double precision / GREATEST(1, qp.total_students)
      )
    ) * 50.0 + (
      COALESCE(qi.high_risk_count, 0)::double precision / GREATEST(1, qp.total_students)
    ) * 45.0 + LEAST(
      25.0,
      COALESCE(qi.avg_pasted_chars, 0)::double precision / 20.0
    ) + LEAST(20.0, qp.avg_attempts * 2.0)
  ) DESC,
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
  AND k.kudos_type = 'clean_code'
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
WITH
  unanalyzed_or_stale_assessments AS (
    SELECT
      a.id AS assessment_id
    FROM
      assessments AS a
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
      AND (
        NOT EXISTS (
          SELECT
            1
          FROM
            assessment_integrity_runs AS r
          WHERE
            r.assessment_id = a.id
            AND r.status = 'completed'
        )
        OR COALESCE(
          (
            SELECT
              MAX(s.date)
            FROM
              assessment_instances AS ai
              JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
              JOIN variants AS v ON (v.instance_question_id = iq.id)
              JOIN submissions AS s ON (s.variant_id = v.id)
            WHERE
              ai.assessment_id = a.id
          ),
          TO_TIMESTAMP(0)
        ) > (
          SELECT
            MAX(r.created_at)
          FROM
            assessment_integrity_runs AS r
          WHERE
            r.assessment_id = a.id
            AND r.status = 'completed'
        )
      )
  ),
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
    UNION
    SELECT DISTINCT
      v.workspace_id
    FROM
      variants AS v
      JOIN instance_questions AS iq ON (iq.id = v.instance_question_id)
      JOIN assessment_instances AS ai ON (ai.id = iq.assessment_instance_id)
      JOIN unanalyzed_or_stale_assessments AS usa ON (usa.assessment_id = ai.assessment_id)
    WHERE
      v.course_instance_id = $course_instance_id
      AND v.workspace_id IS NOT NULL
  ),
  ranked AS (
    SELECT
      wcs.id,
      wcs.workspace_id,
      wcs.trigger_source,
      wcs.created_at,
      OCTET_LENGTH(wcs.content_text)::bigint AS byte_len,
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
  )
SELECT
  COUNT(*)::integer AS total_snapshots,
  COALESCE(SUM(r.byte_len), 0)::bigint AS total_bytes,
  COUNT(*) FILTER (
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
  )::integer AS prunable_candidates,
  COALESCE(
    SUM(r.byte_len) FILTER (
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
    ),
    0
  )::bigint AS reclaimable_bytes
FROM
  ranked AS r;

-- BLOCK prune_healthy_intermediate_snapshots
WITH
  unanalyzed_or_stale_assessments AS (
    SELECT
      a.id AS assessment_id
    FROM
      assessments AS a
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
      AND (
        NOT EXISTS (
          SELECT
            1
          FROM
            assessment_integrity_runs AS r
          WHERE
            r.assessment_id = a.id
            AND r.status = 'completed'
        )
        OR COALESCE(
          (
            SELECT
              MAX(s.date)
            FROM
              assessment_instances AS ai
              JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
              JOIN variants AS v ON (v.instance_question_id = iq.id)
              JOIN submissions AS s ON (s.variant_id = v.id)
            WHERE
              ai.assessment_id = a.id
          ),
          TO_TIMESTAMP(0)
        ) > (
          SELECT
            MAX(r.created_at)
          FROM
            assessment_integrity_runs AS r
          WHERE
            r.assessment_id = a.id
            AND r.status = 'completed'
        )
      )
  ),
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
    UNION
    SELECT DISTINCT
      v.workspace_id
    FROM
      variants AS v
      JOIN instance_questions AS iq ON (iq.id = v.instance_question_id)
      JOIN assessment_instances AS ai ON (ai.id = iq.assessment_instance_id)
      JOIN unanalyzed_or_stale_assessments AS usa ON (usa.assessment_id = ai.assessment_id)
    WHERE
      v.course_instance_id = $course_instance_id
      AND v.workspace_id IS NOT NULL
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
  id,
  OCTET_LENGTH(content_text)::bigint AS byte_len;

-- BLOCK select_ghost_students
WITH
  recent_active_hws AS (
    SELECT
      a.id,
      COALESCE(a.tid, a.title, a.id::text) AS label
    FROM
      assessments AS a
      LEFT JOIN assessment_modules AS am ON (am.id = a.assessment_module_id)
      LEFT JOIN assessment_sets AS aset ON (aset.id = a.assessment_set_id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
      AND a.type = 'Homework'
      AND COALESCE(am.name, '') <> 'STAFF'
      AND COALESCE(aset.name, '') <> 'الگو'
      AND EXISTS (
        SELECT
          1
        FROM
          assessment_instances AS ai
        WHERE
          ai.assessment_id = a.id
      )
    ORDER BY
      a.id DESC
    LIMIT
      2
  ),
  real_students AS (
    SELECT
      e.user_id,
      u.uid,
      u.name AS user_name
    FROM
      enrollments AS e
      JOIN course_instances AS ci ON (ci.id = e.course_instance_id)
      JOIN users AS u ON (u.id = e.user_id)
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
  )
SELECT
  rs.user_id::text,
  rs.uid,
  rs.user_name,
  (
    SELECT
      COUNT(*)::integer
    FROM
      recent_active_hws
  ) AS checked_assessments,
  (
    SELECT
      MAX(s.date)
    FROM
      assessment_instances AS ai
      JOIN assessments AS a ON (a.id = ai.assessment_id AND a.course_instance_id = $course_instance_id)
      JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
      JOIN variants AS v ON (v.instance_question_id = iq.id)
      JOIN submissions AS s ON (s.variant_id = v.id)
    WHERE
      ai.user_id = rs.user_id
  ) AS last_submission_at
FROM
  real_students AS rs
WHERE
  (
    SELECT
      COUNT(*)
    FROM
      recent_active_hws
  ) >= 2
  AND NOT EXISTS (
    SELECT
      1
    FROM
      recent_active_hws AS rh
      JOIN assessment_instances AS ai ON (ai.assessment_id = rh.id AND ai.user_id = rs.user_id)
      JOIN instance_questions AS iq ON (iq.assessment_instance_id = ai.id)
    WHERE
      iq.number_attempts > 0
  )
ORDER BY
  rs.uid ASC
LIMIT
  50;

-- BLOCK select_term_student_risk_ranking
WITH
  latest_runs AS (
    SELECT DISTINCT
      ON (r.assessment_id) r.id AS run_id,
      r.assessment_id,
      COALESCE(a.tid, a.title, a.id::text) AS assessment_label
    FROM
      assessment_integrity_runs AS r
      JOIN assessments AS a ON (a.id = r.assessment_id)
      LEFT JOIN assessment_modules AS am ON (am.id = a.assessment_module_id)
      LEFT JOIN assessment_sets AS aset ON (aset.id = a.assessment_set_id)
    WHERE
      a.course_instance_id = $course_instance_id
      AND a.deleted_at IS NULL
      AND COALESCE(am.name, '') <> 'STAFF'
      AND COALESCE(aset.name, '') <> 'الگو'
      AND r.status = 'completed'
    ORDER BY
      r.assessment_id,
      r.created_at DESC,
      r.id DESC
  ),
  per_user_assessment AS (
    SELECT
      s.user_id,
      lr.assessment_id,
      lr.assessment_label,
      MAX(s.risk_score)::integer AS max_q_risk,
      COUNT(*) FILTER (WHERE s.review_status = 'confirmed')::integer AS confirmed_q,
      COUNT(*) FILTER (WHERE s.review_status = 'suspicious' OR s.review_status = 'oral_invited')::integer AS suspicious_q,
      COUNT(*) FILTER (WHERE s.review_status = 'unreviewed' AND s.risk_score >= 40)::integer AS unreviewed_q,
      COUNT(*) FILTER (WHERE s.review_status = 'cleared')::integer AS cleared_q
    FROM
      latest_runs AS lr
      JOIN integrity_student_signals AS s ON (s.run_id = lr.run_id)
    GROUP BY
      s.user_id,
      lr.assessment_id,
      lr.assessment_label
  ),
  repeat_pair_counts AS (
    SELECT
      uid_val AS user_id,
      COUNT(*)::integer AS repeat_pair_count
    FROM
      (
        SELECT DISTINCT
          p.user_id_a AS uid_val,
          p.user_id_b AS peer_id
        FROM
          latest_runs AS lr
          JOIN integrity_similarity_pairs AS p ON (p.run_id = lr.run_id)
        WHERE
          p.is_suppressed = FALSE
          AND p.review_status != 'cleared'
        UNION
        SELECT DISTINCT
          p.user_id_b AS uid_val,
          p.user_id_a AS peer_id
        FROM
          latest_runs AS lr
          JOIN integrity_similarity_pairs AS p ON (p.run_id = lr.run_id)
        WHERE
          p.is_suppressed = FALSE
          AND p.review_status != 'cleared'
      ) AS edges
    GROUP BY
      uid_val
  )
SELECT
  u.id AS user_id,
  u.uid,
  u.name AS user_name,
  COALESCE(SUM(pua.max_q_risk), 0)::integer AS sum_risk,
  COALESCE(MAX(pua.max_q_risk), 0)::integer AS max_risk,
  COUNT(*) FILTER (
    WHERE
      pua.max_q_risk >= 40
      OR pua.confirmed_q > 0
      OR pua.suspicious_q > 0
  )::integer AS flagged_assessments,
  COALESCE(SUM(pua.confirmed_q), 0)::integer AS confirmed_count,
  COALESCE(SUM(pua.suspicious_q), 0)::integer AS suspicious_count,
  COALESCE(SUM(pua.unreviewed_q), 0)::integer AS unreviewed_count,
  COALESCE(SUM(pua.cleared_q), 0)::integer AS cleared_count,
  COALESCE(MAX(rpc.repeat_pair_count), 0)::integer AS repeat_pair_count,
  COALESCE(
    ARRAY_AGG(
      DISTINCT (pua.assessment_id::text || '::' || pua.assessment_label)
    ) FILTER (
      WHERE
        pua.max_q_risk >= 40
        OR pua.confirmed_q > 0
        OR pua.suspicious_q > 0
    ),
    ARRAY[]::text[]
  ) AS assessment_refs
FROM
  per_user_assessment AS pua
  JOIN users AS u ON (u.id = pua.user_id)
  LEFT JOIN repeat_pair_counts AS rpc ON (rpc.user_id = pua.user_id)
GROUP BY
  u.id,
  u.uid,
  u.name
HAVING
  MAX(pua.max_q_risk) >= 25
  OR SUM(pua.confirmed_q) > 0
  OR SUM(pua.suspicious_q) > 0
ORDER BY
  confirmed_count DESC,
  flagged_assessments DESC,
  max_risk DESC,
  sum_risk DESC,
  u.uid ASC
LIMIT
  100;
