import { z } from 'zod';

export type ConstructCategory = 'core' | 'data' | 'advanced';

export interface SyllabusConstructOption {
  code: string;
  label: string;
  category: ConstructCategory;
}

export const SYLLABUS_CONSTRUCT_OPTIONS: readonly SyllabusConstructOption[] = [
  { code: 'for_loop', label: 'حلقه for', category: 'core' },
  { code: 'while_loop', label: 'حلقه while', category: 'core' },
  { code: 'function_def', label: 'تعریف تابع (def)', category: 'core' },
  { code: 'recursion', label: 'بازگشت (Recursion)', category: 'core' },
  { code: 'class_def', label: 'تعریف کلاس (class)', category: 'core' },
  { code: 'import_stmt', label: 'ایمپورت ماژول (import)', category: 'core' },
  { code: 'try_except', label: 'مدیریت خطا (try/except)', category: 'core' },
  { code: 'file_io', label: 'کار با فایل (open/with)', category: 'core' },
  { code: 'list_type', label: 'لیست ([...]/list)', category: 'data' },
  { code: 'dict_set_type', label: 'دیکشنری و مجموعه (dict/set)', category: 'data' },
  { code: 'slicing_step', label: 'برش با گام / معکوس‌سازی ([::-1])', category: 'data' },
  { code: 'comprehension', label: 'Comprehension', category: 'data' },
  { code: 'lambda', label: 'تابع lambda', category: 'data' },
  { code: 'fstring_format', label: 'قالب‌بندی پیشرفته f-string', category: 'data' },
  { code: 'walrus', label: 'عملگر := (Walrus)', category: 'data' },
  { code: 'type_hints', label: 'Type Hints', category: 'advanced' },
  { code: 'docstring', label: 'داک‌استرینگ رسمی', category: 'advanced' },
  { code: 'main_guard', label: "if __name__ == '__main__'", category: 'advanced' },
  { code: 'sys_stdin', label: 'sys.stdin', category: 'advanced' },
  { code: 'advanced_stdlib', label: 'کتابخانه‌های پیشرفته (re/itertools/...)', category: 'advanced' },
] as const;

export const SYLLABUS_CONSTRUCT_LABELS: Record<string, string> = Object.fromEntries(
  SYLLABUS_CONSTRUCT_OPTIONS.map((o) => [o.code, o.label]),
);

export interface SyllabusStagePreset {
  id: string;
  label: string;
  description: string;
  allowed: string[];
  disallowed: string[];
}

export const SYLLABUS_STAGE_PRESETS: readonly SyllabusStagePreset[] = [
  {
    id: 's0_basics',
    label: 'سری ۰: مبانی و ورودی/خروجی',
    description: 'فقط متغیر، محاسبات و input/print بدون حلقه، تابع و ساختمان‌داده',
    allowed: [],
    disallowed: [
      'for_loop',
      'while_loop',
      'function_def',
      'recursion',
      'class_def',
      'import_stmt',
      'try_except',
      'file_io',
      'list_type',
      'dict_set_type',
      'slicing_step',
      'comprehension',
      'lambda',
      'walrus',
      'type_hints',
      'sys_stdin',
      'advanced_stdlib',
    ],
  },
  {
    id: 's1_conditionals',
    label: 'سری ۱: شرط‌ها و رشته‌ها',
    description: 'if/elif/else و متدهای ساده رشته؛ هنوز حلقه، تابع و لیست درس داده نشده',
    allowed: [],
    disallowed: [
      'for_loop',
      'while_loop',
      'function_def',
      'recursion',
      'class_def',
      'import_stmt',
      'try_except',
      'file_io',
      'list_type',
      'dict_set_type',
      'comprehension',
      'lambda',
      'walrus',
      'type_hints',
      'sys_stdin',
      'advanced_stdlib',
    ],
  },
  {
    id: 's2_loops',
    label: 'سری ۲: حلقه‌ها',
    description: 'حلقه‌های for و while مجاز می‌شوند؛ تعریف تابع، لیست و موارد پیشرفته غیرمجازند',
    allowed: ['for_loop', 'while_loop'],
    disallowed: [
      'function_def',
      'recursion',
      'class_def',
      'try_except',
      'file_io',
      'dict_set_type',
      'comprehension',
      'lambda',
      'walrus',
      'type_hints',
      'sys_stdin',
      'advanced_stdlib',
    ],
  },
  {
    id: 's3_functions',
    label: 'سری ۳: توابع',
    description: 'تعریف تابع (def) و حلقه‌ها مجاز می‌شوند؛ ساختمان‌داده و ابزار پیشرفته محدودند',
    allowed: ['for_loop', 'while_loop', 'function_def'],
    disallowed: [
      'class_def',
      'try_except',
      'file_io',
      'comprehension',
      'lambda',
      'walrus',
      'type_hints',
      'sys_stdin',
      'advanced_stdlib',
    ],
  },
  {
    id: 's4_collections',
    label: 'سری ۴: لیست و دیکشنری',
    description: 'لیست، دیکشنری، مجموعه، برش، حلقه و تابع مجازند',
    allowed: [
      'for_loop',
      'while_loop',
      'function_def',
      'recursion',
      'list_type',
      'dict_set_type',
      'slicing_step',
    ],
    disallowed: ['class_def', 'comprehension', 'lambda', 'walrus', 'type_hints', 'advanced_stdlib'],
  },
  {
    id: 'full_course',
    label: 'آزاد / کل ترم',
    description: 'بدون محدودیت ساختاری (فقط سیگنال‌های استاندارد AI در پنل استاد پایش می‌شوند)',
    allowed: ['for_loop', 'while_loop', 'function_def', 'recursion', 'list_type', 'dict_set_type', 'slicing_step'],
    disallowed: [],
  },
] as const;

export const QuestionConstructOverrideSchema = z.object({
  allowed: z.array(z.string().max(64)).max(30).default([]),
  disallowed: z.array(z.string().max(64)).max(30).default([]),
});

export type QuestionConstructOverride = z.infer<typeof QuestionConstructOverrideSchema>;

export const QuestionConstructOverridesMapSchema = z.record(
  z.string(),
  QuestionConstructOverrideSchema,
);

export type QuestionConstructOverridesMap = z.infer<typeof QuestionConstructOverridesMapSchema>;

export interface DetectedConstructEntry {
  code: string;
  line: number;
}

export interface SyllabusViolationItem {
  code: string;
  label: string;
  line: number;
}

export function getConstructLabelFa(code: string): string {
  return SYLLABUS_CONSTRUCT_LABELS[code] ?? code;
}

export function resolveEffectiveDisallowedConstructs(
  assessmentAllowed: readonly string[],
  assessmentDisallowed: readonly string[],
  questionOverride?: QuestionConstructOverride | null,
): Set<string> {
  const disallowed = new Set(assessmentDisallowed);
  for (const code of assessmentAllowed) {
    disallowed.delete(code);
  }
  if (questionOverride) {
    for (const code of questionOverride.allowed) {
      disallowed.delete(code);
    }
    for (const code of questionOverride.disallowed) {
      disallowed.add(code);
    }
  }
  return disallowed;
}

export function matchSyllabusViolations(
  detectedConstructs: readonly DetectedConstructEntry[],
  effectiveDisallowed: ReadonlySet<string>,
): SyllabusViolationItem[] {
  if (effectiveDisallowed.size === 0 || detectedConstructs.length === 0) return [];
  const seen = new Set<string>();
  const out: SyllabusViolationItem[] = [];
  for (const item of detectedConstructs) {
    if (!effectiveDisallowed.has(item.code) || seen.has(item.code)) continue;
    seen.add(item.code);
    out.push({
      code: item.code,
      label: getConstructLabelFa(item.code),
      line: item.line > 0 ? item.line : 1,
    });
  }
  return out.sort((a, b) => a.line - b.line);
}
