import { assert, describe, it } from 'vitest';

import { buildStaffCaseSummary } from './staff-summary.js';

describe('staff-summary', () => {
  it('explains near-total blind paste in plain Persian with replay + oral defense steps', () => {
    const summary = buildStaffCaseSummary({
      riskScore: 80,
      submissionScore: 1,
      craftVerified: false,
      craftIneligibleReason: 'high_paste',
      totalTypedChars: 7,
      totalPastedChars: 360,
      maxSinglePasteChars: 360,
      snapshotCount: 3,
      terminalRuns: 1,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 35,
      maxSimilarity: 0,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 10,
      factorCodes: ['large_paste', 'high_paste_ratio', 'near_total_blind_paste'],
      processMetrics: { pre_pass_max_novel_jump: 272 },
    });

    assert.isTrue(summary.headlineFa.includes('تقریباً کل کد قبل از قبولی یکجا Paste شده'));
    assert.isTrue(summary.whatToCheckSteps.some((s) => s.includes('بازپخش')));
    assert.isTrue(summary.whatToCheckSteps.some((s) => s.includes('دفاع شفاهی')));
  });

  it('highlights deep clone on long questions even when pasted_chars is zero', () => {
    const summary = buildStaffCaseSummary({
      riskScore: 50,
      submissionScore: 1,
      craftVerified: true,
      craftIneligibleReason: null,
      totalTypedChars: 587,
      totalPastedChars: 0,
      maxSinglePasteChars: 0,
      snapshotCount: 92,
      terminalRuns: 0,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 2035,
      maxSimilarity: 95.8,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 35,
      factorCodes: ['ast_similarity_very_high', 'high_confidence_clone'],
      matchedPeers: [
        {
          pairId: '99',
          peerName: 'علیرضا شمسی نژاد',
          astSimilarity: 95.8,
          containment: 97.9,
          sharedFpCount: 57,
          timeGapSeconds: 217_000,
        },
      ],
    });

    assert.isNotNull(summary.topPeer);
    assert.equal(summary.topPeer.peerName, 'علیرضا شمسی نژاد');
    assert.isTrue(summary.headlineFa.includes('شباهت ساختاری عمیق'));
    assert.isTrue(summary.headlineFa.includes('رونویسی دستی'));
  });

  it('explains self-copy client mismatch and short-problem clean matches accurately', () => {
    const selfCopy = buildStaffCaseSummary({
      riskScore: 0,
      submissionScore: 1,
      craftVerified: true,
      craftIneligibleReason: null,
      totalTypedChars: 901,
      totalPastedChars: 527,
      maxSinglePasteChars: 203,
      snapshotCount: 59,
      terminalRuns: 18,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 1510,
      maxSimilarity: 50.3,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 14,
      processMetrics: { pre_pass_max_novel_jump: 73, self_copy_verified_clean: true },
    });
    assert.isTrue(selfCopy.headlineFa.includes('کپی کد خودش'));

    const shortClean = buildStaffCaseSummary({
      riskScore: 15,
      submissionScore: 1,
      craftVerified: true,
      craftIneligibleReason: null,
      totalTypedChars: 177,
      totalPastedChars: 0,
      maxSinglePasteChars: 0,
      snapshotCount: 10,
      terminalRuns: 3,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 375,
      maxSimilarity: 100,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 5,
      matchedPeers: [
        {
          pairId: '12',
          peerName: 'مرجان میرزازاده',
          astSimilarity: 100,
          containment: 100,
          sharedFpCount: 10,
          timeGapSeconds: 50_000,
        },
      ],
    });
    assert.isTrue(shortClean.headlineFa.includes('سوال کوتاه'));
    assert.isTrue(shortClean.verdictGuideFa.includes('طبیعی'));
  });
});
