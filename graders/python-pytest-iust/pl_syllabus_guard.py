"""Non-blocking syllabus construct helper for optional use in PrairieLearn Python tests."""

from __future__ import annotations

from pathlib import Path

from pl_efficiency_metrics import detect_python_constructs

_CONSTRUCT_LABELS_FA: dict[str, str] = {
    "for_loop": "حلقه for",
    "while_loop": "حلقه while",
    "function_def": "تعریف تابع (def)",
    "recursion": "بازگشت (Recursion)",
    "class_def": "تعریف کلاس (class)",
    "import_stmt": "ایمپورت ماژول (import)",
    "try_except": "مدیریت خطا (try/except)",
    "file_io": "کار با فایل (open/with)",
    "list_type": "لیست ([...]/list)",
    "dict_set_type": "دیکشنری و مجموعه (dict/set)",
    "slicing_step": "برش با گام / معکوس ([::-1])",
    "comprehension": "Comprehension",
    "lambda": "تابع lambda",
    "fstring_format": "قالب‌بندی پیشرفته f-string",
    "walrus": "عملگر := (Walrus)",
    "type_hints": "Type Hints",
    "docstring": "داک‌استرینگ رسمی",
    "main_guard": "if __name__ == '__main__'",
    "sys_stdin": "sys.stdin",
    "advanced_stdlib": "کتابخانه پیشرفته",
}

_STAGE_DISALLOWED: dict[str, set[str]] = {
    "s0_basics": {
        "for_loop",
        "while_loop",
        "function_def",
        "recursion",
        "class_def",
        "import_stmt",
        "try_except",
        "file_io",
        "list_type",
        "dict_set_type",
        "slicing_step",
        "comprehension",
        "lambda",
        "walrus",
        "type_hints",
        "sys_stdin",
        "advanced_stdlib",
    },
    "s1_conditionals": {
        "for_loop",
        "while_loop",
        "function_def",
        "recursion",
        "class_def",
        "import_stmt",
        "try_except",
        "file_io",
        "list_type",
        "dict_set_type",
        "comprehension",
        "lambda",
        "walrus",
        "type_hints",
        "sys_stdin",
        "advanced_stdlib",
    },
    "s2_loops": {
        "function_def",
        "recursion",
        "class_def",
        "try_except",
        "file_io",
        "dict_set_type",
        "comprehension",
        "lambda",
        "walrus",
        "type_hints",
        "sys_stdin",
        "advanced_stdlib",
    },
    "s3_functions": {
        "class_def",
        "try_except",
        "file_io",
        "comprehension",
        "lambda",
        "walrus",
        "type_hints",
        "sys_stdin",
        "advanced_stdlib",
    },
    "s4_collections": {
        "class_def",
        "comprehension",
        "lambda",
        "walrus",
        "type_hints",
        "advanced_stdlib",
    },
    "full_course": set(),
}


def check_syllabus_constructs(
    script_path: str | Path,
    *,
    stage: str | None = None,
    allow: list[str] | set[str] | None = None,
    forbid: list[str] | set[str] | None = None,
) -> list[str]:
    """Return Persian advisory warnings if `script_path` uses disallowed constructs.

    Intended as a non-blocking helper so tests can inform students without zeroing grades.
    """
    path = Path(script_path)
    if not path.is_file():
        return []
    src = path.read_text(encoding="utf-8", errors="ignore")
    disallowed = set(_STAGE_DISALLOWED.get(stage or "", set()))
    if allow:
        disallowed.difference_update(allow)
    if forbid:
        disallowed.update(forbid)
    if not disallowed:
        return []

    detected = detect_python_constructs([src])
    warnings: list[str] = []
    for item in detected:
        code = str(item.get("code") or "")
        if code not in disallowed:
            continue
        label = _CONSTRUCT_LABELS_FA.get(code, code)
        line = int(item.get("line") or 1)
        warnings.append(
            f"توجه: در خط {line} از {label} استفاده شده که خارج از مباحث مجاز این تمرین است."
        )
    return warnings
