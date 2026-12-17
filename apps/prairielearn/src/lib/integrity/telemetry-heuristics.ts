/**
 * Pure, testable helpers for workspace snapshot normalization, physical telemetry clamping,
 * append-only snapshot detection, burst paste detection, and linear transcription heuristics.
 */

export function normalizeSnapshotFileName(raw: string): string {
  const unified = raw.replaceAll('\\', '/').trim();
  const segments: string[] = [];
  for (const part of unified.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments.join('/') || 'unknown';
}

export interface ActivityBatchCounts {
  typed_chars: number;
  backspace_count: number;
  undo_count: number;
  cursor_nav_count: number;
  pause_count_5s: number;
  focus_loss_count?: number;
  blur_typing_cycles?: number;
  active_seconds: number;
}

/**
 * Clamps client-reported activity batch counts to physically plausible bounds
 * for the elapsed server-side window so DevTools spoofing cannot inflate typing stats.
 */
export function clampTelemetryBatch(
  input: ActivityBatchCounts,
  elapsedSec: number,
): ActivityBatchCounts {
  const safeSec = Math.max(15, Math.min(180, elapsedSec));
  return {
    typed_chars: Math.max(0, Math.min(input.typed_chars, Math.ceil(safeSec * 25))),
    backspace_count: Math.max(0, Math.min(input.backspace_count, Math.ceil(safeSec * 15))),
    undo_count: Math.max(0, Math.min(input.undo_count, Math.ceil(safeSec * 10))),
    cursor_nav_count: Math.max(0, Math.min(input.cursor_nav_count, Math.ceil(safeSec * 15))),
    pause_count_5s: Math.max(0, Math.min(input.pause_count_5s, Math.floor(safeSec / 5))),
    focus_loss_count: Math.max(0, Math.min(input.focus_loss_count ?? 0, Math.ceil(safeSec / 3))),
    blur_typing_cycles: Math.max(
      0,
      Math.min(input.blur_typing_cycles ?? 0, Math.ceil(safeSec / 5)),
    ),
    active_seconds: Math.max(0, Math.min(input.active_seconds, Math.ceil(safeSec) + 5)),
  };
}

/**
 * Strips any Python comment tail (`# ...`) outside balanced string literals, plus any unclosed
 * trailing quote tail containing `#` (e.g. a student typing mid-line at offset 0 before `# ...`).
 */
export function stripPythonInlineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let unclosedQuoteHashIdx = -1;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote !== null) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '#' && unclosedQuoteHashIdx === -1) {
        unclosedQuoteHashIdx = i;
      } else if (ch === quote) {
        quote = null;
        unclosedQuoteHashIdx = -1;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }

  if (quote !== null && unclosedQuoteHashIdx !== -1) {
    return line.slice(0, unclosedQuoteHashIdx);
  }
  return line;
}

/**
 * Extracts trimmed non-comment code lines so inline or trailing starter comments pushed down
 * by top-of-file typing never break append-only monotonicity checks.
 */
export function extractActiveCodeLines(content: string): string[] {
  return content
    .split(/\r\n|\r|\n/)
    .map((ln) => stripPythonInlineComment(ln).trim())
    .filter((ln) => ln.length > 0);
}

function longestCommonPrefixLen(a: string[], b: string[]): number {
  const minLen = Math.min(a.length, b.length);
  let k = 0;
  while (k < minLen && a[k] === b[k]) {
    k += 1;
  }
  return k;
}

/**
 * Measures what fraction of growth transitions in ordered snapshots are strictly append-only
 * across active code lines (all code lines before the previous bottom active line stay intact).
 */
export function computeAppendOnlyRatio(orderedContents: string[]): {
  ratio: number;
  transitions: number;
} {
  let transitions = 0;
  let appendOnly = 0;

  for (let i = 1; i < orderedContents.length; i += 1) {
    const prevLines = extractActiveCodeLines(orderedContents[i - 1]);
    const nextLines = extractActiveCodeLines(orderedContents[i]);
    const prevLen = prevLines.reduce((sum, l) => sum + l.length, 0);
    const nextLen = nextLines.reduce((sum, l) => sum + l.length, 0);
    if (nextLen <= prevLen + 6 || prevLen < 15) continue;

    transitions += 1;
    const checkCount = Math.max(1, prevLines.length - 1);
    const prefixLen = longestCommonPrefixLen(prevLines, nextLines);
    if (nextLines.length >= prevLines.length && prefixLen >= checkCount) {
      appendOnly += 1;
    }
  }

  return {
    ratio: transitions > 0 ? Math.round((appendOnly / transitions) * 100) / 100 : 0,
    transitions,
  };
}

/**
 * Computes maximum cumulative external pasted characters within any 60-second sliding window
 * to detect chunked / line-by-line pasting.
 */
export function computeMaxBurstPaste60s(
  events: { pasted_chars: number; created_at_ms: number }[],
): number {
  if (events.length === 0) return 0;
  const sorted = [...events].sort((a, b) => a.created_at_ms - b.created_at_ms);
  let left = 0;
  let windowSum = 0;
  let maxSum = 0;

  for (let right = 0; right < sorted.length; right += 1) {
    windowSum += sorted[right].pasted_chars;
    while (sorted[right].created_at_ms - sorted[left].created_at_ms > 60_000) {
      windowSum -= sorted[left].pasted_chars;
      left += 1;
    }
    if (windowSum > maxSum) maxSum = windowSum;
  }
  return maxSum;
}

export interface SnapshotEntry {
  content: string;
  createdAtMs: number;
  isSubmit?: boolean;
}

export interface SnapshotEvolutionResult {
  prePassMaxNovelJump: number;
  postPassMaxNovelJump: number;
  selfCopiedJumpChars: number;
}

function normalizeCodeLines(content: string): string[] {
  return content
    .split(/\r\n|\r|\n/)
    .map((ln) => stripPythonInlineComment(ln).trim())
    .filter((ln) => ln.length >= 2);
}

function computePrefixSuffixOverlap(a: string, b: string): number {
  const minLen = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < minLen && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (prefix + suffix < minLen && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    suffix += 1;
  }
  return prefix + suffix;
}

function computeLineNovelty(
  line: string,
  refSet: Set<string>,
  refArr: string[],
): { novelChars: number; matchedChars: number } {
  if (refSet.has(line)) {
    return { novelChars: 0, matchedChars: line.length };
  }
  let bestMatched = 0;
  let bestRefLen = 0;
  const limit = Math.min(refArr.length, 120);
  for (let i = refArr.length - limit; i < refArr.length; i += 1) {
    const ref = refArr[i];
    let matched = 0;
    if (line.includes(ref)) {
      matched = ref.length;
    } else if (ref.includes(line)) {
      matched = line.length;
    } else {
      matched = computePrefixSuffixOverlap(line, ref);
    }
    if (matched > bestMatched) {
      bestMatched = matched;
      bestRefLen = ref.length;
      if (bestMatched >= line.length) break;
    }
  }
  const minMeaningful = Math.max(6, Math.ceil(Math.min(line.length, bestRefLen) * 0.45));
  if (bestMatched >= minMeaningful) {
    return {
      novelChars: Math.max(0, line.length - bestMatched),
      matchedChars: bestMatched,
    };
  }
  return { novelChars: line.length, matchedChars: 0 };
}

function compareSnapshotNovelty(
  prevArr: string[],
  prevSet: Set<string>,
  seenArr: string[],
  seenSet: Set<string>,
  nextArr: string[],
): {
  novelChars: number;
  selfChars: number;
  matchedExistingChars: number;
  novelPreviewLines: string[];
} {
  let novelChars = 0;
  let selfChars = 0;
  let matchedExistingChars = 0;
  const novelPreviewLines: string[] = [];

  for (const line of nextArr) {
    if (prevSet.has(line)) {
      matchedExistingChars += line.length;
      continue;
    }
    if (seenSet.has(line)) {
      selfChars += line.length;
      matchedExistingChars += line.length;
      continue;
    }
    const againstPrev = computeLineNovelty(line, prevSet, prevArr);
    const againstSeen = computeLineNovelty(line, seenSet, seenArr);
    const bestMatched = Math.max(againstPrev.matchedChars, againstSeen.matchedChars);
    const lineNovel = Math.max(0, line.length - bestMatched);
    novelChars += lineNovel;
    if (bestMatched >= 8) {
      selfChars += bestMatched;
      matchedExistingChars += bestMatched;
    }
    if (lineNovel >= 6 && novelPreviewLines.length < 4) {
      novelPreviewLines.push(line);
    }
  }

  return { novelChars, selfChars, matchedExistingChars, novelPreviewLines };
}

/**
 * Tracks novel line additions vs lines previously edited or seen in the student's own
 * snapshot history, using in-line similarity matching so small prefix edits across existing
 * lines never inflate into false full-line jumps.
 */
export function analyzeSnapshotEvolution(
  orderedSnapshots: SnapshotEntry[],
  firstPassAtMs: number | null,
): SnapshotEvolutionResult {
  if (orderedSnapshots.length < 2) {
    return { prePassMaxNovelJump: 0, postPassMaxNovelJump: 0, selfCopiedJumpChars: 0 };
  }

  const seenSet = new Set<string>(normalizeCodeLines(orderedSnapshots[0].content));
  const seenArr: string[] = [...seenSet];
  let prePassMaxNovelJump = 0;
  let postPassMaxNovelJump = 0;
  let selfCopiedJumpChars = 0;

  for (let i = 1; i < orderedSnapshots.length; i += 1) {
    const prevArr = normalizeCodeLines(orderedSnapshots[i - 1].content);
    const prevSet = new Set<string>(prevArr);
    const nextArr = normalizeCodeLines(orderedSnapshots[i].content);

    const { novelChars, selfChars } = compareSnapshotNovelty(
      prevArr,
      prevSet,
      seenArr,
      seenSet,
      nextArr,
    );

    for (const line of nextArr) {
      if (!seenSet.has(line)) {
        seenSet.add(line);
        seenArr.push(line);
        if (seenArr.length > 350) seenArr.shift();
      }
    }

    if (selfChars >= 30) {
      selfCopiedJumpChars += selfChars;
    }

    const isPostPass =
      firstPassAtMs !== null && orderedSnapshots[i].createdAtMs > firstPassAtMs + 5_000;
    if (isPostPass) {
      if (novelChars > postPassMaxNovelJump) postPassMaxNovelJump = novelChars;
    } else if (novelChars > prePassMaxNovelJump) {
      prePassMaxNovelJump = novelChars;
    }
  }

  return { prePassMaxNovelJump, postPassMaxNovelJump, selfCopiedJumpChars };
}

export type PasteVerificationStatus =
  | 'verified_external'
  | 'self_move_or_duplicate'
  | 'no_file_effect'
  | 'unverified_partial';

export interface PasteEventForVerification {
  id: string;
  pastedChars: number;
  createdAtMs: number;
  sourceArea: string;
}

export interface PasteEventVerdict {
  id: string;
  pastedChars: number;
  effectiveExternalChars: number;
  createdAtMs: number;
  sourceArea: string;
  status: PasteVerificationStatus;
  windowNovelChars: number;
  windowNetCharDelta: number;
  matchedSnapshotIndex: number | null;
  addedPreview: string | null;
}

export interface PasteVerificationSummary {
  verifiedPrePassTotalPasted: number;
  verifiedPrePassMaxSinglePaste: number;
  verifiedPrePassBurst60s: number;
  verifiedPostPassTotalPasted: number;
  verifiedPostPassMaxSinglePaste: number;
  reclassifiedSelfPasteChars: number;
  verdicts: PasteEventVerdict[];
}

/**
 * Correlates client-side external paste events against server-side disk snapshots in temporal
 * burst clusters so internal line moves, self-code duplication, and no-op pastes are separated
 * from real external code insertions.
 */
export function verifyPasteEventsAgainstSnapshots(
  orderedSnapshots: SnapshotEntry[],
  pasteEvents: PasteEventForVerification[],
  firstPassAtMs: number | null,
): PasteVerificationSummary {
  const editorPastes = pasteEvents
    .filter((e) => e.sourceArea !== 'terminal' && e.pastedChars > 0)
    .sort((a, b) => a.createdAtMs - b.createdAtMs);

  const buildSummary = (verdicts: PasteEventVerdict[]): PasteVerificationSummary => {
    let preTotal = 0;
    let preMax = 0;
    let postTotal = 0;
    let postMax = 0;
    let reclassified = 0;
    const preBurstInputs: { pasted_chars: number; created_at_ms: number }[] = [];

    for (const v of verdicts) {
      reclassified += Math.max(0, v.pastedChars - v.effectiveExternalChars);
      const isPostPass = firstPassAtMs !== null && v.createdAtMs > firstPassAtMs + 5_000;
      if (isPostPass) {
        postTotal += v.effectiveExternalChars;
        if (v.effectiveExternalChars > postMax) postMax = v.effectiveExternalChars;
      } else {
        preTotal += v.effectiveExternalChars;
        if (v.effectiveExternalChars > preMax) preMax = v.effectiveExternalChars;
        if (v.effectiveExternalChars > 0) {
          preBurstInputs.push({
            pasted_chars: v.effectiveExternalChars,
            created_at_ms: v.createdAtMs,
          });
        }
      }
    }

    return {
      verifiedPrePassTotalPasted: preTotal,
      verifiedPrePassMaxSinglePaste: preMax,
      verifiedPrePassBurst60s: computeMaxBurstPaste60s(preBurstInputs),
      verifiedPostPassTotalPasted: postTotal,
      verifiedPostPassMaxSinglePaste: postMax,
      reclassifiedSelfPasteChars: reclassified,
      verdicts,
    };
  };

  if (editorPastes.length === 0) {
    return buildSummary([]);
  }

  // Without >= 2 snapshots, preserve raw paste figures so single-snapshot blind dumps are never downgraded.
  if (orderedSnapshots.length < 2) {
    return buildSummary(
      editorPastes.map((ev) => ({
        id: ev.id,
        pastedChars: ev.pastedChars,
        effectiveExternalChars: ev.pastedChars,
        createdAtMs: ev.createdAtMs,
        sourceArea: ev.sourceArea,
        status: 'verified_external' as const,
        windowNovelChars: ev.pastedChars,
        windowNetCharDelta: 0,
        matchedSnapshotIndex: orderedSnapshots.length === 1 ? 0 : null,
        addedPreview: null,
      })),
    );
  }

  // Cluster pastes within 45s so chunked external pastes are checked against combined snapshot evolution.
  const clusters: PasteEventForVerification[][] = [];
  for (const ev of editorPastes) {
    const prevCluster = clusters.at(-1);
    if (
      prevCluster !== undefined &&
      ev.createdAtMs - prevCluster[prevCluster.length - 1].createdAtMs <= 45_000
    ) {
      prevCluster.push(ev);
    } else {
      clusters.push([ev]);
    }
  }

  const verdicts: PasteEventVerdict[] = [];

  for (const cluster of clusters) {
    const startMs = cluster[0].createdAtMs;
    const endMs = cluster[cluster.length - 1].createdAtMs;
    const totalClusterPasted = cluster.reduce((s, e) => s + e.pastedChars, 0);

    let beforeIdx: number | null = null;
    for (let k = 0; k < orderedSnapshots.length; k += 1) {
      if (orderedSnapshots[k].createdAtMs <= startMs - 2_000) {
        beforeIdx = k;
      } else {
        break;
      }
    }

    const searchStart = beforeIdx !== null ? beforeIdx + 1 : 0;
    const candidateIndices: number[] = [];
    for (let k = searchStart; k < orderedSnapshots.length; k += 1) {
      const ts = orderedSnapshots[k].createdAtMs;
      if (ts >= startMs - 2_000 && ts <= endMs + 45_000) {
        candidateIndices.push(k);
      } else if (ts > endMs + 45_000) {
        break;
      }
    }

    if (candidateIndices.length === 0) {
      for (let k = searchStart; k < orderedSnapshots.length; k += 1) {
        if (orderedSnapshots[k].createdAtMs <= endMs + 120_000) {
          candidateIndices.push(k);
          break;
        }
      }
    }

    if (candidateIndices.length === 0) {
      for (const ev of cluster) {
        verdicts.push({
          id: ev.id,
          pastedChars: ev.pastedChars,
          effectiveExternalChars: 0,
          createdAtMs: ev.createdAtMs,
          sourceArea: ev.sourceArea,
          status: 'no_file_effect',
          windowNovelChars: 0,
          windowNetCharDelta: 0,
          matchedSnapshotIndex: beforeIdx,
          addedPreview: null,
        });
      }
      continue;
    }

    const beforeArr =
      beforeIdx !== null ? normalizeCodeLines(orderedSnapshots[beforeIdx].content) : [];
    const beforeSet = new Set<string>(beforeArr);
    const seenSet = new Set<string>();
    const seenArr: string[] = [];
    const historyLimit = beforeIdx !== null ? beforeIdx : -1;
    for (let k = 0; k <= historyLimit; k += 1) {
      for (const line of normalizeCodeLines(orderedSnapshots[k].content)) {
        if (!seenSet.has(line)) {
          seenSet.add(line);
          seenArr.push(line);
          if (seenArr.length > 350) seenArr.shift();
        }
      }
    }
    const beforeRawLen = beforeIdx !== null ? orderedSnapshots[beforeIdx].content.length : 0;

    let bestNovelChars = -1;
    let bestMatchedExisting = 0;
    let bestSelfChars = 0;
    let bestNetDelta = 0;
    let bestSnapIdx = candidateIndices[0];
    let bestPreview: string | null = null;

    for (const afterIdx of candidateIndices) {
      const snap = orderedSnapshots[afterIdx];
      const nextArr = normalizeCodeLines(snap.content);
      const cmp = compareSnapshotNovelty(beforeArr, beforeSet, seenArr, seenSet, nextArr);
      const netDelta = snap.content.length - beforeRawLen;
      const preview =
        cmp.novelPreviewLines.length > 0 ? cmp.novelPreviewLines.join(' | ').slice(0, 140) : null;

      if (cmp.novelChars > bestNovelChars) {
        bestNovelChars = cmp.novelChars;
        bestMatchedExisting = cmp.matchedExistingChars;
        bestSelfChars = cmp.selfChars;
        bestNetDelta = netDelta;
        bestSnapIdx = afterIdx;
        bestPreview = preview;
      }

      // Stop at the first materialized post-cluster snapshot so delayed auto-saves are captured
      // while subsequent normal typing 30-45s later is never blamed on an earlier tiny self-paste.
      const isMaterializedChange =
        Math.abs(netDelta) >= 15 ||
        cmp.novelChars >= 12 ||
        cmp.selfChars >= 15 ||
        Boolean(snap.isSubmit);
      if (snap.createdAtMs >= endMs && isMaterializedChange) {
        bestNovelChars = cmp.novelChars;
        bestMatchedExisting = cmp.matchedExistingChars;
        bestSelfChars = cmp.selfChars;
        bestNetDelta = netDelta;
        bestSnapIdx = afterIdx;
        bestPreview = preview;
        break;
      }
    }

    const novelChars = Math.max(0, bestNovelChars);
    let clusterStatus: PasteVerificationStatus;
    let scale = 1;

    if (novelChars >= Math.max(25, totalClusterPasted * 0.45)) {
      clusterStatus = 'verified_external';
      scale = 1;
    } else if (novelChars >= Math.max(20, totalClusterPasted * 0.25)) {
      clusterStatus = 'unverified_partial';
      scale = Math.min(1, novelChars / totalClusterPasted);
    } else if (
      bestSelfChars >= 15 ||
      bestMatchedExisting >= 25 ||
      (Math.abs(bestNetDelta) <= 25 && beforeIdx !== null && bestSnapIdx > beforeIdx)
    ) {
      clusterStatus = 'self_move_or_duplicate';
      scale = 0;
    } else {
      clusterStatus = 'no_file_effect';
      scale = 0;
    }

    for (const ev of cluster) {
      const eff =
        scale === 1 ? ev.pastedChars : scale === 0 ? 0 : Math.round(ev.pastedChars * scale);
      verdicts.push({
        id: ev.id,
        pastedChars: ev.pastedChars,
        effectiveExternalChars: eff,
        createdAtMs: ev.createdAtMs,
        sourceArea: ev.sourceArea,
        status: clusterStatus,
        windowNovelChars: novelChars,
        windowNetCharDelta: bestNetDelta,
        matchedSnapshotIndex: bestSnapIdx,
        addedPreview: bestPreview,
      });
    }
  }

  return buildSummary(verdicts);
}

export interface StructuralProcessMetrics {
  monotonicRatio: number;
  monotonicTransitions: number;
  structuralBacktracks: number;
  majorDeletes: number;
  preFirstSubmitCodeLines: number;
  syntaxDebugMismatch: boolean;
  syntaxRepairSeconds: number;
  syntaxRepairLinesTouched: number;
}

/**
 * Separates organic structural problem-solving (multi-line backtracks, major deletions,
 * logic rewrites) from surface end-of-line typo fixes, and detects the optical copy-typing
 * contradiction where a 20+ line monotonic file only needs multi-minute syntax typo repairs.
 */
export function analyzeStructuralProcess(
  orderedSnapshots: SnapshotEntry[],
  firstPassAtMs: number | null,
): StructuralProcessMetrics {
  if (orderedSnapshots.length < 2) {
    return {
      monotonicRatio: 0,
      monotonicTransitions: 0,
      structuralBacktracks: 0,
      majorDeletes: 0,
      preFirstSubmitCodeLines:
        orderedSnapshots.length === 1
          ? extractActiveCodeLines(orderedSnapshots[0].content).length
          : 0,
      syntaxDebugMismatch: false,
      syntaxRepairSeconds: 0,
      syntaxRepairLinesTouched: 0,
    };
  }

  let firstSubmitIdx: number | null = null;
  let firstPassSnapIdx: number | null = null;
  for (let i = 0; i < orderedSnapshots.length; i += 1) {
    if (firstSubmitIdx === null && orderedSnapshots[i].isSubmit) {
      firstSubmitIdx = i;
    }
    if (
      firstPassAtMs !== null &&
      firstPassSnapIdx === null &&
      orderedSnapshots[i].createdAtMs >= firstPassAtMs - 2_000
    ) {
      firstPassSnapIdx = i;
    }
  }
  if (firstPassAtMs !== null && firstPassSnapIdx === null) {
    firstPassSnapIdx = orderedSnapshots.length - 1;
  }

  const preEndIdx =
    firstSubmitIdx !== null && firstSubmitIdx >= 2
      ? firstSubmitIdx
      : (firstPassSnapIdx ?? orderedSnapshots.length - 1);

  let monotonicTransitions = 0;
  let appendOnly = 0;
  let structuralBacktracks = 0;
  let majorDeletes = 0;

  for (let i = 1; i <= preEndIdx; i += 1) {
    const prevLines = extractActiveCodeLines(orderedSnapshots[i - 1].content);
    const nextLines = extractActiveCodeLines(orderedSnapshots[i].content);
    const prevLen = prevLines.reduce((s, l) => s + l.length, 0);
    const nextLen = nextLines.reduce((s, l) => s + l.length, 0);
    const codeDelta = nextLen - prevLen;

    if (codeDelta <= -15) {
      majorDeletes += 1;
    }

    if (nextLen > prevLen + 6 && prevLen >= 15) {
      monotonicTransitions += 1;
      const checkCount = Math.max(1, prevLines.length - 1);
      const prefixLen = longestCommonPrefixLen(prevLines, nextLines);
      if (nextLines.length >= prevLines.length && prefixLen >= checkCount) {
        appendOnly += 1;
      }
    }

    if (prevLines.length >= 4) {
      const prefixLen = longestCommonPrefixLen(prevLines, nextLines);
      let suffixLen = 0;
      while (
        suffixLen < prevLines.length - prefixLen &&
        suffixLen < nextLines.length - prefixLen &&
        prevLines[prevLines.length - 1 - suffixLen] ===
          nextLines[nextLines.length - 1 - suffixLen]
      ) {
        suffixLen += 1;
      }
      const changedOldLines = Math.max(0, prevLines.length - prefixLen - suffixLen);
      const changedNewLines = Math.max(0, nextLines.length - prefixLen - suffixLen);
      const isDeepUpperEdit = prefixLen <= prevLines.length - 4 && changedOldLines >= 1;
      const isMultiLineRewrite = changedOldLines >= 2 && changedNewLines >= 2;
      if (isDeepUpperEdit || isMultiLineRewrite) {
        structuralBacktracks += 1;
      }
    }
  }

  if (firstPassSnapIdx !== null && firstPassSnapIdx > preEndIdx) {
    for (let i = preEndIdx + 1; i <= firstPassSnapIdx; i += 1) {
      const prevLen = extractActiveCodeLines(orderedSnapshots[i - 1].content).reduce(
        (s, l) => s + l.length,
        0,
      );
      const nextLen = extractActiveCodeLines(orderedSnapshots[i].content).reduce(
        (s, l) => s + l.length,
        0,
      );
      if (nextLen - prevLen <= -15) {
        majorDeletes += 1;
      }
    }
  }

  const monotonicRatio =
    monotonicTransitions > 0 ? Math.round((appendOnly / monotonicTransitions) * 100) / 100 : 0;

  const preFirstSubmitCodeLines = extractActiveCodeLines(orderedSnapshots[preEndIdx].content).length;

  let syntaxDebugMismatch = false;
  let syntaxRepairSeconds = 0;
  let syntaxRepairLinesTouched = 0;

  if (
    firstSubmitIdx !== null &&
    firstPassSnapIdx !== null &&
    firstPassSnapIdx > firstSubmitIdx &&
    firstPassAtMs !== null
  ) {
    const firstSubmitAtMs = orderedSnapshots[firstSubmitIdx].createdAtMs;
    const repairSec = Math.round((firstPassAtMs - firstSubmitAtMs) / 1000);
    if (
      repairSec >= 120 &&
      preFirstSubmitCodeLines >= 20 &&
      monotonicRatio >= 0.88 &&
      structuralBacktracks <= 1 &&
      majorDeletes === 0
    ) {
      const firstSubmitLines = extractActiveCodeLines(orderedSnapshots[firstSubmitIdx].content);
      const passLines = extractActiveCodeLines(orderedSnapshots[firstPassSnapIdx].content);
      const firstSet = new Set(firstSubmitLines);
      const passSet = new Set(passLines);
      const removedCount = firstSubmitLines.filter((l) => !passSet.has(l)).length;
      const addedCount = passLines.filter((l) => !firstSet.has(l)).length;
      const touched = Math.max(removedCount, addedCount);
      const lineCountDiff = Math.abs(passLines.length - firstSubmitLines.length);
      if (touched >= 1 && touched <= 4 && lineCountDiff <= 2) {
        syntaxDebugMismatch = true;
        syntaxRepairSeconds = repairSec;
        syntaxRepairLinesTouched = touched;
      }
    }
  }

  return {
    monotonicRatio,
    monotonicTransitions,
    structuralBacktracks,
    majorDeletes,
    preFirstSubmitCodeLines,
    syntaxDebugMismatch,
    syntaxRepairSeconds,
    syntaxRepairLinesTouched,
  };
}

export interface LinearTranscriptionInput {
  editorTypedChars: number;
  editorBackspaces: number;
  editorUndos: number;
  editorCursorNavs: number;
  editorPauses5s: number;
  focusLosses?: number;
  blurTypingCycles?: number;
  appendOnlyRatio: number;
  appendOnlyTransitions: number;
  structuralBacktracks?: number;
  majorDeletes?: number;
  syntaxDebugMismatch?: boolean;
  syntaxRepairSeconds?: number;
  maxSimilarity?: number;
  maxSharedFpCount?: number;
  bijectionConsistency?: number;
  sharedFossilCount?: number;
  processDriftFlagged?: boolean;
  codeLines?: number;
  terminalRuns: number;
  numberAttempts: number;
  passed: boolean;
}

export type LinearTranscriptionTier = 'none' | 'corroborated_transcription' | 'standalone_linear';

export interface LinearTranscriptionResult {
  tier: LinearTranscriptionTier;
  flagged: boolean;
  reason: string | null;
  corroborators: string[];
  pauseDensityPer100: number;
}

/**
 * Evaluates linear monotonic authoring transparently in two tiers (corroborated copy-typing vs
 * standalone linear authoring) so TAs see both copy-typing and paper-draft possibilities clearly
 * without silent suppression.
 */
export function evaluateLinearTranscription(
  input: LinearTranscriptionInput,
): LinearTranscriptionResult {
  const pauseDensityPer100 =
    input.editorTypedChars >= 200
      ? Math.round((input.editorPauses5s / input.editorTypedChars) * 1000) / 10
      : 0;

  const backtracks = input.structuralBacktracks ?? 0;
  const majDeletes = input.majorDeletes ?? 0;
  const effectiveCodeLines = input.codeLines ?? (input.editorTypedChars >= 320 ? 18 : 10);

  if (!input.passed || input.editorTypedChars < 240 || effectiveCodeLines < 18) {
    return {
      tier: 'none',
      flagged: false,
      reason: null,
      corroborators: [],
      pauseDensityPer100,
    };
  }

  const useLegacyBacktracks = input.structuralBacktracks == null && input.majorDeletes == null;
  if (useLegacyBacktracks) {
    const legacyRevRate = (input.editorBackspaces + input.editorUndos * 2) / input.editorTypedChars;
    if (legacyRevRate >= 0.025) {
      return {
        tier: 'none',
        flagged: false,
        reason: null,
        corroborators: [],
        pauseDensityPer100,
      };
    }
  }

  const isMonotonicBase =
    input.appendOnlyTransitions >= 3 &&
    input.appendOnlyRatio >= 0.88 &&
    backtracks <= 1 &&
    majDeletes === 0 &&
    input.editorUndos <= 1 &&
    input.terminalRuns <= 2;

  if (!isMonotonicBase) {
    return {
      tier: 'none',
      flagged: false,
      reason: null,
      corroborators: [],
      pauseDensityPer100,
    };
  }

  const corroborators: string[] = [];
  if ((input.maxSimilarity ?? 0) >= 85 && (input.maxSharedFpCount ?? 0) >= 20) {
    const renameParts: string[] = [];
    if ((input.bijectionConsistency ?? 0) >= 0.8) {
      renameParts.push(
        `نگاشت یک‌به‌یک متغیر ${Math.round((input.bijectionConsistency ?? 0) * 100)}٪`,
      );
    }
    if ((input.sharedFossilCount ?? 0) >= 1) {
      renameParts.push(`${input.sharedFossilCount} فسیل ساختاری مشترک`);
    }
    const suffix = renameParts.length > 0 ? ` (${renameParts.join('، ')})` : '';
    corroborators.push(
      `تطابق ساختاری عمیق با هم‌کلاسی (${Math.round(input.maxSimilarity ?? 0)}٪)${suffix}`,
    );
  }
  if (input.syntaxDebugMismatch) {
    const mins = Math.max(1, Math.round((input.syntaxRepairSeconds ?? 120) / 60));
    corroborators.push(`تناقض دیباگ (${mins} دقیقه توقف روی خطای چشمی/سینتکسی در کد یک‌ضرب)`);
  }
  if ((input.blurTypingCycles ?? 0) >= 8) {
    corroborators.push(`${input.blurTypingCycles} چرخه خروج از پنجره و تایپ فوری`);
  }
  if (pauseDensityPer100 >= 14 && input.processDriftFlagged) {
    corroborators.push(
      `ریتم نگاه‌وتایپ (${pauseDensityPer100} مکث در ۱۰۰ حرف) + انحراف از سوالات سالم خود دانشجو`,
    );
  }

  const monoPct = Math.round(input.appendOnlyRatio * 100);
  if (corroborators.length > 0) {
    return {
      tier: 'corroborated_transcription',
      flagged: true,
      reason: `الگوی رونویسی دستی تاییدشده (نگارش خطی ${monoPct}٪، ${backtracks} عقب‌گرد ساختاری — ${corroborators.join('؛ ')})`,
      corroborators,
      pauseDensityPer100,
    };
  }

  return {
    tier: 'standalone_linear',
    flagged: true,
    reason: `نگارش خطی ${monoPct}٪ بدون حذف ساختاری (دو احتمال: رونویسی از موبایل/منبع بیرونی یا تایپ از روی پیش‌نویس کاغذی — نیازمند بررسی TA)`,
    corroborators: [],
    pauseDensityPer100,
  };
}
