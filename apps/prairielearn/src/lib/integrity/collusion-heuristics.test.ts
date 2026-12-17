import { describe, expect, it } from 'vitest';

import {
  type CollusionPairInput,
  type CollusionSignalInput,
  computePatientZeroByCluster,
  detectCanaryFreeAiClusters,
  extractAllPythonFiles,
  formatCollusionTimeGapFa,
  inferCollusionRoles,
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

function makeSignal(overrides: Partial<CollusionSignalInput> = {}): CollusionSignalInput {
  return {
    question_id: '40',
    user_id: 'u1',
    uid: 'u1@iust.ac.ir',
    name: 'Student 1',
    matched_submitted_at_ms: Date.parse('2026-12-15T10:00:00Z'),
    first_best_submitted_at_ms: Date.parse('2026-12-15T10:00:00Z'),
    snapshot_count: 40,
    total_pasted_chars: 0,
    max_single_paste_chars: 0,
    max_burst_paste_60s: 0,
    total_typed_chars: 400,
    total_backspaces: 60,
    total_undos: 2,
    terminal_runs: 3,
    unexplained_chars: 0,
    pre_pass_max_novel_jump: 40,
    append_only_ratio: 0.6,
    net_code_growth: 350,
    ai_canary_similarity: 0,
    solution_similarity: 0,
    foreign_watermark_uids: [],
    self_copy_verified_clean: false,
    ...overrides,
  };
}

describe('formatCollusionTimeGapFa', () => {
  it('formats seconds, minutes, hours, and days cleanly in Persian', () => {
    expect(formatCollusionTimeGapFa(42)).toBe('۴۲ ثانیه');
    expect(formatCollusionTimeGapFa(600)).toBe('۱۰ دقیقه');
    expect(formatCollusionTimeGapFa(5400)).toBe('۱ ساعت و ۳۰ دقیقه');
    expect(formatCollusionTimeGapFa(122_400)).toBe('۱ روز و ۱۰ ساعت');
  });
});

describe('inferCollusionRoles', () => {
  const medAst = new Map<string, number | null>([['40', 180]]);
  const medLines = new Map<string, number | null>([['40', 22]]);

  it('classifies an earlier clean author vs a much later copier with a pre-pass novel jump', () => {
    const pairs: CollusionPairInput[] = [
      {
        question_id: '40',
        user_id_a: 'src',
        user_id_b: 'copier',
        ast_similarity: 97.9,
        containment: 98.5,
        shared_fp_count: 57,
      },
    ];
    const signals: CollusionSignalInput[] = [
      makeSignal({
        user_id: 'src',
        uid: 'src@iust.ac.ir',
        name: 'Source Student',
        matched_submitted_at_ms: Date.parse('2026-12-15T05:00:00Z'),
        snapshot_count: 120,
        terminal_runs: 7,
        pre_pass_max_novel_jump: 0,
      }),
      makeSignal({
        user_id: 'copier',
        uid: 'copier@iust.ac.ir',
        name: 'Copier Student',
        matched_submitted_at_ms: Date.parse('2026-12-16T15:00:00Z'),
        snapshot_count: 45,
        terminal_runs: 0,
        pre_pass_max_novel_jump: 206,
      }),
    ];

    const roles = inferCollusionRoles({
      pairs,
      signals,
      medianAstTokensByQuestion: medAst,
      medianCodeLinesByQuestion: medLines,
    });

    const srcRole = roles.get('40:src');
    const copierRole = roles.get('40:copier');
    expect(srcRole?.role).toBe('probable_source');
    expect(srcRole?.confidence).toBe('high');
    expect(srcRole?.copied_by_count).toBe(1);
    expect(srcRole?.time_delta_seconds).toBeLessThan(0);

    expect(copierRole?.role).toBe('probable_copier');
    expect(copierRole?.confidence).toBe('high');
    expect(copierRole?.peer_user_id).toBe('src');
    expect(copierRole?.time_delta_seconds).toBeGreaterThan(0);
    expect(copierRole?.reasons_fa.some((r) => r.includes('جهش ناگهانی'))).toBe(true);
  });

  it('uses watermark ownership even when timestamps are reversed', () => {
    const pairs: CollusionPairInput[] = [
      {
        question_id: '40',
        user_id_a: 'owner',
        user_id_b: 'carrier',
        ast_similarity: 82,
        containment: 90,
        shared_fp_count: 20,
      },
    ];
    const signals: CollusionSignalInput[] = [
      makeSignal({
        user_id: 'owner',
        uid: 'owner@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-15T12:00:00Z'),
      }),
      makeSignal({
        user_id: 'carrier',
        uid: 'carrier@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-15T11:50:00Z'),
        foreign_watermark_uids: ['owner@iust.ac.ir'],
      }),
    ];

    const roles = inferCollusionRoles({
      pairs,
      signals,
      medianAstTokensByQuestion: medAst,
      medianCodeLinesByQuestion: medLines,
    });
    expect(roles.get('40:owner')?.role).toBe('probable_source');
    expect(roles.get('40:owner')?.confidence).toBe('high');
    expect(roles.get('40:carrier')?.role).toBe('probable_copier');
    expect(roles.get('40:carrier')?.confidence).toBe('high');
  });

  it('flags both students as shared_external_source when both blind-pasted', () => {
    const pairs: CollusionPairInput[] = [
      {
        question_id: '40',
        user_id_a: 'p1',
        user_id_b: 'p2',
        ast_similarity: 94,
        containment: 96,
        shared_fp_count: 35,
      },
    ];
    const signals: CollusionSignalInput[] = [
      makeSignal({
        user_id: 'p1',
        uid: 'p1@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-15T08:00:00Z'),
        total_typed_chars: 10,
        total_pasted_chars: 500,
        max_single_paste_chars: 500,
      }),
      makeSignal({
        user_id: 'p2',
        uid: 'p2@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-16T08:00:00Z'),
        total_typed_chars: 15,
        total_pasted_chars: 480,
        max_single_paste_chars: 480,
      }),
    ];

    const roles = inferCollusionRoles({
      pairs,
      signals,
      medianAstTokensByQuestion: medAst,
      medianCodeLinesByQuestion: medLines,
    });
    expect(roles.get('40:p1')?.role).toBe('shared_external_source');
    expect(roles.get('40:p2')?.role).toBe('shared_external_source');
  });

  it('skips short canonical questions unless watermark exists', () => {
    const pairs: CollusionPairInput[] = [
      {
        question_id: 'shortq',
        user_id_a: 's1',
        user_id_b: 's2',
        ast_similarity: 100,
        containment: 100,
        shared_fp_count: 10,
      },
    ];
    const signals: CollusionSignalInput[] = [
      makeSignal({
        question_id: 'shortq',
        user_id: 's1',
        uid: 's1@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-15T08:00:00Z'),
      }),
      makeSignal({
        question_id: 'shortq',
        user_id: 's2',
        uid: 's2@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-16T10:00:00Z'),
      }),
    ];

    const roles = inferCollusionRoles({
      pairs,
      signals,
      medianAstTokensByQuestion: new Map([['shortq', 50]]),
      medianCodeLinesByQuestion: new Map([['shortq', 6]]),
    });
    expect(roles.size).toBe(0);
  });

  it('handles chain copying A -> B -> C and near-simultaneous ambiguous pairs', () => {
    const pairs: CollusionPairInput[] = [
      {
        question_id: '40',
        user_id_a: 'A',
        user_id_b: 'B',
        ast_similarity: 96,
        containment: 98,
        shared_fp_count: 40,
      },
      {
        question_id: '40',
        user_id_a: 'B',
        user_id_b: 'C',
        ast_similarity: 95,
        containment: 97,
        shared_fp_count: 38,
      },
      {
        question_id: '41',
        user_id_a: 'X',
        user_id_b: 'Y',
        ast_similarity: 92,
        containment: 94,
        shared_fp_count: 30,
      },
    ];
    const signals: CollusionSignalInput[] = [
      makeSignal({
        user_id: 'A',
        uid: 'a@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-15T08:00:00Z'),
        snapshot_count: 90,
        terminal_runs: 5,
      }),
      makeSignal({
        user_id: 'B',
        uid: 'b@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-16T08:00:00Z'),
        snapshot_count: 15,
        terminal_runs: 0,
        pre_pass_max_novel_jump: 220,
      }),
      makeSignal({
        user_id: 'C',
        uid: 'c@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-17T08:00:00Z'),
        snapshot_count: 6,
        terminal_runs: 0,
        pre_pass_max_novel_jump: 240,
      }),
      makeSignal({
        question_id: '41',
        user_id: 'X',
        uid: 'x@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-15T10:00:00Z'),
      }),
      makeSignal({
        question_id: '41',
        user_id: 'Y',
        uid: 'y@iust.ac.ir',
        matched_submitted_at_ms: Date.parse('2026-12-15T10:02:00Z'),
      }),
    ];

    const roles = inferCollusionRoles({
      pairs,
      signals,
      medianAstTokensByQuestion: new Map([
        ['40', 200],
        ['41', 200],
      ]),
      medianCodeLinesByQuestion: new Map([
        ['40', 25],
        ['41', 25],
      ]),
    });

    expect(roles.get('40:A')?.role).toBe('probable_source');
    expect(roles.get('40:B')?.role).toBe('probable_copier');
    expect(roles.get('40:C')?.role).toBe('probable_copier');
    expect(roles.get('41:X')?.role).toBe('ambiguous');
    expect(roles.get('41:Y')?.role).toBe('ambiguous');
  });
});
