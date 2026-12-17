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
      const prePassNovelJump = Number(pm.pre_pass_max_novel_jump ?? 0);
      const selfCopyVerifiedClean = pm.self_copy_verified_clean === true;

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

      // 5. Bounded paste, telemetry gap, novel jump & linear transcription penalties (0..-55)
      let penalty = 0;
      if (!selfCopyVerifiedClean) {
        penalty += Math.min(25, Math.round(pasted / 15));
        if (burst60 >= 120) penalty += 10;
        if (prePassNovelJump >= 200) penalty += 20;
        else if (prePassNovelJump >= 120) penalty += 12;
      }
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

export type CollusionRole =
  | 'none'
  | 'probable_source'
  | 'probable_copier'
  | 'shared_external_source'
  | 'ambiguous';

export interface CollusionRoleEvidence {
  role: CollusionRole;
  confidence: 'high' | 'medium' | 'low';
  peer_user_id: string | null;
  peer_uid: string | null;
  peer_name: string | null;
  ast_similarity: number;
  containment: number;
  shared_fp_count: number;
  /** Signed seconds: negative = this student submitted EARLIER than peer, positive = LATER */
  time_delta_seconds: number | null;
  authorship_score_self: number;
  authorship_score_peer: number;
  copied_by_count: number;
  reasons_fa: string[];
}

export interface CollusionPairInput {
  question_id: string;
  user_id_a: string;
  user_id_b: string;
  ast_similarity: number;
  containment: number;
  shared_fp_count: number;
  is_suppressed?: boolean;
  is_official_group?: boolean;
  review_status?: string;
}

export interface PairRenameEvidence {
  bijection_consistency: number;
  aligned_stmts: number;
  renamed_var_count: number;
  rename_map_sample: [string, string][];
  preserved_rare_vars: string[];
  shared_fossil_count: number;
  fossil_labels_fa: string[];
}

export interface CollusionSignalInput {
  question_id: string;
  user_id: string;
  uid: string;
  name: string | null;
  matched_submitted_at_ms: number | null;
  first_best_submitted_at_ms: number | null;
  snapshot_count: number;
  total_pasted_chars: number;
  max_single_paste_chars: number;
  max_burst_paste_60s: number;
  total_typed_chars: number;
  total_backspaces: number;
  total_undos: number;
  terminal_runs: number;
  unexplained_chars: number;
  pre_pass_max_novel_jump: number;
  append_only_ratio: number;
  net_code_growth: number;
  ai_canary_similarity: number;
  solution_similarity: number;
  foreign_watermark_uids: string[];
  self_copy_verified_clean: boolean;
  linear_transcription_tier?: 'none' | 'corroborated_transcription' | 'standalone_linear';
  structural_backtracks?: number;
  major_deletes?: number;
  syntax_debug_mismatch?: boolean;
  rename_bijection_consistency?: number;
  shared_fossil_count?: number;
}

function toFaInt(n: number): string {
  return Math.round(n).toLocaleString('fa-IR', { useGrouping: false });
}

export function formatCollusionTimeGapFa(absSeconds: number): string {
  const s = Math.max(0, Math.round(absSeconds));
  if (s < 60) return `${toFaInt(s)} ثانیه`;
  if (s < 3600) {
    return `${toFaInt(Math.max(1, Math.round(s / 60)))} دقیقه`;
  }
  if (s < 86400) {
    const hours = Math.floor(s / 3600);
    const mins = Math.round((s % 3600) / 60);
    if (mins > 0 && hours < 12) {
      return `${toFaInt(hours)} ساعت و ${toFaInt(mins)} دقیقه`;
    }
    return `${toFaInt(Math.max(1, Math.round(s / 3600)))} ساعت`;
  }
  const days = Math.floor(s / 86400);
  const remHours = Math.round((s % 86400) / 3600);
  if (remHours > 0) {
    return `${toFaInt(days)} روز و ${toFaInt(remHours)} ساعت`;
  }
  return `${toFaInt(days)} روز`;
}

function hasStrongExternalSourceFlag(sig: CollusionSignalInput, peerUid: string): boolean {
  if (sig.ai_canary_similarity >= 70 || sig.solution_similarity >= 80) {
    return true;
  }
  if (sig.foreign_watermark_uids.some((u) => u && u !== sig.uid && u !== peerUid)) {
    return true;
  }
  if (sig.self_copy_verified_clean) {
    return false;
  }
  const totalExt = sig.total_typed_chars + sig.total_pasted_chars;
  const pasteRatio = totalExt > 0 ? sig.total_pasted_chars / totalExt : 0;
  const nearBlindPaste =
    sig.total_pasted_chars >= 150 && sig.max_single_paste_chars >= 150 && pasteRatio >= 0.75;
  const hugeSinglePaste = sig.max_single_paste_chars >= 250;
  const zeroProcessDump =
    sig.snapshot_count <= 3 && sig.total_typed_chars < 40 && sig.net_code_growth >= 150;
  return nearBlindPaste || hugeSinglePaste || zeroProcessDump;
}

function computePairAuthorshipScore(
  sig: CollusionSignalInput,
  gapFromLaterSec: number,
  isWatermarkOwner: boolean,
  isWatermarkCarrier: boolean,
): number {
  let timeScore = 0;
  if (gapFromLaterSec >= 43200) timeScore = 32;
  else if (gapFromLaterSec >= 7200) timeScore = 26;
  else if (gapFromLaterSec >= 1800) timeScore = 18;
  else if (gapFromLaterSec >= 300) timeScore = 8;

  const snapScore = Math.min(25, Math.round(Math.log1p(sig.snapshot_count) * 9));
  const editScore = Math.min(
    20,
    Math.round(
      Math.min(sig.total_typed_chars, 600) / 60 +
        Math.min(sig.total_backspaces + sig.total_undos * 2, 100) / 20 +
        Math.min(sig.terminal_runs, 5),
    ),
  );

  let wmScore = 0;
  if (isWatermarkOwner) wmScore += 45;
  if (isWatermarkCarrier) wmScore -= 60;

  let penalty = 0;
  if (!sig.self_copy_verified_clean) {
    penalty += Math.min(20, Math.round(sig.total_pasted_chars / 25));
    if (sig.max_burst_paste_60s >= 120) penalty += 8;
    if (sig.pre_pass_max_novel_jump >= 200) penalty += 22;
    else if (sig.pre_pass_max_novel_jump >= 120) penalty += 15;
  }
  penalty += Math.min(25, Math.round(sig.unexplained_chars / 18));
  if (sig.linear_transcription_tier === 'corroborated_transcription') {
    penalty += 14;
  } else if (sig.linear_transcription_tier === 'standalone_linear') {
    penalty += 6;
  } else if (
    sig.linear_transcription_tier == null &&
    sig.append_only_ratio >= 0.92 &&
    sig.total_backspaces + sig.total_undos < 5 &&
    sig.total_typed_chars >= 150
  ) {
    penalty += 10;
  }

  return timeScore + snapScore + editScore + wmScore - Math.min(55, penalty);
}

function buildPositiveEvidenceReasons(
  sig: CollusionSignalInput,
  gapEarlierSec: number | null,
): string[] {
  const reasons: string[] = [];
  if (gapEarlierSec != null && gapEarlierSec >= 300) {
    reasons.push(`ارسال ${formatCollusionTimeGapFa(gapEarlierSec)} زودتر`);
  }
  if (sig.snapshot_count >= 5 || sig.terminal_runs > 0) {
    const parts: string[] = [];
    if (sig.snapshot_count > 0) parts.push(`${toFaInt(sig.snapshot_count)} اسنپ‌شات`);
    if (sig.terminal_runs > 0) parts.push(`${toFaInt(sig.terminal_runs)} اجرای ترمینال`);
    reasons.push(parts.join(' و '));
  }
  if (sig.total_typed_chars >= 100 && sig.pre_pass_max_novel_jump < 120) {
    reasons.push('روند نگارش تدریجی بدون جهش ناگهانی پیش از قبولی');
  }
  return reasons;
}

function buildCopierEvidenceReasons(
  sig: CollusionSignalInput,
  gapLaterSec: number | null,
): string[] {
  const reasons: string[] = [];
  if (gapLaterSec != null && gapLaterSec >= 300) {
    reasons.push(`ارسال ${formatCollusionTimeGapFa(gapLaterSec)} دیرتر`);
  }
  if (!sig.self_copy_verified_clean && sig.pre_pass_max_novel_jump >= 120) {
    reasons.push(`جهش ناگهانی ${toFaInt(sig.pre_pass_max_novel_jump)} کاراکتری پیش از قبولی`);
  }
  if (!sig.self_copy_verified_clean && sig.max_single_paste_chars >= 80) {
    reasons.push(`Paste خارجی (${toFaInt(sig.max_single_paste_chars)} کاراکتر)`);
  }
  if (sig.linear_transcription_tier === 'corroborated_transcription') {
    reasons.push('نگارش خطی یک‌طرفه بدون عقب‌گرد ساختاری');
  }
  if (sig.syntax_debug_mismatch) {
    reasons.push('تناقض دیباگ طولانی روی خطای سینتکسی چشمی');
  }
  if ((sig.rename_bijection_consistency ?? 0) >= 0.8) {
    reasons.push(
      `تغییر نام یک‌به‌یک متغیرها (${toFaInt((sig.rename_bijection_consistency ?? 0) * 100)}٪ ثبات)`,
    );
  }
  if ((sig.shared_fossil_count ?? 0) >= 1) {
    reasons.push(`اشتراک فسیل ساختاری با منبع (${toFaInt(sig.shared_fossil_count ?? 0)} مورد)`);
  }
  if (sig.unexplained_chars >= 160) {
    reasons.push(`رشد بدون توضیح (${toFaInt(sig.unexplained_chars)} کاراکتر)`);
  }
  if (sig.terminal_runs === 0) {
    reasons.push('بدون اجرای ترمینال مستقل');
  }
  return reasons;
}

interface PairClassificationOutcome {
  role: Exclude<CollusionRole, 'none'>;
  confidence: 'high' | 'medium' | 'low';
  peer: CollusionSignalInput;
  ast_similarity: number;
  containment: number;
  shared_fp_count: number;
  time_delta_seconds: number | null;
  authorship_score_self: number;
  authorship_score_peer: number;
  reasons_fa: string[];
}

const ROLE_PRIORITY: Record<Exclude<CollusionRole, 'none'>, number> = {
  probable_copier: 4,
  shared_external_source: 3,
  probable_source: 2,
  ambiguous: 1,
};

const CONFIDENCE_RANK: Record<'high' | 'medium' | 'low', number> = {
  high: 3,
  medium: 2,
  low: 1,
};

export function inferCollusionRoles({
  pairs,
  signals,
  medianAstTokensByQuestion,
  medianCodeLinesByQuestion,
}: {
  pairs: CollusionPairInput[];
  signals: CollusionSignalInput[];
  medianAstTokensByQuestion: Map<string, number | null>;
  medianCodeLinesByQuestion: Map<string, number | null>;
}): Map<string, CollusionRoleEvidence> {
  const signalByKey = new Map<string, CollusionSignalInput>();
  for (const s of signals) {
    signalByKey.set(`${s.question_id}:${s.user_id}`, s);
  }

  const candidatesByUserKey = new Map<string, PairClassificationOutcome[]>();
  const copiedByUsersForSourceKey = new Map<string, Set<string>>();

  const recordOutcome = (userKey: string, outcome: PairClassificationOutcome) => {
    const arr = candidatesByUserKey.get(userKey) ?? [];
    arr.push(outcome);
    candidatesByUserKey.set(userKey, arr);
  };

  for (const pair of pairs) {
    if (pair.is_suppressed || pair.review_status === 'cleared' || pair.is_official_group) {
      continue;
    }

    const keyA = `${pair.question_id}:${pair.user_id_a}`;
    const keyB = `${pair.question_id}:${pair.user_id_b}`;
    const sigA = signalByKey.get(keyA);
    const sigB = signalByKey.get(keyB);
    if (!sigA || !sigB) continue;

    const bCarriesA = sigB.foreign_watermark_uids.includes(sigA.uid);
    const aCarriesB = sigA.foreign_watermark_uids.includes(sigB.uid);
    const hasPairWatermark = bCarriesA !== aCarriesB;

    const medLines = medianCodeLinesByQuestion.get(pair.question_id) ?? null;
    const medAst = medianAstTokensByQuestion.get(pair.question_id) ?? null;
    const isShortQuestion = (medLines != null && medLines <= 8) || (medAst != null && medAst < 75);
    if (isShortQuestion && !hasPairWatermark) {
      continue;
    }

    const substantiveSimilarity =
      pair.ast_similarity >= 70 || (pair.containment >= 85 && pair.shared_fp_count >= 12);
    if (!substantiveSimilarity && !hasPairWatermark) {
      continue;
    }

    const tsA = sigA.matched_submitted_at_ms ?? sigA.first_best_submitted_at_ms;
    const tsB = sigB.matched_submitted_at_ms ?? sigB.first_best_submitted_at_ms;
    const deltaAminusB = tsA != null && tsB != null ? Math.round((tsA - tsB) / 1000) : null;

    if (hasPairWatermark) {
      const owner = bCarriesA ? sigA : sigB;
      const carrier = bCarriesA ? sigB : sigA;
      const ownerKey = `${pair.question_id}:${owner.user_id}`;
      const carrierKey = `${pair.question_id}:${carrier.user_id}`;
      const ownerTs = owner.matched_submitted_at_ms ?? owner.first_best_submitted_at_ms;
      const carrierTs = carrier.matched_submitted_at_ms ?? carrier.first_best_submitted_at_ms;
      const ownerDelta =
        ownerTs != null && carrierTs != null ? Math.round((ownerTs - carrierTs) / 1000) : null;
      const carrierDelta = ownerDelta != null ? -ownerDelta : null;
      const gapAbs = ownerDelta != null ? Math.abs(ownerDelta) : 0;

      const ownerAuth = computePairAuthorshipScore(
        owner,
        ownerDelta != null && ownerDelta < 0 ? gapAbs : 0,
        true,
        false,
      );
      const carrierAuth = computePairAuthorshipScore(
        carrier,
        carrierDelta != null && carrierDelta < 0 ? gapAbs : 0,
        false,
        true,
      );

      recordOutcome(ownerKey, {
        role: 'probable_source',
        confidence: 'high',
        peer: carrier,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        shared_fp_count: pair.shared_fp_count,
        time_delta_seconds: ownerDelta,
        authorship_score_self: ownerAuth,
        authorship_score_peer: carrierAuth,
        reasons_fa: [
          'واترمارک فایل این دانشجو در ارسال هم‌کلاسی پیدا شد',
          ...buildPositiveEvidenceReasons(
            owner,
            ownerDelta != null && ownerDelta < 0 ? gapAbs : null,
          ),
        ],
      });
      recordOutcome(carrierKey, {
        role: 'probable_copier',
        confidence: 'high',
        peer: owner,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        shared_fp_count: pair.shared_fp_count,
        time_delta_seconds: carrierDelta,
        authorship_score_self: carrierAuth,
        authorship_score_peer: ownerAuth,
        reasons_fa: [
          'فایل ارسالی حامل واترمارک هم‌کلاسی منبع است',
          ...buildCopierEvidenceReasons(
            carrier,
            carrierDelta != null && carrierDelta > 0 ? carrierDelta : null,
          ),
        ],
      });
      const copiedSet = copiedByUsersForSourceKey.get(ownerKey) ?? new Set<string>();
      copiedSet.add(carrier.user_id);
      copiedByUsersForSourceKey.set(ownerKey, copiedSet);
      continue;
    }

    const aEarlier = tsA != null && tsB != null ? tsA <= tsB : true;
    const early = aEarlier ? sigA : sigB;
    const late = aEarlier ? sigB : sigA;
    const earlyKey = `${pair.question_id}:${early.user_id}`;
    const lateKey = `${pair.question_id}:${late.user_id}`;
    const gapSec =
      tsA != null && tsB != null ? Math.max(0, Math.round(Math.abs(tsA - tsB) / 1000)) : 0;
    const earlyDelta = tsA != null && tsB != null ? -gapSec : deltaAminusB;
    const lateDelta = earlyDelta != null ? -earlyDelta : null;

    const earlyExtFlag = hasStrongExternalSourceFlag(early, late.uid);
    const lateExtFlag = hasStrongExternalSourceFlag(late, early.uid);
    const authEarly = computePairAuthorshipScore(early, gapSec, false, false);
    const authLate = computePairAuthorshipScore(late, 0, false, false);
    const margin = authEarly - authLate;

    if (earlyExtFlag && lateExtFlag) {
      const extReasons = ['هر دو ارسال شواهد Paste حجیم یا منبع خارجی/AI دارند'];
      if (gapSec >= 300) {
        extReasons.push(`فاصله زمانی ارسال‌ها: ${formatCollusionTimeGapFa(gapSec)}`);
      }
      recordOutcome(earlyKey, {
        role: 'shared_external_source',
        confidence: 'high',
        peer: late,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        shared_fp_count: pair.shared_fp_count,
        time_delta_seconds: earlyDelta,
        authorship_score_self: authEarly,
        authorship_score_peer: authLate,
        reasons_fa: extReasons,
      });
      recordOutcome(lateKey, {
        role: 'shared_external_source',
        confidence: 'high',
        peer: early,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        shared_fp_count: pair.shared_fp_count,
        time_delta_seconds: lateDelta,
        authorship_score_self: authLate,
        authorship_score_peer: authEarly,
        reasons_fa: extReasons,
      });
      continue;
    }

    let directedConfidence: 'high' | 'medium' | null = null;
    if (!earlyExtFlag && gapSec > 0) {
      if ((gapSec >= 3600 && margin >= 15) || (gapSec >= 1800 && margin >= 25)) {
        directedConfidence = 'high';
      } else if ((gapSec >= 1800 && margin >= 8) || (gapSec >= 14400 && margin >= 0)) {
        directedConfidence = 'medium';
      }
    }

    if (directedConfidence) {
      const earlyReasons = buildPositiveEvidenceReasons(early, gapSec);
      const lateReasons = buildCopierEvidenceReasons(late, gapSec);
      if (pair.shared_fp_count >= 12) {
        earlyReasons.push(
          `${toFaInt(pair.shared_fp_count)} قطعه کد مشترک (${Math.round(pair.ast_similarity)}٪ شباهت AST)`,
        );
        lateReasons.push(
          `تطابق ساختاری عمیق با ارسال زودتر (${toFaInt(pair.shared_fp_count)} قطعه مشترک)`,
        );
      }

      recordOutcome(earlyKey, {
        role: 'probable_source',
        confidence: directedConfidence,
        peer: late,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        shared_fp_count: pair.shared_fp_count,
        time_delta_seconds: earlyDelta,
        authorship_score_self: authEarly,
        authorship_score_peer: authLate,
        reasons_fa: earlyReasons,
      });
      recordOutcome(lateKey, {
        role: 'probable_copier',
        confidence: directedConfidence,
        peer: early,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        shared_fp_count: pair.shared_fp_count,
        time_delta_seconds: lateDelta,
        authorship_score_self: authLate,
        authorship_score_peer: authEarly,
        reasons_fa: lateReasons,
      });
      const copiedSet = copiedByUsersForSourceKey.get(earlyKey) ?? new Set<string>();
      copiedSet.add(late.user_id);
      copiedByUsersForSourceKey.set(earlyKey, copiedSet);
    } else {
      const ambigReasons = earlyExtFlag
        ? [
            'ارسال زودتر خودش دارای سیگنال قوی منبع خارجی/Paste است؛ جهت کپی قطعی نیست',
            gapSec >= 300
              ? `فاصله ارسال: ${formatCollusionTimeGapFa(gapSec)}`
              : 'فاصله زمانی نزدیک',
          ]
        : [
            gapSec >= 300
              ? `فاصله زمانی ${formatCollusionTimeGapFa(gapSec)} اما شواهد نگارش دو طرف نزدیک به هم است`
              : 'ارسال تقریباً هم‌زمان — تشخیص منبع نیازمند بررسی انسانی است',
          ];

      recordOutcome(earlyKey, {
        role: 'ambiguous',
        confidence: 'low',
        peer: late,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        shared_fp_count: pair.shared_fp_count,
        time_delta_seconds: earlyDelta,
        authorship_score_self: authEarly,
        authorship_score_peer: authLate,
        reasons_fa: ambigReasons,
      });
      recordOutcome(lateKey, {
        role: 'ambiguous',
        confidence: 'low',
        peer: early,
        ast_similarity: pair.ast_similarity,
        containment: pair.containment,
        shared_fp_count: pair.shared_fp_count,
        time_delta_seconds: lateDelta,
        authorship_score_self: authLate,
        authorship_score_peer: authEarly,
        reasons_fa: ambigReasons,
      });
    }
  }

  const out = new Map<string, CollusionRoleEvidence>();
  for (const [userKey, outcomes] of candidatesByUserKey.entries()) {
    outcomes.sort((a, b) => {
      const rp = ROLE_PRIORITY[b.role] - ROLE_PRIORITY[a.role];
      if (rp !== 0) return rp;
      const cr = CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence];
      if (cr !== 0) return cr;
      const sim = b.ast_similarity - a.ast_similarity;
      if (sim !== 0) return sim;
      return b.shared_fp_count - a.shared_fp_count;
    });

    const chosen = outcomes[0];
    const copiedByCount =
      chosen.role === 'probable_source' ? (copiedByUsersForSourceKey.get(userKey)?.size ?? 1) : 0;

    out.set(userKey, {
      role: chosen.role,
      confidence: chosen.confidence,
      peer_user_id: chosen.peer.user_id,
      peer_uid: chosen.peer.uid,
      peer_name: chosen.peer.name,
      ast_similarity: Math.round(chosen.ast_similarity * 10) / 10,
      containment: Math.round(chosen.containment * 10) / 10,
      shared_fp_count: chosen.shared_fp_count,
      time_delta_seconds: chosen.time_delta_seconds,
      authorship_score_self: chosen.authorship_score_self,
      authorship_score_peer: chosen.authorship_score_peer,
      copied_by_count: copiedByCount,
      reasons_fa: chosen.reasons_fa,
    });
  }

  return out;
}
