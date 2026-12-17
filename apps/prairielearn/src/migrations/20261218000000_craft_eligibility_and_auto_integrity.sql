ALTER TABLE assessment_integrity_settings
ADD COLUMN IF NOT EXISTS auto_analysis_enabled BOOLEAN NOT NULL DEFAULT TRUE,
ADD COLUMN IF NOT EXISTS require_verified_craft_for_crowns BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE assessment_integrity_settings
SET
  require_verified_craft_for_crowns = FALSE
WHERE
  scoring_preset IN ('week1_short_code', 'local_ide_allowed');

ALTER TABLE assessment_integrity_runs
ADD COLUMN IF NOT EXISTS trigger_source TEXT NOT NULL DEFAULT 'manual';

ALTER TABLE assessment_integrity_runs
DROP CONSTRAINT IF EXISTS assessment_integrity_runs_trigger_source_check;

ALTER TABLE assessment_integrity_runs
ADD CONSTRAINT assessment_integrity_runs_trigger_source_check CHECK (
  trigger_source IN ('manual', 'auto_cron', 'post_deadline', 'debounce')
);

ALTER TABLE integrity_student_signals
ADD COLUMN IF NOT EXISTS craft_verified BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS craft_ineligible_reason TEXT;
