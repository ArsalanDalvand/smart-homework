import { assert, describe, it } from 'vitest';

import { computeInlineCharDiff, computeLineDiff } from './line-diff.js';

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

  it('marks relocated identical lines as moved_from and moved_to and computes inline char diff', () => {
    const prev = [
      'a = 1',
      'if c == 1:',
      '    print("A")',
      'elif c == 2:',
      '    print("B")',
      'else:',
      '    print("C")',
    ].join('\n');
    const next = [
      'a = 1',
      'elif c == 2:',
      '    print("B")',
      'if c == 1:',
      '    print("A")',
      'else:',
      '    print("C")',
    ].join('\n');

    const diff = computeLineDiff(prev, next);
    assert.isTrue(diff.some((d) => d.kind === 'moved_from' && d.text.includes('if c == 1:')));
    assert.isTrue(diff.some((d) => d.kind === 'moved_to' && d.text.includes('if c == 1:')));

    const inline = computeInlineCharDiff('b = [d:]', 'b = e[d+1:]');
    if (!inline) throw new Error('expected inline diff');
    assert.equal(inline.oldSegs.map((s) => s.text).join(''), 'b = [d:]');
    assert.equal(inline.newSegs.map((s) => s.text).join(''), 'b = e[d+1:]');
    assert.isTrue(inline.newSegs.some((s) => s.changed && s.text.includes('e[d+1')));
  });
});
