import { describe, expect, it } from 'vitest';

import {
  computePatientZeroByCluster,
  detectCanaryFreeAiClusters,
  extractAllPythonFiles,
} from './collusion-heuristics.js';

describe('extractAllPythonFiles', () => {
  it('orders vscode_solution.py first, respects graded files, and skips empty files', () => {
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
    const files = extractAllPythonFiles(
      [
        { name: 'empty.py', contents: b64('   \n') },
        { name: 'helper.py', contents: b64('def h(): return 1\n') },
        { name: 'vscode_solution.py', contents: b64('import helper\nprint(helper.h())\n') },
      ],
      ['helper.py'],
    );
    expect(files.map((f) => f.name)).toEqual(['vscode_solution.py', 'helper.py']);
  });
});

describe('computePatientZeroByCluster', () => {
  it('caps snapshot bonus so 80 idle snapshots on a copier do not beat the true author', () => {
    const pairs = [
      {
        question_id: '10',
        cluster_id: 1,
        user_id_a: '1',
        uid_a: 'author@iust.ac.ir',
        name_a: 'Author',
        submission_id_a: '100',
        submitted_at_a: '2026-12-01T10:00:00Z',
        user_id_b: '2',
        uid_b: 'copier@iust.ac.ir',
        name_b: 'Copier',
        submission_id_b: '200',
        submitted_at_b: '2026-12-01T14:00:00Z',
        review_status: 'unreviewed' as const,
      },
    ];
    const signals = [
      {
        question_id: '10',
        user_id: '1',
        uid: 'author@iust.ac.ir',
        snapshot_count: 10,
        total_pasted_chars: 0,
        total_typed_chars: 420,
        terminal_runs: 4,
        unexplained_chars: 0,
        foreign_watermark_uids: [],
        process_metrics_json: { total_backspaces: 40 },
      },
      {
        question_id: '10',
        user_id: '2',
        uid: 'copier@iust.ac.ir',
        snapshot_count: 80,
        total_pasted_chars: 350,
        total_typed_chars: 20,
        terminal_runs: 0,
        unexplained_chars: 0,
        foreign_watermark_uids: [],
        process_metrics_json: {},
      },
    ];

    const pz = computePatientZeroByCluster(pairs, signals);
    expect(pz['10:1'].user_id).toBe('1');
    expect(pz['10:1'].confidence).toBe('high');
  });

  it('uses foreign watermark provenance as strong authorship evidence and ignores suppressed pairs', () => {
    const pairs = [
      {
        question_id: '10',
        cluster_id: 1,
        user_id_a: '1',
        uid_a: 'owner@iust.ac.ir',
        name_a: 'Owner',
        submission_id_a: '200',
        submitted_at_a: '2026-12-01T12:00:00Z',
        user_id_b: '2',
        uid_b: 'receiver@iust.ac.ir',
        name_b: 'Receiver',
        submission_id_b: '190',
        submitted_at_b: '2026-12-01T11:55:00Z',
        review_status: 'unreviewed' as const,
      },
      {
        question_id: '10',
        cluster_id: 2,
        user_id_a: '3',
        uid_a: 'a@iust.ac.ir',
        name_a: 'A',
        submission_id_a: '300',
        user_id_b: '4',
        uid_b: 'b@iust.ac.ir',
        name_b: 'B',
        submission_id_b: '301',
        review_status: 'cleared' as const,
        is_suppressed: true,
      },
    ];
    const signals = [
      {
        question_id: '10',
        user_id: '1',
        uid: 'owner@iust.ac.ir',
        snapshot_count: 4,
        total_pasted_chars: 0,
        total_typed_chars: 300,
        terminal_runs: 2,
        unexplained_chars: 0,
        foreign_watermark_uids: [],
        process_metrics_json: {},
      },
      {
        question_id: '10',
        user_id: '2',
        uid: 'receiver@iust.ac.ir',
        snapshot_count: 5,
        total_pasted_chars: 0,
        total_typed_chars: 300,
        terminal_runs: 2,
        unexplained_chars: 0,
        foreign_watermark_uids: ['owner@iust.ac.ir'],
        process_metrics_json: {},
      },
    ];

    const pz = computePatientZeroByCluster(pairs, signals);
    expect(pz['10:1'].user_id).toBe('1');
    expect(pz['10:1'].confidence).toBe('high');
    expect(pz['10:2']).toBeUndefined();
  });
});

describe('detectCanaryFreeAiClusters', () => {
  it('flags dispersed clusters with high AI signals, PEP8 >= 0.9, and no shared bug', () => {
    const pairs = [
      {
        question_id: '10',
        cluster_id: 1,
        user_id_a: '1',
        uid_a: 'a',
        name_a: 'A',
        submission_id_a: '1',
        user_id_b: '2',
        uid_b: 'b',
        name_b: 'B',
        submission_id_b: '2',
        review_status: 'unreviewed' as const,
        shared_bug_signal: false,
        time_gap_seconds: 14_400,
      },
    ];
    const signals = [
      {
        question_id: '10',
        user_id: '1',
        uid: 'a',
        snapshot_count: 2,
        total_pasted_chars: 0,
        total_typed_chars: 0,
        terminal_runs: 0,
        unexplained_chars: 0,
        foreign_watermark_uids: [],
        process_metrics_json: {},
        ai_signals_json: [{ code: 'type_hints' }, { code: 'docstring' }],
        stylometry_json: { pep8_spacing_ratio: 0.98 },
      },
      {
        question_id: '10',
        user_id: '2',
        uid: 'b',
        snapshot_count: 2,
        total_pasted_chars: 0,
        total_typed_chars: 0,
        terminal_runs: 0,
        unexplained_chars: 0,
        foreign_watermark_uids: [],
        process_metrics_json: {},
        ai_signals_json: [{ code: 'type_hints' }, { code: 'main_guard' }],
        stylometry_json: { pep8_spacing_ratio: 1.0 },
      },
    ];

    const hints = detectCanaryFreeAiClusters(pairs, signals);
    expect(hints['10:1']).toBe(true);
  });
});
