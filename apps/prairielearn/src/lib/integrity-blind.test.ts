import { assert, describe, it } from 'vitest';

import { buildDeterministicBlindMap, escapeCsvCellSafe } from './integrity-blind.shared.js';

describe('integrity-blind.shared', () => {
  it('builds a deterministic BigInt-sorted blind map independent of input order', () => {
    const m1 = buildDeterministicBlindMap(['100', '2', '25', '2']);
    const m2 = buildDeterministicBlindMap(['25', '100', '2']);
    assert.deepEqual(Array.from(m1.entries()), Array.from(m2.entries()));
    assert.equal(m1.get('2'), 'دانشجو #۰۱');
    assert.equal(m1.get('25'), 'دانشجو #۰۲');
    assert.equal(m1.get('100'), 'دانشجو #۰۳');
  });

  it('neutralizes spreadsheet formula injection payloads in CSV cells', () => {
    assert.equal(escapeCsvCellSafe('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
    assert.equal(escapeCsvCellSafe('+1+1'), '"\'+1+1"');
    assert.equal(escapeCsvCellSafe('-2+3'), '"\'-2+3"');
    assert.equal(escapeCsvCellSafe('@SUM(1,2)'), '"\'@SUM(1,2)"');
    assert.equal(escapeCsvCellSafe('\t=1'), '"\'\t=1"');
    assert.equal(escapeCsvCellSafe('Normal, "Student"'), '"Normal, ""Student"""');
  });
});
