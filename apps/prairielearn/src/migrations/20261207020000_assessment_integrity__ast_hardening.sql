ALTER TABLE integrity_question_fingerprints
ADD COLUMN IF NOT EXISTS algo_version SMALLINT NOT NULL DEFAULT 1;

ALTER TABLE integrity_question_fingerprints
ADD COLUMN IF NOT EXISTS fp_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS integrity_question_fingerprints_lookup_idx ON integrity_question_fingerprints (course_id, question_id, algo_version, updated_at DESC);

ALTER TABLE integrity_similarity_pairs
ADD COLUMN IF NOT EXISTS shared_fp_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE integrity_similarity_pairs
ADD COLUMN IF NOT EXISTS is_suppressed BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE assessment_integrity_runs
ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS assessment_integrity_runs_assessment_status_idx ON assessment_integrity_runs (assessment_id, status, created_at DESC, id DESC);
