export interface DiffLine {
  kind: 'context' | 'added' | 'removed' | 'moved_from' | 'moved_to';
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

export interface InlineCharSegment {
  text: string;
  changed: boolean;
  offset: number;
}

export interface InlineCharDiff {
  oldSegs: InlineCharSegment[];
  newSegs: InlineCharSegment[];
}

/**
 * Computes character-level middle span differences for a pair of modified lines
 * that share a meaningful prefix/suffix, or returns null if mostly unrelated.
 */
export function computeInlineCharDiff(oldText: string, newText: string): InlineCharDiff | null {
  if (oldText === newText || oldText.length === 0 || newText.length === 0) return null;
  const minLen = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < minLen && oldText[prefix] === newText[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const shared = prefix + suffix;
  if (shared < Math.max(4, Math.ceil(minLen * 0.45))) {
    return null;
  }

  const buildSegs = (str: string): InlineCharSegment[] => {
    const segs: InlineCharSegment[] = [];
    if (prefix > 0) segs.push({ text: str.slice(0, prefix), changed: false, offset: 0 });
    const midEnd = str.length - suffix;
    if (midEnd > prefix) segs.push({ text: str.slice(prefix, midEnd), changed: true, offset: prefix });
    if (suffix > 0) segs.push({ text: str.slice(midEnd), changed: false, offset: midEnd });
    return segs;
  };

  return {
    oldSegs: buildSegs(oldText),
    newSegs: buildSegs(newText),
  };
}

const MAX_LCS_CELLS = 160_000; // 400 x 400 fast DP cap

/**
 * Computes an accurate line-by-line diff between `prevCode` and `nextCode`
 * using prefix/suffix trimming + LCS DP, with a safe linear fallback for very large files.
 */
export function computeLineDiff(prevCode: string, nextCode: string): DiffLine[] {
  const prevLines = prevCode.length === 0 ? [] : prevCode.split(/\r\n|\r|\n/);
  const nextLines = nextCode.length === 0 ? [] : nextCode.split(/\r\n|\r|\n/);

  let start = 0;
  const minLen = Math.min(prevLines.length, nextLines.length);
  while (start < minLen && prevLines[start] === nextLines[start]) {
    start += 1;
  }

  let endPrev = prevLines.length;
  let endNext = nextLines.length;
  while (endPrev > start && endNext > start && prevLines[endPrev - 1] === nextLines[endNext - 1]) {
    endPrev -= 1;
    endNext -= 1;
  }

  const out: DiffLine[] = [];

  for (let i = 0; i < start; i += 1) {
    out.push({
      kind: 'context',
      text: nextLines[i],
      oldLineNo: i + 1,
      newLineNo: i + 1,
    });
  }

  const a = prevLines.slice(start, endPrev);
  const b = nextLines.slice(start, endNext);
  const m = a.length;
  const n = b.length;

  if (m === 0) {
    for (let j = 0; j < n; j += 1) {
      out.push({
        kind: 'added',
        text: b[j],
        oldLineNo: null,
        newLineNo: start + j + 1,
      });
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i += 1) {
      out.push({
        kind: 'removed',
        text: a[i],
        oldLineNo: start + i + 1,
        newLineNo: null,
      });
    }
  } else if (m * n > MAX_LCS_CELLS) {
    // Safe O(m + n) fallback for unusually large files
    for (let i = 0; i < m; i += 1) {
      out.push({
        kind: 'removed',
        text: a[i],
        oldLineNo: start + i + 1,
        newLineNo: null,
      });
    }
    for (let j = 0; j < n; j += 1) {
      out.push({
        kind: 'added',
        text: b[j],
        oldLineNo: null,
        newLineNo: start + j + 1,
      });
    }
  } else {
    const cols = n + 1;
    const dp = new Int32Array((m + 1) * cols);

    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (a[i] === b[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        out.push({
          kind: 'context',
          text: b[j],
          oldLineNo: start + i + 1,
          newLineNo: start + j + 1,
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        out.push({
          kind: 'removed',
          text: a[i],
          oldLineNo: start + i + 1,
          newLineNo: null,
        });
        i += 1;
      } else {
        out.push({
          kind: 'added',
          text: b[j],
          oldLineNo: null,
          newLineNo: start + j + 1,
        });
        j += 1;
      }
    }
    while (i < m) {
      out.push({
        kind: 'removed',
        text: a[i],
        oldLineNo: start + i + 1,
        newLineNo: null,
      });
      i += 1;
    }
    while (j < n) {
      out.push({
        kind: 'added',
        text: b[j],
        oldLineNo: null,
        newLineNo: start + j + 1,
      });
      j += 1;
    }
  }

  for (let k = 0; k < prevLines.length - endPrev; k += 1) {
    out.push({
      kind: 'context',
      text: nextLines[endNext + k],
      oldLineNo: endPrev + k + 1,
      newLineNo: endNext + k + 1,
    });
  }

  // Pair 1-to-1 moved non-empty lines so relocated student code renders as moved instead of added/removed.
  const addedIndicesByTrim = new Map<string, number[]>();
  for (let idx = 0; idx < out.length; idx += 1) {
    if (out[idx].kind !== 'added') continue;
    const trimmed = out[idx].text.trim();
    if (trimmed.length < 3) continue;
    const arr = addedIndicesByTrim.get(trimmed) ?? [];
    arr.push(idx);
    addedIndicesByTrim.set(trimmed, arr);
  }
  const addCursorByTrim = new Map<string, number>();
  for (let idx = 0; idx < out.length; idx += 1) {
    if (out[idx].kind !== 'removed') continue;
    const trimmed = out[idx].text.trim();
    const targets = addedIndicesByTrim.get(trimmed);
    if (!targets || targets.length === 0) continue;
    const used = addCursorByTrim.get(trimmed) ?? 0;
    if (used < targets.length) {
      out[idx].kind = 'moved_from';
      out[targets[used]].kind = 'moved_to';
      addCursorByTrim.set(trimmed, used + 1);
    }
  }

  return out;
}
