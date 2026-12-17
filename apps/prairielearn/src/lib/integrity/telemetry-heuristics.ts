/**
 * Pure, testable helpers for workspace snapshot normalization, physical telemetry clamping,
 * append-only snapshot detection, burst paste detection, and linear transcription heuristics.
 */

export function normalizeSnapshotFileName(raw: string): string {
  const unified = raw.replaceAll('\\', '/').trim();
  const segments: string[] = [];
  for (const part of unified.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments.join('/') || 'unknown';
}

export interface ActivityBatchCounts {
  typed_chars: number;
  backspace_count: number;
  undo_count: number;
  cursor_nav_count: number;
  pause_count_5s: number;
  active_seconds: number;
}

/**
 * Clamps client-reported activity batch counts to physically plausible bounds
 * for the elapsed server-side window so DevTools spoofing cannot inflate typing stats.
 */
export function clampTelemetryBatch(
  input: ActivityBatchCounts,
  elapsedSec: number,
): ActivityBatchCounts {
  const safeSec = Math.max(15, Math.min(180, elapsedSec));
  return {
    typed_chars: Math.max(0, Math.min(input.typed_chars, Math.ceil(safeSec * 25))),
    backspace_count: Math.max(0, Math.min(input.backspace_count, Math.ceil(safeSec * 15))),
    undo_count: Math.max(0, Math.min(input.undo_count, Math.ceil(safeSec * 10))),
    cursor_nav_count: Math.max(0, Math.min(input.cursor_nav_count, Math.ceil(safeSec * 15))),
    pause_count_5s: Math.max(0, Math.min(input.pause_count_5s, Math.floor(safeSec / 5))),
    active_seconds: Math.max(0, Math.min(input.active_seconds, Math.ceil(safeSec) + 5)),
  };
}

/**
 * Measures what fraction of growth transitions in ordered snapshots are strictly append-only
 * (all lines before the previous last line remain untouched).
 */
export function computeAppendOnlyRatio(orderedContents: string[]): {
  ratio: number;
  transitions: number;
} {
  let transitions = 0;
  let appendOnly = 0;

  for (let i = 1; i < orderedContents.length; i += 1) {
    const prev = orderedContents[i - 1];
    const next = orderedContents[i];
    if (next.length <= prev.length + 10) continue;
    if (prev.trim().length < 20) continue;

    transitions += 1;
    const prevLines = prev.split(/\r\n|\r|\n/);
    const nextLines = next.split(/\r\n|\r|\n/);

    // Check that all complete lines prior to the last line of `prev` are unchanged
    const checkCount = Math.max(1, prevLines.length - 1);
    let prefixIntact = nextLines.length >= prevLines.length;
    if (prefixIntact) {
      for (let k = 0; k < checkCount; k += 1) {
        if (nextLines[k] !== prevLines[k]) {
          prefixIntact = false;
          break;
        }
      }
    }
    if (prefixIntact) appendOnly += 1;
  }

  return {
    ratio: transitions > 0 ? Math.round((appendOnly / transitions) * 100) / 100 : 0,
    transitions,
  };
}

/**
 * Computes maximum cumulative external pasted characters within any 60-second sliding window
 * to detect chunked / line-by-line pasting.
 */
export function computeMaxBurstPaste60s(
  events: { pasted_chars: number; created_at_ms: number }[],
): number {
  if (events.length === 0) return 0;
  const sorted = [...events].sort((a, b) => a.created_at_ms - b.created_at_ms);
  let left = 0;
  let windowSum = 0;
  let maxSum = 0;

  for (let right = 0; right < sorted.length; right += 1) {
    windowSum += sorted[right].pasted_chars;
    while (sorted[right].created_at_ms - sorted[left].created_at_ms > 60_000) {
      windowSum -= sorted[left].pasted_chars;
      left += 1;
    }
    if (windowSum > maxSum) maxSum = windowSum;
  }
  return maxSum;
}

export interface SnapshotEntry {
  content: string;
  createdAtMs: number;
}

export interface SnapshotEvolutionResult {
  prePassMaxNovelJump: number;
  postPassMaxNovelJump: number;
  selfCopiedJumpChars: number;
}

function normalizeCodeLines(content: string): string[] {
  return content
    .split(/\r\n|\r|\n/)
    .map((ln) => ln.trim())
    .filter((ln) => ln.length >= 2 && !ln.startsWith('#'));
}

/**
 * Tracks novel line additions vs lines previously seen in the student's own
 * snapshot history, split around the first passing submission timestamp so
 * post-pass refactoring for efficiency crowns is separated from initial authoring.
 */
export function analyzeSnapshotEvolution(
  orderedSnapshots: SnapshotEntry[],
  firstPassAtMs: number | null,
): SnapshotEvolutionResult {
  if (orderedSnapshots.length < 2) {
    return { prePassMaxNovelJump: 0, postPassMaxNovelJump: 0, selfCopiedJumpChars: 0 };
  }

  const seenLines = new Set<string>(normalizeCodeLines(orderedSnapshots[0].content));
  let prePassMaxNovelJump = 0;
  let postPassMaxNovelJump = 0;
  let selfCopiedJumpChars = 0;

  for (let i = 1; i < orderedSnapshots.length; i += 1) {
    const prevLines = new Set<string>(normalizeCodeLines(orderedSnapshots[i - 1].content));
    const nextLines = normalizeCodeLines(orderedSnapshots[i].content);
    let novelChars = 0;
    let selfChars = 0;

    for (const line of nextLines) {
      if (prevLines.has(line)) continue;
      if (seenLines.has(line)) {
        selfChars += line.length;
      } else {
        novelChars += line.length;
      }
    }
    for (const line of nextLines) {
      seenLines.add(line);
    }

    if (selfChars >= 30) {
      selfCopiedJumpChars += selfChars;
    }

    const isPostPass =
      firstPassAtMs !== null && orderedSnapshots[i].createdAtMs > firstPassAtMs + 5_000;
    if (isPostPass) {
      if (novelChars > postPassMaxNovelJump) postPassMaxNovelJump = novelChars;
    } else if (novelChars > prePassMaxNovelJump) {
      prePassMaxNovelJump = novelChars;
    }
  }

  return { prePassMaxNovelJump, postPassMaxNovelJump, selfCopiedJumpChars };
}

export interface LinearTranscriptionInput {
  editorTypedChars: number;
  editorBackspaces: number;
  editorUndos: number;
  editorCursorNavs: number;
  editorPauses5s: number;
  appendOnlyRatio: number;
  appendOnlyTransitions: number;
  terminalRuns: number;
  numberAttempts: number;
  passed: boolean;
}

export interface LinearTranscriptionResult {
  flagged: boolean;
  reason: string | null;
}

/**
 * Evaluates whether typing behavior strongly matches linear transcription ("fake typing"
 * from a phone/LLM) while avoiding false positives on short solutions or Ctrl+Z users.
 */
export function evaluateLinearTranscription(
  input: LinearTranscriptionInput,
): LinearTranscriptionResult {
  if (!input.passed || input.editorTypedChars < 280) {
    return { flagged: false, reason: null };
  }

  const effectiveRevisions = input.editorBackspaces + input.editorUndos * 2;
  const revisionRate = effectiveRevisions / input.editorTypedChars;
  if (revisionRate >= 0.025) {
    return { flagged: false, reason: null };
  }

  const isAppendOnly = input.appendOnlyTransitions >= 2 && input.appendOnlyRatio >= 0.85;
  const lowCursorNav = input.editorCursorNavs <= 2;
  const zeroDebugOneShot =
    input.terminalRuns <= 1 && input.numberAttempts <= 1 && input.editorPauses5s <= 1;

  if (!isAppendOnly && !lowCursorNav && !zeroDebugOneShot) {
    return { flagged: false, reason: null };
  }

  const extras: string[] = [];
  if (isAppendOnly) extras.push(`نگارش خطی ${Math.round(input.appendOnlyRatio * 100)}٪`);
  if (lowCursorNav) extras.push('بدون بازگشت به خطوط قبل');
  if (zeroDebugOneShot) extras.push('بدون چرخه دیباگ');

  return {
    flagged: true,
    reason: `الگوی رونویسی خطی (${effectiveRevisions} اصلاح در ${input.editorTypedChars} کاراکتر — ${extras.join('، ')})`,
  };
}
