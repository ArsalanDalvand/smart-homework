export interface StylometryVector {
  var_count?: number;
  avg_var_len: number;
  naming_style: string;
  comment_lines: number;
  code_lines?: number;
  comment_density?: number;
  comment_lang?: string;
  pep8_spacing_ratio?: number;
  quote_style?: string;
  string_format_style?: string;
  blank_line_ratio?: number;
  input_idiom?: string;
  cyclomatic_complexity?: number;
  max_nesting_depth?: number;
  func_count?: number;
  early_return_ratio?: number;
  ast_node_count: number;
  construct_codes?: string[];
}

export interface BaselineSampleRow {
  user_id: string;
  stylometry_json: StylometryVector;
  active_solve_seconds?: number | null;
  solve_seconds?: number | null;
  process_metrics_json?: Record<string, unknown>;
}

export interface StudentBaselineProfile {
  samples: number;
  dominantStyle: string;
  avgVarLen: number;
  avgPep8: number;
  pep8Samples: number;
  dominantQuote: string;
  dominantCommentLang: string;
  dominantInputIdiom: string;
  avgAttempts: number;
  avgCharsPerMin: number;
  observedConstructs: Set<string>;
}

const IGNORED_STYLES = new Set(['unknown', 'none', 'insufficient']);

function pickDominant(counts: Map<string, number>, minShare = 0.5): string {
  let total = 0;
  let bestKey = 'unknown';
  let bestVal = 0;
  for (const [k, v] of counts.entries()) {
    total += v;
    if (v > bestVal) {
      bestVal = v;
      bestKey = k;
    }
  }
  if (total === 0 || bestVal / total < minShare) return 'unknown';
  return bestKey;
}

export function aggregateBaselineProfiles(
  rows: BaselineSampleRow[],
): Map<string, StudentBaselineProfile> {
  interface GroupedBaseline {
    samples: number;
    styles: Map<string, number>;
    varLens: number[];
    pep8s: number[];
    quotes: Map<string, number>;
    commentLangs: Map<string, number>;
    inputIdioms: Map<string, number>;
    attempts: number[];
    charsPerMin: number[];
    constructs: Set<string>;
  }
  const grouped = new Map<string, GroupedBaseline>();

  for (const row of rows) {
    const entry: GroupedBaseline = grouped.get(row.user_id) ?? {
      samples: 0,
      styles: new Map(),
      varLens: [],
      pep8s: [],
      quotes: new Map(),
      commentLangs: new Map(),
      inputIdioms: new Map(),
      attempts: [],
      charsPerMin: [],
      constructs: new Set<string>(),
    };
    entry.samples += 1;

    const st = row.stylometry_json;
    if (st.naming_style && !IGNORED_STYLES.has(st.naming_style)) {
      entry.styles.set(st.naming_style, (entry.styles.get(st.naming_style) ?? 0) + 1);
    }
    if (st.avg_var_len > 0 && (st.var_count ?? 4) >= 3) {
      entry.varLens.push(st.avg_var_len);
    }
    if (st.pep8_spacing_ratio != null && st.pep8_spacing_ratio > 0) {
      entry.pep8s.push(st.pep8_spacing_ratio);
    }
    if (st.quote_style && st.quote_style !== 'none' && st.quote_style !== 'mixed') {
      entry.quotes.set(st.quote_style, (entry.quotes.get(st.quote_style) ?? 0) + 1);
    }
    if (st.comment_lang) {
      entry.commentLangs.set(st.comment_lang, (entry.commentLangs.get(st.comment_lang) ?? 0) + 1);
    }
    if (st.input_idiom && st.input_idiom !== 'other') {
      entry.inputIdioms.set(st.input_idiom, (entry.inputIdioms.get(st.input_idiom) ?? 0) + 1);
    }
    for (const c of st.construct_codes ?? []) {
      entry.constructs.add(c);
    }

    const pm = row.process_metrics_json ?? {};
    const numAttempts = Number(pm.number_attempts ?? 0);
    if (numAttempts > 0) entry.attempts.push(numAttempts);
    const netGrowth = Number(pm.net_code_growth ?? 0);
    const activeSec = row.active_solve_seconds ?? row.solve_seconds ?? 0;
    if (netGrowth >= 60 && activeSec >= 20 && activeSec <= 7200) {
      entry.charsPerMin.push((netGrowth / activeSec) * 60);
    }

    grouped.set(row.user_id, entry);
  }

  const out = new Map<string, StudentBaselineProfile>();
  for (const [userId, g] of grouped.entries()) {
    const avg = (arr: number[]) =>
      arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

    out.set(userId, {
      samples: g.samples,
      dominantStyle: pickDominant(g.styles, 0.5),
      avgVarLen: avg(g.varLens),
      avgPep8: avg(g.pep8s),
      pep8Samples: g.pep8s.length,
      dominantQuote: pickDominant(g.quotes, 0.65),
      dominantCommentLang: pickDominant(g.commentLangs, 0.6),
      dominantInputIdiom: pickDominant(g.inputIdioms, 0.65),
      avgAttempts: avg(g.attempts),
      avgCharsPerMin: avg(g.charsPerMin),
      observedConstructs: g.constructs,
    });
  }

  return out;
}

function areNamingStylesCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  if (
    (a === 'lowercase_word' && b === 'snake_case') ||
    (a === 'snake_case' && b === 'lowercase_word')
  ) {
    return true;
  }
  return false;
}

export interface StylometryDriftResult {
  driftScore: number;
  details: string[];
  capabilityJump: boolean;
  isReliable: boolean;
  source: 'in_class_baseline' | 'prior_clean_history' | 'none';
}

export function computeStylometryDrift({
  current,
  baseline,
  source,
  currentAttempts,
  passed,
  netCodeGrowth,
}: {
  current: StylometryVector;
  baseline: StudentBaselineProfile | undefined;
  source: 'in_class_baseline' | 'prior_clean_history';
  currentAttempts: number;
  passed: boolean;
  netCodeGrowth: number;
}): StylometryDriftResult {
  if (!baseline || baseline.samples < 2) {
    return { driftScore: 0, details: [], capabilityJump: false, isReliable: false, source: 'none' };
  }

  let score = 0;
  const details: string[] = [];
  const curVarCount = current.var_count ?? 0;

  // 1. Incompatible naming style shift (only when enough non-loop variables exist)
  if (
    curVarCount >= 4 &&
    !IGNORED_STYLES.has(current.naming_style) &&
    !IGNORED_STYLES.has(baseline.dominantStyle) &&
    !areNamingStylesCompatible(baseline.dominantStyle, current.naming_style)
  ) {
    score += 25;
    details.push(`سبک نام‌گذاری: ${baseline.dominantStyle} ← ${current.naming_style}`);
  }

  // 2. Average variable length jump
  if (curVarCount >= 4 && baseline.avgVarLen > 0 && current.avg_var_len > 0) {
    const diff = current.avg_var_len - baseline.avgVarLen;
    if (Math.abs(diff) >= 3.0) {
      score += Math.min(20, Math.round(Math.abs(diff) * 4.5));
      details.push(
        `طول متغیر: ${baseline.avgVarLen.toFixed(1)} ← ${current.avg_var_len.toFixed(1)}`,
      );
    }
  }

  // 3. PEP8 operator spacing jump (beginner messy spacing -> sudden 100% LLM PEP8)
  const curPep8 = current.pep8_spacing_ratio ?? 0;
  if (baseline.pep8Samples >= 2 && curPep8 >= 0.92 && baseline.avgPep8 <= 0.5) {
    score += 25;
    details.push(
      `فاصله‌گذاری PEP8: ${Math.round(baseline.avgPep8 * 100)}٪ ← ${Math.round(curPep8 * 100)}٪`,
    );
  }

  // 4. Comment language jump (none/fa -> structured English comments)
  const curLang = current.comment_lang ?? 'none';
  if (
    curLang === 'en' &&
    current.comment_lines >= 2 &&
    (baseline.dominantCommentLang === 'none' || baseline.dominantCommentLang === 'fa')
  ) {
    score += 20;
    details.push(
      `زبان کامنت: ${baseline.dominantCommentLang === 'none' ? 'بدون کامنت' : 'فارسی'} ← انگلیسی (${current.comment_lines} خط)`,
    );
  }

  // 5. Quote style flip (consistent single <-> consistent double)
  const curQuote = current.quote_style ?? 'none';
  if (
    baseline.dominantQuote !== 'unknown' &&
    (curQuote === 'single' || curQuote === 'double') &&
    curQuote !== baseline.dominantQuote
  ) {
    score += 10;
    details.push(`کوتیشن: ${baseline.dominantQuote} ← ${curQuote}`);
  }

  // 6. Input idiom shift
  const curInput = current.input_idiom ?? 'other';
  if (
    baseline.dominantInputIdiom !== 'unknown' &&
    curInput !== 'other' &&
    curInput !== baseline.dominantInputIdiom
  ) {
    score += 10;
    details.push(`الگوی ورودی: ${baseline.dominantInputIdiom} ← ${curInput}`);
  }

  // Capability Jump: struggled heavily in class with messy style -> 1-shot clean PEP8 at home
  const capabilityJump =
    source === 'in_class_baseline' &&
    passed &&
    currentAttempts === 1 &&
    netCodeGrowth >= 150 &&
    baseline.avgAttempts >= 4 &&
    baseline.pep8Samples >= 2 &&
    baseline.avgPep8 <= 0.55 &&
    curPep8 >= 0.92;

  const driftScore = Math.min(100, score);
  return {
    driftScore,
    details,
    capabilityJump,
    isReliable: true,
    source,
  };
}

export interface ProcessDriftSample {
  questionId: string;
  codeLines: number;
  totalTyped: number;
  totalBackspaces: number;
  majorDeletes: number;
  structuralBacktracks: number;
  numberAttempts: number;
}

export interface WithinStudentProcessDriftResult {
  flagged: boolean;
  summaryFa: string | null;
  cleanSampleCount: number;
  avgBackspaceRate: number;
  avgMajorDeletes: number;
}

/**
 * Compares a student's editing behavior on a suspected monotonic question against their OWN
 * clean questions (from prior assessments or other clean questions in the same assessment).
 */
export function computeWithinStudentProcessDrift({
  current,
  cleanSamples,
}: {
  current: ProcessDriftSample;
  cleanSamples: ProcessDriftSample[];
}): WithinStudentProcessDriftResult {
  const peerClean = cleanSamples.filter(
    (s) => s.questionId !== current.questionId && s.totalTyped >= 100,
  );
  if (peerClean.length === 0) {
    return {
      flagged: false,
      summaryFa: null,
      cleanSampleCount: 0,
      avgBackspaceRate: 0,
      avgMajorDeletes: 0,
    };
  }

  const bsRates = peerClean.map((s) => s.totalBackspaces / Math.max(1, s.totalTyped));
  const avgBackspaceRate = bsRates.reduce((a, b) => a + b, 0) / bsRates.length;
  const avgMajorDeletes =
    peerClean.reduce((a, s) => a + s.majorDeletes, 0) / peerClean.length;
  const avgAttempts =
    peerClean.reduce((a, s) => a + s.numberAttempts, 0) / peerClean.length;
  const hasStrongStruggleSample = peerClean.some(
    (s) => s.numberAttempts >= 4 || s.majorDeletes >= 2 || s.totalBackspaces >= 50,
  );

  if (!hasStrongStruggleSample && peerClean.length < 2) {
    return {
      flagged: false,
      summaryFa: null,
      cleanSampleCount: peerClean.length,
      avgBackspaceRate,
      avgMajorDeletes,
    };
  }

  const currentBsRate = current.totalTyped > 0 ? current.totalBackspaces / current.totalTyped : 0;
  const flagged =
    current.codeLines >= 18 &&
    current.majorDeletes === 0 &&
    current.structuralBacktracks <= 1 &&
    (avgMajorDeletes >= 1.5 || avgAttempts >= 4) &&
    avgBackspaceRate >= 0.16 &&
    currentBsRate <= avgBackspaceRate * 0.65;

  const avgBsPct = Math.round(avgBackspaceRate * 100);
  const curBsPct = Math.round(currentBsRate * 100);
  const avgDelRounded = Math.round(avgMajorDeletes * 10) / 10;

  return {
    flagged,
    summaryFa: flagged
      ? `در سوالات سالم خودش میانگین ${avgBsPct}٪ بک‌اسپیس و ${avgDelRounded} حذف بزرگ داشته، اما این کد ${current.codeLines}خطی را با ${curBsPct}٪ بک‌اسپیس و ۰ حذف ساختاری نوشته`
      : null,
    cleanSampleCount: peerClean.length,
    avgBackspaceRate: Math.round(avgBackspaceRate * 1000) / 1000,
    avgMajorDeletes: Math.round(avgMajorDeletes * 10) / 10,
  };
}
