import { assert, describe, it } from 'vitest';

import {
  computeCourseEfficiencyBundleFromRows,
  computeTieFairPercentile,
  evaluateCodeCraft,
} from './submission-efficiency.js';

describe('submission-efficiency', () => {
  it('computes tie-fair percentiles without collapsing ties to 0%', () => {
    assert.equal(computeTieFairPercentile(5, [5, 5, 10, 15]), 75);
    assert.equal(computeTieFairPercentile(2, [5, 8, 12, 15]), 99);
    assert.equal(computeTieFairPercentile(20, [5, 8, 12, 15]), 1);
  });

  it('evaluates AST code craft quality and hints accurately', () => {
    assert.equal(
      evaluateCodeCraft({ sloc: 12, cyclomaticComplexity: 3, maxNestingDepth: 2 }).craftQuality,
      'excellent',
    );
    assert.equal(
      evaluateCodeCraft({ sloc: 25, cyclomaticComplexity: 6, maxNestingDepth: 4 }).craftQuality,
      'refactor',
    );
  });

  it('awards speed, memory, and clean crowns when >= 3 solvers exist and ignores small cohorts', () => {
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
        peak_memory_kb: 18432,
        sloc: 20,
        cyclomatic_complexity: 6,
        max_nesting_depth: 3,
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
        created_at: baseTime,
        has_clean_kudos: true,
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
        created_at: baseTime,
        has_clean_kudos: false,
      },
    ]);

    assert.equal(bundle.crownsByAqId['1']?.speedCrown?.userId, '10');
    assert.equal(bundle.crownsByAqId['1']?.memoryCrown?.userId, '20');
    assert.equal(bundle.crownsByAqId['1']?.cleanCrown?.userId, '30');
    assert.isUndefined(bundle.crownsByAqId['2']);
  });
});
