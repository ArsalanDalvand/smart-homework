import { describe, expect, it } from 'vitest';

import { aggregateBaselineProfiles, computeStylometryDrift } from './stylometry-drift.js';

describe('stylometry-drift', () => {
  it('treats lowercase_word and snake_case as compatible and requires >= 2 baseline samples', () => {
    const profiles = aggregateBaselineProfiles([
      {
        user_id: '1',
        stylometry_json: {
          var_count: 5,
          avg_var_len: 5.5,
          naming_style: 'lowercase_word',
          comment_lines: 0,
          comment_lang: 'none',
          pep8_spacing_ratio: 0.85,
          quote_style: 'single',
          ast_node_count: 40,
        },
      },
      {
        user_id: '1',
        stylometry_json: {
          var_count: 6,
          avg_var_len: 6.0,
          naming_style: 'snake_case',
          comment_lines: 0,
          comment_lang: 'none',
          pep8_spacing_ratio: 0.88,
          quote_style: 'single',
          ast_node_count: 50,
        },
      },
    ]);

    const res = computeStylometryDrift({
      current: {
        var_count: 5,
        avg_var_len: 6.2,
        naming_style: 'snake_case',
        comment_lines: 0,
        comment_lang: 'none',
        pep8_spacing_ratio: 0.9,
        quote_style: 'single',
        ast_node_count: 45,
      },
      baseline: profiles.get('1'),
      source: 'in_class_baseline',
      currentAttempts: 2,
      passed: true,
      netCodeGrowth: 180,
    });
    expect(res.driftScore).toBe(0);
    expect(res.capabilityJump).toBe(false);
  });

  it('detects sudden PEP8 + English comment + naming jump and capability jump', () => {
    const profiles = aggregateBaselineProfiles([
      {
        user_id: '2',
        stylometry_json: {
          var_count: 5,
          avg_var_len: 1.8,
          naming_style: 'single_char',
          comment_lines: 0,
          comment_lang: 'none',
          pep8_spacing_ratio: 0.25,
          quote_style: 'single',
          ast_node_count: 35,
        },
        process_metrics_json: { number_attempts: 6 },
      },
      {
        user_id: '2',
        stylometry_json: {
          var_count: 5,
          avg_var_len: 2.0,
          naming_style: 'single_char',
          comment_lines: 0,
          comment_lang: 'none',
          pep8_spacing_ratio: 0.35,
          quote_style: 'single',
          ast_node_count: 40,
        },
        process_metrics_json: { number_attempts: 5 },
      },
    ]);

    const res = computeStylometryDrift({
      current: {
        var_count: 6,
        avg_var_len: 9.2,
        naming_style: 'camelCase',
        comment_lines: 4,
        comment_lang: 'en',
        pep8_spacing_ratio: 1.0,
        quote_style: 'double',
        ast_node_count: 85,
      },
      baseline: profiles.get('2'),
      source: 'in_class_baseline',
      currentAttempts: 1,
      passed: true,
      netCodeGrowth: 240,
    });
    expect(res.driftScore).toBeGreaterThanOrEqual(75);
    expect(res.capabilityJump).toBe(true);
    expect(res.details.length).toBeGreaterThanOrEqual(3);
  });
});
