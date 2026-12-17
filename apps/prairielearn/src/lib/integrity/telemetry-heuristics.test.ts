import { assert, describe, it } from 'vitest';

import {
  analyzeSnapshotEvolution,
  clampTelemetryBatch,
  computeAppendOnlyRatio,
  computeMaxBurstPaste60s,
  evaluateLinearTranscription,
  normalizeSnapshotFileName,
} from './telemetry-heuristics.js';

describe('telemetry-heuristics', () => {
  it('normalizes snapshot file names consistently across heartbeat and submit', () => {
    assert.equal(normalizeSnapshotFileName('./vscode_solution.py'), 'vscode_solution.py');
    assert.equal(normalizeSnapshotFileName('/src\\helper.py'), 'src/helper.py');
    assert.equal(normalizeSnapshotFileName('dir/../vscode_solution.py'), 'vscode_solution.py');
  });

  it('clamps spoofed telemetry batches to physically plausible ceilings', () => {
    const clamped = clampTelemetryBatch(
      {
        typed_chars: 50_000,
        backspace_count: 10_000,
        undo_count: 500,
        cursor_nav_count: 9000,
        pause_count_5s: 200,
        active_seconds: 3600,
      },
      30,
    );
    assert.equal(clamped.typed_chars, 750);
    assert.equal(clamped.backspace_count, 450);
    assert.equal(clamped.undo_count, 300);
    assert.equal(clamped.pause_count_5s, 6);
    assert.equal(clamped.active_seconds, 35);
  });

  it('distinguishes append-only linear snapshots from iterative editing', () => {
    const linear = computeAppendOnlyRatio([
      'a = int(input())\nb = int(input())\n',
      'a = int(input())\nb = int(input())\nc = a + b\nprint(c)\n',
      'a = int(input())\nb = int(input())\nc = a + b\nprint(c)\nif c > 10:\n    print("big")\n',
    ]);
    assert.equal(linear.transitions, 2);
    assert.equal(linear.ratio, 1);

    const iterative = computeAppendOnlyRatio([
      'a = int(input())\nb = int(input())\nprint(a)\n',
      'a = float(input())\nb = int(input())\nsum_val = a + b\nprint(sum_val)\n',
      'a = float(input())\nb = float(input())\nres = a + b\nif res > 0:\n    print(round(res, 2))\n',
    ]);
    assert.equal(iterative.transitions, 2);
    assert.equal(iterative.ratio, 0);
  });

  it('detects chunked burst pastes within a 60-second sliding window', () => {
    const t0 = 1_700_000_000_000;
    const burst = computeMaxBurstPaste60s([
      { pasted_chars: 40, created_at_ms: t0 },
      { pasted_chars: 45, created_at_ms: t0 + 15_000 },
      { pasted_chars: 50, created_at_ms: t0 + 35_000 },
      { pasted_chars: 30, created_at_ms: t0 + 120_000 },
    ]);
    assert.equal(burst, 135);
  });

  it('evaluates linear transcription without false positives on short code or Ctrl+Z users', () => {
    // Short 180-char code should not be flagged
    assert.isFalse(
      evaluateLinearTranscription({
        editorTypedChars: 180,
        editorBackspaces: 0,
        editorUndos: 0,
        editorCursorNavs: 0,
        editorPauses5s: 0,
        appendOnlyRatio: 1,
        appendOnlyTransitions: 2,
        terminalRuns: 0,
        numberAttempts: 1,
        passed: true,
      }).flagged,
    );

    // Ctrl+Z user with 6 undos in 320 chars should not be flagged (effectiveRevisions = 12 => 3.75%)
    assert.isFalse(
      evaluateLinearTranscription({
        editorTypedChars: 320,
        editorBackspaces: 0,
        editorUndos: 6,
        editorCursorNavs: 0,
        editorPauses5s: 0,
        appendOnlyRatio: 1,
        appendOnlyTransitions: 2,
        terminalRuns: 0,
        numberAttempts: 1,
        passed: true,
      }).flagged,
    );

    // Classic linear transcription (340 chars, 2 backspaces, 0 undos, 100% append-only)
    const flagged = evaluateLinearTranscription({
      editorTypedChars: 340,
      editorBackspaces: 2,
      editorUndos: 0,
      editorCursorNavs: 1,
      editorPauses5s: 0,
      appendOnlyRatio: 1,
      appendOnlyTransitions: 3,
      terminalRuns: 0,
      numberAttempts: 1,
      passed: true,
    });
    assert.isTrue(flagged.flagged);
    assert.isNotNull(flagged.reason);
  });

  it('separates pre-pass novel jumps, self-copied refactors, and post-pass novel dumps', () => {
    const passMs = 1_700_000_100_000;
    const starter = '# starter comment\n';
    const v1 = `${starter}a = input().strip()\nb = input().strip()\nif a == b:\n    print("SAME")\n`;
    const v2Refactor = `${starter}a, b = input().strip(), input().strip()\nprint("SAME" if a == b else "DIFF")\n`;
    const v3SelfCopy = `${v2Refactor}a = input().strip()\nb = input().strip()\n`;

    const resClean = analyzeSnapshotEvolution(
      [
        { content: starter, createdAtMs: passMs - 60_000 },
        { content: v1, createdAtMs: passMs - 10_000 },
        { content: v2Refactor, createdAtMs: passMs + 30_000 },
        { content: v3SelfCopy, createdAtMs: passMs + 60_000 },
      ],
      passMs,
    );
    assert.isAbove(resClean.prePassMaxNovelJump, 40);
    assert.isAbove(resClean.selfCopiedJumpChars, 30);
    assert.isBelow(resClean.postPassMaxNovelJump, 100);

    const postDumpCode = `${'x_val = int(input())\n'.repeat(12)}print(x_val)\n`;
    const resDump = analyzeSnapshotEvolution(
      [
        { content: starter, createdAtMs: passMs - 60_000 },
        { content: v1, createdAtMs: passMs - 10_000 },
        { content: `${starter}${postDumpCode}`, createdAtMs: passMs + 60_000 },
      ],
      passMs,
    );
    assert.isAbove(resDump.postPassMaxNovelJump, 180);
  });
});
