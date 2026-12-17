import { type CollusionRole } from './collusion-heuristics.js';

export type CraftIneligibleReason =
  | 'unsolved'
  | 'syllabus_violation'
  | 'review_flagged'
  | 'foreign_watermark'
  | 'process_risk'
  | 'corroborated_risk'
  | 'high_risk'
  | 'high_similarity'
  | 'insufficient_typing'
  | 'high_paste'
  | 'insufficient_snapshots'
  | 'too_fast';

export type CraftStatus = 'verified' | 'pending' | 'ineligible';

export interface CraftEligibilityResult {
  craftVerified: boolean;
  reasonCode: CraftIneligibleReason | null;
}

export interface CraftFamilyScores {
  provenance?: number;
  similarity?: number;
  process?: number;
  ai_style?: number;
  timing?: number;
}

export interface CraftEligibilityInput {
  submissionScore: number | null;
  reviewStatus: string;
  riskScore: number;
  maxSimilarity: number;
  inMassConvergence: boolean;
  foreignWatermarkCount: number;
  syllabusViolationCount: number;
  scoringPreset: string;
  codeLength: number;
  activeCodeLen?: number;
  netCodeGrowth: number;
  codeLines: number;
  totalTyped: number;
  totalPasted: number;
  maxSinglePaste: number;
  maxBurstPaste60s?: number;
  totalBackspaces?: number;
  maxSnapshotJump?: number;
  prePassMaxNovelJump?: number;
  postPassNovelDump?: boolean;
  selfCopyVerifiedClean?: boolean;
  snapshotCount: number;
  unexplainedChars: number;
  activeSolveSeconds: number | null;
  familyScores?: CraftFamilyScores;
  collusionRole?: CollusionRole;
  collusionConfidence?: 'high' | 'medium' | 'low';
  isHighConfidenceClone?: boolean;
  linearTranscriptionTier?: 'none' | 'corroborated_transcription' | 'standalone_linear';
}

export interface CraftStudentGuidance {
  summaryFa: string;
  actionFa: string | null;
  tone: 'warning' | 'info' | 'neutral';
}

/**
 * Single source of truth for deciding whether a submission qualifies for the
 * Verified VS Code Craft badge and top-of-question efficiency/First-Blood crowns.
 * Standalone AST similarity NEVER rejects a student badge without independent
 * telemetry/stylometry corroboration or an explicit TA review flag.
 */
export function evaluateVerifiedCraftEligibility(
  input: CraftEligibilityInput,
): CraftEligibilityResult {
  if ((input.submissionScore ?? 0) < 0.9999) {
    return { craftVerified: false, reasonCode: 'unsolved' };
  }

  // Syllabus compliance applies even if a TA manually cleared plagiarism/telemetry flags.
  if (input.syllabusViolationCount > 0) {
    return { craftVerified: false, reasonCode: 'syllabus_violation' };
  }

  if (
    input.reviewStatus === 'confirmed' ||
    input.reviewStatus === 'suspicious' ||
    input.reviewStatus === 'oral_invited'
  ) {
    return { craftVerified: false, reasonCode: 'review_flagged' };
  }

  if (input.reviewStatus === 'cleared') {
    return { craftVerified: true, reasonCode: null };
  }

  if (input.foreignWatermarkCount > 0) {
    return { craftVerified: false, reasonCode: 'foreign_watermark' };
  }

  if (input.scoringPreset !== 'local_ide_allowed') {
    // Measure against net authored or active code length so deleting starter comments never zeros quotas.
    const authoredLen = Math.max(
      input.netCodeGrowth,
      input.activeCodeLen ?? 0,
      input.netCodeGrowth === 0 ? Math.max(0, input.codeLength) : 0,
    );

    const maxPaste = Math.max(40, Math.round(Math.max(authoredLen, input.totalTyped) * 0.3));
    const trivialCleanPaste =
      input.maxSinglePaste < 45 &&
      (input.prePassMaxNovelJump ?? 0) < 60 &&
      (input.familyScores?.process ?? 0) === 0 &&
      input.totalPasted <= 65;
    const pasteFlagged =
      input.postPassNovelDump === true ||
      (!input.selfCopyVerifiedClean &&
        !trivialCleanPaste &&
        (input.totalPasted > maxPaste ||
          input.maxSinglePaste >= 60 ||
          (input.maxBurstPaste60s ?? 0) >= 100));
    if (pasteFlagged) {
      return { craftVerified: false, reasonCode: 'high_paste' };
    }

    const minTyped =
      authoredLen < 40
        ? Math.max(15, Math.round(authoredLen * 0.5))
        : Math.max(20, Math.round(authoredLen * 0.55));
    const imeFallbackClean =
      input.totalPasted === 0 &&
      (input.totalBackspaces ?? 0) >= 40 &&
      input.snapshotCount >= 5 &&
      (input.maxSnapshotJump ?? 999) < 90 &&
      (input.activeSolveSeconds ?? 0) >= 60;
    if (input.totalTyped < minTyped && !imeFallbackClean) {
      return { craftVerified: false, reasonCode: 'insufficient_typing' };
    }

    const minSnapshots = authoredLen >= 150 ? 3 : 2;
    const maxUnexplained = Math.max(40, Math.round(authoredLen * 0.35));
    if (
      input.snapshotCount < minSnapshots ||
      input.unexplainedChars > maxUnexplained ||
      ((input.prePassMaxNovelJump ?? 0) >= 180 && input.totalTyped < 100)
    ) {
      return { craftVerified: false, reasonCode: 'insufficient_snapshots' };
    }

    const minActiveSec = input.codeLines >= 4 ? 20 : 10;
    if ((input.activeSolveSeconds ?? 0) < minActiveSec) {
      return { craftVerified: false, reasonCode: 'too_fast' };
    }
  }

  if (input.familyScores) {
    const fProc = input.familyScores.process ?? 0;
    const fSim = input.familyScores.similarity ?? 0;
    const fAi = input.familyScores.ai_style ?? 0;
    const fTime = input.familyScores.timing ?? 0;

    if (
      fProc >= 20 ||
      fProc + fTime >= 25 ||
      input.linearTranscriptionTier === 'corroborated_transcription'
    ) {
      return { craftVerified: false, reasonCode: 'process_risk' };
    }
    if (fSim >= 30 && !input.inMassConvergence && (fProc >= 12 || fAi >= 15 || fTime >= 15)) {
      return { craftVerified: false, reasonCode: 'corroborated_risk' };
    }
  }

  if (
    input.collusionRole === 'probable_copier' &&
    input.collusionConfidence === 'high' &&
    !input.inMassConvergence &&
    (input.isHighConfidenceClone || input.riskScore >= 50 || input.foreignWatermarkCount > 0)
  ) {
    return { craftVerified: false, reasonCode: 'corroborated_risk' };
  }

  return { craftVerified: true, reasonCode: null };
}

/**
 * Tiered, actionable student-safe guidance without leaking anti-cheat internals,
 * AST similarity, watermarks, or numeric threshold boundaries.
 */
export function getCraftGuidanceForStudent(reasonCode: string | null): CraftStudentGuidance {
  switch (reasonCode) {
    case 'unsolved':
      return {
        summaryFa:
          'برای بررسی نشان کدنویسی در VS Code و تاج‌های سوال، ابتدا باید تمام تست‌ها با نمره ۱۰۰٪ قبول شوند.',
        actionFa: 'خطاهای تست را برطرف کنید و ارسال کامل ثبت کنید.',
        tone: 'neutral',
      };
    case 'syllabus_violation':
      return {
        summaryFa:
          'در این ارسال از ساختارهای خارج از مباحث مجاز تمرین استفاده شده است؛ نمره شما کاملاً محفوظ است اما برای دریافت نشان و ثبت رکورد بالای سوال لازم است راه‌حل با مباحث مجاز نوشته شود.',
        actionFa:
          'ساختارهای مشخص‌شده در هشدار بالای صفحه را با دستورات مجاز همین جلسه جایگزین کنید و در VS Code دوباره بفرستید (نمره ۱۰۰٪ قبلی شما حفظ می‌شود).',
        tone: 'warning',
      };
    case 'review_flagged':
      return {
        summaryFa: 'وضعیت اصالت این ارسال در حال بررسی توسط کادر آموزشی است.',
        actionFa: null,
        tone: 'info',
      };
    case 'high_paste':
      return {
        summaryFa:
          'بخش قابل‌توجهی از کد به صورت کپی/جای‌گذاری (Paste) به جای تایپ تدریجی در ویرایشگر وارد شده است.',
        actionFa:
          'نمره کامل شما محفوظ است؛ برای فعال شدن نشان و رقابت تاج‌ها، راه‌حل را مرحله‌به‌مرحله در VS Code خودتان تایپ و ارسال کنید (بررسی مجدد ظرف ~۲ دقیقه انجام می‌شود).',
        tone: 'warning',
      };
    case 'insufficient_typing':
      return {
        summaryFa:
          'میزان تایپ مستقیم ثبت‌شده در محیط VS Code برای تایید نگارش تدریجی کافی نبود (یا کد خارج از ویرایشگر VS Code آماده شده است).',
        actionFa:
          'اگر کد را در برنامه دیگری نوشته‌اید، برای گرفتن نشان لازم است مراحل کدنویسی و تست را مستقیماً داخل VS Code سامانه انجام دهید و دوباره ارسال کنید.',
        tone: 'warning',
      };
    case 'insufficient_snapshots':
      return {
        summaryFa:
          'کد بدون ثبت مراحل تدریجی ذخیره و ویرایش در محیط VS Code وارد یا یکجا ثبت شده است.',
        actionFa:
          'در محیط VS Code سامانه به‌صورت مرحله‌ای کد را بنویسید، با Ctrl+S ذخیره و تست کنید و سپس ارسال بزنید تا نشان به‌طور خودکار فعال شود.',
        tone: 'warning',
      };
    case 'too_fast':
      return {
        summaryFa:
          'مدت زمان فعالیت تعاملی ثبت‌شده در محیط VS Code برای تایید نگارش طبیعی کافی نبود.',
        actionFa:
          'کدنویسی، اجرا و بررسی تست‌ها را به‌طور کامل درون محیط VS Code انجام دهید و پس از ذخیره ارسال کنید.',
        tone: 'warning',
      };
    case 'foreign_watermark':
    case 'process_risk':
    case 'corroborated_risk':
    case 'high_similarity':
    case 'high_risk':
    default:
      return {
        summaryFa: 'الگوی نگارش ثبت‌شده برای این ارسال شرایط نشان کدنویسی اصیل را احراز نکرد.',
        actionFa: null,
        tone: 'neutral',
      };
  }
}

export function formatCraftReasonForStudent(reasonCode: string | null): string {
  return getCraftGuidanceForStudent(reasonCode).summaryFa;
}

export function formatCraftReasonForStaff(reasonCode: string | null): string {
  switch (reasonCode) {
    case 'unsolved':
      return 'رد: نمره ناقص';
    case 'syllabus_violation':
      return 'رد: سیلابس';
    case 'review_flagged':
      return 'رد: وضعیت بررسی';
    case 'foreign_watermark':
      return 'رد: واترمارک غیر';
    case 'process_risk':
      return 'رد: روند غیرطبیعی';
    case 'corroborated_risk':
      return 'رد: ریسک ترکیبی';
    case 'high_paste':
      return 'رد: Paste بالا';
    case 'insufficient_typing':
      return 'رد: تایپ ناکافی';
    case 'insufficient_snapshots':
      return 'رد: اسنپ‌شات ناکافی';
    case 'too_fast':
      return 'رد: زمان خیلی کم';
    case 'high_similarity':
      return 'رد: تشابه بالا';
    case 'high_risk':
      return 'رد: ریسک بالا';
    default:
      return 'رد: نامشخص';
  }
}
