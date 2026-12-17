import {
  type CollusionRoleEvidence,
  type PairRenameEvidence,
  formatCollusionTimeGapFa,
} from './collusion-heuristics.js';

export interface StaffMatchedPeerInput {
  pairId: string;
  peerName: string;
  astSimilarity: number;
  containment: number;
  sharedFpCount: number;
  timeGapSeconds: number | null;
  sharedBugSignal?: boolean;
}

export interface StaffSyllabusViolationItem {
  code: string;
  label: string;
}

export interface StaffCaseSummaryInput {
  riskScore: number;
  submissionScore: number | null;
  craftVerified: boolean;
  craftIneligibleReason: string | null;
  totalTypedChars: number;
  totalPastedChars: number;
  maxSinglePasteChars: number;
  snapshotCount: number;
  terminalRuns: number;
  terminalSuspiciousCmds: number;
  unexplainedChars: number;
  activeSolveSeconds: number | null;
  maxSimilarity: number;
  solutionSimilarity: number;
  aiCanarySimilarity: number;
  crossTermSimilarity: number;
  crossTermIsSelf?: boolean;
  crossTermLabel?: string | null;
  foreignWatermarkUids: string[];
  codeLines: number;
  factorCodes?: string[];
  processMetrics?: Record<string, unknown>;
  driftScore?: number;
  matchedPeers?: StaffMatchedPeerInput[];
  collusionPeerNameResolved?: string | null;
}

export interface StaffCollusionRoleSummary {
  role: 'probable_source' | 'probable_copier' | 'shared_external_source' | 'ambiguous';
  confidence: 'high' | 'medium' | 'low';
  badgeLabelFa: string;
  badgeTone: 'copier' | 'source' | 'danger' | 'warning';
  peerName: string | null;
  peerUserId: string | null;
  timeDeltaLabelFa: string | null;
  copiedByCount: number;
  authorshipScoreSelf: number;
  authorshipScorePeer: number;
  reasonsFa: string[];
  scoreImpactFa: string;
}

export interface StaffCaseSummary {
  headlineFa: string;
  whatToCheckSteps: string[];
  verdictGuideFa: string;
  collusionRoleSummary: StaffCollusionRoleSummary | null;
  topPeer: {
    pairId: string;
    peerName: string;
    astSimilarity: number;
    sharedFpCount: number;
    timeGapHours: number | null;
  } | null;
  telemetrySummary: {
    prePassPaste: number;
    maxSinglePaste: number;
    postPassPaste: number;
    prePassNovelJump: number;
    postPassNovelJump: number;
    selfCopiedChars: number;
    reclassifiedSelfPasteChars: number;
    syllabusViolations: StaffSyllabusViolationItem[];
    driftDetails: string[];
    selfCopyVerifiedClean: boolean;
    postPassNovelDump: boolean;
    linearTranscriptionTier: 'none' | 'corroborated_transcription' | 'standalone_linear';
    linearCorroborators: string[];
    structuralBacktracks: number;
    majorDeletes: number;
    syntaxDebugMismatch: boolean;
    syntaxRepairSeconds: number;
    pauseDensityPer100: number;
    focusLosses: number;
    blurTypingCycles: number;
    renameEvidence: PairRenameEvidence | null;
  };
}

function readNum(obj: Record<string, unknown> | undefined, key: string): number {
  const val = obj?.[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : 0;
}

function readBool(obj: Record<string, unknown> | undefined, key: string): boolean {
  return obj?.[key] === true;
}

function readStringArray(obj: Record<string, unknown> | undefined, key: string): string[] {
  const val = obj?.[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === 'string');
}

function readRenameEvidence(obj: Record<string, unknown> | undefined): PairRenameEvidence | null {
  const raw = obj?.pair_rename_evidence;
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.bijection_consistency !== 'number') return null;
  const mapSample: [string, string][] = Array.isArray(r.rename_map_sample)
    ? r.rename_map_sample.filter(
        (pair): pair is [string, string] =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          typeof pair[0] === 'string' &&
          typeof pair[1] === 'string',
      )
    : [];
  const preservedRare = Array.isArray(r.preserved_rare_vars)
    ? r.preserved_rare_vars.filter((v): v is string => typeof v === 'string')
    : [];
  const fossilsFa = Array.isArray(r.fossil_labels_fa)
    ? r.fossil_labels_fa.filter((v): v is string => typeof v === 'string')
    : [];
  return {
    bijection_consistency: r.bijection_consistency,
    aligned_stmts: typeof r.aligned_stmts === 'number' ? r.aligned_stmts : 0,
    renamed_var_count: typeof r.renamed_var_count === 'number' ? r.renamed_var_count : 0,
    rename_map_sample: mapSample,
    preserved_rare_vars: preservedRare,
    shared_fossil_count: typeof r.shared_fossil_count === 'number' ? r.shared_fossil_count : 0,
    fossil_labels_fa: fossilsFa,
  };
}

function readSyllabusViolations(
  obj: Record<string, unknown> | undefined,
): StaffSyllabusViolationItem[] {
  const val = obj?.syllabus_violations;
  if (!Array.isArray(val)) return [];
  const out: StaffSyllabusViolationItem[] = [];
  for (const item of val) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as { code?: unknown }).code === 'string' &&
      typeof (item as { label?: unknown }).label === 'string'
    ) {
      out.push({
        code: (item as { code: string }).code,
        label: (item as { label: string }).label,
      });
    }
  }
  return out;
}

function toPersianNum(value: number): string {
  return Math.round(value).toLocaleString('fa-IR', { useGrouping: false });
}

function readCollusionRole(obj: Record<string, unknown> | undefined): CollusionRoleEvidence | null {
  const raw = obj?.collusion_role;
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    r.role !== 'probable_source' &&
    r.role !== 'probable_copier' &&
    r.role !== 'shared_external_source' &&
    r.role !== 'ambiguous'
  ) {
    return null;
  }
  const conf = r.confidence === 'high' || r.confidence === 'medium' ? r.confidence : 'low';
  const reasons = Array.isArray(r.reasons_fa)
    ? r.reasons_fa.filter((x): x is string => typeof x === 'string')
    : [];
  return {
    role: r.role,
    confidence: conf,
    peer_user_id: typeof r.peer_user_id === 'string' ? r.peer_user_id : null,
    peer_uid: typeof r.peer_uid === 'string' ? r.peer_uid : null,
    peer_name: typeof r.peer_name === 'string' ? r.peer_name : null,
    ast_similarity: typeof r.ast_similarity === 'number' ? r.ast_similarity : 0,
    containment: typeof r.containment === 'number' ? r.containment : 0,
    shared_fp_count: typeof r.shared_fp_count === 'number' ? r.shared_fp_count : 0,
    time_delta_seconds: typeof r.time_delta_seconds === 'number' ? r.time_delta_seconds : null,
    authorship_score_self:
      typeof r.authorship_score_self === 'number' ? r.authorship_score_self : 0,
    authorship_score_peer:
      typeof r.authorship_score_peer === 'number' ? r.authorship_score_peer : 0,
    copied_by_count: typeof r.copied_by_count === 'number' ? r.copied_by_count : 0,
    reasons_fa: reasons,
  };
}

function formatRoleTimeDeltaFa(timeDeltaSeconds: number | null): string | null {
  if (timeDeltaSeconds == null || Math.abs(timeDeltaSeconds) < 60) return null;
  const formatted = formatCollusionTimeGapFa(Math.abs(timeDeltaSeconds));
  return timeDeltaSeconds < 0 ? `${formatted} زودتر` : `${formatted} دیرتر`;
}

function buildCollusionRoleSummary(
  roleEv: CollusionRoleEvidence | null,
  input: StaffCaseSummaryInput,
): StaffCollusionRoleSummary | null {
  if (!roleEv || roleEv.role === 'none') return null;

  const peerName =
    input.collusionPeerNameResolved ??
    roleEv.peer_name ??
    roleEv.peer_uid ??
    (roleEv.peer_user_id ? `دانشجو #${roleEv.peer_user_id}` : null);
  const timeDeltaLabelFa = formatRoleTimeDeltaFa(roleEv.time_delta_seconds);

  if (roleEv.role === 'probable_copier') {
    const plusPts = roleEv.confidence === 'high' ? '۱۵' : '۱۰';
    const badgeLabelFa =
      roleEv.confidence === 'high' ? 'کپی‌کننده احتمالی' : 'احتمال کپی‌کننده (متوسط)';
    return {
      role: 'probable_copier',
      confidence: roleEv.confidence,
      badgeLabelFa,
      badgeTone: 'copier',
      peerName,
      peerUserId: roleEv.peer_user_id,
      timeDeltaLabelFa,
      copiedByCount: 0,
      authorshipScoreSelf: roleEv.authorship_score_self,
      authorshipScorePeer: roleEv.authorship_score_peer,
      reasonsFa: roleEv.reasons_fa,
      scoreImpactFa: `+${plusPts} امتیاز تشدید کپی‌کننده و تعلیق نشان VS Code تا بررسی TA`,
    };
  }

  if (roleEv.role === 'probable_source') {
    const pctText = roleEv.confidence === 'high' ? '۶۰٪' : '۴۰٪';
    const copiedSuffix =
      roleEv.copied_by_count > 1 ? ` (منبع برای ${toPersianNum(roleEv.copied_by_count)} نفر)` : '';
    return {
      role: 'probable_source',
      confidence: roleEv.confidence,
      badgeLabelFa: `نویسنده / منبع احتمالی${copiedSuffix}`,
      badgeTone: 'source',
      peerName,
      peerUserId: roleEv.peer_user_id,
      timeDeltaLabelFa,
      copiedByCount: roleEv.copied_by_count,
      authorshipScoreSelf: roleEv.authorship_score_self,
      authorshipScorePeer: roleEv.authorship_score_peer,
      reasonsFa: roleEv.reasons_fa,
      scoreImpactFa: `تعدیل ${pctText} از جریمه تشابه و حذف جریمه کلون؛ فقط فرآیند اختصاصی خودش محاسبه می‌شود.`,
    };
  }

  if (roleEv.role === 'shared_external_source') {
    return {
      role: 'shared_external_source',
      confidence: roleEv.confidence,
      badgeLabelFa: 'منبع خارجی / AI مشترک',
      badgeTone: 'danger',
      peerName,
      peerUserId: roleEv.peer_user_id,
      timeDeltaLabelFa,
      copiedByCount: 0,
      authorshipScoreSelf: roleEv.authorship_score_self,
      authorshipScorePeer: roleEv.authorship_score_peer,
      reasonsFa: roleEv.reasons_fa,
      scoreImpactFa:
        '+۸ امتیاز تشدید منبع خارجی مشترک (هر دو طرف Paste/جهش دارند — بدون تخفیف منبع)',
    };
  }

  return {
    role: 'ambiguous',
    confidence: 'low',
    badgeLabelFa: 'جهت نامشخص (نیازمند بررسی)',
    badgeTone: 'warning',
    peerName,
    peerUserId: roleEv.peer_user_id,
    timeDeltaLabelFa,
    copiedByCount: 0,
    authorshipScoreSelf: roleEv.authorship_score_self,
    authorshipScorePeer: roleEv.authorship_score_peer,
    reasonsFa: roleEv.reasons_fa,
    scoreImpactFa: 'تفاوت جهت قطعی نبود؛ امتیاز تشابه متعادل اعمال شده و تشخیص منبع با TA است.',
  };
}

/**
 * Produces plain-Persian, non-jargon triage guidance for TAs (including new or amateur reviewers)
 * explaining what actually happened in a submission, exact inspection steps, and verdict criteria.
 */
export function buildStaffCaseSummary(input: StaffCaseSummaryInput): StaffCaseSummary {
  const pm = input.processMetrics;
  const postPassPaste = readNum(pm, 'post_pass_pasted_chars');
  const prePassNovelJump = readNum(pm, 'pre_pass_max_novel_jump');
  const postPassNovelJump = readNum(pm, 'post_pass_max_novel_jump');
  const postPassMaxSinglePaste = readNum(pm, 'post_pass_max_single_paste');
  const selfCopiedChars = readNum(pm, 'self_copied_jump_chars');
  const reclassifiedSelfPasteChars = readNum(pm, 'reclassified_self_paste_chars');
  const selfCopyVerifiedClean = readBool(pm, 'self_copy_verified_clean');
  const postPassNovelDump = readBool(pm, 'post_pass_novel_dump');
  const structuralBacktracks = readNum(pm, 'structural_backtracks');
  const majorDeletes = readNum(pm, 'major_deletes');
  const syntaxDebugMismatch = readBool(pm, 'syntax_debug_mismatch');
  const syntaxRepairSeconds = readNum(pm, 'syntax_repair_seconds');
  const pauseDensityPer100 = readNum(pm, 'pause_density_per_100');
  const focusLosses = readNum(pm, 'total_focus_losses');
  const blurTypingCycles = readNum(pm, 'total_blur_typing_cycles');
  const linearCorroborators = readStringArray(pm, 'linear_corroborators');
  const rawTier = pm?.linear_transcription_tier;
  const linearTranscriptionTier: 'none' | 'corroborated_transcription' | 'standalone_linear' =
    rawTier === 'corroborated_transcription' || rawTier === 'standalone_linear' ? rawTier : 'none';
  const renameEvidence = readRenameEvidence(pm);
  const syllabusViolations = readSyllabusViolations(pm);
  const driftDetails = readStringArray(pm, 'drift_details');
  const factorCodes = new Set(input.factorCodes ?? []);
  const rawRole = readCollusionRole(pm);
  const collusionRoleSummary = buildCollusionRoleSummary(rawRole, input);

  const peers = [...(input.matchedPeers ?? [])].sort(
    (a, b) => b.astSimilarity - a.astSimilarity || b.sharedFpCount - a.sharedFpCount,
  );
  const bestPeerRaw: StaffMatchedPeerInput | null = peers.length > 0 ? peers[0] : null;
  const topPeer = bestPeerRaw
    ? {
        pairId: bestPeerRaw.pairId,
        peerName: bestPeerRaw.peerName,
        astSimilarity: bestPeerRaw.astSimilarity,
        sharedFpCount: bestPeerRaw.sharedFpCount,
        timeGapHours:
          bestPeerRaw.timeGapSeconds != null
            ? Math.round((bestPeerRaw.timeGapSeconds / 3600) * 10) / 10
            : null,
      }
    : null;

  const totalExt = input.totalTypedChars + input.totalPastedChars;
  const pasteRatioPct = totalExt > 0 ? Math.round((input.totalPastedChars / totalExt) * 100) : 0;
  const isBlindPaste =
    factorCodes.has('near_total_blind_paste') ||
    (!selfCopyVerifiedClean &&
      input.totalPastedChars >= 250 &&
      input.maxSinglePasteChars >= 220 &&
      pasteRatioPct >= 85 &&
      input.totalTypedChars < 100);
  const isClone =
    factorCodes.has('high_confidence_clone') ||
    (topPeer !== null && topPeer.astSimilarity >= 88 && topPeer.sharedFpCount >= 25);

  let headlineFa = '';
  const whatToCheckSteps: string[] = [];
  let verdictGuideFa = '';

  if (input.foreignWatermarkUids.length > 0) {
    headlineFa = `کد ارسالی حاوی ردپای مخفی فایل دانشجوی دیگری است (${input.foreignWatermarkUids.length} شناسه).`;
    whatToCheckSteps.push(
      '۱. ابتدا دکمه «بازپخش» را بزنید تا ببینید کد در چه لحظه‌ای وارد فایل دانشجو شده است.',
      '۲. اگر هم‌کلاسی هم‌خوشه‌ای وجود دارد، دکمه «مقایسه با هم‌کلاسی» را باز کنید.',
      '۳. در گفت‌وگو یا دفاع شفاهی ۲ دقیقه‌ای از دانشجو منبع کد را بپرسید.',
    );
    verdictGuideFa =
      'وجود ردپای مخفی فایل شخص دیگر مدرک مستقیم انتقال فایل است؛ اگر توضیح موجهی در دفاع شفاهی ارائه نشد «تأیید تخلف» را ثبت کنید.';
  } else if (collusionRoleSummary?.role === 'shared_external_source') {
    const peerLabel = collusionRoleSummary.peerName ?? 'هم‌کلاسی';
    headlineFa = `احتمال کپی هر دو دانشجو از یک منبع خارجی یا AI مشترک: شباهت ${toPersianNum(rawRole?.ast_similarity ?? input.maxSimilarity)}٪ با «${peerLabel}» همراه با Paste حجیم یا جهش یکجای کد (بدون تخفیف منبع).`;
    whatToCheckSteps.push(
      `۱. روی «مقایسه با ${peerLabel}» کلیک کنید و شباهت ساختار را بررسی نمایید.`,
      '۲. با «بازپخش» لحظه Paste/جهش کد را ببینید و «مرجع/AI» را هم چک کنید.',
      '۳. از هر دو دانشجو در «دفاع شفاهی» منطق خط‌به‌خط کد را بپرسید.',
    );
    verdictGuideFa =
      'وقتی هر دو ارسال با وجود تشابه بالا، خودشان Paste یا جهش مشکوک دارند، هیچ‌کدام منبع اصیل نیستند و احتمال استفاده مشترک از کد بیرونی یا AI بالاست.';
  } else if (isBlindPaste) {
    headlineFa = `تقریباً کل کد قبل از قبولی یکجا Paste شده است (${toPersianNum(pasteRatioPct)}٪ Paste؛ فقط ${toPersianNum(input.totalTypedChars)} حرف تایپ واقعی و جهش ${toPersianNum(prePassNovelJump)} کاراکتری روی سرور).`;
    whatToCheckSteps.push(
      '۱. روی «بازپخش» کلیک کنید و «پرش به جهش بزرگ» را بزنید تا ظاهر شدن یکجای کد را ببینید.',
      '۲. روی «دفاع شفاهی» بزنید و ۲ سوال از منطق خط‌به‌خط کد در جلسه/چت بپرسید.',
      ...(input.aiCanarySimilarity >= 65
        ? ['۳. به دلیل شباهت با الگوی AI، «مرجع/AI» را هم نگاه کنید.']
        : [
            '۳. بررسی کنید دانشجو همین الگو را در چند سوال دیگر این تمرین هم تکرار کرده است یا نه (در پرونده دانشجو).',
          ]),
    );
    verdictGuideFa =
      'وقتی هم کلاینت Paste بالای ۹۰٪ ثبت کرده و هم روی سرور یک بلوک بزرگ ناگهانی ظاهر شده، به احتمال زیاد کد از بیرون (AI یا فرد دیگر) آماده و کپی شده است؛ در صورت ناتوانی در توضیح کد، «تأیید تخلف» یا حداقل «دعوت به دفاع شفاهی» بزنید.';
  } else if (collusionRoleSummary?.role === 'probable_copier') {
    const peerLabel = collusionRoleSummary.peerName ?? topPeer?.peerName ?? 'منبع';
    const timeNote = collusionRoleSummary.timeDeltaLabelFa
      ? `ارسال ${collusionRoleSummary.timeDeltaLabelFa} از منبع`
      : 'ارسال پس از منبع';
    const simPct = rawRole?.ast_similarity ?? topPeer?.astSimilarity ?? input.maxSimilarity;
    const sharedFp = rawRole?.shared_fp_count ?? topPeer?.sharedFpCount ?? 0;
    const extraProcess =
      input.totalPastedChars === 0
        ? linearTranscriptionTier === 'corroborated_transcription'
          ? ' — با نگارش خطی بدون عقب‌گرد ساختاری و شواهد رونویسی دستی'
          : prePassNovelJump >= 120
            ? ` — بدون Paste و با جهش ${toPersianNum(prePassNovelJump)} کاراکتری روی سرور`
            : ' — احتمال رونویسی دستی و تغییر نام متغیرها'
        : ` — همراه با ${toPersianNum(input.totalPastedChars)} کاراکتر Paste`;
    headlineFa = `احتمال کپی یا رونویسی از «${peerLabel}» (${timeNote}، ${simPct}٪ شباهت ساختاری / ${toPersianNum(sharedFp)} قطعه مشترک${extraProcess}).`;
    whatToCheckSteps.push(
      `۱. روی «مقایسه با ${peerLabel}» کلیک کنید و ترتیب شرط‌ها و منطق را کنار هم ببینید (تغییر نام متغیرها بدون تغییر ساختار خیلی رایج است).`,
      '۲. در «بازپخش» بررسی کنید کد چطور و با چه سرعتی نوشته شده یا آیا بدون دیباگ یک‌ضرب اصلاح شده است.',
      '۳. با «دفاع شفاهی» ۲ سوال از منطق کد بپرسید؛ اگر توضیح قانع‌کننده نداشت، تخلف کپی‌کننده محرز است.',
    );
    verdictGuideFa =
      'با توجه به زمان دیرتر ارسال و ضعف شواهد نگارش/جهش ناگهانی در برابر منبع، احتمال کپی‌کننده بودن این دانشجو بالاست؛ در مقایسه کد و دفاع شفاهی این فرد باید پاسخ‌گوی اول باشد.';
  } else if (collusionRoleSummary?.role === 'probable_source') {
    const peerLabel = collusionRoleSummary.peerName ?? topPeer?.peerName ?? 'هم‌کلاسی';
    const timeNote = collusionRoleSummary.timeDeltaLabelFa
      ? ` (ارسال ${collusionRoleSummary.timeDeltaLabelFa})`
      : '';
    const ownProcessNote = postPassNovelDump
      ? ` توجه: پس از قبولی یک بلوک ${toPersianNum(postPassMaxSinglePaste)} کاراکتری جدید Paste شده که مستقل از کپی بررسی می‌شود.`
      : input.totalPastedChars >= 120 && !selfCopyVerifiedClean
        ? ` توجه: در پرونده خودش ${toPersianNum(input.totalPastedChars)} کاراکتر Paste خارجی نیز ثبت شده است.`
        : '';
    const fpCount = rawRole?.shared_fp_count ?? topPeer?.sharedFpCount ?? 0;
    headlineFa = `احتمالاً نویسنده و منبع اولیه در تشابه با «${peerLabel}» است${timeNote} (${toPersianNum(input.snapshotCount)} اسنپ‌شات، ${toPersianNum(input.terminalRuns)} اجرای ترمینال، ${toPersianNum(fpCount)} قطعه مشترک) — جریمه تشابه تعدیل شده است.${ownProcessNote}`;
    whatToCheckSteps.push(
      `۱. «مقایسه با ${peerLabel}» را صرفاً برای بررسی احتمال اشتراک‌گذاری عمدی کد باز کنید.`,
      ...(postPassNovelDump || input.totalPastedChars >= 120
        ? [
            '۲. چون Paste یا جایگزینی بعد از قبولی در پرونده خودش ثبت شده، حتماً «بازپخش» را هم چک کنید.',
          ]
        : [
            '۲. تاریخچه نگارش این دانشجو زودتر و قوی‌تر است؛ برای او سخت‌گیری کپی‌کننده اعمال نمی‌شود مگر اشتراک‌گذاری آگاهانه محرز شود.',
          ]),
      '۳. در گفت‌وگوی کوتاه بپرسید آیا فایل را برای هم‌کلاسی ارسال کرده یا کدش بدون اطلاع برداشته شده است.',
    );
    verdictGuideFa =
      'نویسنده اصلی نباید جریمه برابر با کپی‌کننده بگیرد؛ اگر شواهد خودش سالم است و کد را عمداً پخش نکرده، «تبرئه» یا یادداشت منبع بزنید (فقط اگر خود فرد هم Paste غیرمجاز پس از قبولی دارد طبق آن تصمیم بگیرید).';
  } else if (isClone && topPeer) {
    const postNote = postPassNovelDump
      ? ` و پس از قبولی هم ${toPersianNum(postPassMaxSinglePaste)} کاراکتر جایگزین کرده`
      : '';
    const extraText =
      input.totalPastedChars === 0
        ? ` (با وجود ۰ Paste — احتمال رونویسی دستی با تغییر نام متغیرها${postNote})`
        : ` (همراه با ${toPersianNum(input.totalPastedChars)} کاراکتر Paste${postNote})`;
    headlineFa = `کد این سوال با ارسال «${topPeer.peerName}» ${topPeer.astSimilarity}٪ شباهت ساختاری عمیق دارد (${toPersianNum(topPeer.sharedFpCount)} قطعه مشترک)${extraText}.`;
    whatToCheckSteps.push(
      `۱. دکمه «مقایسه با ${topPeer.peerName}» را بزنید و ترتیب شرط‌ها و منطق را کنار هم ببینید (به زمان ارسال دو نفر هم دقت کنید).`,
      '۲. با «بازپخش» ببینید آیا کد بدون خطا و دیباگ، یک‌ضرب از روی منبع دیگری رونویسی شده است یا نه.',
      '۳. اگر خود فرد زودتر ارسال کرده ممکن است مبدا اصلی باشد؛ برای تشخیص کپی‌کار از نویسنده، پرونده هر دو نفر را مقایسه کنید.',
    );
    verdictGuideFa =
      'روی سوال‌های طولانی (۱۵+ خط)، تطابق ساختار بالای ۹۰٪ به ندرت تصادفی است؛ با مقایسه دو کد و بررسی زمان ارسال ببینید چه کسی اول فرستاده و در دفاع شفاهی هر دو را بسنجید.';
  } else if (postPassNovelDump) {
    headlineFa = `سوال قبلاً حل شده بود، اما بعد از قبولی اول یک بلوک جدید ${toPersianNum(postPassMaxSinglePaste)} کاراکتری (جهش ${toPersianNum(postPassNovelJump)}) از بیرون Paste شده است.`;
    whatToCheckSteps.push(
      '۱. «بازپخش» را باز کنید و اسنپ‌شات‌های بعد از تیک سبز ارسال را بررسی کنید.',
      '۲. اگر کد جدید را برای گرفتن تاج سرعت/کد تمیز از AI یا منبع بیرونی آورده، وضعیت نشان VS Code به‌درستی بسته مانده است.',
    );
    verdictGuideFa =
      'چون حل اولیه قبل از این Paste انجام شده، بسته به اینکه جایگزینی صرفاً تمیزکاری بوده یا یک راه‌حل کاملاً غریبه است، «مشکوک» یا در صورت تسلط دانشجو «تبرئه» بزنید.';
  } else if (input.terminalSuspiciousCmds > 0) {
    headlineFa = `در ترمینال محیط کاری ${toPersianNum(input.terminalSuspiciousCmds)} دستور مشکوک (دانلود/شبکه/رمزگشایی) ثبت شده است.`;
    whatToCheckSteps.push(
      '۱. «بازپخش» را ببینید تا متوجه شوید کد نهایی هم‌زمان با دستور ترمینال ظاهر شده است یا نه.',
      '۲. با «دفاع شفاهی» تسلط دانشجو روی کد را بررسی کنید.',
    );
    verdictGuideFa =
      'اگر دستور غیرعادی صرفاً کنجکاوی نبوده و خروجی آن تبدیل به کد تمرین شده، پرونده را «مشکوک» یا «تأیید تخلف» علامت بزنید.';
  } else if (input.unexplainedChars >= 160 || factorCodes.has('server_sudden_jump')) {
    headlineFa = `روی سرور جهش کد بدون توضیح (${toPersianNum(Math.max(input.unexplainedChars, prePassNovelJump))} کاراکتر) بدون ثبت تایپ متناظر دیده شده است.`;
    whatToCheckSteps.push(
      '۱. «بازپخش» را بررسی کنید و ببینید فاصله بین دو ذخیره چقدر بوده است.',
      '۲. مطمئن شوید دانشجو فایل را از بیرون آپلود نکرده باشد؛ با «دفاع شفاهی» تایید بگیرید.',
    );
    verdictGuideFa =
      'ظهور ناگهانی کد بدون رویداد تایپ ممکن است از آپلود فایل، راست‌کلیک یا قطع ارتباط مرورگر باشد؛ با بازپخش و ۲ سوال شفاهی تصمیم بگیرید.';
  } else if (input.totalPastedChars >= 60 && !selfCopyVerifiedClean) {
    headlineFa = `در کنار ${toPersianNum(input.totalTypedChars)} حرف تایپ، ${toPersianNum(input.totalPastedChars)} کاراکتر Paste خارجی ثبت شده (بزرگ‌ترین تکه: ${toPersianNum(input.maxSinglePasteChars)} کاراکتر، جهش سرور: ${toPersianNum(prePassNovelJump)}).`;
    whatToCheckSteps.push(
      '۱. در «بازپخش» چک کنید تکه Pasteشده صرفاً جابه‌جایی بخشی از کد بوده یا آوردن منطق اصلی از بیرون.',
      ...(topPeer
        ? [
            `۲. هم‌زمان تشابه ${topPeer.astSimilarity}٪ با «${topPeer.peerName}» را در مقایسه دوطرفه چک کنید.`,
          ]
        : [
            '۲. اگر بخش عمده را خودش تایپ و دیباگ کرده و فقط قطعه کوچکی آورده، نیاز به سخت‌گیری زیاد نیست.',
          ]),
    );
    verdictGuideFa =
      'Pasteهای متوسط همیشه تقلب نیستند (گاهی دانشجو از نوت‌پد یا کد خودش میانی می‌آورد)؛ با نگاه ۵ ثانیه‌ای به «بازپخش» به‌راحتی قابل تشخیص است.';
  } else if (linearTranscriptionTier === 'corroborated_transcription') {
    const corrList =
      linearCorroborators.length > 0 ? ` (${linearCorroborators.join('؛ ')})` : '';
    headlineFa = `الگوی قوی رونویسی دستی شناسایی شد: کد بدون عقب‌گرد ساختاری (${toPersianNum(structuralBacktracks)} عقب‌گرد، ${toPersianNum(majorDeletes)} حذف بزرگ) از بالا به پایین تایپ شده${corrList}.`;
    whatToCheckSteps.push(
      '۱. «بازپخش» را باز کنید و ببینید کد از خط اول تا آخر یک‌طرفه تایپ شده و پس از ارسال اول چه مدت صرف اصلاح خطای چشمی/سینتکسی شده است.',
      ...(topPeer
        ? [
            `۲. «مقایسه با ${topPeer.peerName}» را باز کنید و جدول تغییر نام یک‌به‌یک متغیرها را ببینید.`,
          ]
        : ['۲. دکمه «مرجع/AI» و «سوالات دفاع شفاهی» را هم‌زمان بررسی کنید.']),
      '۳. ۲ سوال از منطق کد بپرسید؛ ناتوانی در توضیح منطق خطی که بدون تست نوشته شده نشانگر رونویسی است.',
    );
    verdictGuideFa =
      'وقتی نگارش یک‌طرفه بدون حذف ساختاری با شواهد مستقلی مثل نگاشت متغیرها، تناقض دیباگ سینتکسی یا خروج مکرر از پنجره همراه باشد، احتمال رونویسی دستی بالاست.';
  } else if (linearTranscriptionTier === 'standalone_linear') {
    headlineFa = `نگارش خطی یک‌طرفه بدون حذف ساختاری ثبت شده (${toPersianNum(structuralBacktracks)} عقب‌گرد، ${toPersianNum(majorDeletes)} حذف بزرگ، بدون مشابه در کلاس) — دو احتمال دارد.`;
    whatToCheckSteps.push(
      '۱. احتمال اول: دانشجو راه‌حل را روی کاغذ یا ادیتور دیگری طراحی کرده و بعد تمیز در VS Code وارد کرده است (کاملاً مجاز).',
      '۲. احتمال دوم: رونویسی خط‌به‌خط از روی گوشی یا ابزار AI بدون Paste کردن.',
      '۳. در یک گفت‌وگوی ۲ دقیقه‌ای منطق بخش‌های کلیدی کد را از دانشجو بپرسید و «بازپخش» را چک کنید.',
    );
    verdictGuideFa =
      'هیچ شباهتی با کلاس یا خروج مکرر پنجره ثبت نشده است؛ فقط در دفاع شفاهی تسلط دانشجو را بسنجید و اگر مسلط بود حتماً «تبرئه» بزنید.';
  } else if (factorCodes.has('cohort_linear_process_anomaly')) {
    if (factorCodes.has('ultra_fast_active')) {
      headlineFa = `سرعت حل بسیار بالاتر از میانه کلاس (${toPersianNum(input.activeSolveSeconds ?? 0)} ثانیه) همراه با نگارش خطی بدون عقب‌گرد ساختاری و بدون اجرای ترمینال (${toPersianNum(input.totalTypedChars)} حرف تایپ، ${toPersianNum(input.snapshotCount)} اسنپ‌شات) — دو احتمال دارد.`;
    } else {
      headlineFa = `نگارش کاملاً خطی و کم‌دیباگ نسبت به کلاس ثبت شده (${toPersianNum(input.totalTypedChars)} حرف تایپ، ${toPersianNum(structuralBacktracks)} عقب‌گرد ساختاری، بدون اجرای ترمینال) — دو احتمال دارد.`;
    }
    whatToCheckSteps.push(
      '۱. احتمال اول: دانشجو راه‌حل را از قبل روی کاغذ یا ادیتور دیگری آماده کرده یا تسلط بالا داشته و یک‌ضرب وارد کرده است (کاملاً مجاز).',
      '۲. احتمال دوم: رونویسی دستی خط‌به‌خط از منبع دیگر بدون استفاده از کپی/Paste.',
      '۳. با «بازپخش» مکث‌ها و ترتیب نگارش را ببینید و در صورت تردید در یک گفت‌وگوی کوتاه منطق کد را بپرسید.',
    );
    verdictGuideFa =
      'بدون ثبت Paste یا شباهت کلاسی، این الگو به تنهایی مدرک تخلف نیست؛ اگر در بازپخش یا توضیح شفاهی مسلط بود، «تبرئه» بزنید تا نشان VS Code فعال شود.';
  } else if (reclassifiedSelfPasteChars >= 40 && input.totalPastedChars === 0) {
    const fastNote = factorCodes.has('ultra_fast_active')
      ? ` (توجه: زمان حل فعال ${toPersianNum(input.activeSolveSeconds ?? 0)} ثانیه و سریع‌تر از میانه کلاس بوده است).`
      : '';
    headlineFa = `روند کدنویسی سالم است (${toPersianNum(input.totalTypedChars)} حرف تایپ، ${toPersianNum(input.snapshotCount)} اسنپ‌شات)؛ Paste کلاینت (${toPersianNum(reclassifiedSelfPasteChars)} کاراکتر) در تطبیق با اسنپ‌شات سرور تکرار/جابه‌جایی کد خود دانشجو تشخیص داده شد.${fastNote}`;
    whatToCheckSteps.push(
      '۱. بررسی خودکار سرور نشان داد هیچ کد جدید غریبه‌ای هنگام Paste وارد فایل نشده است.',
      factorCodes.has('ultra_fast_active')
        ? '۲. چون حل سریع‌تر از میانه کلاس بوده، در صورت تمایل «بازپخش» را هم ببینید.'
        : '۲. پرونده عادی است و نیاز به پیگیری ندارد.',
    );
    verdictGuideFa = 'پرونده سالم است و نیازی به ثبت تخلف نیست.';
  } else if (selfCopyVerifiedClean) {
    headlineFa = `Paste ثبت‌شده توسط کلاینت با داده‌های سرور هم‌خوانی ندارد؛ دانشجو ${toPersianNum(input.totalTypedChars)} حرف تایپ واقعی و فقط ${toPersianNum(prePassNovelJump)} کاراکتر جهش جدید داشته (کپی کد خودش یا ورودی تست).`;
    whatToCheckSteps.push(
      '۱. تایپ بالا و جهش خیلی کم سرور نشان می‌دهد دانشجو خودش کد نوشته است.',
      '۲. در صورت کنجکاوی می‌توانید نگاهی به «بازپخش» بیندازید، در غیر این صورت پرونده احتمالاً سالم است.',
    );
    verdictGuideFa =
      'این مورد به احتمال بسیار زیاد مثبت کاذب کلاینت قدیمی روی کپی/تست کد خود دانشجو است؛ پیشنهاد می‌شود «تبرئه» یا بدون اقدام بماند.';
  } else if (
    input.craftIneligibleReason === 'syllabus_violation' &&
    syllabusViolations.length > 0
  ) {
    const labels = syllabusViolations.map((v) => v.label).join('، ');
    headlineFa = `تقلبی دیده نشد، ولی از ساختار خارج از درس (${labels}) استفاده کرده؛ به همین دلیل فقط نشان VS Code فعال نشده است.`;
    whatToCheckSteps.push(
      '۱. تایپ و روند حل سالم است؛ دانشجو فقط از دستورات تدریس‌نشده استفاده کرده (مثلاً حلقه یا کتابخانه غیرمجاز).',
      '۲. نیازی به جریمه تقلب نیست؛ فقط در صورت تمایل به دانشجو یادآوری کنید کد را با مباحث مجاز بازنویسی کند.',
    );
    verdictGuideFa =
      'این وضعیت نقض آیین‌نامه مباحث تمرین (سیلابس) است نه تقلب؛ اگر دانشجو تایپ سالم داشته، می‌توانید «تبرئه» بزنید یا همین‌طور بدون تهمت رها کنید.';
  } else if (topPeer && input.totalPastedChars === 0 && input.codeLines <= 8) {
    headlineFa = `سوال کوتاه (${toPersianNum(input.codeLines)} خط) با ${topPeer.astSimilarity}٪ شباهت طبیعی به «${topPeer.peerName}»؛ دانشجو خودش تایپ کرده و ۰ Paste داشته است.`;
    whatToCheckSteps.push(
      '۱. در سوال‌های کوتاه مبانی، راه‌حل استاندارد دانشجویان به شکل طبیعی شبیه هم می‌شود.',
      '۲. با توجه به ۰ Paste و اسنپ‌شات‌های تدریجی، به احتمال زیاد کاملاً سالم است.',
    );
    verdictGuideFa =
      'روی کدهای کوتاه زیر ۸ خط با صفر Paste، شباهت ساختاری معمولاً طبیعی است و نیاز به تیک تخلف ندارد.';
  } else if (topPeer && input.totalPastedChars === 0) {
    headlineFa = `تشابه ${topPeer.astSimilarity}٪ با «${topPeer.peerName}» وجود دارد، ولی تایپ مستقیم (${toPersianNum(input.totalTypedChars)} حرف) بدون Paste ثبت شده است.`;
    whatToCheckSteps.push(
      `۱. «مقایسه با ${topPeer.peerName}» را باز کنید و نام متغیرها، نظم شرط‌ها و زمان ارسال را ببینید.`,
      '۲. با «بازپخش» چک کنید دانشجو حین حل خطاها را با ترمینال/آزمون اصلاح کرده یا کد آماده را خط‌به‌خط تایپ کرده است.',
    );
    verdictGuideFa =
      'صفر بودن Paste یعنی اگر کپی اتفاق افتاده، به‌صورت تایپ/رونویسی از روی صفحه هم‌کلاسی یا موبایل بوده؛ مقایسه دو کد + نگاه به زمان ارسال تعیین‌کننده است.';
  } else if (input.crossTermSimilarity >= 75 && input.crossTermLabel && !input.crossTermIsSelf) {
    headlineFa = `این ارسال ${input.crossTermSimilarity}٪ شبیه کدی از ترم/گروه دیگر (${input.crossTermLabel}) است.`;
    whatToCheckSteps.push(
      '۱. با «بازپخش» و «دفاع شفاهی» بررسی کنید کد از ترم قبل کپی شده یا شباهت طبیعی است.',
    );
    verdictGuideFa = 'در صورت تکرار الگوی غیرمعمول مشابه ترم قبل، از دانشجو توضیح خط‌به‌خط بخواهید.';
  } else if (factorCodes.has('ultra_fast_active')) {
    headlineFa = `سرعت حل بسیار بالاتر از میانه کلاس (${toPersianNum(input.activeSolveSeconds ?? 0)} ثانیه؛ ${toPersianNum(input.totalTypedChars)} حرف تایپ، ${toPersianNum(input.snapshotCount)} اسنپ‌شات) — نیازمند بررسی کوتاه.`;
    whatToCheckSteps.push(
      '۱. «بازپخش» را باز کنید و ببینید کد تدریجی نوشته شده یا یک‌ضرب با سرعت بالا وارد شده است.',
      '۲. با توجه به نبود Paste یا کلون، اگر دانشجو تسلط شفاهی دارد پرونده سالم است.',
    );
    verdictGuideFa = 'اگر در بازپخش یا توضیح کوتاه تسلط داشت «تبرئه» بزنید.';
  } else {
    const minText =
      input.activeSolveSeconds != null && input.activeSolveSeconds > 0
        ? ` در ${toPersianNum(Math.max(1, Math.round(input.activeSolveSeconds / 60)))} دقیقه فعالیت`
        : '';
    headlineFa = `روند کدنویسی عادی و تدریجی است (${toPersianNum(input.totalTypedChars)} حرف تایپ، ${toPersianNum(input.snapshotCount)} اسنپ‌شات${minText}، بدون نشانه کپی).`;
    whatToCheckSteps.push('۱. این ارسال در VS Code سالم ارزیابی شده و نیاز به پیگیری ندارد.');
    verdictGuideFa =
      input.riskScore < 20 &&
      (input.submissionScore ?? 0) >= 0.9999 &&
      syllabusViolations.length === 0
        ? 'در صورت خوانا بودن کد، حتی می‌توانید با دکمه «تحسین کد اصیل» دانشجو را تشویق کنید.'
        : 'پرونده عادی است و نیاز به ثبت تخلف ندارد.';
  }

  return {
    headlineFa,
    whatToCheckSteps,
    verdictGuideFa,
    collusionRoleSummary,
    topPeer,
    telemetrySummary: {
      prePassPaste: input.totalPastedChars,
      maxSinglePaste: input.maxSinglePasteChars,
      postPassPaste,
      prePassNovelJump,
      postPassNovelJump,
      selfCopiedChars,
      reclassifiedSelfPasteChars,
      syllabusViolations,
      driftDetails,
      selfCopyVerifiedClean,
      postPassNovelDump,
      linearTranscriptionTier,
      linearCorroborators,
      structuralBacktracks,
      majorDeletes,
      syntaxDebugMismatch,
      syntaxRepairSeconds,
      pauseDensityPer100,
      focusLosses,
      blurTypingCycles,
      renameEvidence,
    },
  };
}
