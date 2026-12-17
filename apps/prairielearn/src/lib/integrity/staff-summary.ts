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
}

export interface StaffCaseSummary {
  headlineFa: string;
  whatToCheckSteps: string[];
  verdictGuideFa: string;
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
    syllabusViolations: StaffSyllabusViolationItem[];
    driftDetails: string[];
    selfCopyVerifiedClean: boolean;
    postPassNovelDump: boolean;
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
  const selfCopyVerifiedClean = readBool(pm, 'self_copy_verified_clean');
  const postPassNovelDump = readBool(pm, 'post_pass_novel_dump');
  const syllabusViolations = readSyllabusViolations(pm);
  const driftDetails = readStringArray(pm, 'drift_details');
  const factorCodes = new Set(input.factorCodes ?? []);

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
    topPeer,
    telemetrySummary: {
      prePassPaste: input.totalPastedChars,
      maxSinglePaste: input.maxSinglePasteChars,
      postPassPaste,
      prePassNovelJump,
      postPassNovelJump,
      selfCopiedChars,
      syllabusViolations,
      driftDetails,
      selfCopyVerifiedClean,
      postPassNovelDump,
    },
  };
}
