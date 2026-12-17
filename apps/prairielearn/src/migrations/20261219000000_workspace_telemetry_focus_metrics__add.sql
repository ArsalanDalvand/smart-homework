ALTER TABLE workspace_telemetry_events
ADD COLUMN focus_loss_count integer NOT NULL DEFAULT 0,
ADD COLUMN blur_typing_cycles integer NOT NULL DEFAULT 0;
