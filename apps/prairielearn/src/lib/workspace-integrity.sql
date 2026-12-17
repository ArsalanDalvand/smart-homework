-- BLOCK select_workspace_integrity_context
SELECT
  w.id AS workspace_id,
  w.version AS workspace_version,
  v.id AS variant_id,
  v.user_id,
  q.workspace_graded_files
FROM
  workspaces AS w
  LEFT JOIN variants AS v ON (v.workspace_id = w.id)
  LEFT JOIN questions AS q ON (q.id = v.question_id)
WHERE
  w.id = $workspace_id
ORDER BY
  v.id DESC
LIMIT
  1;

-- BLOCK acquire_workspace_snapshot_lock
SELECT
  pg_advisory_xact_lock(hashtext('ws_snap:' || $workspace_id));

-- BLOCK select_latest_snapshot
SELECT
  id,
  workspace_version,
  content_sha256,
  char_count,
  line_count,
  is_submit
FROM
  workspace_code_snapshots
WHERE
  workspace_id = $workspace_id
  AND file_name = $file_name
ORDER BY
  created_at DESC,
  id DESC
LIMIT
  1;

-- BLOCK count_workspace_snapshots
SELECT
  COUNT(*)::integer AS total
FROM
  workspace_code_snapshots
WHERE
  workspace_id = $workspace_id;

-- BLOCK mark_snapshot_as_submit
UPDATE workspace_code_snapshots
SET
  is_submit = TRUE,
  trigger_source = 'submit'
WHERE
  id = $id;

-- BLOCK insert_code_snapshot
INSERT INTO
  workspace_code_snapshots (
    workspace_id,
    workspace_version,
    variant_id,
    user_id,
    file_name,
    content_sha256,
    content_text,
    char_count,
    line_count,
    char_delta,
    line_delta,
    is_submit,
    trigger_source
  )
VALUES
  (
    $workspace_id,
    $workspace_version,
    $variant_id,
    $user_id,
    $file_name,
    $content_sha256,
    $content_text,
    $char_count,
    $line_count,
    $char_delta,
    $line_delta,
    $is_submit,
    $trigger_source
  );

-- BLOCK insert_telemetry_event
INSERT INTO
  workspace_telemetry_events (
    workspace_id,
    workspace_version,
    variant_id,
    user_id,
    event_type,
    source_area,
    pasted_chars,
    pasted_lines,
    typed_chars,
    backspace_count,
    undo_count,
    cursor_nav_count,
    pause_count_5s,
    focus_loss_count,
    blur_typing_cycles,
    active_seconds
  )
VALUES
  (
    $workspace_id,
    $workspace_version,
    $variant_id,
    $user_id,
    $event_type,
    $source_area,
    $pasted_chars,
    $pasted_lines,
    $typed_chars,
    $backspace_count,
    $undo_count,
    $cursor_nav_count,
    $pause_count_5s,
    $focus_loss_count,
    $blur_typing_cycles,
    $active_seconds
  );

-- BLOCK select_active_running_workspaces
SELECT
  id
FROM
  workspaces
WHERE
  state = 'running'
ORDER BY
  heartbeat_at DESC NULLS LAST
LIMIT
  200;

-- BLOCK select_assessment_integrity_preset
SELECT
  COALESCE(scoring_preset, 'standard_homework') AS scoring_preset
FROM
  assessment_integrity_settings
WHERE
  assessment_id = $assessment_id
LIMIT
  1;
