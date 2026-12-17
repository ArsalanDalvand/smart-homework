import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { logger } from '@prairielearn/logger';
import * as sqldb from '@prairielearn/postgres';
import { IdSchema } from '@prairielearn/zod';

import { config } from './config.js';
import {
  clampTelemetryBatch,
  normalizeSnapshotFileName,
} from './integrity/telemetry-heuristics.js';

const sql = sqldb.loadSqlEquiv(import.meta.url);

const MAX_SNAPSHOT_FILES = 10;
const MAX_SNAPSHOT_FILE_BYTES = 256 * 1024;
const MAX_SNAPSHOTS_PER_WORKSPACE = 500;
const SNAPSHOT_THROTTLE_MS = 15_000;
const MAX_TELEMETRY_EVENTS_PER_MIN = 30;
const MAX_PASTE_EVENTS_PER_MIN = 20;
const MAX_CACHE_ENTRIES = 5000;

export type SnapshotTriggerSource = 'initial' | 'heartbeat' | 'submit' | 'stop';

// Lightweight per-workspace throttle, lstat fingerprint cache, and telemetry rate-limit state
const lastSnapshotSweepAt = new Map<string, number>();
const lastFileStatKey = new Map<string, string>();
const telemetryRateState = new Map<
  string,
  { windowStartMs: number; totalEvents: number; pasteEvents: number; lastBatchAtMs: number }
>();

function pruneMapIfLarge<K, V>(map: Map<K, V>) {
  if (map.size > MAX_CACHE_ENTRIES) {
    map.clear();
  }
}

const WorkspaceIntegrityContextSchema = z.object({
  workspace_id: IdSchema,
  workspace_version: z.coerce.number().int(),
  variant_id: IdSchema.nullable(),
  user_id: IdSchema.nullable(),
  workspace_graded_files: z.array(z.string()).nullable(),
});

const LatestSnapshotSchema = z.object({
  id: IdSchema,
  workspace_version: z.number().int(),
  content_sha256: z.string(),
  char_count: z.number().int(),
  line_count: z.number().int(),
  is_submit: z.boolean(),
});

export const WorkspaceTelemetryInputSchema = z.object({
  event_type: z.enum(['paste', 'internal_paste', 'activity_batch']),
  source_area: z.enum(['editor', 'terminal', 'other']).default('editor'),
  pasted_chars: z.number().int().min(0).max(100_000).default(0),
  pasted_lines: z.number().int().min(0).max(50_000).default(0),
  typed_chars: z.number().int().min(0).max(100_000).default(0),
  backspace_count: z.number().int().min(0).max(100_000).default(0),
  undo_count: z.number().int().min(0).max(10_000).default(0),
  cursor_nav_count: z.number().int().min(0).max(50_000).default(0),
  pause_count_5s: z.number().int().min(0).max(1_000).default(0),
  focus_loss_count: z.number().int().min(0).max(500).default(0),
  blur_typing_cycles: z.number().int().min(0).max(500).default(0),
  active_seconds: z.number().int().min(0).max(3600).default(0),
});

function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

async function saveFileSnapshotIfChanged({
  workspaceId,
  workspaceVersion,
  variantId,
  userId,
  fileName,
  contentText,
  triggerSource,
}: {
  workspaceId: string;
  workspaceVersion: number;
  variantId: string | null;
  userId: string | null;
  fileName: string;
  contentText: string;
  triggerSource: SnapshotTriggerSource;
}): Promise<void> {
  const normalizedFileName = normalizeSnapshotFileName(fileName);
  const contentSha256 = crypto.createHash('sha256').update(contentText, 'utf8').digest('hex');

  await sqldb.runInTransactionAsync(async () => {
    await sqldb.execute(sql.acquire_workspace_snapshot_lock, { workspace_id: workspaceId });

    const latest = await sqldb.queryOptionalRow(
      sql.select_latest_snapshot,
      { workspace_id: workspaceId, file_name: normalizedFileName },
      LatestSnapshotSchema,
    );

    if (latest?.content_sha256 === contentSha256 && latest.workspace_version === workspaceVersion) {
      // Preserve the green submit marker on the Sparkline even when autoSave + heartbeat already captured the exact same file.
      if (triggerSource === 'submit' && !latest.is_submit) {
        await sqldb.execute(sql.mark_snapshot_as_submit, { id: latest.id });
      }
      return;
    }

    if (triggerSource !== 'submit') {
      const countRow = await sqldb.queryRow(
        sql.count_workspace_snapshots,
        { workspace_id: workspaceId },
        z.object({ total: z.number().int() }),
      );
      if (countRow.total >= MAX_SNAPSHOTS_PER_WORKSPACE) {
        return;
      }
    }

    const charCount = contentText.length;
    const lineCount = countLines(contentText);
    const isFreshVersion = !latest || latest.workspace_version !== workspaceVersion;
    const charDelta =
      triggerSource === 'initial' || isFreshVersion ? 0 : charCount - latest.char_count;
    const lineDelta =
      triggerSource === 'initial' || isFreshVersion ? 0 : lineCount - latest.line_count;

    await sqldb.execute(sql.insert_code_snapshot, {
      workspace_id: workspaceId,
      workspace_version: workspaceVersion,
      variant_id: variantId,
      user_id: userId,
      file_name: normalizedFileName,
      content_sha256: contentSha256,
      content_text: contentText,
      char_count: charCount,
      line_count: lineCount,
      char_delta: charDelta,
      line_delta: lineDelta,
      is_submit: triggerSource === 'submit',
      trigger_source: triggerSource,
    });
  });
}

/**
 * Captures changed graded files directly from the host workspace filesystem
 * with symlink/traversal protection, lstat change caching, and per-workspace throttling.
 */
export async function captureWorkspaceSnapshotsFromDisk(
  workspaceId: string,
  triggerSource: SnapshotTriggerSource,
  options?: { bypassThrottle?: boolean },
): Promise<void> {
  const now = Date.now();
  if (!options?.bypassThrottle) {
    const prevAt = lastSnapshotSweepAt.get(workspaceId) ?? 0;
    if (now - prevAt < SNAPSHOT_THROTTLE_MS) {
      return;
    }
  }
  pruneMapIfLarge(lastSnapshotSweepAt);
  lastSnapshotSweepAt.set(workspaceId, now);

  try {
    const ctx = await sqldb.queryOptionalRow(
      sql.select_workspace_integrity_context,
      { workspace_id: workspaceId },
      WorkspaceIntegrityContextSchema,
    );
    if (!ctx?.workspace_graded_files?.length) return;

    const remoteDir = path.join(
      config.workspaceHomeDirRoot,
      `workspace-${ctx.workspace_id}-${ctx.workspace_version}`,
      'current',
    );
    const resolvedRoot = path.resolve(remoteDir);
    let realRoot: string;
    try {
      realRoot = await fsPromises.realpath(remoteDir);
    } catch {
      return;
    }

    for (const rawFileName of ctx.workspace_graded_files.slice(0, MAX_SNAPSHOT_FILES)) {
      const normalizedName = normalizeSnapshotFileName(rawFileName);
      const targetPath = path.resolve(remoteDir, normalizedName);
      if (!targetPath.startsWith(`${resolvedRoot}${path.sep}`)) {
        continue;
      }

      let lstat;
      try {
        lstat = await fsPromises.lstat(targetPath);
      } catch {
        continue;
      }
      // Reject symlinks to prevent reading files outside the workspace directory.
      if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > MAX_SNAPSHOT_FILE_BYTES) {
        continue;
      }

      let realTarget: string;
      try {
        realTarget = await fsPromises.realpath(targetPath);
      } catch {
        continue;
      }
      if (!realTarget.startsWith(`${realRoot}${path.sep}`)) {
        continue;
      }

      // Skip disk read + DB query if lstat fingerprint hasn't changed on periodic heartbeats.
      const statCacheKey = `${ctx.workspace_id}:${ctx.workspace_version}:${normalizedName}`;
      const statSig = `${lstat.mtimeMs}:${lstat.size}`;
      if (triggerSource === 'heartbeat' && lastFileStatKey.get(statCacheKey) === statSig) {
        continue;
      }

      const buf = await fsPromises.readFile(realTarget);
      // Skip binary files containing null bytes.
      if (buf.includes(0)) continue;

      const contentText = buf.toString('utf8');
      await saveFileSnapshotIfChanged({
        workspaceId: ctx.workspace_id,
        workspaceVersion: ctx.workspace_version,
        variantId: ctx.variant_id,
        userId: ctx.user_id,
        fileName: normalizedName,
        contentText,
        triggerSource,
      });

      pruneMapIfLarge(lastFileStatKey);
      lastFileStatKey.set(statCacheKey, statSig);
    }
  } catch (err) {
    logger.error(`Error capturing disk snapshots for workspace ${workspaceId}`, err);
  }
}

/**
 * Server-side periodic sweep for all running workspaces so snapshots continue
 * even if a student disables browser heartbeat sockets in DevTools.
 */
export async function sweepRunningWorkspaceSnapshots(): Promise<void> {
  try {
    const rows = await sqldb.queryRows(
      sql.select_active_running_workspaces,
      {},
      z.object({ id: IdSchema }),
    );
    for (const row of rows) {
      await captureWorkspaceSnapshotsFromDisk(row.id, 'heartbeat');
    }
  } catch (err) {
    logger.error('Error in running workspace snapshot sweep', err);
  }
}

/**
 * Captures snapshots directly from decoded submitted files when a student submits.
 */
export async function captureWorkspaceSnapshotsFromFiles({
  workspaceId,
  variantId,
  userId,
  files,
}: {
  workspaceId: string;
  variantId: string;
  userId: string | null;
  files: { name: string; contents: string }[];
}): Promise<void> {
  try {
    const ctx = await sqldb.queryOptionalRow(
      sql.select_workspace_integrity_context,
      { workspace_id: workspaceId },
      WorkspaceIntegrityContextSchema,
    );
    const workspaceVersion = ctx?.workspace_version ?? 1;

    for (const file of files.slice(0, MAX_SNAPSHOT_FILES)) {
      const buf = Buffer.from(file.contents, 'base64');
      if (buf.length > MAX_SNAPSHOT_FILE_BYTES || buf.includes(0)) {
        continue;
      }
      await saveFileSnapshotIfChanged({
        workspaceId,
        workspaceVersion,
        variantId,
        userId,
        fileName: normalizeSnapshotFileName(file.name),
        contentText: buf.toString('utf8'),
        triggerSource: 'submit',
      });
    }
  } catch (err) {
    logger.error(`Error capturing submit snapshots for workspace ${workspaceId}`, err);
  }
}

/**
 * Records validated, rate-limited, and physically clamped browser-side telemetry metrics.
 */
export async function recordWorkspaceTelemetryEvent(
  workspaceId: string,
  rawPayload: unknown,
): Promise<void> {
  const parsed = WorkspaceTelemetryInputSchema.safeParse(rawPayload);
  if (!parsed.success) return;

  const now = Date.now();
  pruneMapIfLarge(telemetryRateState);
  let rate = telemetryRateState.get(workspaceId);
  if (!rate || now - rate.windowStartMs >= 60_000) {
    rate = {
      windowStartMs: now,
      totalEvents: 0,
      pasteEvents: 0,
      lastBatchAtMs: rate?.lastBatchAtMs ?? 0,
    };
    telemetryRateState.set(workspaceId, rate);
  }

  rate.totalEvents += 1;
  if (rate.totalEvents > MAX_TELEMETRY_EVENTS_PER_MIN) {
    return;
  }

  let {
    pasted_chars,
    pasted_lines,
    typed_chars,
    backspace_count,
    undo_count,
    cursor_nav_count,
    pause_count_5s,
    focus_loss_count,
    blur_typing_cycles,
    active_seconds,
  } = parsed.data;
  const { event_type, source_area } = parsed.data;

  if (event_type === 'paste' || event_type === 'internal_paste') {
    rate.pasteEvents += 1;
    if (rate.pasteEvents > MAX_PASTE_EVENTS_PER_MIN) {
      return;
    }
    typed_chars = 0;
    backspace_count = 0;
    undo_count = 0;
    cursor_nav_count = 0;
    pause_count_5s = 0;
    focus_loss_count = 0;
    blur_typing_cycles = 0;
    active_seconds = 0;
  } else {
    const elapsedSec = rate.lastBatchAtMs > 0 ? (now - rate.lastBatchAtMs) / 1000 : 45;
    rate.lastBatchAtMs = now;
    const clamped = clampTelemetryBatch(
      {
        typed_chars,
        backspace_count,
        undo_count,
        cursor_nav_count,
        pause_count_5s,
        focus_loss_count,
        blur_typing_cycles,
        active_seconds,
      },
      elapsedSec,
    );
    typed_chars = clamped.typed_chars;
    backspace_count = clamped.backspace_count;
    undo_count = clamped.undo_count;
    cursor_nav_count = clamped.cursor_nav_count;
    pause_count_5s = clamped.pause_count_5s;
    focus_loss_count = clamped.focus_loss_count ?? 0;
    blur_typing_cycles = clamped.blur_typing_cycles ?? 0;
    active_seconds = clamped.active_seconds;
    pasted_chars = 0;
    pasted_lines = 0;
  }

  if (
    pasted_chars === 0 &&
    pasted_lines === 0 &&
    typed_chars === 0 &&
    backspace_count === 0 &&
    undo_count === 0 &&
    cursor_nav_count === 0 &&
    pause_count_5s === 0 &&
    focus_loss_count === 0 &&
    blur_typing_cycles === 0 &&
    active_seconds === 0
  ) {
    return;
  }

  try {
    const ctx = await sqldb.queryOptionalRow(
      sql.select_workspace_integrity_context,
      { workspace_id: workspaceId },
      WorkspaceIntegrityContextSchema,
    );
    if (!ctx) return;

    await sqldb.execute(sql.insert_telemetry_event, {
      workspace_id: ctx.workspace_id,
      workspace_version: ctx.workspace_version,
      variant_id: ctx.variant_id,
      user_id: ctx.user_id,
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
      active_seconds,
    });
  } catch (err) {
    logger.error(`Error recording telemetry event for workspace ${workspaceId}`, err);
  }
}

export async function recordWorkspaceTelemetryBatch(
  workspaceId: string,
  events: unknown[],
): Promise<void> {
  for (const item of events.slice(0, 10)) {
    await recordWorkspaceTelemetryEvent(workspaceId, item);
  }
}

export interface WorkspaceExpectedFileStatus {
  name: string;
  exists: boolean;
  codeLines: number;
  updatedAtMs: number | null;
}

export interface WorkspaceExtraPythonFile {
  name: string;
  codeLines: number;
}

export interface WorkspaceFileStatusResult {
  expectedFiles: WorkspaceExpectedFileStatus[];
  extraPythonFiles: WorkspaceExtraPythonFile[];
}

function countNonTrivialCodeLines(contentText: string): number {
  let count = 0;
  for (const line of contentText.split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0 && !trimmed.startsWith('#')) {
      count += 1;
    }
  }
  return count;
}

export async function getAssessmentIntegrityPreset(assessmentId: string): Promise<string> {
  try {
    const row = await sqldb.queryOptionalRow(
      sql.select_assessment_integrity_preset,
      { assessment_id: assessmentId },
      z.object({ scoring_preset: z.string() }),
    );
    return row?.scoring_preset ?? 'standard_homework';
  } catch {
    return 'standard_homework';
  }
}

export async function getWorkspaceFileStatus(
  workspaceId: string,
): Promise<WorkspaceFileStatusResult> {
  const empty: WorkspaceFileStatusResult = { expectedFiles: [], extraPythonFiles: [] };
  try {
    const ctx = await sqldb.queryOptionalRow(
      sql.select_workspace_integrity_context,
      { workspace_id: workspaceId },
      WorkspaceIntegrityContextSchema,
    );
    if (!ctx) return empty;

    const expectedNames = (ctx.workspace_graded_files ?? [])
      .slice(0, MAX_SNAPSHOT_FILES)
      .map((f) => normalizeSnapshotFileName(f))
      .filter((f) => f.length > 0);

    const remoteDir = path.join(
      config.workspaceHomeDirRoot,
      `workspace-${ctx.workspace_id}-${ctx.workspace_version}`,
      'current',
    );
    const resolvedRoot = path.resolve(remoteDir);
    let realRoot: string;
    try {
      realRoot = await fsPromises.realpath(remoteDir);
    } catch {
      return {
        expectedFiles: expectedNames.map((name) => ({
          name,
          exists: false,
          codeLines: 0,
          updatedAtMs: null,
        })),
        extraPythonFiles: [],
      };
    }

    const inspectFile = async (
      relPath: string,
    ): Promise<{ exists: boolean; codeLines: number; updatedAtMs: number | null }> => {
      const targetPath = path.resolve(remoteDir, relPath);
      if (!targetPath.startsWith(`${resolvedRoot}${path.sep}`)) {
        return { exists: false, codeLines: 0, updatedAtMs: null };
      }
      try {
        const lstat = await fsPromises.lstat(targetPath);
        if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.size > MAX_SNAPSHOT_FILE_BYTES) {
          return { exists: false, codeLines: 0, updatedAtMs: null };
        }
        const realTarget = await fsPromises.realpath(targetPath);
        if (!realTarget.startsWith(`${realRoot}${path.sep}`)) {
          return { exists: false, codeLines: 0, updatedAtMs: null };
        }
        const buf = await fsPromises.readFile(realTarget);
        if (buf.includes(0)) {
          return { exists: true, codeLines: 0, updatedAtMs: Math.round(lstat.mtimeMs) };
        }
        return {
          exists: true,
          codeLines: countNonTrivialCodeLines(buf.toString('utf8')),
          updatedAtMs: Math.round(lstat.mtimeMs),
        };
      } catch {
        return { exists: false, codeLines: 0, updatedAtMs: null };
      }
    };

    const expectedFiles: WorkspaceExpectedFileStatus[] = await Promise.all(
      expectedNames.map(async (name) => ({
        name,
        ...(await inspectFile(name)),
      })),
    );

    const expectedSet = new Set(expectedNames.map((n) => n.toLowerCase()));
    const extraPythonFiles: WorkspaceExtraPythonFile[] = [];
    try {
      const dirEntries = await fsPromises.readdir(remoteDir, { withFileTypes: true });
      for (const entry of dirEntries.slice(0, 30)) {
        if (!entry.isFile()) continue;
        const name = entry.name;
        if (!name.toLowerCase().endsWith('.py')) continue;
        if (name.startsWith('.') || name.startsWith('test_')) continue;
        if (expectedSet.has(name.toLowerCase())) continue;
        const info = await inspectFile(name);
        if (info.exists && info.codeLines > 0) {
          extraPythonFiles.push({ name, codeLines: info.codeLines });
        }
      }
    } catch {
      // Directory scan best-effort
    }

    return { expectedFiles, extraPythonFiles };
  } catch (err) {
    logger.error(`Error inspecting file status for workspace ${workspaceId}`, err);
    return empty;
  }
}
