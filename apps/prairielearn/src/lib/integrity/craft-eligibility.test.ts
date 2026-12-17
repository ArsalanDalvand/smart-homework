import { assert, describe, it } from 'vitest';

import {
  type CraftEligibilityInput,
  evaluateVerifiedCraftEligibility,
  formatCraftReasonForStaff,
  formatCraftReasonForStudent,
  getCraftGuidanceForStudent,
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

  it('decouples standalone AST similarity from craft badges while rejecting corroborated risk and telemetry violations', () => {
    // High AST similarity alone on a clean gradual session must still approve the student
    assert.deepEqual(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          riskScore: 45,
          maxSimilarity: 100,
          inMassConvergence: false,
          familyScores: { similarity: 45, process: 0, ai_style: 0, timing: 0 },
        }),
      ),
      { craftVerified: true, reasonCode: null },
    );

    // Corroborated high similarity + non-trivial process/AI/timing anomaly must reject
    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          riskScore: 55,
          maxSimilarity: 95,
          inMassConvergence: false,
          familyScores: { similarity: 35, process: 15, ai_style: 0, timing: 0 },
        }),
      ).reasonCode,
      'corroborated_risk',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          maxSimilarity: 95,
          inMassConvergence: true,
          familyScores: { similarity: 35, process: 15, ai_style: 0, timing: 0 },
        }),
      ).craftVerified,
      true,
    );

    // Starter comments must never inflate typing quotas (regression for HW1 template length bug)
    assert.deepEqual(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          codeLength: 350,
          netCodeGrowth: 135,
          totalTyped: 105,
          totalPasted: 0,
          snapshotCount: 7,
          activeSolveSeconds: 190,
        }),
      ),
      { craftVerified: true, reasonCode: null },
    );

    // IME / virtual keyboard fallback: zero typed chars but substantial genuine backspaces + incremental snapshots
    assert.deepEqual(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          codeLength: 213,
          netCodeGrowth: 120,
          totalTyped: 0,
          totalPasted: 0,
          totalBackspaces: 270,
          snapshotCount: 20,
          maxSnapshotJump: 20,
          activeSolveSeconds: 520,
        }),
      ),
      { craftVerified: true, reasonCode: null },
    );

    // Small snippets alongside high typing pass, while >=60 single paste or >30% total paste fail
    assert.deepEqual(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          codeLength: 430,
          netCodeGrowth: 211,
          totalTyped: 315,
          totalPasted: 86,
          maxSinglePaste: 46,
          snapshotCount: 59,
          activeSolveSeconds: 1620,
        }),
      ),
      { craftVerified: true, reasonCode: null },
    );

    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          codeLength: 550,
          netCodeGrowth: 366,
          totalTyped: 901,
          totalPasted: 527,
          maxSinglePaste: 203,
          snapshotCount: 59,
          selfCopyVerifiedClean: true,
        }),
      ).craftVerified,
      true,
    );

    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ foreignWatermarkCount: 1 })).reasonCode,
      'foreign_watermark',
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
      evaluateVerifiedCraftEligibility(baseValidInput({ postPassNovelDump: true })).reasonCode,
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
      evaluateVerifiedCraftEligibility(
        baseValidInput({ familyScores: { process: 24, similarity: 0, ai_style: 0, timing: 0 } }),
      ).reasonCode,
      'process_risk',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(baseValidInput({ activeSolveSeconds: 15 })).reasonCode,
      'too_fast',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          riskScore: 65,
          maxSimilarity: 97.9,
          collusionRole: 'probable_copier',
          collusionConfidence: 'high',
          isHighConfidenceClone: true,
        }),
      ).reasonCode,
      'corroborated_risk',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          riskScore: 10,
          maxSimilarity: 97.9,
          collusionRole: 'probable_source',
          collusionConfidence: 'high',
        }),
      ).craftVerified,
      true,
    );

    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          linearTranscriptionTier: 'corroborated_transcription',
          familyScores: { process: 18, similarity: 0, ai_style: 0, timing: 0 },
        }),
      ).reasonCode,
      'process_risk',
    );
    assert.equal(
      evaluateVerifiedCraftEligibility(
        baseValidInput({
          linearTranscriptionTier: 'standalone_linear',
          familyScores: { process: 10, similarity: 0, ai_style: 0, timing: 0 },
        }),
      ).craftVerified,
      true,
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

  it('provides non-leaky tiered Persian guidance without similarity or watermark terms', () => {
    const reasons = [
      'unsolved',
      'syllabus_violation',
      'review_flagged',
      'foreign_watermark',
      'process_risk',
      'corroborated_risk',
      'high_risk',
      'high_similarity',
      'insufficient_typing',
      'high_paste',
      'insufficient_snapshots',
      'too_fast',
    ];
    for (const code of reasons) {
      const g = getCraftGuidanceForStudent(code);
      assert.isFalse(g.summaryFa.includes('تشابه'));
      assert.isFalse(g.summaryFa.includes('AST'));
      assert.isFalse(g.summaryFa.includes('واترمارک'));
      assert.isFalse(/\b(?:20|25|30|35|40|55|60|85|90|100|180)\b/.test(g.summaryFa));
    }

    const pasteMsg = formatCraftReasonForStudent('high_paste');
    assert.isTrue(pasteMsg.includes('Paste'));
    assert.equal(getCraftGuidanceForStudent('review_flagged').tone, 'info');
    assert.isNull(getCraftGuidanceForStudent('review_flagged').actionFa);
    assert.equal(getCraftGuidanceForStudent('high_paste').tone, 'warning');
    assert.isNotNull(getCraftGuidanceForStudent('high_paste').actionFa);
    assert.equal(formatCraftReasonForStaff('syllabus_violation'), 'رد: سیلابس');
    assert.equal(formatCraftReasonForStaff('corroborated_risk'), 'رد: ریسک ترکیبی');
    assert.equal(formatCraftReasonForStaff('process_risk'), 'رد: روند غیرطبیعی');
  });

  it('uses activeCodeLen when starter comment deletion zeros netCodeGrowth and allows trivial self-line pastes cleanly', () => {
    const res = evaluateVerifiedCraftEligibility(
      baseValidInput({
        codeLength: 136,
        activeCodeLen: 136,
        netCodeGrowth: 0,
        codeLines: 4,
        totalTyped: 77,
        totalPasted: 56,
        maxSinglePaste: 28,
        maxBurstPaste60s: 56,
        prePassMaxNovelJump: 31,
        snapshotCount: 8,
        activeSolveSeconds: 67,
        familyScores: { process: 0, similarity: 15, ai_style: 0, timing: 0 },
      }),
    );
    assert.deepEqual(res, { craftVerified: true, reasonCode: null });
  });
});
