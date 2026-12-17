export type CraftIneligibleReason =
  | 'unsolved'
  | 'syllabus_violation'
  | 'review_flagged'
  | 'foreign_watermark'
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
  netCodeGrowth: number;
  codeLines: number;
  totalTyped: number;
  totalPasted: number;
  maxSinglePaste: number;
  snapshotCount: number;
  unexplainedChars: number;
  activeSolveSeconds: number | null;
}

/**
 * Single source of truth for deciding whether a submission qualifies for the
 * Verified VS Code Craft badge and top-of-question efficiency/First-Blood crowns.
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

  if (input.riskScore >= 25) {
    return { craftVerified: false, reasonCode: 'high_risk' };
  }

  if (input.maxSimilarity >= 85 && !input.inMassConvergence) {
    return { craftVerified: false, reasonCode: 'high_similarity' };
  }

  if (input.scoringPreset !== 'local_ide_allowed') {
    const effectiveLen = Math.max(input.codeLength, input.netCodeGrowth, 0);
    const minTyped =
      effectiveLen < 40
        ? Math.max(15, Math.round(effectiveLen * 0.5))
        : Math.max(20, Math.round(effectiveLen * 0.55));
    if (input.totalTyped < minTyped) {
      return { craftVerified: false, reasonCode: 'insufficient_typing' };
    }

    const maxPaste = Math.max(25, Math.round(effectiveLen * 0.2));
    if (input.totalPasted > maxPaste || input.maxSinglePaste >= 60) {
      return { craftVerified: false, reasonCode: 'high_paste' };
    }

    const minSnapshots = effectiveLen >= 150 ? 3 : 2;
    const maxUnexplained = Math.max(40, Math.round(effectiveLen * 0.35));
    if (input.snapshotCount < minSnapshots || input.unexplainedChars > maxUnexplained) {
      return { craftVerified: false, reasonCode: 'insufficient_snapshots' };
    }

    const minActiveSec = input.codeLines >= 4 ? 20 : 10;
    if ((input.activeSolveSeconds ?? 0) < minActiveSec) {
      return { craftVerified: false, reasonCode: 'too_fast' };
    }
  }

  return { craftVerified: true, reasonCode: null };
}

/**
 * Neutral, student-safe guidance text without leaking numeric anti-cheat thresholds.
 */
export function formatCraftReasonForStudent(reasonCode: string | null): string {
  switch (reasonCode) {
    case 'unsolved':
      return 'ابتدا لازم است تمام تست‌های سوال با نمره کامل (۱۰۰٪) پاس شوند.';
    case 'syllabus_violation':
      return 'در این ارسال از ساختارهای خارج از مباحث مجاز تمرین استفاده شده است؛ نمره شما محفوظ است اما برای دریافت نشان و ثبت رکورد، کد را با مباحث مجاز بنویسید.';
    case 'review_flagged':
      return 'این ارسال در حال بررسی توسط کادر آموزشی است.';
    case 'foreign_watermark':
      return 'اصالت روند نگارش این ارسال در محیط VS Code تایید نشد.';
    case 'high_paste':
      return 'حجم متن جای‌گذاری‌شده (Paste) نسبت به تایپ مستقیم در ویرایشگر بالا بوده است.';
    case 'insufficient_typing':
      return 'میزان تایپ مستقیم ثبت‌شده در محیط VS Code برای احراز نگارش تدریجی کافی نبود.';
    case 'insufficient_snapshots':
      return 'کد بدون ثبت مراحل تدریجی کافی در محیط VS Code وارد یا ثبت شده است.';
    case 'too_fast':
      return 'زمان فعالیت تعاملی ثبت‌شده در ویرایشگر VS Code برای احراز نگارش طبیعی کافی نبود.';
    case 'high_similarity':
    case 'high_risk':
      return 'الگوی نگارش یا تشابه این ارسال معیارهای لازم برای نشان کدنویسی اصیل را دریافت نکرد.';
    default:
      return 'شرایط کدنویسی تدریجی در محیط VS Code برای این ارسال احراز نشد.';
  }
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
