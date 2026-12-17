import { assert, describe, it } from 'vitest';

import {
  analyzeSnapshotEvolution,
  analyzeStructuralProcess,
  clampTelemetryBatch,
  computeAppendOnlyRatio,
  computeMaxBurstPaste60s,
  evaluateLinearTranscription,
  normalizeSnapshotFileName,
  verifyPasteEventsAgainstSnapshots,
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

  it('computes true in-line novelty instead of full-line jump when adding prefixes to existing lines', () => {
    const passMs = 1_700_000_200_000;
    const before = [
      'phone_number = input().strip()',
      'valid = True',
      'if phone_number.startswith("+98"):',
      '    phone_number = "0" + phone_number[3:]',
      'elif phone_number.startswith("098"):',
      '    phone_number = "0" + phone_number[3:]',
      'elif phone_number.startswith("98"):',
      '    phone_number = "0" + phone_number[2:]',
      'elif phone_number.startswith("0098"):',
      '    phone_number = "0" + phone_number[4:]',
    ].join('\n');
    const after = [
      'phone_number = input().strip()',
      'valid = True',
      'if valid and phone_number.startswith("+98"):',
      '    phone_number = "0" + phone_number[3:]',
      'elif valid and phone_number.startswith("098"):',
      '    phone_number = "0" + phone_number[3:]',
      'elif valid and phone_number.startswith("98"):',
      '    phone_number = "0" + phone_number[2:]',
      'elif valid and phone_number.startswith("0098"):',
      '    phone_number = "0" + phone_number[4:]',
    ].join('\n');

    const evo = analyzeSnapshotEvolution(
      [
        { content: before, createdAtMs: passMs - 10_000 },
        { content: after, createdAtMs: passMs + 30_000 },
      ],
      passMs,
    );
    assert.isBelow(evo.postPassMaxNovelJump, 80);
  });

  it('handles trailing starter comments in computeAppendOnlyRatio and detects structural backtracks and syntax debug mismatch', () => {
    const trailingStarter = '# اینجا بنویسید\n# ورودی را بخوانید\n';
    const snaps = [
      { content: `e = input().replace(" ", "")\n${trailingStarter}`, createdAtMs: 1000, isSubmit: false },
      { content: `e = input().replace(" ", "")\np = e.find("+")\n${trailingStarter}`, createdAtMs: 10_000, isSubmit: false },
      { content: `e = input().replace(" ", "")\np = e.find("+")\nm = e.find("-", 1)\n${trailingStarter}`, createdAtMs: 20_000, isSubmit: false },
      {
        content: [
          'e = input().replace(" ", "")',
          'p = e.find("+")',
          'm = e.find("-", 1)',
          ...Array.from({ length: 17 }, (_, i) => `v${i} = ${i}`),
          'b = int(B)',
          'b = [d:]',
          trailingStarter,
        ].join('\n'),
        createdAtMs: 30_000,
        isSubmit: true,
      },
      {
        content: [
          'e = input().replace(" ", "")',
          'p = e.find("+")',
          'm = e.find("-", 1)',
          ...Array.from({ length: 17 }, (_, i) => `v${i} = ${i}`),
          'b = int(b)',
          'b = e[d+1:]',
          trailingStarter,
        ].join('\n'),
        createdAtMs: 240_000,
        isSubmit: true,
      },
    ];

    const app = computeAppendOnlyRatio(snaps.map((s) => s.content));
    assert.equal(app.ratio, 1);
    assert.isAtLeast(app.transitions, 3);

    const proc = analyzeStructuralProcess(snaps, 240_000);
    assert.equal(proc.monotonicRatio, 1);
    assert.equal(proc.structuralBacktracks, 0);
    assert.equal(proc.majorDeletes, 0);
    assert.isTrue(proc.syntaxDebugMismatch);
    assert.isAtLeast(proc.syntaxRepairSeconds, 200);
  });

  it('verifies pastes against snapshots: clears self moves/duplicates while preserving genuine chunked external pastes', () => {
    const t0 = 1_700_000_000_000;
    // 1. Internal move / self-duplicate (like adding indentation/moving elif lines)
    const moveRes = verifyPasteEventsAgainstSnapshots(
      [
        { content: 'a = 1\nif a == 1:\n    print("X")\n', createdAtMs: t0 },
        { content: 'a = 1\nb = 2\nif a == 1:\n    print("X")\n', createdAtMs: t0 + 20_000 },
      ],
      [{ id: 'p1', pastedChars: 62, createdAtMs: t0 + 15_000, sourceArea: 'editor' }],
      null,
    );
    assert.equal(moveRes.verifiedPrePassTotalPasted, 0);
    assert.equal(moveRes.verdicts[0].status, 'self_move_or_duplicate');

    // 2. Genuine external chunked paste inside 45s cluster
    const extRes = verifyPasteEventsAgainstSnapshots(
      [
        { content: 'x = input()\n', createdAtMs: t0 },
        {
          content:
            'x = input()\nplus = x.find("+")\nminus = x.find("-", 1)\nmultiply = x.find("*")\ndivide = x.find("/")\noperator_count = (plus != -1) + (minus != -1)\n',
          createdAtMs: t0 + 25_000,
        },
      ],
      [
        { id: 'p2', pastedChars: 75, createdAtMs: t0 + 10_000, sourceArea: 'editor' },
        { id: 'p3', pastedChars: 80, createdAtMs: t0 + 20_000, sourceArea: 'editor' },
      ],
      null,
    );
    assert.equal(extRes.verifiedPrePassTotalPasted, 155);
    assert.equal(extRes.verdicts[0].status, 'verified_external');
    assert.isNotNull(extRes.verdicts[0].addedPreview);
  });

  it('distinguishes corroborated linear transcription from standalone linear authoring transparently', () => {
    const standalone = evaluateLinearTranscription({
      editorTypedChars: 560,
      editorBackspaces: 40,
      editorUndos: 0,
      editorCursorNavs: 0,
      editorPauses5s: 30,
      appendOnlyRatio: 0.98,
      appendOnlyTransitions: 20,
      structuralBacktracks: 0,
      majorDeletes: 0,
      syntaxDebugMismatch: false,
      maxSimilarity: 0,
      codeLines: 30,
      terminalRuns: 1,
      numberAttempts: 2,
      passed: true,
    });
    assert.equal(standalone.tier, 'standalone_linear');
    assert.isTrue(standalone.reason?.includes('دو احتمال') ?? false);

    const corroborated = evaluateLinearTranscription({
      editorTypedChars: 587,
      editorBackspaces: 59,
      editorUndos: 0,
      editorCursorNavs: 0,
      editorPauses5s: 112,
      appendOnlyRatio: 0.98,
      appendOnlyTransitions: 30,
      structuralBacktracks: 0,
      majorDeletes: 0,
      syntaxDebugMismatch: true,
      syntaxRepairSeconds: 1380,
      maxSimilarity: 97.9,
      maxSharedFpCount: 57,
      bijectionConsistency: 0.95,
      sharedFossilCount: 2,
      processDriftFlagged: true,
      codeLines: 34,
      terminalRuns: 0,
      numberAttempts: 3,
      passed: true,
    });
    assert.equal(corroborated.tier, 'corroborated_transcription');
    assert.isAtLeast(corroborated.corroborators.length, 3);
  });

  it('ignores inline Persian starter comments pushed mid-line while typing from line 1', () => {
    const starter = '# فایل کدنویسی در VS Code — پس از تکمیل و ذخیره (Ctrl+S) دکمه را بزنید';
    const bodyLines = [
      'e=input().replace(" ","")',
      'a=""',
      'b=""',
      'p=e.find("+")',
      ...Array.from({ length: 16 }, (_, idx) => `x_${idx} = ${idx}`),
    ];
    const snaps: SnapshotEntry[] = [
      { content: starter, createdAtMs: 1_000, isSubmit: false },
      { content: `e=${starter}`, createdAtMs: 2_000, isSubmit: false },
      { content: `e=input().replace(" ${starter}`, createdAtMs: 3_000, isSubmit: false },
      { content: `e=input().replace(" ","")\n${starter}`, createdAtMs: 4_000, isSubmit: false },
      ...bodyLines.slice(1).map((_, idx) => ({
        content: [...bodyLines.slice(0, idx + 2), starter].join('\n'),
        createdAtMs: 5_000 + idx * 5_000,
        isSubmit: false,
      })),
      {
        content: [...bodyLines, 'if p >= 0: print(p', starter].join('\n'),
        createdAtMs: 120_000,
        isSubmit: true,
      },
      {
        content: [...bodyLines, 'if p >= 0: print(p)', starter].join('\n'),
        createdAtMs: 1_500_000,
        isSubmit: true,
      },
    ];

    const evo = analyzeSnapshotEvolution(snaps, 1_500_000);
    const proc = analyzeStructuralProcess(snaps, 1_500_000);
    assert.isAtMost(evo.prePassMaxNovelJump, 35);
    assert.equal(proc.majorDeletes, 0);
    assert.equal(proc.structuralBacktracks, 0);
    assert.isAtLeast(proc.monotonicRatio, 0.88);
    assert.isTrue(proc.syntaxDebugMismatch);
  });

  it('evaluates self-line duplicates against the immediate post-cluster snapshot without blaming later typing', () => {
    const t0 = 1_765_749_000_000;
    const snaps: SnapshotEntry[] = [
      { content: '# راهنمای اولیه', createdAtMs: t0, isSubmit: false },
      { content: 'name = input().capitalize()', createdAtMs: t0 + 20_000, isSubmit: false },
      {
        content: [
          'name = input().capitalize()',
          'last_name = input().capitalize()',
          'major = input().capitalize()',
          'print',
        ].join('\n'),
        createdAtMs: t0 + 45_000,
        isSubmit: false,
      },
      {
        content: [
          'name = input().capitalize()',
          'last_name = input().capitalize()',
          'major = input().capitalize()',
          'print(f"{last_name},{name[0]}")',
        ].join('\n'),
        createdAtMs: t0 + 70_000,
        isSubmit: false,
      },
    ];
    const res = verifyPasteEventsAgainstSnapshots(
      snaps,
      [
        { id: 'p1', pastedChars: 28, createdAtMs: t0 + 29_000, sourceArea: 'other' },
        { id: 'p2', pastedChars: 28, createdAtMs: t0 + 29_350, sourceArea: 'other' },
      ],
      t0 + 85_000,
    );
    assert.equal(res.verifiedPrePassTotalPasted, 0);
    assert.equal(res.reclassifiedSelfPasteChars, 56);
    assert.equal(res.verdicts[0]?.status, 'self_move_or_duplicate');
  });

  it('captures delayed auto-save snapshots after an initial unchanged heartbeat following a blind paste', () => {
    const t0 = 1_765_895_000_000;
    const snaps: SnapshotEntry[] = [
      { content: '# راهنمای اولیه', createdAtMs: t0, isSubmit: false },
      { content: '# راهنمای اولیه\n ', createdAtMs: t0 + 11_200, isSubmit: false },
      {
        content: [
          'first = input().capitalize()',
          'last = input().capitalize()',
          'major = input().capitalize()',
          'print(f"{last},{first[0]}:{major}")',
        ].join('\n'),
        createdAtMs: t0 + 30_700,
        isSubmit: false,
      },
    ];
    const res = verifyPasteEventsAgainstSnapshots(
      snaps,
      [{ id: 'p1', pastedChars: 163, createdAtMs: t0 + 10_000, sourceArea: 'editor' }],
      t0 + 60_000,
    );
    assert.equal(res.verifiedPrePassTotalPasted, 163);
    assert.equal(res.verdicts[0]?.status, 'verified_external');
  });
});
