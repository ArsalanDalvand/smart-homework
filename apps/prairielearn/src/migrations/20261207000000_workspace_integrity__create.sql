CREATE TABLE IF NOT EXISTS workspace_code_snapshots (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  workspace_version INTEGER NOT NULL DEFAULT 1,
  variant_id BIGINT REFERENCES variants (id) ON DELETE CASCADE,
  user_id BIGINT REFERENCES users (id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  content_text TEXT NOT NULL,
  char_count INTEGER NOT NULL,
  line_count INTEGER NOT NULL,
  char_delta INTEGER NOT NULL DEFAULT 0,
  line_delta INTEGER NOT NULL DEFAULT 0,
  is_submit BOOLEAN NOT NULL DEFAULT FALSE,
  trigger_source TEXT NOT NULL CHECK (
    trigger_source IN ('initial', 'heartbeat', 'submit', 'stop')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS workspace_code_snapshots_ws_file_created_idx ON workspace_code_snapshots (workspace_id, file_name, created_at DESC);

CREATE INDEX IF NOT EXISTS workspace_code_snapshots_variant_created_idx ON workspace_code_snapshots (variant_id, created_at ASC);

CREATE INDEX IF NOT EXISTS workspace_code_snapshots_user_created_idx ON workspace_code_snapshots (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS workspace_telemetry_events (
  id BIGSERIAL PRIMARY KEY,
  workspace_id BIGINT NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
  workspace_version INTEGER NOT NULL DEFAULT 1,
  variant_id BIGINT REFERENCES variants (id) ON DELETE CASCADE,
  user_id BIGINT REFERENCES users (id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (
    event_type IN ('paste', 'internal_paste', 'activity_batch')
  ),
  source_area TEXT NOT NULL DEFAULT 'editor' CHECK (source_area IN ('editor', 'terminal', 'other')),
  pasted_chars INTEGER NOT NULL DEFAULT 0,
  pasted_lines INTEGER NOT NULL DEFAULT 0,
  typed_chars INTEGER NOT NULL DEFAULT 0,
  backspace_count INTEGER NOT NULL DEFAULT 0,
  undo_count INTEGER NOT NULL DEFAULT 0,
  cursor_nav_count INTEGER NOT NULL DEFAULT 0,
  pause_count_5s INTEGER NOT NULL DEFAULT 0,
  active_seconds INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS workspace_telemetry_events_ws_created_idx ON workspace_telemetry_events (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS workspace_telemetry_events_ws_paste_idx ON workspace_telemetry_events (workspace_id, created_at DESC)
WHERE
  event_type IN ('paste', 'internal_paste');

CREATE INDEX IF NOT EXISTS workspace_telemetry_events_variant_created_idx ON workspace_telemetry_events (variant_id, created_at ASC);
