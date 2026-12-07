import { assert, describe, it } from 'vitest';

import { computeLineDiff } from './line-diff.js';

describe('computeLineDiff', () => {
  it('highlights only an inserted top line without marking shifted lines as changed', () => {
    const prev = ['x = int(input())', 'y = x * 2', 'print(y)'].join('\n');
    const next = ['import math', 'x = int(input())', 'y = x * 2', 'print(y)'].join('\n');

    const diff = computeLineDiff(prev, next);
    assert.deepEqual(
      diff.map((d) => [d.kind, d.text]),
      [
        ['added', 'import math'],
        ['context', 'x = int(input())'],
        ['context', 'y = x * 2'],
        ['context', 'print(y)'],
      ],
    );
  });

  it('captures removed and replaced lines accurately', () => {
    const prev = ['a = 1', 'b = 2', 'c = 3'].join('\n');
    const next = ['a = 1', 'b = 20', 'd = 4'].join('\n');

    const diff = computeLineDiff(prev, next);
    const removed = diff.filter((d) => d.kind === 'removed').map((d) => d.text);
    const added = diff.filter((d) => d.kind === 'added').map((d) => d.text);
    const context = diff.filter((d) => d.kind === 'context').map((d) => d.text);

    assert.deepEqual(context, ['a = 1']);
    assert.deepEqual(removed, ['b = 2', 'c = 3']);
    assert.deepEqual(added, ['b = 20', 'd = 4']);
  });
});
