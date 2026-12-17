-- BLOCK select_assessments_needing_integrity_analysis
WITH
  assessment_meta AS (
    SELECT
      a.id AS assessment_id,
      c.path AS course_path,
      ais.updated_at AS settings_updated_at,
      (
        SELECT
          MAX(d.dt)
        FROM
          (
            SELECT
              COALESCE(ld.date, aacr.date_control_due_date) AS dt
            FROM
              assessment_access_control_rules AS aacr
              LEFT JOIN assessment_access_control_late_deadlines AS ld ON ld.assessment_access_control_rule_id = aacr.id
            WHERE
              aacr.assessment_id = a.id
              AND aacr.target_type = 'none'
              AND COALESCE(ld.date, aacr.date_control_due_date) IS NOT NULL
            UNION ALL
            SELECT
              aar.end_date AS dt
            FROM
              assessment_access_rules AS aar
            WHERE
              aar.assessment_id = a.id
              AND aar.end_date IS NOT NULL
          ) AS d
      ) AS final_deadline,
      (
        SELECT
          r.created_at
        FROM
          assessment_integrity_runs AS r
        WHERE
          r.assessment_id = a.id
          AND r.status = 'completed'
        ORDER BY
          r.created_at DESC,
          r.id DESC
        LIMIT
          1
      ) AS last_completed_at,
      (
        SELECT
          MAX(s.date)
        FROM
          submissions AS s
          JOIN variants AS v ON v.id = s.variant_id
          JOIN instance_questions AS iq ON iq.id = v.instance_question_id
          JOIN assessment_instances AS ai ON ai.id = iq.assessment_instance_id
        WHERE
          ai.assessment_id = a.id
          AND COALESCE(s.broken, FALSE) IS FALSE
          AND COALESCE(v.broken, FALSE) IS FALSE
      ) AS latest_submission_at,
      (
        SELECT
          MAX(wcs.created_at)
        FROM
          workspace_code_snapshots AS wcs
          JOIN variants AS v ON v.workspace_id = wcs.workspace_id
          JOIN instance_questions AS iq ON iq.id = v.instance_question_id
          JOIN assessment_instances AS ai ON ai.id = iq.assessment_instance_id
        WHERE
          ai.assessment_id = a.id
          AND COALESCE(v.broken, FALSE) IS FALSE
      ) AS latest_snapshot_at
    FROM
      assessments AS a
      JOIN course_instances AS ci ON ci.id = a.course_instance_id
      JOIN courses AS c ON c.id = ci.course_id
      LEFT JOIN assessment_integrity_settings AS ais ON ais.assessment_id = a.id
    WHERE
      a.deleted_at IS NULL
      AND ci.deleted_at IS NULL
      AND c.deleted_at IS NULL
      AND a.type = 'Homework'
      AND COALESCE(ais.auto_analysis_enabled, TRUE) IS TRUE
      AND EXISTS (
        SELECT
          1
        FROM
          assessment_questions AS aq
          JOIN questions AS q ON q.id = aq.question_id
        WHERE
          aq.assessment_id = a.id
          AND aq.deleted_at IS NULL
          AND q.deleted_at IS NULL
          AND q.grading_method = 'External'
      )
      AND NOT EXISTS (
        SELECT
          1
        FROM
          assessment_integrity_runs AS r
        WHERE
          r.assessment_id = a.id
          AND r.status = 'running'
          AND r.created_at > CURRENT_TIMESTAMP - INTERVAL '15 minutes'
      )
  )
SELECT
  am.assessment_id::text AS assessment_id,
  am.course_path,
  CASE
    WHEN am.final_deadline IS NOT NULL
    AND am.final_deadline <= CURRENT_TIMESTAMP
    AND (
      am.last_completed_at IS NULL
      OR am.last_completed_at < am.final_deadline
    ) THEN 'post_deadline'
    ELSE 'auto_cron'
  END AS trigger_source
FROM
  assessment_meta AS am
WHERE
  am.latest_submission_at IS NOT NULL
  AND (
    (
      am.final_deadline IS NOT NULL
      AND am.final_deadline <= CURRENT_TIMESTAMP
      AND (
        am.last_completed_at IS NULL
        OR am.last_completed_at < am.final_deadline
      )
    )
    OR (
      (
        am.final_deadline IS NULL
        OR am.final_deadline >= CURRENT_TIMESTAMP - INTERVAL '72 hours'
      )
      AND (
        am.last_completed_at IS NULL
        OR am.last_completed_at <= CURRENT_TIMESTAMP - INTERVAL '10 minutes'
      )
      AND (
        am.last_completed_at IS NULL
        OR am.latest_submission_at > am.last_completed_at
        OR (
          am.latest_snapshot_at IS NOT NULL
          AND am.latest_snapshot_at > am.last_completed_at
        )
        OR (
          am.settings_updated_at IS NOT NULL
          AND am.settings_updated_at > am.last_completed_at
        )
      )
    )
  )
ORDER BY
  am.assessment_id ASC;
