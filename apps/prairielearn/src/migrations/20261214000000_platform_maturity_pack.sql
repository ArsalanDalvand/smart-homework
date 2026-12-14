CREATE TABLE IF NOT EXISTS submission_efficiency_metrics (
  submission_id BIGINT PRIMARY KEY REFERENCES submissions (id) ON DELETE CASCADE,
  course_instance_id BIGINT NOT NULL REFERENCES course_instances (id) ON DELETE CASCADE,
  assessment_question_id BIGINT NOT NULL REFERENCES assessment_questions (id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  runtime_ms DOUBLE PRECISION,
  cpu_ms DOUBLE PRECISION,
  peak_memory_kb INTEGER,
  sloc INTEGER,
  cyclomatic_complexity INTEGER,
  max_nesting_depth INTEGER,
  ast_node_count INTEGER,
  function_count INTEGER,
  is_accepted BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS submission_efficiency_metrics_aq_accepted_idx ON submission_efficiency_metrics (assessment_question_id, runtime_ms, peak_memory_kb)
WHERE
  is_accepted IS TRUE;

CREATE INDEX IF NOT EXISTS submission_efficiency_metrics_ci_user_idx ON submission_efficiency_metrics (course_instance_id, user_id);

CREATE TABLE IF NOT EXISTS integrity_review_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  course_instance_id BIGINT NOT NULL REFERENCES course_instances (id) ON DELETE CASCADE,
  assessment_id BIGINT NOT NULL REFERENCES assessments (id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('pair', 'signal')),
  entity_id BIGINT NOT NULL,
  question_id BIGINT NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
  user_id_a BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  user_id_b BIGINT REFERENCES users (id) ON DELETE CASCADE,
  previous_status TEXT,
  new_status TEXT NOT NULL,
  previous_notes TEXT,
  new_notes TEXT,
  changed_by_user_id BIGINT REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS integrity_review_audit_logs_lookup_idx ON integrity_review_audit_logs (
  assessment_id,
  entity_type,
  question_id,
  user_id_a,
  created_at DESC
);

ALTER TABLE integrity_whitelisted_pairs
ADD COLUMN IF NOT EXISTS assessment_id BIGINT REFERENCES assessments (id) ON DELETE CASCADE;

ALTER TABLE integrity_whitelisted_pairs
DROP CONSTRAINT IF EXISTS integrity_whitelisted_pairs_course_instance_id_user_id_a_us_key;

CREATE UNIQUE INDEX IF NOT EXISTS integrity_whitelisted_pairs_ci_global_uniq ON integrity_whitelisted_pairs (course_instance_id, user_id_a, user_id_b)
WHERE
  assessment_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS integrity_whitelisted_pairs_assessment_uniq ON integrity_whitelisted_pairs (course_instance_id, assessment_id, user_id_a, user_id_b)
WHERE
  assessment_id IS NOT NULL;
