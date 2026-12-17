import { assert, describe, it } from 'vitest';

import {
  type CraftEligibilityInput,
  evaluateVerifiedCraftEligibility,
  formatCraftReasonForStaff,
  formatCraftReasonForStudent,
} from './craft-eligibility.js';

function baseValidInput(overrides: Partial<CraftEligibilityInput> = {}): CraftEligibilityInput {
  return {
    submissionScore: 1,
    reviewStatus: 'unreviewed',
    riskScore: 10,
    maxSimilarity: 35,
    inMassConvergence: false,
    foreignWatermarkCount: 0,
    syllabusViolationCount: 0,
    scoringPreset: 'standard_homework',
    codeLength: 200,
    netCodeGrowth: 190,
    codeLines: 10,
    totalTyped: 170,
    totalPasted: 0,
    maxSinglePaste: 0,
    snapshotCount: 5,
    unexplainedChars: 10,
    activeSolveSeconds: 45,
    ...overrides,
  };
}

describe('craft-eligibility', () => {
  it('approves genuine gradual VS Code coding on normal and short solutions', () => {
    assert.deepEqual(evaluateVerifiedCraftEligibility(baseValidInput()), {
      craftVerified: true,
      reasonCode: null,
    });

    assert.deepEqual(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          codeLength: 32,
          netCodeGrowth: 32,
          codeLines: 2,
          totalTyped: 20,
          snapshotCount: 2,
          unexplainedChars: 5,
          activeSolveSeconds: 12,
        }),
      ),
      { craftVerified: true, reasonCode: null },
    );
  });

  it('rejects syllabus violations even if a TA manually cleared review flags', () => {
    assert.deepEqual(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          reviewStatus: 'cleared',
          syllabusViolationCount: 1,
        }),
      ),
      { craftVerified: false, reasonCode: 'syllabus_violation' },
    );
  });

  it('rejects suspicious/confirmed/oral_invited reviews and respects cleared override when syllabus is valid', () => {
    assert.deepEqual(
      evaluateVerifiedCraftEligibility(baseValidInput({ reviewStatus: 'suspicious' })),
      { craftVerified: false, reasonCode: 'review_flagged' },
    );
    assert.deepEqual(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          reviewStatus: 'cleared',
          totalTyped: 0,
          totalPasted: 200,
          snapshotCount: 1,
          activeSolveSeconds: 2,
        }),
      ),
      { craftVerified: true, reasonCode: null },
    );
  });

  it('enforces risk threshold, watermarks, high similarity (unless mass convergence), and telemetry columns', () => {
    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ riskScore: 25 })).reasonCode,
      'high_risk',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ foreignWatermarkCount: 1 })).reasonCode,
      'foreign_watermark',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({ maxSimilarity: 90, inMassConvergence: false }),
      ).reasonCode,
      'high_similarity',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({ maxSimilarity: 90, inMassConvergence: true }),
      ).craftVerified,
      true,
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ totalTyped: 40 })).reasonCode,
      'insufficient_typing',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ totalPasted: 65 })).reasonCode,
      'high_paste',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ maxSinglePaste: 60 })).reasonCode,
      'high_paste',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ snapshotCount: 2 })).reasonCode,
      'insufficient_snapshots',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ unexplainedChars: 120 })).reasonCode,
      'insufficient_snapshots',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ activeSolveSeconds: 15 })).reasonCode,
      'too_fast',
    );
  });

  it('skips VS Code telemetry requirements under local_ide_allowed preset while keeping syllabus and risk checks', () => {
    assert.deepEqual(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          scoringPreset: 'local_ide_allowed',
          totalTyped: 0,
          totalPasted: 200,
          snapshotCount: 0,
          activeSolveSeconds: 1,
        }),
      ),
      { craftVerified: true, reasonCode: null },
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          scoringPreset: 'local_ide_allowed',
          syllabusViolationCount: 1,
        }),
      ).reasonCode,
      'syllabus_violation',
    );
  });

  it('provides non-leaky Persian messages for students and concise labels for staff', () => {
    const studentMsg = formatCraftReasonForStudent('high_paste');
    assert.isTrue(studentMsg.includes('Paste'));
    assert.isFalse(/\d{2}/.test(studentMsg));
    assert.equal(formatCraftReasonForStaff('syllabus_violation'), 'رد: سیلابس');
  });
});
