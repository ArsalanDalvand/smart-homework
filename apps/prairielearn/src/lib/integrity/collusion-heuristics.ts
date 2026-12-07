export interface SubmittedFileLike {
  name: string;
  contents: string;
}

export interface ExtractedPythonFile {
  name: string;
  code: string;
}

const MAX_PYTHON_FILES = 12;
const MAX_TOTAL_PYTHON_BYTES = 256 * 1024;

export function extractAllPythonFiles(
  files: SubmittedFileLike[] | null | undefined,
  workspaceGradedFiles?: string[] | null,
): ExtractedPythonFile[] {
  if (!files || files.length === 0) return [];

  const gradedOrder = new Map<string, number>();
  for (const [idx, name] of (workspaceGradedFiles ?? []).entries()) {
    gradedOrder.set(name, idx);
  }

  const pyFiles = files.filter((f) => f.name.toLowerCase().endsWith('.py'));
  const candidates = pyFiles.length > 0 ? pyFiles : [files[0]];

  const sorted = [...candidates].sort((a, b) => {
    const aIsDefault = a.name.endsWith('vscode_solution.py') ? 0 : 1;
    const bIsDefault = b.name.endsWith('vscode_solution.py') ? 0 : 1;
    if (aIsDefault !== bIsDefault) return aIsDefault - bIsDefault;

    const aOrder = gradedOrder.get(a.name) ?? 999;
    const bOrder = gradedOrder.get(b.name) ?? 999;
    if (aOrder !== bOrder) return aOrder - bOrder;

    return a.name.localeCompare(b.name);
  });

  const out: ExtractedPythonFile[] = [];
  let totalBytes = 0;
  for (const file of sorted) {
    if (out.length >= MAX_PYTHON_FILES) break;
    const code = Buffer.from(file.contents, 'base64').toString('utf8');
    if (!code.trim() && out.length > 0) continue;
    const byteLen = Buffer.byteLength(code, 'utf8');
    if (out.length > 0 && totalBytes + byteLen > MAX_TOTAL_PYTHON_BYTES) break;
    totalBytes += byteLen;
    out.push({ name: file.name, code });
  }

  return out;
}

export interface PatientZeroPairLike {
  question_id: string;
  cluster_id: number | null;
  user_id_a: string;
  uid_a: string;
  name_a: string | null;
  submission_id_a: string;
  submitted_at_a?: string | null;
  first_best_submitted_at_a?: string | null;
  user_id_b: string;
  uid_b: string;
  name_b: string | null;
  submission_id_b: string;
  submitted_at_b?: string | null;
  first_best_submitted_at_b?: string | null;
  review_status: 'unreviewed' | 'suspicious' | 'confirmed' | 'cleared';
  is_suppressed?: boolean;
  shared_bug_signal?: boolean;
  time_gap_seconds?: number | null;
}

export interface PatientZeroSignalLike {
  question_id: string;
  user_id: string;
  uid: string;
  snapshot_count: number;
  total_pasted_chars: number;
  total_typed_chars: number;
  terminal_runs: number;
  unexplained_chars: number;
  foreign_watermark_uids: string[];
  process_metrics_json: Record<string, unknown>;
  ai_signals_json?: { code: string }[];
  stylometry_json?: { pep8_spacing_ratio?: number };
}

export interface PatientZeroResult {
  user_id: string;
  uid: string;
  name: string | null;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
}

function parseTimestampMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function computePatientZeroByCluster(
  similarityPairs: PatientZeroPairLike[],
  studentSignals: PatientZeroSignalLike[],
): Record<string, PatientZeroResult> {
  const signalByKey = new Map(studentSignals.map((s) => [`${s.question_id}:${s.user_id}`, s]));
  const clusterMembers = new Map<
    string,
    Map<
      string,
      {
        user_id: string;
        uid: string;
        name: string | null;
        submission_id: string;
        firstBestTsMs: number | null;
      }
    >
  >();

  for (const p of similarityPairs) {
    if (p.cluster_id == null || p.is_suppressed || p.review_status === 'cleared') continue;
    const cKey = `${p.question_id}:${p.cluster_id}`;
    const members = clusterMembers.get(cKey) ?? new Map();
    if (!members.has(p.user_id_a)) {
      members.set(p.user_id_a, {
        user_id: p.user_id_a,
        uid: p.uid_a,
        name: p.name_a,
        submission_id: p.submission_id_a,
        firstBestTsMs:
          parseTimestampMs(p.first_best_submitted_at_a) ?? parseTimestampMs(p.submitted_at_a),
      });
    }
    if (!members.has(p.user_id_b)) {
      members.set(p.user_id_b, {
        user_id: p.user_id_b,
        uid: p.uid_b,
        name: p.name_b,
        submission_id: p.submission_id_b,
        firstBestTsMs:
          parseTimestampMs(p.first_best_submitted_at_b) ?? parseTimestampMs(p.submitted_at_b),
      });
    }
    clusterMembers.set(cKey, members);
  }

  const result: Record<string, PatientZeroResult> = {};

  for (const [cKey, members] of clusterMembers.entries()) {
    const questionId = cKey.split(':')[0];
    const memberList = [...members.values()];
    if (memberList.length === 0) continue;

    // Identify watermark provenance inside this cluster (if member B carries member A's watermark)
    const uidToMemberId = new Map(memberList.map((m) => [m.uid, m.user_id]));
    const watermarkOwnersInCluster = new Set<string>();
    const watermarkCarriersInCluster = new Set<string>();
    const externalWatermarkCarriers = new Set<string>();

    for (const m of memberList) {
      const sig = signalByKey.get(`${questionId}:${m.user_id}`);
      const wmUids = sig?.foreign_watermark_uids ?? [];
      for (const wmUid of wmUids) {
        const ownerId = uidToMemberId.get(wmUid);
        if (ownerId && ownerId !== m.user_id) {
          watermarkOwnersInCluster.add(ownerId);
          watermarkCarriersInCluster.add(m.user_id);
        } else if (wmUid !== m.uid) {
          externalWatermarkCarriers.add(m.user_id);
        }
      }
    }

    const validTimestamps = memberList
      .map((m) => {
        if (m.firstBestTsMs != null) return m.firstBestTsMs;
        const sig = signalByKey.get(`${questionId}:${m.user_id}`);
        const pmTs = sig?.process_metrics_json.first_best_submitted_at;
        return typeof pmTs === 'string' ? parseTimestampMs(pmTs) : null;
      })
      .filter((t): t is number => t != null);

    const minTs = validTimestamps.length > 0 ? Math.min(...validTimestamps) : null;
    const maxTs = validTimestamps.length > 0 ? Math.max(...validTimestamps) : null;
    const spanMs = minTs != null && maxTs != null ? Math.max(60_000, maxTs - minTs) : 60_000;

    const scored: {
      member: (typeof memberList)[number];
      score: number;
      reason: string;
    }[] = [];

    for (const m of memberList) {
      const sig = signalByKey.get(`${questionId}:${m.user_id}`);
      const snaps = sig?.snapshot_count ?? 0;
      const pasted = sig?.total_pasted_chars ?? 0;
      const typed = sig?.total_typed_chars ?? 0;
      const termRuns = sig?.terminal_runs ?? 0;
      const unexplained = sig?.unexplained_chars ?? 0;
      const pm = sig?.process_metrics_json ?? {};
      const backspaces = Number(pm.total_backspaces ?? 0);
      const undos = Number(pm.total_undos ?? 0);
      const burst60 = Number(pm.max_burst_paste_60s ?? 0);
      const appendOnly = Number(pm.append_only_ratio ?? 0);

      const memberTs =
        m.firstBestTsMs ??
        (typeof pm.first_best_submitted_at === 'string'
          ? parseTimestampMs(pm.first_best_submitted_at)
          : null);

      // 1. Bounded timestamp rank (0..30)
      let timeScore = 15;
      if (memberTs != null && minTs != null && maxTs != null) {
        if (maxTs - minTs < 60_000) {
          timeScore = 15;
        } else {
          timeScore = Math.round(((maxTs - memberTs) / spanMs) * 30);
        }
      }

      // 2. Bounded log-scaled snapshot evidence (0..25) — immune to 80 idle heartbeat snapshots
      const snapScore = Math.min(25, Math.round(Math.log1p(snaps) * 9));

      // 3. Genuine typing, editing & debugging evidence (0..20)
      const editScore = Math.min(
        20,
        Math.round(
          Math.min(typed, 600) / 60 +
            Math.min(backspaces + undos * 2, 100) / 20 +
            Math.min(termRuns, 5),
        ),
      );

      // 4. Watermark provenance (+45 / -60 / -40)
      let wmScore = 0;
      if (watermarkOwnersInCluster.has(m.user_id)) wmScore += 45;
      if (watermarkCarriersInCluster.has(m.user_id)) wmScore -= 60;
      else if (externalWatermarkCarriers.has(m.user_id)) wmScore -= 40;

      // 5. Bounded paste, telemetry gap & linear transcription penalties (0..-55)
      let penalty = 0;
      penalty += Math.min(25, Math.round(pasted / 15));
      if (burst60 >= 120) penalty += 10;
      penalty += Math.min(25, Math.round(unexplained / 18));
      if (appendOnly >= 0.92 && backspaces + undos < 5 && typed >= 150) penalty += 10;
      penalty = Math.min(55, penalty);

      const authorshipScore = timeScore + snapScore + editScore + wmScore - penalty;

      const reasonParts: string[] = [];
      if (watermarkOwnersInCluster.has(m.user_id)) {
        reasonParts.push('مالک واترمارک در کد هم‌خوشه‌ای');
      }
      if (
        memberTs != null &&
        minTs != null &&
        memberTs === minTs &&
        maxTs != null &&
        maxTs - minTs >= 60_000
      ) {
        reasonParts.push('زودترین ارسال برتر');
      }
      if (snaps > 0) reasonParts.push(`${snaps} اسنپ‌شات`);
      if (pasted === 0 && unexplained === 0) reasonParts.push('بدون Paste');
      if (termRuns > 0) reasonParts.push(`${termRuns} اجرای ترمینال`);
      if (reasonParts.length === 0) reasonParts.push(`ارسال #${m.submission_id}`);

      scored.push({ member: m, score: authorshipScore, reason: reasonParts.join('، ') });
    }

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    const margin = scored.length >= 2 ? best.score - scored[1].score : 30;
    const confidence: 'high' | 'medium' | 'low' =
      margin >= 25 ? 'high' : margin >= 10 ? 'medium' : 'low';

    result[cKey] = {
      user_id: best.member.user_id,
      uid: best.member.uid,
      name: best.member.name,
      confidence,
      reason: best.reason,
    };
  }

  return result;
}

export function detectCanaryFreeAiClusters(
  similarityPairs: PatientZeroPairLike[],
  studentSignals: PatientZeroSignalLike[],
): Record<string, boolean> {
  const signalByKey = new Map(studentSignals.map((s) => [`${s.question_id}:${s.user_id}`, s]));
  const clusterPairs = new Map<string, PatientZeroPairLike[]>();

  for (const p of similarityPairs) {
    if (p.cluster_id == null || p.is_suppressed || p.review_status === 'cleared') continue;
    const key = `${p.question_id}:${p.cluster_id}`;
    const arr = clusterPairs.get(key) ?? [];
    arr.push(p);
    clusterPairs.set(key, arr);
  }

  const hints: Record<string, boolean> = {};
  for (const [cKey, pairs] of clusterPairs.entries()) {
    const qid = cKey.split(':')[0];
    const hasSharedBug = pairs.some((p) => p.shared_bug_signal);
    if (hasSharedBug) continue;

    const gaps = pairs
      .map((p) => p.time_gap_seconds)
      .filter((g): g is number => g != null && g >= 0)
      .sort((a, b) => a - b);
    if (gaps.length === 0) continue;
    const medianGap = gaps[Math.floor(gaps.length / 2)];
    if (medianGap < 7200) continue;

    const memberIds = new Set<string>();
    for (const p of pairs) {
      memberIds.add(p.user_id_a);
      memberIds.add(p.user_id_b);
    }
    if (memberIds.size < 2) continue;

    let totalAiSigs = 0;
    let totalPep8 = 0;
    let pep8Count = 0;
    for (const uid of memberIds) {
      const sig = signalByKey.get(`${qid}:${uid}`);
      if (!sig) continue;
      totalAiSigs += sig.ai_signals_json?.length ?? 0;
      const pep8 = sig.stylometry_json?.pep8_spacing_ratio ?? 0;
      if (pep8 > 0) {
        totalPep8 += pep8;
        pep8Count += 1;
      }
    }

    const avgAiSigs = totalAiSigs / memberIds.size;
    const avgPep8 = pep8Count > 0 ? totalPep8 / pep8Count : 0;
    if (avgAiSigs >= 2 && avgPep8 >= 0.9) {
      hints[cKey] = true;
    }
  }

  return hints;
}
