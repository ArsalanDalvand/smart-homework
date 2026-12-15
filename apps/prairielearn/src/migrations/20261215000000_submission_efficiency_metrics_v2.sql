ALTER TABLE submission_efficiency_metrics
ADD COLUMN IF NOT EXISTS metrics_version SMALLINT NOT NULL DEFAULT 1;

ALTER TABLE submission_efficiency_metrics
ADD COLUMN IF NOT EXISTS style_penalty INTEGER NOT NULL DEFAULT 0;

ALTER TABLE submission_efficiency_metrics
ADD COLUMN IF NOT EXISTS code_hints JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE submission_efficiency_metrics
ADD COLUMN IF NOT EXISTS detected_constructs JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE assessment_integrity_settings
ADD COLUMN IF NOT EXISTS question_construct_overrides_json JSONB NOT NULL DEFAULT '{}'::jsonb;
