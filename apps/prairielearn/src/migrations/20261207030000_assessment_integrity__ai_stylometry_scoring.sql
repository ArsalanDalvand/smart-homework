ALTER TABLE assessment_integrity_settings
ADD COLUMN IF NOT EXISTS scoring_preset TEXT NOT NULL DEFAULT 'standard_homework' CHECK (
  scoring_preset IN (
    'standard_homework',
    'local_ide_allowed',
    'week1_short_code',
    'ai_assisted_allowed'
  )
);

ALTER TABLE assessment_integrity_settings
ADD COLUMN IF NOT EXISTS allowed_constructs_json JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE assessment_integrity_settings
ADD COLUMN IF NOT EXISTS disallowed_constructs_json JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS raw_risk_score INTEGER NOT NULL DEFAULT 0;

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS submission_score DOUBLE PRECISION;

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS active_solve_seconds INTEGER;

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS data_coverage TEXT NOT NULL DEFAULT 'code_only' CHECK (data_coverage IN ('full', 'partial', 'code_only'));

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS drift_score INTEGER NOT NULL DEFAULT 0 CHECK (drift_score BETWEEN 0 AND 100);

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK (
  review_status IN (
    'unreviewed',
    'oral_invited',
    'suspicious',
    'confirmed',
    'cleared'
  )
);

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS review_stale BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS reviewer_notes TEXT;

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS reviewed_by_user_id BIGINT REFERENCES users (id) ON DELETE SET NULL;

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS integrity_student_signals_review_lookup_idx ON integrity_student_signals (assessment_id, question_id, user_id, reviewed_at DESC);

CREATE TABLE IF NOT EXISTS integrity_question_references (
  id BIGSERIAL PRIMARY KEY,
  course_id BIGINT NOT NULL REFERENCES courses (id) ON DELETE CASCADE,
  question_id BIGINT NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('solution', 'ai_canary')),
  label TEXT NOT NULL,
  code_text TEXT NOT NULL,
  created_by_user_id BIGINT REFERENCES users (id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS integrity_question_references_course_q_idx ON integrity_question_references (course_id, question_id);

CREATE TABLE IF NOT EXISTS integrity_student_experience_flags (
  course_instance_id BIGINT NOT NULL REFERENCES course_instances (id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  prior_python_experience BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT,
  updated_by_user_id BIGINT REFERENCES users (id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (course_instance_id, user_id)
);
