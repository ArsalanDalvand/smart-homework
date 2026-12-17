import { describe, expect, it } from 'vitest';

import {
  type StudentScoringInput,
  computeActiveSolveBaselineStats,
  computeStudentIntegrityScore,
  computeUnexplainedChars,
} from './scoring.js';

function makeBaseInput(overrides: Partial<StudentScoringInput> = {}): StudentScoringInput {
  return {
    preset: 'standard_homework',
    thresholdPct: 75,
    workspaceId: '10',
    passed: true,
    submissionScore: 1,
    numberAttempts: 2,
    codeLen: 250,
    netCodeGrowth: 220,
    unexplainedChars: 0,
    telemetryMissing: false,
    totalTyped: 200,
    totalPasted: 0,
    maxSinglePaste: 0,
    maxBurstPaste60s: 0,
    internalPasted: 0,
    totalBackspaces: 25,
    totalUndos: 2,
    totalCursorNavs: 15,
    totalPauses5s: 4,
    snapshotCount: 5,
    appendOnlyRatio: 0.6,
    appendOnlyTransitions: 4,
    terminalRuns: 3,
    suspiciousCmds: 0,
    activeSolveSeconds: 420,
    cohortSolveStats: computeActiveSolveBaselineStats([300, 360, 400, 450, 500, 550, 600, 700]),
    maxSimilarity: 0,
    sharedBug: false,
    solutionSimilarity: 0,
    solutionIdJaccard: 0,
    aiCanarySimilarity: 0,
    canaryIdJaccard: 0,
    matchedCanaryName: null,
    crossTermSimilarity: 0,
    crossTermIsSelf: false,
    crossTermLabel: null,
    foreignWatermarkUids: [],
    aiSignals: [],
    baselineConstructs: new Set<string>(),
    priorPythonExperience: false,
    driftScore: 0,
    driftSource: 'none',
    driftDetails: [],
    capabilityJump: false,
    pep8SpacingRatio: 0.7,
    earlyReturnRatio: 0,
    funcCount: 1,
    codeLines: 14,
    isEarlyModule: true,
    ...overrides,
  };
}

describe('computeUnexplainedChars', () => {
  it('includes internalPasted so internal code duplication is never penalized as a telemetry gap', () => {
    const res = computeUnexplainedChars({
      workspaceId: '1',
      snapshotCount: 4,
      codeLen: 360,
      snapshotMaxChars: 360,
      starterCharCount: 0,
      totalTyped: 60,
      totalPasted: 0,
      internalPasted: 240,
      maxSnapshotJump: 240,
    });
    expect(res.unexplainedChars).toBe(0);
    expect(res.telemetryMissing).toBe(false);
  });
});

describe('computeStudentIntegrityScore', () => {
  it('caps a single-family paste event below High Risk via family cap + corroboration gate', () => {
    const res = computeStudentIntegrityScore(
      makeBaseInput({
        totalTyped: 10,
        totalPasted: 140,
        maxSinglePaste: 140,
        snapshotCount: 1,
        terminalRuns: 0,
        numberAttempts: 1,
      }),
    );
    expect(res.familyScores.process).toBeLessThanOrEqual(45);
    expect(res.riskScore).toBeLessThan(65);
  });

  it('reaches High Risk when two independent families corroborate or watermark is present', () => {
    const corroborated = computeStudentIntegrityScore(
      makeBaseInput({
        maxSimilarity: 94,
        totalPasted: 180,
        maxSinglePaste: 180,
      }),
    );
    expect(corroborated.riskScore).toBeGreaterThanOrEqual(65);

    const watermarked = computeStudentIntegrityScore(
      makeBaseInput({
        foreignWatermarkUids: ['other@iust.ac.ir'],
      }),
    );
    expect(watermarked.riskScore).toBeGreaterThanOrEqual(60);
    expect(watermarked.nextAction.code).toBe('watermark');
  });

  it('returns N/A axes for file uploads without workspace and accounts for cross-term similarity', () => {
    const res = computeStudentIntegrityScore(
      makeBaseInput({
        workspaceId: null,
        snapshotCount: 0,
        totalTyped: 0,
        terminalRuns: 0,
        numberAttempts: 1,
        crossTermSimilarity: 96,
        crossTermIsSelf: false,
        crossTermLabel: 'Fall-1404',
      }),
    );
    expect(res.dataCoverage).toBe('code_only');
    expect(res.axes.find((a) => a.key === 'incremental')?.score).toBeNull();
    expect(res.axes.find((a) => a.key === 'telemetry_align')?.score).toBeNull();
    expect(res.axes.find((a) => a.key === 'independence')?.score).toBeLessThan(50);
  });

  it('respects local_ide_allowed preset and mitigating credits on soft signals', () => {
    const localIde = computeStudentIntegrityScore(
      makeBaseInput({
        preset: 'local_ide_allowed',
        totalPasted: 400,
        maxSinglePaste: 400,
        activeSolveSeconds: 15,
      }),
    );
    expect(localIde.riskScore).toBe(0);

    const withCredits = computeStudentIntegrityScore(
      makeBaseInput({
        maxSimilarity: 78,
        snapshotCount: 8,
        appendOnlyRatio: 0.5,
        terminalRuns: 4,
        driftSource: 'in_class_baseline',
        driftScore: 10,
      }),
    );
    expect(withCredits.riskScore).toBeLessThan(25);
    expect(withCredits.factors.some((f) => f.severity === 'mitigating')).toBe(true);
  });

  it('escalates near-total blind paste to High Risk and catches server-side sudden jumps', () => {
    const blindPaste = computeStudentIntegrityScore(
      makeBaseInput({
        totalTyped: 7,
        totalPasted: 806,
        maxSinglePaste: 419,
        netCodeGrowth: 418,
        snapshotCount: 10,
      }),
    );
    expect(blindPaste.factors.some((f) => f.code === 'near_total_blind_paste')).toBe(true);
    expect(blindPaste.riskScore).toBeGreaterThanOrEqual(65);

    const suddenJump = computeStudentIntegrityScore(
      makeBaseInput({
        totalTyped: 0,
        totalPasted: 0,
        prePassMaxNovelJump: 260,
        snapshotCount: 3,
      }),
    );
    expect(suddenJump.factors.some((f) => f.code === 'server_sudden_jump')).toBe(true);

    const postPassDump = computeStudentIntegrityScore(
      makeBaseInput({
        postPassMaxNovelJump: 240,
        postPassMaxSinglePaste: 240,
      }),
    );
    expect(postPassDump.factors.some((f) => f.code === 'post_pass_novel_paste')).toBe(true);
  });

  it('dampens standalone AST similarity on short canonical CS1 problems when telemetry is clean', () => {
    const shortClean = computeStudentIntegrityScore(
      makeBaseInput({
        maxSimilarity: 100,
        questionMedianAstTokens: 60,
        questionMedianCodeLines: 5,
        totalPasted: 0,
        totalTyped: 140,
      }),
    );
    expect(shortClean.familyScores.similarity).toBe(15);
    expect(shortClean.riskScore).toBeLessThan(15);
    expect(shortClean.nextAction.code).not.toBe('pair_diff');
  });

  it('catches high-confidence clones on long problems and protects server-verified self-copying', () => {
    const longClone = computeStudentIntegrityScore(
      makeBaseInput({
        maxSimilarity: 95.8,
        maxSharedFpCount: 57,
        questionMedianCodeLines: 35,
        totalTyped: 587,
        totalPasted: 0,
        snapshotCount: 92,
        terminalRuns: 0,
        numberAttempts: 1,
      }),
    );
    expect(longClone.factors.some((f) => f.code === 'high_confidence_clone')).toBe(true);
    expect(longClone.riskScore).toBeGreaterThanOrEqual(45);
    expect(longClone.nextAction.code).toBe('pair_diff');

    const selfCopy = computeStudentIntegrityScore(
      makeBaseInput({
        totalTyped: 901,
        totalPasted: 527,
        maxSinglePaste: 203,
        prePassMaxNovelJump: 73,
        selfCopiedJumpChars: 239,
        terminalRuns: 18,
      }),
    );
    expect(selfCopy.riskScore).toBe(0);
    expect(selfCopy.nextAction.code).toBe('kudos');

    const syllabusOnly = computeStudentIntegrityScore(
      makeBaseInput({
        syllabusViolationCount: 1,
      }),
    );
    expect(syllabusOnly.nextAction.code).not.toBe('kudos');

    const lowRiskRefMatch = computeStudentIntegrityScore(
      makeBaseInput({
        solutionSimilarity: 100,
      }),
    );
    expect(lowRiskRefMatch.riskScore).toBeLessThan(15);
    expect(lowRiskRefMatch.nextAction.code).not.toBe('ref_diff');
  });

  it('scores probable_source significantly lower than probable_copier and handles shared_external_source', () => {
    const copier = computeStudentIntegrityScore(
      makeBaseInput({
        maxSimilarity: 97.9,
        maxSharedFpCount: 57,
        questionMedianCodeLines: 35,
        totalTyped: 587,
        totalPasted: 0,
        snapshotCount: 92,
        terminalRuns: 0,
        numberAttempts: 3,
        collusionRole: {
          role: 'probable_copier',
          confidence: 'high',
          peer_user_id: 'src',
          peer_uid: 'src@iust.ac.ir',
          peer_name: 'Source',
          ast_similarity: 97.9,
          containment: 97.9,
          shared_fp_count: 57,
          time_delta_seconds: 122_400,
          authorship_score_self: 16,
          authorship_score_peer: 55,
          copied_by_count: 0,
          reasons_fa: ['ارسال ۱ روز و ۱۰ ساعت دیرتر'],
        },
      }),
    );
    expect(copier.riskScore).toBe(65);
    expect(copier.factors.some((f) => f.code === 'collusion_probable_copier')).toBe(true);
    expect(copier.nextAction.label).toBe('مقایسه با منبع + دفاع شفاهی');

    const source = computeStudentIntegrityScore(
      makeBaseInput({
        maxSimilarity: 97.9,
        maxSharedFpCount: 57,
        questionMedianCodeLines: 35,
        totalTyped: 587,
        totalPasted: 0,
        snapshotCount: 92,
        terminalRuns: 4,
        numberAttempts: 3,
        collusionRole: {
          role: 'probable_source',
          confidence: 'high',
          peer_user_id: 'copier',
          peer_uid: 'copier@iust.ac.ir',
          peer_name: 'Copier',
          ast_similarity: 97.9,
          containment: 97.9,
          shared_fp_count: 57,
          time_delta_seconds: -122_400,
          authorship_score_self: 55,
          authorship_score_peer: 16,
          copied_by_count: 1,
          reasons_fa: ['ارسال ۱ روز و ۱۰ ساعت زودتر'],
        },
      }),
    );
    expect(source.factors.some((f) => f.code === 'high_confidence_clone')).toBe(false);
    expect(source.factors.some((f) => f.code === 'collusion_probable_source')).toBe(true);
    expect(source.riskScore).toBeLessThan(15);
    expect(source.riskScore).toBeLessThan(copier.riskScore);
    expect(source.nextAction.label).toBe('بررسی احتمال اشتراک‌گذاری کد');

    const sharedExt = computeStudentIntegrityScore(
      makeBaseInput({
        maxSimilarity: 94,
        totalTyped: 10,
        totalPasted: 400,
        maxSinglePaste: 400,
        netCodeGrowth: 400,
        collusionRole: {
          role: 'shared_external_source',
          confidence: 'high',
          peer_user_id: 'other',
          peer_uid: 'other@iust.ac.ir',
          peer_name: 'Other',
          ast_similarity: 94,
          containment: 94,
          shared_fp_count: 30,
          time_delta_seconds: 3600,
          authorship_score_self: -20,
          authorship_score_peer: -10,
          copied_by_count: 0,
          reasons_fa: ['هر دو ارسال شواهد Paste حجیم دارند'],
        },
      }),
    );
    expect(sharedExt.factors.some((f) => f.code === 'collusion_shared_external_source')).toBe(true);
    expect(sharedExt.nextAction.label).toBe('بررسی منبع خارجی مشترک / AI');
  });

  it('scores corroborated linear transcription higher than standalone linear and surfaces reclassified self-paste cleanly', () => {
    const standalone = computeStudentIntegrityScore(
      makeBaseInput({
        codeLines: 36,
        totalTyped: 650,
        totalBackspaces: 111,
        totalUndos: 0,
        appendOnlyRatio: 0.96,
        appendOnlyTransitions: 12,
        structuralBacktracks: 0,
        majorDeletes: 0,
        terminalRuns: 2,
        numberAttempts: 3,
        maxSimilarity: 0,
      }),
    );
    expect(standalone.factors.some((f) => f.code === 'linear_transcription_standalone')).toBe(
      true,
    );
    expect(standalone.nextAction.code).toBe('oral_defense');

    const corroborated = computeStudentIntegrityScore(
      makeBaseInput({
        codeLines: 34,
        totalTyped: 587,
        totalBackspaces: 59,
        totalUndos: 0,
        totalPauses5s: 112,
        appendOnlyRatio: 0.98,
        appendOnlyTransitions: 25,
        structuralBacktracks: 0,
        majorDeletes: 0,
        syntaxDebugMismatch: true,
        syntaxRepairSeconds: 1380,
        bijectionConsistency: 0.95,
        sharedFossilCount: 3,
        processDriftFlagged: true,
        maxSimilarity: 97.9,
        maxSharedFpCount: 57,
        questionMedianCodeLines: 35,
        terminalRuns: 0,
        numberAttempts: 3,
      }),
    );
    expect(corroborated.factors.some((f) => f.code === 'linear_transcription')).toBe(true);
    expect(corroborated.riskScore).toBeGreaterThanOrEqual(65);

    const selfReclassified = computeStudentIntegrityScore(
      makeBaseInput({
        totalTyped: 378,
        totalPasted: 0,
        reclassifiedSelfPasteChars: 78,
        snapshotCount: 40,
      }),
    );
    expect(selfReclassified.factors.some((f) => f.code === 'server_reclassified_self_paste')).toBe(
      true,
    );
    expect(selfReclassified.axes.find((a) => a.key === 'telemetry_align')?.score).toBe(100);
  });

  it('scores cohort-relative timing (with activeCodeLen fallback) and linear zero-debug outliers on medium/long problems while aligning axes', () => {
    const fastShortCommentDeleted = computeStudentIntegrityScore(
      makeBaseInput({
        passed: true,
        codeLen: 140,
        activeCodeLen: 140,
        netCodeGrowth: 0,
        activeSolveSeconds: 210,
        cohortSolveStats: {
          count: 20,
          median: 975,
          p10: 270,
          mad: 180,
          medianTypedChars: 437,
          medianSnapshots: 44,
        },
      }),
    );
    expect(fastShortCommentDeleted.factors.some((f) => f.code === 'ultra_fast_active')).toBe(true);

    const mediumLinearOutlier = computeStudentIntegrityScore(
      makeBaseInput({
        passed: true,
        codeLen: 220,
        activeCodeLen: 220,
        netCodeGrowth: 220,
        codeLines: 12,
        totalTyped: 193,
        totalPasted: 0,
        snapshotCount: 16,
        appendOnlyRatio: 1,
        appendOnlyTransitions: 8,
        structuralBacktracks: 0,
        majorDeletes: 0,
        totalUndos: 0,
        terminalRuns: 0,
        numberAttempts: 1,
        activeSolveSeconds: 320,
        questionMedianCodeLines: 12,
        cohortSolveStats: {
          count: 21,
          median: 740,
          p10: 220,
          mad: 150,
          medianTypedChars: 285,
          medianSnapshots: 32,
        },
      }),
    );
    expect(
      mediumLinearOutlier.factors.some((f) => f.code === 'cohort_linear_process_anomaly'),
    ).toBe(true);

    const shortFourLineClean = computeStudentIntegrityScore(
      makeBaseInput({
        passed: true,
        codeLen: 117,
        activeCodeLen: 117,
        netCodeGrowth: 117,
        codeLines: 4,
        totalTyped: 110,
        totalPasted: 0,
        snapshotCount: 9,
        appendOnlyRatio: 1,
        appendOnlyTransitions: 5,
        structuralBacktracks: 0,
        majorDeletes: 0,
        terminalRuns: 0,
        numberAttempts: 1,
        activeSolveSeconds: 182,
        questionMedianCodeLines: 4,
        cohortSolveStats: {
          count: 24,
          median: 343,
          p10: 140,
          mad: 90,
          medianTypedChars: 168,
          medianSnapshots: 16,
        },
      }),
    );
    expect(
      shortFourLineClean.factors.some((f) => f.code === 'cohort_linear_process_anomaly'),
    ).toBe(false);
    expect(shortFourLineClean.axes.find((a) => a.key === 'debug_cycle')?.score).toBeGreaterThanOrEqual(
      75,
    );

    const blindPaste = computeStudentIntegrityScore(
      makeBaseInput({
        passed: true,
        totalTyped: 7,
        totalPasted: 360,
        maxSinglePaste: 360,
        maxBurstPaste60s: 360,
        netCodeGrowth: 334,
        activeCodeLen: 334,
        snapshotCount: 3,
      }),
    );
    expect(blindPaste.axes.find((a) => a.key === 'incremental')?.score).toBeLessThanOrEqual(40);
  });
});
