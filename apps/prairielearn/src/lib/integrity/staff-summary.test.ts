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

  it('produces clear asymmetric TA summaries for probable_copier, probable_source, and shared_external_source', () => {
    const copierSummary = buildStaffCaseSummary({
      riskScore: 65,
      submissionScore: 1,
      craftVerified: false,
      craftIneligibleReason: 'corroborated_risk',
      totalTypedChars: 587,
      totalPastedChars: 0,
      maxSinglePasteChars: 0,
      snapshotCount: 92,
      terminalRuns: 0,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 2035,
      maxSimilarity: 97.9,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 35,
      collusionPeerNameResolved: 'علیرضا شمسی نژاد',
      processMetrics: {
        pre_pass_max_novel_jump: 206,
        collusion_role: {
          role: 'probable_copier',
          confidence: 'high',
          peer_user_id: 'src1',
          ast_similarity: 97.9,
          containment: 97.9,
          shared_fp_count: 57,
          time_delta_seconds: 122_400,
          authorship_score_self: 16,
          authorship_score_peer: 55,
          copied_by_count: 0,
          reasons_fa: ['ارسال ۱ روز و ۱۰ ساعت دیرتر', 'جهش ناگهانی ۲۰۶ کاراکتری پیش از قبولی'],
        },
      },
    });
    assert.equal(copierSummary.collusionRoleSummary?.role, 'probable_copier');
    assert.isTrue(copierSummary.headlineFa.includes('کپی یا رونویسی'));
    assert.isTrue(copierSummary.headlineFa.includes('علیرضا شمسی نژاد'));

    const sourceSummary = buildStaffCaseSummary({
      riskScore: 59,
      submissionScore: 1,
      craftVerified: false,
      craftIneligibleReason: 'high_paste',
      totalTypedChars: 1198,
      totalPastedChars: 340,
      maxSinglePasteChars: 62,
      snapshotCount: 127,
      terminalRuns: 7,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 3080,
      maxSimilarity: 97.9,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 35,
      collusionPeerNameResolved: 'علی افضلی محمد آبادی',
      processMetrics: {
        post_pass_novel_dump: true,
        post_pass_max_single_paste: 166,
        post_pass_max_novel_jump: 279,
        collusion_role: {
          role: 'probable_source',
          confidence: 'high',
          peer_user_id: 'cop1',
          ast_similarity: 97.9,
          containment: 97.9,
          shared_fp_count: 57,
          time_delta_seconds: -122_400,
          authorship_score_self: 55,
          authorship_score_peer: 16,
          copied_by_count: 1,
          reasons_fa: ['ارسال ۱ روز و ۱۰ ساعت زودتر', '۱۲۷ اسنپ‌شات و ۷ اجرای ترمینال'],
        },
      },
    });
    assert.equal(sourceSummary.collusionRoleSummary?.role, 'probable_source');
    assert.isTrue(sourceSummary.headlineFa.includes('نویسنده و منبع اولیه'));
    assert.isTrue(sourceSummary.headlineFa.includes('پس از قبولی'));

    const sharedExtSummary = buildStaffCaseSummary({
      riskScore: 72,
      submissionScore: 1,
      craftVerified: false,
      craftIneligibleReason: 'high_paste',
      totalTypedChars: 20,
      totalPastedChars: 420,
      maxSinglePasteChars: 420,
      snapshotCount: 3,
      terminalRuns: 0,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 40,
      maxSimilarity: 94,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 22,
      collusionPeerNameResolved: 'هم‌کلاسی تست',
      processMetrics: {
        collusion_role: {
          role: 'shared_external_source',
          confidence: 'high',
          peer_user_id: 'p2',
          ast_similarity: 94,
          containment: 95,
          shared_fp_count: 30,
          time_delta_seconds: -3600,
          authorship_score_self: -20,
          authorship_score_peer: -25,
          copied_by_count: 0,
          reasons_fa: ['هر دو ارسال شواهد Paste حجیم یا منبع خارجی/AI دارند'],
        },
      },
    });
    assert.equal(sharedExtSummary.collusionRoleSummary?.role, 'shared_external_source');
    assert.isTrue(sharedExtSummary.headlineFa.includes('منبع خارجی یا AI مشترک'));

    const standaloneLinearSummary = buildStaffCaseSummary({
      riskScore: 12,
      submissionScore: 1,
      craftVerified: true,
      craftIneligibleReason: null,
      totalTypedChars: 650,
      totalPastedChars: 0,
      maxSinglePasteChars: 0,
      snapshotCount: 75,
      terminalRuns: 2,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 1200,
      maxSimilarity: 0,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 36,
      processMetrics: {
        linear_transcription_tier: 'standalone_linear',
        structural_backtracks: 0,
        major_deletes: 0,
      },
    });
    assert.isTrue(standaloneLinearSummary.headlineFa.includes('دو احتمال'));
    assert.isTrue(standaloneLinearSummary.whatToCheckSteps.some((s) => s.includes('روی کاغذ')));
    assert.equal(standaloneLinearSummary.telemetrySummary.linearTranscriptionTier, 'standalone_linear');

    const cohortFastLinearSummary = buildStaffCaseSummary({
      riskScore: 29,
      submissionScore: 1,
      craftVerified: false,
      craftIneligibleReason: 'process_risk',
      totalTypedChars: 163,
      totalPastedChars: 0,
      maxSinglePasteChars: 0,
      snapshotCount: 10,
      terminalRuns: 0,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 190,
      maxSimilarity: 0,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 12,
      factorCodes: ['cohort_linear_process_anomaly', 'ultra_fast_active'],
      processMetrics: {
        structural_backtracks: 0,
        major_deletes: 0,
      },
    });
    assert.isTrue(cohortFastLinearSummary.headlineFa.includes('سرعت حل بسیار بالاتر'));
    assert.isFalse(cohortFastLinearSummary.headlineFa.includes('عادی و تدریجی'));
    assert.isTrue(cohortFastLinearSummary.headlineFa.includes('دو احتمال'));

    const selfReclassFastSummary = buildStaffCaseSummary({
      riskScore: 30,
      submissionScore: 1,
      craftVerified: true,
      craftIneligibleReason: null,
      totalTypedChars: 77,
      totalPastedChars: 0,
      maxSinglePasteChars: 0,
      snapshotCount: 8,
      terminalRuns: 0,
      terminalSuspiciousCmds: 0,
      unexplainedChars: 0,
      activeSolveSeconds: 67,
      maxSimilarity: 100,
      solutionSimilarity: 0,
      aiCanarySimilarity: 0,
      crossTermSimilarity: 0,
      foreignWatermarkUids: [],
      codeLines: 4,
      factorCodes: ['ast_similarity_very_high', 'ultra_fast_active'],
      processMetrics: {
        reclassified_self_paste_chars: 56,
      },
    });
    assert.isTrue(selfReclassFastSummary.headlineFa.includes('تکرار/جابه‌جایی کد خود دانشجو'));
    assert.isTrue(selfReclassFastSummary.headlineFa.includes('سریع‌تر از میانه کلاس'));
  });
});
