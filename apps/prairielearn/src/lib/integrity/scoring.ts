import { type CollusionRoleEvidence, formatCollusionTimeGapFa } from './collusion-heuristics.js';
import { evaluateLinearTranscription } from './telemetry-heuristics.js';

export const SCORING_VERSION = 2;

export type ScoringPreset =
  | 'standard_homework'
  | 'local_ide_allowed'
  | 'week1_short_code'
  | 'ai_assisted_allowed';

export type EvidenceFamily =
  | 'provenance'
  | 'similarity'
  | 'process'
  | 'ai_style'
  | 'timing'
  | 'mitigating';

export type FactorSeverity = 'critical' | 'high' | 'medium' | 'low' | 'advisory' | 'mitigating';

export interface ScoreFactor {
  family: EvidenceFamily;
  code: string;
  label: string;
  delta: number;
  severity: FactorSeverity;
}

export interface AuthenticityAxis {
  key: 'incremental' | 'debug_cycle' | 'telemetry_align' | 'independence';
  label: string;
  score: number | null;
  status: 'good' | 'warn' | 'bad' | 'na';
  details: string[];
}

export interface NextBestAction {
  code: 'watermark' | 'pair_diff' | 'replay' | 'ref_diff' | 'oral_defense' | 'kudos' | 'none';
  label: string;
  variant: 'danger' | 'warning' | 'info' | 'success' | 'secondary';
}

export interface ActiveSolveCohortStats {
  count: number;
  median: number;
  p10: number;
  mad: number;
  medianTypedChars?: number;
  medianSnapshots?: number;
}

export function computeActiveSolveBaselineStats(values: number[]): ActiveSolveCohortStats {
  const valid = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (valid.length === 0) return { count: 0, median: 0, p10: 0, mad: 0 };
  const mid = Math.floor(valid.length / 2);
  const median = valid.length % 2 === 0 ? (valid[mid - 1] + valid[mid]) / 2 : valid[mid];
  const p10Idx = Math.max(0, Math.floor((valid.length - 1) * 0.1));
  const p10 = valid[p10Idx];
  const absDevs = valid.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = absDevs.length % 2 === 0 ? (absDevs[mid - 1] + absDevs[mid]) / 2 : absDevs[mid];
  return { count: valid.length, median, p10, mad };
}

export function computeUnexplainedChars({
  workspaceId,
  snapshotCount,
  codeLen,
  snapshotMaxChars,
  starterCharCount,
  totalTyped,
  totalPasted,
  internalPasted,
  maxSnapshotJump,
}: {
  workspaceId: string | null;
  snapshotCount: number;
  codeLen: number;
  snapshotMaxChars: number;
  starterCharCount: number;
  totalTyped: number;
  totalPasted: number;
  internalPasted: number;
  maxSnapshotJump: number;
}): { netCodeGrowth: number; unexplainedChars: number; telemetryMissing: boolean } {
  const netCodeGrowth = Math.max(0, Math.max(codeLen, snapshotMaxChars) - starterCharCount);
  const totalClientInput = totalTyped + totalPasted + internalPasted;
  const explainedInput = Math.round(totalTyped * 1.45) + totalPasted + internalPasted + 80;
  const rawGap = Math.max(0, netCodeGrowth - explainedInput);
  const telemetryMissing = workspaceId != null && totalClientInput === 0 && netCodeGrowth >= 120;
  const hasTelemetryOrJump =
    totalClientInput > 0 || (snapshotCount >= 2 && maxSnapshotJump >= 180 && totalPasted < 50);

  const unexplainedChars =
    workspaceId != null &&
    snapshotCount >= 1 &&
    netCodeGrowth >= 180 &&
    rawGap >= 160 &&
    hasTelemetryOrJump
      ? rawGap
      : 0;

  return { netCodeGrowth, unexplainedChars, telemetryMissing };
}

export interface AiSignalInput {
  code: string;
  label: string;
  severity?: 'strong' | 'medium' | 'weak';
  line?: number;
}

export interface StudentScoringInput {
  preset: ScoringPreset;
  thresholdPct: number;
  workspaceId: string | null;
  passed: boolean;
  submissionScore: number | null;
  numberAttempts: number;
  codeLen: number;
  activeCodeLen?: number;
  netCodeGrowth: number;
  unexplainedChars: number;
  telemetryMissing: boolean;
  totalTyped: number;
  totalPasted: number;
  maxSinglePaste: number;
  maxBurstPaste60s: number;
  postPassMaxSinglePaste?: number;
  prePassMaxNovelJump?: number;
  postPassMaxNovelJump?: number;
  selfCopiedJumpChars?: number;
  internalPasted: number;
  questionMedianAstTokens?: number | null;
  questionMedianCodeLines?: number | null;
  maxSharedFpCount?: number;
  syllabusViolationCount?: number;
  totalBackspaces: number;
  totalUndos: number;
  totalCursorNavs: number;
  totalPauses5s: number;
  totalFocusLosses?: number;
  totalBlurTypingCycles?: number;
  reclassifiedSelfPasteChars?: number;
  snapshotCount: number;
  appendOnlyRatio: number;
  appendOnlyTransitions: number;
  structuralBacktracks?: number;
  majorDeletes?: number;
  syntaxDebugMismatch?: boolean;
  syntaxRepairSeconds?: number;
  bijectionConsistency?: number;
  sharedFossilCount?: number;
  processDriftFlagged?: boolean;
  terminalRuns: number;
  suspiciousCmds: number;
  activeSolveSeconds: number | null;
  cohortSolveStats: ActiveSolveCohortStats;
  maxSimilarity: number;
  sharedBug: boolean;
  collusionRole?: CollusionRoleEvidence | null;
  solutionSimilarity: number;
  solutionIdJaccard: number;
  aiCanarySimilarity: number;
  canaryIdJaccard: number;
  matchedCanaryName: string | null;
  crossTermSimilarity: number;
  crossTermIsSelf: boolean;
  crossTermLabel: string | null;
  foreignWatermarkUids: string[];
  aiSignals: AiSignalInput[];
  baselineConstructs: Set<string>;
  priorPythonExperience: boolean;
  driftScore: number;
  driftSource: 'in_class_baseline' | 'prior_clean_history' | 'none';
  driftDetails: string[];
  capabilityJump: boolean;
  pep8SpacingRatio: number;
  earlyReturnRatio: number;
  funcCount: number;
  codeLines: number;
  isEarlyModule: boolean;
}

export interface StudentScoringOutput {
  riskScore: number;
  rawRiskScore: number;
  dataCoverage: 'full' | 'partial' | 'code_only';
  factors: ScoreFactor[];
  reasons: string[];
  axes: AuthenticityAxis[];
  nextAction: NextBestAction;
  familyScores: Record<Exclude<EvidenceFamily, 'mitigating'>, number>;
}

const FAMILY_CAPS: Record<Exclude<EvidenceFamily, 'mitigating'>, number> = {
  provenance: 60,
  similarity: 45,
  process: 45,
  ai_style: 35,
  timing: 15,
};

const SINGLE_FAMILY_CAP = 58;

const SYLLABUS_EXEMPTABLE_CODES = new Set([
  'type_hints',
  'typing_import',
  'main_guard',
  'docstring',
  'comprehension_early',
  'lambda_early',
  'sys_stdin',
  'try_except_early',
  'walrus',
  'match_case',
  'advanced_stdlib',
  'fstring_format',
  'nested_ternary',
  'star_unpacking',
]);

function normalizeConstructKey(signalCode: string): string {
  return signalCode.replace(/_early$/, '');
}

function getPresetMultipliers(preset: ScoringPreset) {
  switch (preset) {
    case 'local_ide_allowed':
      return {
        provenance: 1,
        similarity: 1,
        processPaste: 0,
        processCmd: 1,
        aiStyle: 1,
        timing: 0,
      };
    case 'week1_short_code':
      return {
        provenance: 1,
        similarity: 0.7,
        processPaste: 1,
        processCmd: 1,
        aiStyle: 1,
        timing: 0.5,
      };
    case 'ai_assisted_allowed':
      return {
        provenance: 1,
        similarity: 1,
        processPaste: 1,
        processCmd: 1,
        aiStyle: 0,
        timing: 1,
      };
    case 'standard_homework':
    default:
      return {
        provenance: 1,
        similarity: 1,
        processPaste: 1,
        processCmd: 1,
        aiStyle: 1,
        timing: 1,
      };
  }
}

export function computeStudentIntegrityScore(input: StudentScoringInput): StudentScoringOutput {
  const mult = getPresetMultipliers(input.preset);
  const factors: ScoreFactor[] = [];

  const totalClientInput = input.totalTyped + input.totalPasted + input.internalPasted;
  const dataCoverage: 'full' | 'partial' | 'code_only' =
    input.workspaceId == null || (totalClientInput === 0 && input.snapshotCount <= 1)
      ? 'code_only'
      : totalClientInput > 0 && input.snapshotCount >= 2
        ? 'full'
        : 'partial';

  const familyRaw: Record<Exclude<EvidenceFamily, 'mitigating'>, number> = {
    provenance: 0,
    similarity: 0,
    process: 0,
    ai_style: 0,
    timing: 0,
  };

  const addFactor = (
    family: Exclude<EvidenceFamily, 'mitigating'>,
    code: string,
    label: string,
    delta: number,
    severity: FactorSeverity,
  ) => {
    const rounded = Math.round(delta);
    familyRaw[family] += rounded;
    factors.push({ family, code, label, delta: rounded, severity });
  };

  // 1. Provenance (Hard Proof)
  if (input.foreignWatermarkUids.length > 0) {
    addFactor(
      'provenance',
      'foreign_watermark',
      `واترمارک فایل دانشجوی دیگر (${input.foreignWatermarkUids.join(', ')})`,
      60 * mult.provenance,
      'critical',
    );
  }

  // 2. Code Similarity (dampen standalone AST similarity on short canonical CS1 problems)
  const isShortProblemWithCleanTelemetry =
    ((input.questionMedianCodeLines != null && input.questionMedianCodeLines <= 8) ||
      (input.questionMedianAstTokens != null && input.questionMedianAstTokens < 75)) &&
    !input.sharedBug &&
    input.totalPasted < 60 &&
    (input.prePassMaxNovelJump ?? 0) < 150;

  const role = input.collusionRole?.role ?? 'none';
  const roleConf = input.collusionRole?.confidence ?? 'low';

  const isHighConfidenceClone =
    input.maxSimilarity >= 90 &&
    (input.maxSharedFpCount ?? 0) >= 25 &&
    (input.questionMedianCodeLines ?? 0) >= 15;

  if (input.maxSimilarity >= 90) {
    addFactor(
      'similarity',
      'ast_similarity_very_high',
      `تشابه AST بسیار بالا (${input.maxSimilarity}٪)`,
      (isShortProblemWithCleanTelemetry ? 15 : 35) * mult.similarity,
      isShortProblemWithCleanTelemetry ? 'advisory' : 'high',
    );
  } else if (input.maxSimilarity >= input.thresholdPct) {
    addFactor(
      'similarity',
      'ast_similarity_high',
      `تشابه AST بالا (${input.maxSimilarity}٪)`,
      (isShortProblemWithCleanTelemetry ? 10 : 25) * mult.similarity,
      isShortProblemWithCleanTelemetry ? 'advisory' : 'medium',
    );
  }

  if (isHighConfidenceClone && role !== 'probable_source') {
    addFactor(
      'similarity',
      'high_confidence_clone',
      `کلون ساختاری روی سوال طولانی (${input.maxSharedFpCount} اثرانگشت مشترک — احتمال رونویسی با تغییر نام متغیر)`,
      15 * mult.similarity,
      'critical',
    );
  }

  if (input.sharedBug) {
    addFactor(
      'similarity',
      'shared_bug',
      'اشتراک خطای نادر قبلی با هم‌کلاسی',
      10 * mult.similarity,
      'medium',
    );
  }

  if (role === 'probable_copier' && mult.similarity > 0) {
    const delta = roleConf === 'high' ? 15 : 10;
    const gapNote =
      input.collusionRole?.time_delta_seconds != null && input.collusionRole.time_delta_seconds > 0
        ? `ارسال ${formatCollusionTimeGapFa(input.collusionRole.time_delta_seconds)} دیرتر از منبع`
        : 'الگوی کپی‌کننده نسبت به منبع';
    addFactor(
      'similarity',
      'collusion_probable_copier',
      `کپی‌کننده / گیرنده احتمالی در جفت تشابه (${gapNote})`,
      delta * mult.similarity,
      roleConf === 'high' ? 'critical' : 'high',
    );
  } else if (role === 'probable_source' && familyRaw.similarity > 0) {
    const discountRatio = roleConf === 'high' ? 0.6 : 0.4;
    const discount = Math.round(familyRaw.similarity * discountRatio);
    familyRaw.similarity = Math.max(0, familyRaw.similarity - discount);
    const gapNote =
      input.collusionRole?.time_delta_seconds != null && input.collusionRole.time_delta_seconds < 0
        ? `ارسال ${formatCollusionTimeGapFa(Math.abs(input.collusionRole.time_delta_seconds))} زودتر`
        : 'تاریخچه نگارش قوی‌تر';
    factors.push({
      family: 'mitigating',
      code: 'collusion_probable_source',
      label: `نویسنده / منبع احتمالی (${gapNote} — تعدیل جریمه تشابه؛ بررسی احتمال اشتراک‌گذاری)`,
      delta: -discount,
      severity: 'mitigating',
    });
  } else if (role === 'shared_external_source' && mult.similarity > 0) {
    addFactor(
      'similarity',
      'collusion_shared_external_source',
      'احتمال استفاده مشترک از منبع خارجی/AI (هر دو طرف Paste/جهش دارند)',
      8 * mult.similarity,
      'high',
    );
  }

  if (input.crossTermSimilarity >= input.thresholdPct && input.crossTermLabel) {
    if (input.crossTermIsSelf) {
      addFactor(
        'similarity',
        'cross_term_self',
        `ارسال مجدد کد خود از ترم قبل (${input.crossTermSimilarity}٪ — ${input.crossTermLabel})`,
        10 * mult.similarity,
        'advisory',
      );
    } else {
      addFactor(
        'similarity',
        'cross_term_other',
        `تشابه بین‌ترمی/بین‌سکشنی (${input.crossTermSimilarity}٪ — ${input.crossTermLabel})`,
        30 * mult.similarity,
        'high',
      );
    }
  }

  if (input.solutionSimilarity >= 90 && input.codeLen >= 140) {
    addFactor(
      'similarity',
      'solution_similarity',
      `تشابه بسیار بالا با راه‌حل مرجع (${input.solutionSimilarity}٪)`,
      15 * mult.similarity,
      'medium',
    );
  } else if (input.solutionIdJaccard >= 65) {
    addFactor(
      'similarity',
      'solution_identifiers',
      `اشتراک بالای نام شناسه‌ها با راه‌حل مرجع (${input.solutionIdJaccard}٪)`,
      10 * mult.similarity,
      'medium',
    );
  }

  // 3. Process & Input Integrity
  const totalExtInput = input.totalTyped + input.totalPasted;
  const pasteRatio = totalExtInput > 0 ? input.totalPasted / totalExtInput : 0;
  const isHistoricalSelfCopyPaste =
    mult.processPaste > 0 &&
    input.totalPasted >= 60 &&
    input.prePassMaxNovelJump != null &&
    input.prePassMaxNovelJump < 145 &&
    input.totalTyped >= 350 &&
    (input.terminalRuns >= 15 || (input.selfCopiedJumpChars ?? 0) >= 80);

  const isNearTotalBlindPaste =
    mult.processPaste > 0 &&
    !isHistoricalSelfCopyPaste &&
    input.totalPasted >= 250 &&
    input.maxSinglePaste >= 220 &&
    pasteRatio >= 0.85 &&
    input.totalTyped < 100 &&
    input.netCodeGrowth >= 180;

  if (mult.processPaste > 0) {
    if (isHistoricalSelfCopyPaste) {
      factors.push({
        family: 'mitigating',
        code: 'self_copy_paste_ignored',
        label:
          'Paste ثبت‌شده با جهش واقعی اسنپ‌شات سمت سرور مطابقت نداشت (احتمال کپی کد خود دانشجو یا ورودی تست)',
        delta: 0,
        severity: 'advisory',
      });
    } else {
      if ((input.reclassifiedSelfPasteChars ?? 0) >= 40 && input.totalPasted === 0) {
        factors.push({
          family: 'mitigating',
          code: 'server_reclassified_self_paste',
          label: `Paste کلاینت (${input.reclassifiedSelfPasteChars} کاراکتر) در تطبیق با اسنپ‌شات سرور جابه‌جایی/تکرار کد خود دانشجو تشخیص داده شد (بدون جریمه)`,
          delta: 0,
          severity: 'advisory',
        });
      }
      if (input.maxSinglePaste >= 120) {
        addFactor(
          'process',
          'large_paste',
          `Paste حجیم (${input.maxSinglePaste} کاراکتر)`,
          32 * mult.processPaste,
          'high',
        );
      } else if (input.maxBurstPaste60s >= 120) {
        addFactor(
          'process',
          'burst_paste_60s',
          `Paste تکه‌تکه (${input.maxBurstPaste60s} کاراکتر در ۶۰ ثانیه)`,
          24 * mult.processPaste,
          'high',
        );
      } else if (input.maxSinglePaste >= 60) {
        addFactor(
          'process',
          'suspicious_paste',
          `Paste مشکوک (${input.maxSinglePaste} کاراکتر)`,
          18 * mult.processPaste,
          'medium',
        );
      }

      if (totalExtInput > 0 && input.totalPasted >= 80 && pasteRatio >= 0.6) {
        addFactor(
          'process',
          'high_paste_ratio',
          `نسبت بالای Paste (${Math.round(pasteRatio * 100)}٪)`,
          8 * mult.processPaste,
          'low',
        );
      }

      if (isNearTotalBlindPaste) {
        addFactor(
          'process',
          'near_total_blind_paste',
          `Paste تقریباً کامل کد (${Math.round(pasteRatio * 100)}٪ بدون تایپ تدریجی)`,
          25 * mult.processPaste,
          'critical',
        );
      }
    }

    if (input.unexplainedChars >= 300) {
      addFactor(
        'process',
        'unexplained_chars_high',
        `رشد کد بدون توضیح (${input.unexplainedChars} کاراکتر خارج از تایپ/Paste)`,
        24 * mult.processPaste,
        'high',
      );
    } else if (input.unexplainedChars >= 160) {
      addFactor(
        'process',
        'unexplained_chars_med',
        `رشد کد بدون توضیح (${input.unexplainedChars} کاراکتر)`,
        14 * mult.processPaste,
        'medium',
      );
    }

    if (
      (input.prePassMaxNovelJump ?? 0) >= 180 &&
      input.totalPasted < 60 &&
      input.totalTyped < 100
    ) {
      addFactor(
        'process',
        'server_sudden_jump',
        `جهش ناگهانی کد جدید سمت سرور (${input.prePassMaxNovelJump} کاراکتر)`,
        28 * mult.processPaste,
        'high',
      );
    }

    if ((input.postPassMaxNovelJump ?? 0) >= 180 && (input.postPassMaxSinglePaste ?? 0) >= 160) {
      addFactor(
        'process',
        'post_pass_novel_paste',
        `جایگزینی یکجای کد جدید پس از قبولی (${input.postPassMaxSinglePaste} کاراکتر)`,
        24 * mult.processPaste,
        'high',
      );
    }

    if (
      input.passed &&
      input.snapshotCount <= 1 &&
      input.codeLen >= 120 &&
      input.totalPasted >= 60 &&
      !isHistoricalSelfCopyPaste
    ) {
      addFactor(
        'process',
        'single_snapshot_paste',
        'ارسال کامل بدون تاریخچه تدریجی کدنویسی',
        8 * mult.processPaste,
        'low',
      );
    }
  }

  if (input.suspiciousCmds > 0) {
    addFactor(
      'process',
      'suspicious_terminal_cmds',
      `دستور مشکوک در ترمینال (${input.suspiciousCmds} مورد)`,
      15 * mult.processCmd,
      'high',
    );
  }

  const linearEval = evaluateLinearTranscription({
    editorTypedChars: input.totalTyped,
    editorBackspaces: input.totalBackspaces,
    editorUndos: input.totalUndos,
    editorCursorNavs: input.totalCursorNavs,
    editorPauses5s: input.totalPauses5s,
    focusLosses: input.totalFocusLosses,
    blurTypingCycles: input.totalBlurTypingCycles,
    appendOnlyRatio: input.appendOnlyRatio,
    appendOnlyTransitions: input.appendOnlyTransitions,
    structuralBacktracks: input.structuralBacktracks,
    majorDeletes: input.majorDeletes,
    syntaxDebugMismatch: input.syntaxDebugMismatch,
    syntaxRepairSeconds: input.syntaxRepairSeconds,
    maxSimilarity: input.maxSimilarity,
    maxSharedFpCount: input.maxSharedFpCount,
    bijectionConsistency: input.bijectionConsistency,
    sharedFossilCount: input.sharedFossilCount,
    processDriftFlagged: input.processDriftFlagged,
    codeLines: input.codeLines,
    terminalRuns: input.terminalRuns,
    numberAttempts: input.numberAttempts,
    passed: input.passed,
  });
  if (linearEval.tier === 'corroborated_transcription' && linearEval.reason && mult.processPaste > 0) {
    addFactor(
      'process',
      'linear_transcription',
      linearEval.reason,
      18 * mult.processPaste,
      'high',
    );
  } else if (linearEval.tier === 'standalone_linear' && linearEval.reason && mult.processPaste > 0) {
    addFactor(
      'process',
      'linear_transcription_standalone',
      linearEval.reason,
      10 * mult.processPaste,
      'medium',
    );
  }

  const effectiveCodeLen = Math.max(input.netCodeGrowth, input.activeCodeLen ?? 0);
  const medTyped = input.cohortSolveStats.medianTypedChars ?? 0;
  const cohortNonTrivialQuestion =
    input.cohortSolveStats.median >= 500 ||
    (input.questionMedianCodeLines ?? 0) >= 10 ||
    input.codeLines >= 10;
  const cohortLinearAnomalyFlagged =
    mult.processPaste > 0 &&
    input.passed &&
    linearEval.tier === 'none' &&
    dataCoverage === 'full' &&
    input.cohortSolveStats.count >= 8 &&
    cohortNonTrivialQuestion &&
    input.appendOnlyTransitions >= 3 &&
    input.appendOnlyRatio >= 0.9 &&
    (input.structuralBacktracks ?? 0) === 0 &&
    (input.majorDeletes ?? 0) === 0 &&
    input.totalUndos <= 1 &&
    input.terminalRuns === 0 &&
    input.numberAttempts <= 2 &&
    ((input.activeSolveSeconds != null &&
      input.activeSolveSeconds <= input.cohortSolveStats.median * 0.65) ||
      (medTyped >= 180 && input.totalTyped <= medTyped * 0.72) ||
      input.numberAttempts === 1);

  if (cohortLinearAnomalyFlagged) {
    const fastRelative =
      input.activeSolveSeconds != null &&
      input.cohortSolveStats.median > 0 &&
      input.activeSolveSeconds <= input.cohortSolveStats.median * 0.4;
    const medText = medTyped >= 50 ? ` در برابر میانه ${Math.round(medTyped)}` : '';
    addFactor(
      'process',
      'cohort_linear_process_anomaly',
      `نگارش خطی و کم‌دیباگ نسبت به کلاس (تایپ ${input.totalTyped}${medText}، بدون ترمینال و عقب‌گرد)`,
      (fastRelative ? 14 : 10) * mult.processPaste,
      'medium',
    );
  }

  // 4. AI & Stylometry
  const healthyProcess =
    dataCoverage === 'full' &&
    input.totalPasted < 40 &&
    input.maxBurstPaste60s < 60 &&
    input.unexplainedChars === 0 &&
    linearEval.tier === 'none' &&
    input.snapshotCount >= 4 &&
    (input.terminalRuns >= 2 || input.numberAttempts >= 2);

  if (input.aiCanarySimilarity >= input.thresholdPct) {
    const cname = input.matchedCanaryName ? ` — ${input.matchedCanaryName}` : '';
    addFactor(
      'ai_style',
      'ai_canary_match',
      `تشابه با کد قناری AI (${input.aiCanarySimilarity}٪${cname})`,
      25 * mult.aiStyle,
      mult.aiStyle > 0 ? 'high' : 'advisory',
    );
  } else if (input.canaryIdJaccard >= 65) {
    const cname = input.matchedCanaryName ? ` — ${input.matchedCanaryName}` : '';
    addFactor(
      'ai_style',
      'ai_canary_identifiers',
      `اشتراک بالای نام شناسه‌ها با قناری AI (${input.canaryIdJaccard}٪${cname})`,
      12 * mult.aiStyle,
      mult.aiStyle > 0 ? 'medium' : 'advisory',
    );
  }

  let weightedAiPoints = 0;
  let activeAiCount = 0;
  let exemptedCount = 0;
  for (const sig of input.aiSignals) {
    const normKey = normalizeConstructKey(sig.code);
    const isExemptable = SYLLABUS_EXEMPTABLE_CODES.has(sig.code);
    const isExempt =
      isExemptable && (input.priorPythonExperience || input.baselineConstructs.has(normKey));
    if (isExempt) {
      exemptedCount += 1;
      continue;
    }
    activeAiCount += 1;
    const pts = sig.severity === 'strong' ? 10 : sig.severity === 'weak' ? 3 : 6;
    weightedAiPoints += pts;
  }
  weightedAiPoints = Math.min(22, weightedAiPoints);

  if (activeAiCount > 0) {
    const adjusted = healthyProcess ? Math.round(weightedAiPoints * 0.5) : weightedAiPoints;
    const suffix = healthyProcess ? ' (فرآیند تایپ سالم — اطلاع‌رسانی)' : '';
    addFactor(
      'ai_style',
      'ai_llm_signals',
      `ردپای ساختار تدریس‌نشده/AI (${activeAiCount} مورد)${suffix}`,
      adjusted * mult.aiStyle,
      mult.aiStyle === 0 || healthyProcess ? 'advisory' : adjusted >= 12 ? 'medium' : 'low',
    );
  } else if (exemptedCount > 0) {
    factors.push({
      family: 'mitigating',
      code: 'baseline_experience_exempt',
      label: `ساختار پیشرفته (${exemptedCount} مورد) منطبق با سابقه/Baseline دانشجو`,
      delta: 0,
      severity: 'advisory',
    });
  }

  // Comment-stripped polished one-shot AI heuristic (S3-15)
  if (
    input.isEarlyModule &&
    input.passed &&
    input.numberAttempts === 1 &&
    input.codeLines >= 15 &&
    input.pep8SpacingRatio >= 0.96 &&
    input.funcCount >= 2 &&
    input.terminalRuns === 0 &&
    !input.priorPythonExperience
  ) {
    addFactor(
      'ai_style',
      'polished_one_shot',
      'کد یک‌ضرب با PEP8 صددرصد و بدون دیباگ در هفته‌های اول',
      4 * mult.aiStyle,
      'advisory',
    );
  }

  if (input.driftScore >= 45 && input.driftSource !== 'none') {
    const isBaseline = input.driftSource === 'in_class_baseline';
    const pts = isBaseline ? (input.driftScore >= 65 ? 15 : 8) : 8;
    const detailStr = input.driftDetails.slice(0, 2).join(' | ');
    addFactor(
      'ai_style',
      isBaseline ? 'baseline_drift' : 'history_drift',
      `${isBaseline ? 'انحراف از سبک تمرین کلاسی حضوری' : 'انحراف از روند قبلی دانشجو'} (Drift ${input.driftScore}${detailStr ? `: ${detailStr}` : ''})`,
      pts * mult.aiStyle,
      isBaseline && input.driftScore >= 65 ? 'medium' : 'advisory',
    );
  }

  if (input.capabilityJump) {
    addFactor(
      'ai_style',
      'capability_jump',
      'جهش ناگهانی توانمندی نسبت به کلاس حضوری (حل یک‌ضرب با PEP8 کامل)',
      10 * mult.aiStyle,
      'medium',
    );
  }

  // 5. Timing (Active solve velocity with cohort-relative P10/median and N >= 8 passed guard)
  if (
    mult.timing > 0 &&
    input.passed &&
    input.activeSolveSeconds != null &&
    input.activeSolveSeconds > 0 &&
    effectiveCodeLen >= 100 &&
    input.cohortSolveStats.count >= 8
  ) {
    const { p10, median } = input.cohortSolveStats;
    const fastCeiling = Math.min(p10, median * 0.28);
    const maxFastSec = Math.max(180, Math.min(360, Math.round(median * 0.3)));
    const charsPerSec = effectiveCodeLen / input.activeSolveSeconds;
    const isUltraFast =
      (median >= 240 &&
        input.activeSolveSeconds <= fastCeiling &&
        input.activeSolveSeconds <= maxFastSec) ||
      (charsPerSec >= 6.0 && input.activeSolveSeconds < 90);

    if (isUltraFast) {
      addFactor(
        'timing',
        'ultra_fast_active',
        `حل فوق‌سریع فعال (${input.activeSolveSeconds} ثانیه در برابر میانه ${Math.round(median)} ثانیه)`,
        15 * mult.timing,
        'medium',
      );
    }
  }

  // Cap each family independently (allow near-total blind paste & deep copier clones to escalate accurately)
  const isHighConfidenceCopier = role === 'probable_copier' && roleConf === 'high';
  const isHighConfidenceCopierClone = isHighConfidenceClone && isHighConfidenceCopier;
  const processCap = isNearTotalBlindPaste ? 65 : FAMILY_CAPS.process;
  const similarityCap = isHighConfidenceCopierClone
    ? 65
    : isHighConfidenceCopier
      ? 55
      : isHighConfidenceClone
        ? 50
        : FAMILY_CAPS.similarity;
  const familyScores: Record<Exclude<EvidenceFamily, 'mitigating'>, number> = {
    provenance: Math.min(FAMILY_CAPS.provenance, familyRaw.provenance),
    similarity: Math.min(similarityCap, familyRaw.similarity),
    process: Math.min(processCap, familyRaw.process),
    ai_style: Math.min(FAMILY_CAPS.ai_style, familyRaw.ai_style),
    timing: Math.min(FAMILY_CAPS.timing, familyRaw.timing),
  };

  let rawRiskScore =
    familyScores.provenance +
    familyScores.similarity +
    familyScores.process +
    familyScores.ai_style +
    familyScores.timing;

  // Corroboration Gate: High Risk (>= 65) requires hard proof (watermark / blind paste / high-confidence copier clone) OR >= 2 independent families
  const activeFamilies = (
    Object.entries(familyScores) as [Exclude<EvidenceFamily, 'mitigating'>, number][]
  ).filter(([, v]) => v >= 12);

  let riskScore = Math.min(100, rawRiskScore);
  if (
    familyScores.provenance === 0 &&
    !isNearTotalBlindPaste &&
    !isHighConfidenceCopierClone &&
    activeFamilies.length <= 1 &&
    riskScore > SINGLE_FAMILY_CAP
  ) {
    riskScore = SINGLE_FAMILY_CAP;
  }

  // Mitigating Evidence Credits (up to -15 on soft signals ONLY)
  const hasHardNegative =
    familyScores.provenance > 0 ||
    isNearTotalBlindPaste ||
    (isHighConfidenceClone && role !== 'probable_source') ||
    isHighConfidenceCopier ||
    role === 'shared_external_source' ||
    (!isHistoricalSelfCopyPaste && input.maxSinglePaste >= 120) ||
    (!isHistoricalSelfCopyPaste && input.maxBurstPaste60s >= 120) ||
    input.unexplainedChars >= 200 ||
    (input.maxSimilarity >= 90 && input.totalPasted >= 60 && !isHistoricalSelfCopyPaste);

  if (!hasHardNegative && riskScore > 0) {
    let credit = 0;
    if (input.snapshotCount >= 6 && input.appendOnlyRatio < 0.8) {
      credit += 6;
      factors.push({
        family: 'mitigating',
        code: 'incremental_history_credit',
        label: `تاریخچه نگارش تدریجی (${input.snapshotCount} اسنپ‌شات)`,
        delta: -6,
        severity: 'mitigating',
      });
    }
    if (input.terminalRuns >= 3 || input.numberAttempts >= 3) {
      credit += 5;
      factors.push({
        family: 'mitigating',
        code: 'debug_cycle_credit',
        label: `چرخه آزمون و خطای واقعی (${input.terminalRuns} ترمینال / ${input.numberAttempts} ارسال)`,
        delta: -5,
        severity: 'mitigating',
      });
    }
    if (input.driftSource === 'in_class_baseline' && input.driftScore <= 20) {
      credit += 4;
      factors.push({
        family: 'mitigating',
        code: 'baseline_alignment_credit',
        label: 'انطباق کامل سبک با تمرین کلاسی حضوری',
        delta: -4,
        severity: 'mitigating',
      });
    }
    const cappedCredit = Math.min(15, credit);
    riskScore = Math.max(0, riskScore - cappedCredit);
    rawRiskScore = Math.max(0, rawRiskScore - cappedCredit);
  }

  // Unified 4-Axis Process Authenticity Breakdown (with N/A support and numeric details)
  const axes: AuthenticityAxis[] = [];

  // Axis 1: Incremental authoring
  if (input.workspaceId == null) {
    axes.push({
      key: 'incremental',
      label: 'تدریجی بودن نگارش',
      score: null,
      status: 'na',
      details: ['بدون Workspace (ارسال فایل مستقیم)'],
    });
  } else {
    const details: string[] = [];
    let base =
      input.netCodeGrowth < 100 && input.snapshotCount >= 1
        ? 85
        : input.snapshotCount >= 4
          ? 95
          : input.snapshotCount * 25 + 15;
    details.push(`${input.snapshotCount} اسنپ‌شات`);
    if (isNearTotalBlindPaste) {
      base -= 60;
      details.push('Paste تقریباً کامل کد بدون تایپ تدریجی (-۶۰)');
    } else if ((input.prePassMaxNovelJump ?? 0) >= 180 && input.totalTyped < 150) {
      base -= 30;
      details.push('جهش ناگهانی کد جدید سمت سرور (-۳۰)');
    }
    if (linearEval.tier === 'corroborated_transcription') {
      base -= 35;
      details.push('الگوی رونویسی خطی تاییدشده (-۳۵)');
    } else if (linearEval.tier === 'standalone_linear') {
      base -= 18;
      details.push('نگارش خطی بدون حذف ساختاری — دو احتمال (-۱۸)');
    } else if (cohortLinearAnomalyFlagged) {
      base -= 18;
      details.push('نگارش کاملاً خطی و کم‌دیباگ نسبت به کلاس (-۱۸)');
    } else if (input.appendOnlyRatio >= 0.9 && input.appendOnlyTransitions >= 3) {
      base -= 10;
      details.push(`نسبت Append-Only ${Math.round(input.appendOnlyRatio * 100)}٪ (-۱۰)`);
    }
    if (input.structuralBacktracks != null || input.majorDeletes != null) {
      details.push(
        `${input.structuralBacktracks ?? 0} عقب‌گرد ساختاری، ${input.majorDeletes ?? 0} حذف بزرگ`,
      );
    }
    const score = Math.max(0, Math.min(100, base));
    axes.push({
      key: 'incremental',
      label: 'تدریجی بودن نگارش',
      score,
      status: score >= 70 ? 'good' : score >= 40 ? 'warn' : 'bad',
      details,
    });
  }

  // Axis 2: Testing & debugging
  if (input.workspaceId == null && input.numberAttempts <= 1) {
    axes.push({
      key: 'debug_cycle',
      label: 'آزمایش و دیباگ',
      score: null,
      status: 'na',
      details: ['بدون داده ترمینال Workspace'],
    });
  } else {
    const details: string[] = [];
    const totalChecks = input.terminalRuns + Math.max(0, input.numberAttempts - 1);
    let base = totalChecks >= 3 ? 95 : totalChecks === 2 ? 80 : totalChecks === 1 ? 65 : 40;
    details.push(`${input.terminalRuns} اجرا در ترمینال، ${input.numberAttempts} ارسال`);
    if (input.suspiciousCmds > 0) {
      base -= input.suspiciousCmds * 35;
      details.push(`${input.suspiciousCmds} دستور مشکوک (-${input.suspiciousCmds * 35})`);
    }
    if (
      input.codeLines < 10 &&
      effectiveCodeLen < 180 &&
      input.passed &&
      input.totalPasted < 40 &&
      !isNearTotalBlindPaste &&
      input.suspiciousCmds === 0 &&
      base < 75
    ) {
      base = 75;
      details.push('قبولی مستقیم روی سوال کوتاه (طبیعی)');
    }
    const score = Math.max(0, Math.min(100, base));
    axes.push({
      key: 'debug_cycle',
      label: 'آزمایش و دیباگ',
      score,
      status: score >= 70 ? 'good' : score >= 40 ? 'warn' : 'bad',
      details,
    });
  }

  // Axis 3: Telemetry alignment
  if (dataCoverage === 'code_only') {
    axes.push({
      key: 'telemetry_align',
      label: 'تطابق تله‌متری',
      score: null,
      status: 'na',
      details: [input.telemetryMissing ? 'تله‌متری کلاینت ثبت نشده' : 'بدون Workspace'],
    });
  } else {
    const details: string[] = [];
    const pasteDed = isHistoricalSelfCopyPaste
      ? 0
      : Math.min(55, Math.round(input.totalPasted / 5));
    const burstDed = !isHistoricalSelfCopyPaste && input.maxBurstPaste60s >= 120 ? 15 : 0;
    const gapDed = Math.min(45, Math.round(input.unexplainedChars / 6));
    if (pasteDed > 0) details.push(`Paste خارجی ${input.totalPasted} کاراکتر (-${pasteDed})`);
    if (burstDed > 0) details.push(`Burst 60s: ${input.maxBurstPaste60s} کاراکتر (-${burstDed})`);
    if (gapDed > 0) details.push(`رشد بدون توضیح ${input.unexplainedChars} کاراکتر (-${gapDed})`);
    if (isHistoricalSelfCopyPaste && details.length === 0) {
      details.push('کپی کد خود/تست با جهش اسنپ‌شات کم تطابق دارد (بدون جریمه)');
    }
    if ((input.reclassifiedSelfPasteChars ?? 0) >= 40 && details.length === 0) {
      details.push(
        `کپی/جابه‌جایی داخلی (${input.reclassifiedSelfPasteChars} کاراکتر) با اسنپ‌شات سرور خنثی شد`,
      );
    }
    if (details.length === 0) details.push('انطباق کامل تایپ و اسنپ‌شات‌ها');
    const score = Math.max(0, Math.min(100, 100 - pasteDed - burstDed - gapDed));
    axes.push({
      key: 'telemetry_align',
      label: 'تطابق تله‌متری',
      score,
      status: score >= 70 ? 'good' : score >= 40 ? 'warn' : 'bad',
      details,
    });
  }

  // Axis 4: Independence from class & AI (always computable)
  {
    const details: string[] = [];
    const effectiveCross = input.crossTermIsSelf ? 0 : input.crossTermSimilarity;
    const effectiveSol = input.solutionSimilarity >= 85 ? input.solutionSimilarity : 0;
    const maxCodeSim = Math.max(
      input.maxSimilarity,
      input.aiCanarySimilarity,
      effectiveCross,
      effectiveSol,
    );
    const isProbableSourceOnly =
      role === 'probable_source' &&
      input.aiCanarySimilarity < input.thresholdPct &&
      effectiveCross < input.thresholdPct;
    const simDed = isProbableSourceOnly
      ? Math.round(maxCodeSim * 0.25)
      : Math.round(maxCodeSim * 0.65);
    const aiDed = Math.min(25, Math.round(weightedAiPoints));
    const driftDed = input.driftScore >= 45 ? Math.min(15, Math.round(input.driftScore * 0.2)) : 0;
    const wmDed = input.foreignWatermarkUids.length > 0 ? 50 : 0;
    if (simDed > 0) {
      details.push(
        isProbableSourceOnly
          ? `منبع احتمالی در تشابه ${maxCodeSim}٪ (کسر تعدیل‌شده -${simDed})`
          : `بیشینه تشابه ${maxCodeSim}٪ (-${simDed})`,
      );
    }
    if (aiDed > 0) details.push(`سیگنال AI (-${aiDed})`);
    if (driftDed > 0) details.push(`انحراف سبک (-${driftDed})`);
    if (wmDed > 0) details.push('واترمارک خارجی (-۵۰)');
    if (details.length === 0) details.push('مستقل از کلاس، آرشیو و الگوهای AI');
    const score = Math.max(0, Math.min(100, 100 - simDed - aiDed - driftDed - wmDed));
    axes.push({
      key: 'independence',
      label: 'استقلال از کلاس و AI',
      score,
      status: score >= 70 ? 'good' : score >= 40 ? 'warn' : 'bad',
      details,
    });
  }

  // Next Best Action for TA triage
  let nextAction: NextBestAction = {
    code: 'none',
    label: 'بدون نیاز به اقدام',
    variant: 'secondary',
  };
  if (input.foreignWatermarkUids.length > 0) {
    nextAction = { code: 'watermark', label: 'بررسی فوری واترمارک', variant: 'danger' };
  } else if (role === 'shared_external_source') {
    nextAction = { code: 'replay', label: 'بررسی منبع خارجی مشترک / AI', variant: 'danger' };
  } else if (isNearTotalBlindPaste && riskScore >= 65) {
    nextAction = { code: 'replay', label: 'بازپخش جهش + دفاع شفاهی', variant: 'danger' };
  } else if (role === 'probable_copier') {
    nextAction = { code: 'pair_diff', label: 'مقایسه با منبع + دفاع شفاهی', variant: 'danger' };
  } else if (role === 'probable_source') {
    if (familyScores.process >= 25 && input.workspaceId) {
      nextAction = {
        code: 'replay',
        label: 'بازپخش فرآیند + بررسی اشتراک‌گذاری',
        variant: 'warning',
      };
    } else {
      nextAction = { code: 'pair_diff', label: 'بررسی احتمال اشتراک‌گذاری کد', variant: 'info' };
    }
  } else if (
    input.maxSimilarity >= input.thresholdPct &&
    (!isShortProblemWithCleanTelemetry || riskScore >= 30)
  ) {
    nextAction = { code: 'pair_diff', label: 'مقایسه دوطرفه با هم‌کلاسی', variant: 'danger' };
  } else if (
    input.workspaceId &&
    !isHistoricalSelfCopyPaste &&
    (input.maxSinglePaste >= 80 ||
      input.maxBurstPaste60s >= 120 ||
      input.unexplainedChars >= 160 ||
      ((input.postPassMaxNovelJump ?? 0) >= 180 && (input.postPassMaxSinglePaste ?? 0) >= 160))
  ) {
    nextAction = { code: 'replay', label: 'مشاهده جهش در بازپخش', variant: 'warning' };
  } else if (
    input.aiCanarySimilarity >= input.thresholdPct ||
    (input.solutionSimilarity >= 90 && riskScore >= 25)
  ) {
    nextAction = { code: 'ref_diff', label: 'مقایسه با مرجع/قناری AI', variant: 'warning' };
  } else if (linearEval.tier === 'corroborated_transcription' && input.workspaceId) {
    nextAction = { code: 'replay', label: 'بازپخش رونویسی خطی + دفاع شفاهی', variant: 'warning' };
  } else if (
    cohortLinearAnomalyFlagged &&
    (riskScore >= 20 || familyScores.process + familyScores.timing >= 20) &&
    input.workspaceId
  ) {
    nextAction = { code: 'replay', label: 'بررسی بازپخش / دفاع شفاهی', variant: 'warning' };
  } else if (riskScore >= 35 || linearEval.tier === 'standalone_linear') {
    nextAction = { code: 'oral_defense', label: 'دفاع شفاهی ۲دقیقه‌ای', variant: 'info' };
  } else if (
    riskScore < 20 &&
    input.passed &&
    (input.syllabusViolationCount ?? 0) === 0 &&
    axes.every((a) => a.status === 'good' || a.status === 'na')
  ) {
    nextAction = { code: 'kudos', label: 'کاندیدای Clean Code', variant: 'success' };
  }

  const reasons = factors
    .filter((f) => f.delta > 0 || f.severity === 'advisory')
    .map((f) => f.label);

  return {
    riskScore,
    rawRiskScore,
    dataCoverage,
    factors,
    reasons,
    axes,
    nextAction,
    familyScores,
  };
}
