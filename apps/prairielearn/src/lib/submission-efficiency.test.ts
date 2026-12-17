import { assert, describe, it } from 'vitest';

import {
  computeCleanCodeScoreBreakdown,
  computeCourseEfficiencyBundleFromRows,
  computeDistributionHistogram,
  computeTieFairPercentile,
  evaluateCodeCraft,
  formatMemoryKb,
  formatRuntimeMs,
  isMemorySpreadMeaningful,
  isSpeedSpreadMeaningful,
} from './submission-efficiency.js';

describe('submission-efficiency', () => {
  it('computes tie-fair percentiles without collapsing ties to 0%', () => {
    assert.equal(computeTieFairPercentile(5, [5, 5, 10, 15]), 75);
    assert.equal(computeTieFairPercentile(2, [5, 8, 12, 15]), 99);
    assert.equal(computeTieFairPercentile(20, [5, 8, 12, 15]), 1);
  });

  it('formats runtime (ms/s) and memory (KB/MB) cleanly', () => {
    assert.equal(formatRuntimeMs(0.246), '0.25 ms');
    assert.equal(formatRuntimeMs(158.4), '158 ms');
    assert.equal(formatRuntimeMs(1450), '1.45 s');
    assert.equal(formatMemoryKb(24), '24 KB');
    assert.equal(formatMemoryKb(2048), '2.0 MB');
  });

  it('evaluates AST code craft quality and anti-code-golf style penalty accurately', () => {
    assert.equal(
      evaluateCodeCraft({
        sloc: 12,
        cyclomaticComplexity: 3,
        maxNestingDepth: 2,
        stylePenalty: 0,
      }).craftQuality,
      'excellent',
    );
    assert.equal(
      evaluateCodeCraft({
        sloc: 3,
        cyclomaticComplexity: 2,
        maxNestingDepth: 1,
        stylePenalty: 6,
      }).craftQuality,
      'good',
    );
    assert.equal(
      evaluateCodeCraft({
        sloc: 3,
        cyclomaticComplexity: 2,
        maxNestingDepth: 1,
        stylePenalty: 12,
      }).craftQuality,
      'refactor',
    );
    assert.equal(
      evaluateCodeCraft({ sloc: 25, cyclomaticComplexity: 6, maxNestingDepth: 4 }).craftQuality,
      'refactor',
    );
  });

  it('detects meaningful spread vs baseline noise floor and buckets histograms', () => {
    assert.isFalse(isSpeedSpreadMeaningful([0.18, 0.21, 0.24], 2));
    assert.isTrue(isSpeedSpreadMeaningful([0.5, 4.2, 8.0], 2));
    assert.isFalse(isMemorySpreadMeaningful([8, 10, 14], 2));
    assert.isTrue(isMemorySpreadMeaningful([12, 24, 96], 2));

    const bins = computeDistributionHistogram(2.5, [0.5, 1.0, 2.5, 5.0, 10.0, 12.0], formatRuntimeMs);
    assert.equal(bins.length, 6);
    assert.equal(
      bins.reduce((sum, b) => sum + b.count, 0),
      6,
    );
    assert.equal(
      bins.filter((b) => b.isUserBin).length,
      1,
    );
  });

  it('awards speed, memory, and clean crowns while enforcing noise floor, metrics_version isolation, and style_penalty', () => {
    const baseTime = new Date('2026-12-10T10:00:00Z');
    const bundle = computeCourseEfficiencyBundleFromRows([
      {
        assessment_question_id: '1',
        submission_id: '101',
        user_id: '10',
        display_name: 'Student A',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 4.5,
        peak_memory_kb: 20480,
        sloc: 14,
        cyclomatic_complexity: 4,
        max_nesting_depth: 2,
        metrics_version: 2,
        style_penalty: 0,
        created_at: baseTime,
        has_clean_kudos: false,
      },
      {
        assessment_question_id: '1',
        submission_id: '102',
        user_id: '20',
        display_name: 'Student B',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 8.0,
        peak_memory_kb: 512,
        sloc: 20,
        cyclomatic_complexity: 6,
        max_nesting_depth: 3,
        metrics_version: 2,
        style_penalty: 0,
        created_at: baseTime,
        has_clean_kudos: false,
      },
      {
        assessment_question_id: '1',
        submission_id: '103',
        user_id: '30',
        display_name: 'Student C',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 12.0,
        peak_memory_kb: 22000,
        sloc: 10,
        cyclomatic_complexity: 2,
        max_nesting_depth: 1,
        metrics_version: 2,
        style_penalty: 0,
        created_at: baseTime,
        has_clean_kudos: true,
      },
      {
        // Legacy v1 submission with low numeric memory/runtime shouldn't pollute v2 speed/memory winners
        assessment_question_id: '1',
        submission_id: '104',
        user_id: '40',
        display_name: 'Legacy User',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 0.5,
        peak_memory_kb: 10,
        sloc: 3,
        cyclomatic_complexity: 1,
        max_nesting_depth: 1,
        metrics_version: 1,
        style_penalty: 12,
        created_at: baseTime,
        has_clean_kudos: false,
      },
      {
        // Trivial uniform question below noise floor (no speed/memory crowns awarded)
        assessment_question_id: '3',
        submission_id: '301',
        user_id: '10',
        display_name: 'Student A',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 0.18,
        peak_memory_kb: 8,
        sloc: 3,
        cyclomatic_complexity: 1,
        max_nesting_depth: 1,
        metrics_version: 2,
        style_penalty: 12,
        created_at: baseTime,
        has_clean_kudos: false,
      },
      {
        assessment_question_id: '3',
        submission_id: '302',
        user_id: '20',
        display_name: 'Student B',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 0.21,
        peak_memory_kb: 10,
        sloc: 6,
        cyclomatic_complexity: 2,
        max_nesting_depth: 1,
        metrics_version: 2,
        style_penalty: 0,
        created_at: baseTime,
        has_clean_kudos: false,
      },
      {
        assessment_question_id: '3',
        submission_id: '303',
        user_id: '30',
        display_name: 'Student C',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 0.24,
        peak_memory_kb: 12,
        sloc: 5,
        cyclomatic_complexity: 2,
        max_nesting_depth: 1,
        metrics_version: 2,
        style_penalty: 0,
        created_at: baseTime,
        has_clean_kudos: false,
      },
      {
        assessment_question_id: '2',
        submission_id: '201',
        user_id: '10',
        display_name: 'Student A',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 1.0,
        peak_memory_kb: 12000,
        sloc: 5,
        cyclomatic_complexity: 1,
        max_nesting_depth: 1,
        metrics_version: 2,
        style_penalty: 0,
        created_at: baseTime,
        has_clean_kudos: false,
      },
    ]);

    assert.equal(bundle.crownsByAqId['1']?.speedCrown?.userId, '10');
    assert.equal(bundle.crownsByAqId['1']?.speedCrown?.metricLabel, '4.50 ms');
    assert.equal(bundle.crownsByAqId['1']?.memoryCrown?.userId, '20');
    assert.equal(bundle.crownsByAqId['1']?.memoryCrown?.metricLabel, '512 KB');
    assert.equal(bundle.crownsByAqId['1']?.cleanCrown?.userId, '30');

    // Trivial uniform question 3 suppresses speed/memory crowns and denies golfed user 10 clean crown
    assert.isNull(bundle.crownsByAqId['3']?.speedCrown);
    assert.isNull(bundle.crownsByAqId['3']?.memoryCrown);
    assert.equal(bundle.crownsByAqId['3']?.cleanCrown?.userId, '20');

    assert.isUndefined(bundle.crownsByAqId['2']);
  });

  it('computes clean code score breakdown and gates crowns by Verified Craft & syllabus compliance', () => {
    const breakdown = computeCleanCodeScoreBreakdown({
      cyclomaticComplexity: 2,
      maxNestingDepth: 1,
      sloc: 18,
      stylePenalty: 1,
      hasCleanKudos: true,
    });
    assert.deepEqual(breakdown, {
      ccTerm: 6,
      nestingTerm: 2,
      slocTerm: 1,
      stylePenaltyTerm: 2,
      kudosBonus: 10,
      totalScore: 1,
    });

    const baseTime = new Date('2026-12-17T10:00:00Z');
    const gatedBundle = computeCourseEfficiencyBundleFromRows([
      // User 10 is fastest/cleanest overall, but craft_verified = false -> must NOT win crowns
      {
        assessment_question_id: '5',
        submission_id: '501',
        user_id: '10',
        question_id: '50',
        display_name: 'Student Fast Unverified',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 1.0,
        peak_memory_kb: 100,
        sloc: 6,
        cyclomatic_complexity: 1,
        max_nesting_depth: 0,
        metrics_version: 2,
        style_penalty: 0,
        created_at: baseTime,
        require_verified_craft_for_crowns: true,
        craft_verified: false,
        has_clean_kudos: false,
      },
      // User 20 first violated syllabus with fast for_loop (502), then submitted compliant slower solution (503)
      {
        assessment_question_id: '5',
        submission_id: '502',
        user_id: '20',
        question_id: '50',
        display_name: 'Student B',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 2.0,
        peak_memory_kb: 200,
        sloc: 5,
        cyclomatic_complexity: 2,
        max_nesting_depth: 1,
        metrics_version: 2,
        style_penalty: 0,
        detected_constructs: [{ code: 'for_loop', line: 2 }],
        disallowed_constructs_json: ['for_loop'],
        created_at: baseTime,
        require_verified_craft_for_crowns: true,
        craft_verified: true,
        has_clean_kudos: false,
      },
      {
        assessment_question_id: '5',
        submission_id: '503',
        user_id: '20',
        question_id: '50',
        display_name: 'Student B',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 8.5,
        peak_memory_kb: 240,
        sloc: 7,
        cyclomatic_complexity: 2,
        max_nesting_depth: 1,
        metrics_version: 2,
        style_penalty: 0,
        detected_constructs: [],
        disallowed_constructs_json: ['for_loop'],
        created_at: new Date(baseTime.getTime() + 1000),
        require_verified_craft_for_crowns: true,
        craft_verified: true,
        has_clean_kudos: false,
      },
      {
        assessment_question_id: '5',
        submission_id: '504',
        user_id: '30',
        question_id: '50',
        display_name: 'Student C',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 14.0,
        peak_memory_kb: 320,
        sloc: 12,
        cyclomatic_complexity: 4,
        max_nesting_depth: 2,
        metrics_version: 2,
        style_penalty: 0,
        disallowed_constructs_json: ['for_loop'],
        created_at: baseTime,
        require_verified_craft_for_crowns: true,
        craft_verified: true,
        has_clean_kudos: false,
      },
      {
        assessment_question_id: '5',
        submission_id: '505',
        user_id: '40',
        question_id: '50',
        display_name: 'Student D',
        avatar_preset: 'initials',
        avatar_color: 'cobalt',
        avatar_version: null,
        runtime_ms: 20.0,
        peak_memory_kb: 400,
        sloc: 15,
        cyclomatic_complexity: 5,
        max_nesting_depth: 2,
        metrics_version: 2,
        style_penalty: 0,
        disallowed_constructs_json: ['for_loop'],
        created_at: baseTime,
        require_verified_craft_for_crowns: true,
        craft_verified: true,
        has_clean_kudos: false,
      },
    ]);

    // Student B's compliant submission 503 wins (not unverified User 10, and not User 20's violating 502)
    assert.equal(gatedBundle.crownsByAqId['5']?.speedCrown?.userId, '20');
    assert.equal(gatedBundle.crownsByAqId['5']?.speedCrown?.metricLabel, '8.50 ms');
    assert.equal(gatedBundle.crownsByAqId['5']?.memoryCrown?.userId, '20');
    assert.equal(gatedBundle.crownsByAqId['5']?.cleanCrown?.userId, '20');
  });
});
