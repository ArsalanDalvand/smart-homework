ALTER TABLE submission_efficiency_metrics
ADD COLUMN IF NOT EXISTS metrics_version SMALLINT NOT NULL DEFAULT 1;

ALTER TABLE submission_efficiency_metrics
ADD COLUMN IF NOT EXISTS style_penalty INTEGER NOT NULL DEFAULT 0;

ALTER TABLE submission_efficiency_metrics
ADD COLUMN IF NOT EXISTS code_hints JSONB NOT NULL DEFAULT '[]'::jsonb;
