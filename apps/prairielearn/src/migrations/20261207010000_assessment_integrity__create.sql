CREATE TABLE IF NOT EXISTS assessment_integrity_runs (
  id BIGSERIAL PRIMARY KEY,
  assessment_id BIGINT NOT NULL REFERENCES assessments (id) ON DELETE CASCADE,
  authn_user_id BIGINT REFERENCES users (id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('running', 'completed', 'failed')),
  threshold_pct DOUBLE PRECISION NOT NULL DEFAULT 75,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS assessment_integrity_runs_assessment_created_idx ON assessment_integrity_runs (assessment_id, created_at DESC);

CREATE TABLE IF NOT EXISTS integrity_similarity_pairs (
  id BIGSERIAL PRIMARY KEY,
  run_id BIGINT NOT NULL REFERENCES assessment_integrity_runs (id) ON DELETE CASCADE,
  assessment_id BIGINT NOT NULL REFERENCES assessments (id) ON DELETE CASCADE,
  question_id BIGINT NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
  user_id_a BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  user_id_b BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  submission_id_a BIGINT NOT NULL REFERENCES submissions (id) ON DELETE CASCADE,
  submission_id_b BIGINT NOT NULL REFERENCES submissions (id) ON DELETE CASCADE,
  ast_similarity DOUBLE PRECISION NOT NULL,
  containment DOUBLE PRECISION NOT NULL,
  cluster_id INTEGER,
  shared_bug_signal BOOLEAN NOT NULL DEFAULT FALSE,
  time_gap_seconds INTEGER,
  matched_lines_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  review_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK (
    review_status IN ('unreviewed', 'suspicious', 'confirmed', 'cleared')
  ),
  review_stale BOOLEAN NOT NULL DEFAULT FALSE,
  reviewer_notes TEXT,
  reviewed_by_user_id BIGINT REFERENCES users (id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS integrity_similarity_pairs_run_idx ON integrity_similarity_pairs (run_id, ast_similarity DESC);

CREATE INDEX IF NOT EXISTS integrity_similarity_pairs_assessment_idx ON integrity_similarity_pairs (assessment_id, question_id);

CREATE INDEX IF NOT EXISTS integrity_similarity_pairs_review_lookup_idx ON integrity_similarity_pairs (
  assessment_id,
  question_id,
  LEAST(user_id_a, user_id_b),
  GREATEST(user_id_a, user_id_b),
  reviewed_at DESC
);

CREATE TABLE IF NOT EXISTS integrity_student_signals (
  id BIGSERIAL PRIMARY KEY,
  run_id BIGINT NOT NULL REFERENCES assessment_integrity_runs (id) ON DELETE CASCADE,
  assessment_id BIGINT NOT NULL REFERENCES assessments (id) ON DELETE CASCADE,
  question_id BIGINT NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  variant_id BIGINT REFERENCES variants (id) ON DELETE SET NULL,
  workspace_id BIGINT REFERENCES workspaces (id) ON DELETE SET NULL,
  submission_id BIGINT REFERENCES submissions (id) ON DELETE SET NULL,
  risk_score INTEGER NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  max_similarity DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_pasted_chars INTEGER NOT NULL DEFAULT 0,
  max_single_paste_chars INTEGER NOT NULL DEFAULT 0,
  total_typed_chars INTEGER NOT NULL DEFAULT 0,
  snapshot_count INTEGER NOT NULL DEFAULT 0,
  terminal_runs INTEGER NOT NULL DEFAULT 0,
  terminal_suspicious_cmds INTEGER NOT NULL DEFAULT 0,
  unexplained_chars INTEGER NOT NULL DEFAULT 0,
  solve_seconds INTEGER,
  solution_similarity DOUBLE PRECISION NOT NULL DEFAULT 0,
  ai_canary_similarity DOUBLE PRECISION NOT NULL DEFAULT 0,
  cross_term_similarity DOUBLE PRECISION NOT NULL DEFAULT 0,
  cross_term_match_json JSONB,
  foreign_watermark_uids JSONB NOT NULL DEFAULT '[]'::jsonb,
  process_metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  stylometry_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ai_signals_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  reasons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS integrity_student_signals_run_risk_idx ON integrity_student_signals (run_id, risk_score DESC);

CREATE TABLE IF NOT EXISTS integrity_whitelisted_pairs (
  id BIGSERIAL PRIMARY KEY,
  course_instance_id BIGINT NOT NULL REFERENCES course_instances (id) ON DELETE CASCADE,
  user_id_a BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  user_id_b BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  reason TEXT,
  created_by_user_id BIGINT REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (user_id_a < user_id_b),
  UNIQUE (course_instance_id, user_id_a, user_id_b)
);

CREATE INDEX IF NOT EXISTS integrity_whitelisted_pairs_ci_idx ON integrity_whitelisted_pairs (course_instance_id);

CREATE TABLE IF NOT EXISTS assessment_integrity_settings (
  assessment_id BIGINT PRIMARY KEY REFERENCES assessments (id) ON DELETE CASCADE,
  is_baseline BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by_user_id BIGINT REFERENCES users (id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS integrity_question_fingerprints (
  id BIGSERIAL PRIMARY KEY,
  course_id BIGINT NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  course_instance_id BIGINT NOT NULL REFERENCES course_instances (id) ON DELETE CASCADE,
  assessment_id BIGINT NOT NULL REFERENCES assessments (id) ON DELETE CASCADE,
  question_id BIGINT NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  submission_id BIGINT NOT NULL REFERENCES submissions (id) ON DELETE CASCADE,
  fp_hashes JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (course_instance_id, assessment_id, question_id, user_id)
);

CREATE INDEX IF NOT EXISTS integrity_question_fingerprints_course_q_idx ON integrity_question_fingerprints (course_id, question_id);
