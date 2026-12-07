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
});
