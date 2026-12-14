"""Parser and formatter for external pytest/Python grader feedback messages."""

from __future__ import annotations

import ast
import difflib
import html
import re
from typing import Any

_PERSIAN_CHAR_RE = re.compile(r"[\u0600-\u06FF]")
_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_CONTAINER_PATH_PREFIX_RE = re.compile(
    r"(?:/grade/run/test_student/student/|/grade/run/|/grade/student/|/grade/tests/)"
)
_COMPLETED_PROCESS_TAIL_RE = re.compile(
    r"\n\s*assert\s+\d+\s*==\s*0\s*\n\s*\+\s+where\s+\d+\s*=\s*CompletedProcess\([\s\S]*$"
)
_TB_FILE_RE = re.compile(r'^\s*File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+(\S+))?')
_TB_ERR_RE = re.compile(
    r"^([A-Za-z_][A-Za-z0-9_]*(?:Error|Exception|Warning))(?::\s*(.*))?$"
)

_STATUS_BADGES: dict[str, tuple[str, str]] = {
    "pass": ("قبول", "success"),
    "whitespace": ("تفاوت فاصله", "warning"),
    "wrong": ("خروجی نادرست", "danger"),
    "syntax": ("خطای نحوی", "danger"),
    "runtime": ("خطای اجرا", "danger"),
    "timeout": ("زمان بیش‌ازحد", "warning"),
    "failed": ("رد شده", "danger"),
}

_TRACEBACK_HINTS: dict[str, str] = {
    "SyntaxError": "خطا در نگارش دستور پایتون (مثلاً دو نقطه، پرانتز یا علامت نقل‌قول جا افتاده است).",
    "IndentationError": "تورفتگی (فاصله ابتدای خط) با ساختار کد هماهنگ نیست.",
    "TabError": "ترکیب Tab و Space در تورفتگی خطوط مشکل ایجاد کرده است؛ فقط از Space استفاده کنید.",
    "NameError": "نام متغیر یا تابع اشتباه نوشته شده یا هنوز مقداردهی نشده است.",
    "IndexError": "اندیس از طول رشته یا لیست بیشتر است؛ پیش از دسترسی به خانه، طول داده را بررسی کنید.",
    "TypeError": "نوع داده یا تعداد آرگومان‌های تابع با هم سازگار نیست.",
    "ZeroDivisionError": "تقسیم بر صفر رخ داده است؛ پیش از تقسیم مقدار مخرج را بررسی کنید.",
    "EOFError": "برنامه بیشتر از تعداد ورودی‌های تست، از دستور input() استفاده کرده است.",
    "KeyError": "کلید مورد نظر در دیکشنری وجود ندارد.",
    "AttributeError": "این متد یا ویژگی روی این نوع داده وجود ندارد.",
    "RecursionError": "فراخوانی بازگشتی تابع متوقف نشده و به سقف مجاز رسیده است.",
}

_PERSIAN_NOTE_ACTUAL_TAIL_RE = re.compile(r"(?:\s*\|\s*)?خروجی شما\s*:[\s\S]*$")


def _escape_with_whitespace(text: str, *, show_ws: bool) -> str:
    escaped = html.escape(text)
    if not show_ws:
        return escaped
    return (
        escaped
        .replace(" ", '<span class="pl-egr-ws-char">·</span>')
        .replace("\t", '<span class="pl-egr-ws-char">→</span>')
        .replace("\n", '<span class="pl-egr-ws-char">↵</span>\n')
    )


def _render_char_diff(text: str, other: str, *, mark_class: str, show_ws: bool) -> str:
    matcher = difflib.SequenceMatcher(None, text, other)
    parts: list[str] = []
    for tag, i1, i2, _j1, _j2 in matcher.get_opcodes():
        chunk = _escape_with_whitespace(text[i1:i2], show_ws=show_ws)
        if not chunk:
            continue
        if tag == "equal":
            parts.append(chunk)
        else:
            parts.append(f'<mark class="{mark_class}">{chunk}</mark>')
    return "".join(parts)


def _extract_numeric_tokens(text: str) -> list[float] | None:
    tokens = [tok for tok in re.split(r"[\s|,;]+", text.strip()) if tok]
    if not tokens:
        return None
    nums: list[float] = []
    for tok in tokens:
        if not re.fullmatch(r"[+-]?\d+(?:\.\d+)?", tok):
            return None
        try:
            nums.append(float(tok))
        except ValueError:
            return None
    return nums


def _build_diagnostic(actual: str, expected: str) -> tuple[str, bool, bool]:
    """Return (diagnostic_hint, auto_show_ws, is_whitespace_issue)."""
    if actual == "" and expected != "":
        return ("برنامه شما هیچ خروجی چاپ نکرده است.", False, False)

    if actual != expected:
        if actual.strip() == expected.strip():
            return (
                "محتوای خروجی درست است، اما فاصله یا خط خالی اضافه در ابتدا یا انتها وجود دارد.",
                True,
                True,
            )
        if re.sub(r"[ \t]+", "", actual) == re.sub(r"[ \t]+", "", expected):
            return (
                "مقادیر درست‌اند، اما فاصله (space) با قالب خواسته‌شده در سوال فرق دارد.",
                True,
                True,
            )
        if re.sub(r"\s+", " ", actual).strip() == re.sub(r"\s+", " ", expected).strip():
            return (
                "مقادیر درست‌اند، اما نوع یا تعداد فاصله و سطر با قالب سوال فرق دارد.",
                True,
                True,
            )
        if actual.lower() == expected.lower():
            return (
                "حروف درست‌اند، فقط بزرگی و کوچکی حروف (A/a) تفاوت دارد.",
                False,
                False,
            )

        actual_nums = _extract_numeric_tokens(actual)
        expected_nums = _extract_numeric_tokens(expected)
        if (
            actual_nums is not None
            and expected_nums is not None
            and len(actual_nums) == len(expected_nums)
            and all(
                abs(a - b) < 1e-9
                for a, b in zip(actual_nums, expected_nums, strict=True)
            )
        ):
            return (
                "مقادیر عددی درست‌اند، اما قالب اعشاری (مثلاً نمایش .0 یا تعداد ارقام اعشار) فرق دارد.",
                False,
                False,
            )

    return ("", False, False)


def _strip_wrapping_quotes(val: str) -> str:
    stripped = val.strip()
    if len(stripped) >= 2 and (
        (stripped[0] == "'" and stripped[-1] == "'")
        or (stripped[0] == '"' and stripped[-1] == '"')
    ):
        try:
            evaluated = ast.literal_eval(stripped)
            if isinstance(evaluated, str):
                return evaluated
        except Exception:
            pass
    return stripped


def _build_comparison_result(
    *,
    actual: str,
    expected: str,
    note_rtl: str = "",
    test_input: str = "",
) -> dict[str, Any]:
    diagnostic_hint, auto_show_ws, is_ws_issue = _build_diagnostic(actual, expected)
    status_key = "whitespace" if is_ws_issue else "wrong"
    status_label, status_tone = _STATUS_BADGES[status_key]
    actual_is_empty = actual == ""

    return {
        "kind": "comparison",
        "is_comparison": True,
        "is_traceback": False,
        "is_timeout": False,
        "is_rtl_text": False,
        "is_raw_only": False,
        "status_key": status_key,
        "status_label": status_label,
        "status_tone": status_tone,
        "note_rtl": note_rtl.strip(),
        "has_note_rtl": bool(note_rtl.strip()),
        "test_input": test_input.strip(),
        "has_test_input": bool(test_input.strip()),
        "actual_is_empty": actual_is_empty,
        "actual_diff_html": _render_char_diff(
            actual, expected, mark_class="pl-egr-diff-del", show_ws=False
        ),
        "expected_diff_html": _render_char_diff(
            expected, actual, mark_class="pl-egr-diff-ins", show_ws=False
        ),
        "actual_ws_html": _render_char_diff(
            actual, expected, mark_class="pl-egr-diff-del", show_ws=True
        ),
        "expected_ws_html": _render_char_diff(
            expected, actual, mark_class="pl-egr-diff-ins", show_ws=True
        ),
        "auto_show_ws": auto_show_ws,
        "diagnostic_hint": diagnostic_hint,
        "has_diagnostic_hint": bool(diagnostic_hint),
    }


def _traceback_hint(error_type: str, error_line: str) -> str:
    if error_type == "ValueError" and "substring not found" in error_line:
        return "عبارت در رشته پیدا نشد؛ به جای .index() از عملگر in یا .find() استفاده کنید."
    if error_type == "ValueError":
        return "مقدار ورودی برای این عملیات معتبر نیست (مثلاً تبدیل رشته خالی یا غیرعددی به عدد)."
    return _TRACEBACK_HINTS.get(error_type, "")


def _parse_traceback(raw: str) -> dict[str, Any] | None:
    cleaned = _COMPLETED_PROCESS_TAIL_RE.sub("", raw).strip()
    if "Traceback (most recent call last):" not in cleaned and not re.search(
        r"(?:SyntaxError|IndentationError|TabError):", cleaned
    ):
        return None

    lines = cleaned.splitlines()
    frames: list[tuple[int, str, str]] = []
    for idx, line in enumerate(lines):
        m = _TB_FILE_RE.match(line)
        if m:
            raw_path, line_no, _func = m.group(1), m.group(2), m.group(3)
            short_path = _CONTAINER_PATH_PREFIX_RE.sub("", raw_path)
            if "/" in short_path:
                short_path = short_path.rsplit("/", 1)[-1]
            frames.append((idx, short_path, line_no))

    # Prefer student file frame over test harness frame.
    chosen: tuple[int, str, str] | None = None
    for frame in reversed(frames):
        if not frame[1].startswith("test_"):
            chosen = frame
            break
    if chosen is None and frames:
        chosen = frames[-1]

    err_idx = -1
    error_type = ""
    error_line = ""
    for idx in range(len(lines) - 1, -1, -1):
        stripped = lines[idx].strip()
        if not stripped:
            continue
        em = _TB_ERR_RE.match(stripped)
        if em:
            err_idx = idx
            error_type = em.group(1)
            error_line = stripped
            break

    if not error_line:
        return None

    tb_location = ""
    snippet_lines: list[str] = []
    if chosen is not None:
        frame_idx, short_path, line_no = chosen
        tb_location = f"{short_path} — خط {line_no}"
        end_idx = err_idx if err_idx > frame_idx else len(lines)
        snippet_lines = [ln for ln in lines[frame_idx + 1 : end_idx] if ln.strip()]
    elif err_idx > 0:
        snippet_lines = [
            ln
            for ln in lines[:err_idx]
            if ln.strip() and not ln.strip().startswith("برنامه")
        ]

    # Dedent shared leading indentation for compact display while preserving relative pointer alignment.
    if snippet_lines:
        non_empty_indents = [
            len(ln) - len(ln.lstrip(" ")) for ln in snippet_lines if ln.strip()
        ]
        min_indent = min(non_empty_indents) if non_empty_indents else 0
        if min_indent > 0:
            snippet_lines = [ln[min_indent:] for ln in snippet_lines]

    is_syntax = error_type in ("SyntaxError", "IndentationError", "TabError")
    status_key = "syntax" if is_syntax else "runtime"
    status_label, status_tone = _STATUS_BADGES[status_key]
    hint = _traceback_hint(error_type, error_line)

    return {
        "kind": "traceback",
        "is_comparison": False,
        "is_traceback": True,
        "is_timeout": False,
        "is_rtl_text": False,
        "is_raw_only": False,
        "status_key": status_key,
        "status_label": status_label,
        "status_tone": status_tone,
        "tb_location": tb_location,
        "has_tb_location": bool(tb_location),
        "tb_code_snippet": "\n".join(snippet_lines),
        "has_tb_code_snippet": bool(snippet_lines),
        "tb_error_type": error_type,
        "tb_error_line": error_line,
        "tb_hint": hint,
        "has_tb_hint": bool(hint),
    }


def _parse_pytest_diff(raw: str) -> dict[str, Any] | None:
    if "\nassert " not in f"\n{raw}":
        return None

    lines = raw.splitlines()
    assert_idx = -1
    for idx, line in enumerate(lines):
        if line.startswith("assert "):
            assert_idx = idx
            break
    if assert_idx < 0:
        return None

    prefix = "\n".join(lines[:assert_idx]).strip()
    note_rtl = _PERSIAN_NOTE_ACTUAL_TAIL_RE.sub("", prefix).strip()

    # Check multi-line pytest diff block (`- expected` and `+ actual`).
    minus_lines: list[str] = []
    plus_lines: list[str] = []
    in_diff = False
    for line in lines[assert_idx + 1 :]:
        if line.startswith(("  - ", "- ")):
            in_diff = True
            minus_lines.append(line[4:] if line.startswith("  - ") else line[2:])
        elif line.startswith(("  + ", "+ ")):
            in_diff = True
            plus_lines.append(line[4:] if line.startswith("  + ") else line[2:])
        elif line.startswith(("  ? ", "? ")):
            continue
        elif in_diff and line.strip().startswith("+  where "):
            break

    if minus_lines or plus_lines:
        expected = "\n".join(minus_lines)
        actual = "\n".join(plus_lines)
        return _build_comparison_result(
            actual=actual, expected=expected, note_rtl=note_rtl
        )

    # Single-line equality assertion (`assert <actual> == <expected>`).
    assert_line = lines[assert_idx][len("assert ") :].strip()
    eq_match = re.match(r"^(.+?)\s*==\s*(.+)$", assert_line)
    if eq_match:
        left = eq_match.group(1).strip()
        right = eq_match.group(2).strip()
        # Ignore internal `assert 1 == 0` subprocess exit checks without diff.
        if left in ("1", "0") and right in ("0", "1"):
            return None
        actual = _strip_wrapping_quotes(left)
        expected = _strip_wrapping_quotes(right)
        return _build_comparison_result(
            actual=actual, expected=expected, note_rtl=note_rtl
        )

    return None


def _parse_persian_comparison(raw: str) -> dict[str, Any] | None:
    text = raw.strip()

    m_in = re.match(
        r"^برای\s+ورودی\s+(.+?)\s+خروجی\s+مورد\s+انتظار\s+(.+?)\s+بود،?\s*اما\s*خروجی\s+شما\s*:\s*([\s\S]*)$",
        text,
    )
    if m_in:
        return _build_comparison_result(
            actual=m_in.group(3).strip(),
            expected=m_in.group(2).strip(),
            test_input=m_in.group(1).strip(),
        )

    m_pipe = re.match(
        r"^(?:([\s\S]*?)\s*\.\s*|\s*([\s\S]*?)\s*\|\s*)?مورد\s+انتظار\s*:\s*([\s\S]*?)\s*\|\s*خروجی\s+شما\s*:\s*([\s\S]*)$",
        text,
    )
    if m_pipe:
        prefix = (m_pipe.group(1) or m_pipe.group(2) or "").strip()
        return _build_comparison_result(
            actual=m_pipe.group(4).strip(),
            expected=m_pipe.group(3).strip(),
            note_rtl=prefix,
        )

    m_generic = re.match(
        r"^برای\s+(.+?)\s+(?:مقدار|خروجی)\s+مورد\s+انتظار\s+(.+?)\s+بود،?\s*(?:اما\s+)?خروجی\s+شما\s*:\s*([\s\S]*)$",
        text,
    )
    if m_generic:
        raw_inp = m_generic.group(1).strip()
        # Only expose copyable input when it is not a sentence label like "نمره 95".
        test_inp = (
            "" if _PERSIAN_CHAR_RE.search(raw_inp) else _strip_wrapping_quotes(raw_inp)
        )
        note = raw_inp if not test_inp else ""
        return _build_comparison_result(
            actual=_strip_wrapping_quotes(m_generic.group(3)),
            expected=_strip_wrapping_quotes(m_generic.group(2)),
            note_rtl=f"تست ({note})" if note else "",
            test_input=test_inp,
        )

    m_tiered = re.match(
        r"^برای\s+(.+?)\s+خروجی\s+(.+?)\s+انتظار\s+می‌رفت،?\s*(?:اما\s+)?خروجی\s+شما\s*:\s*([\s\S]*)$",
        text,
    )
    if m_tiered:
        raw_inp = m_tiered.group(1).strip()
        test_inp = (
            "" if _PERSIAN_CHAR_RE.search(raw_inp) else _strip_wrapping_quotes(raw_inp)
        )
        return _build_comparison_result(
            actual=_strip_wrapping_quotes(m_tiered.group(3)),
            expected=_strip_wrapping_quotes(m_tiered.group(2)),
            note_rtl=raw_inp if not test_inp else "",
            test_input=test_inp,
        )

    return None


def parse_grader_message(message: str | None) -> dict[str, Any]:
    """Parse a raw grader test message into a structured view dict."""
    if not message:
        return {
            "kind": "empty",
            "is_comparison": False,
            "is_traceback": False,
            "is_timeout": False,
            "is_rtl_text": False,
            "is_raw_only": False,
            "status_key": "",
            "status_label": "",
            "status_tone": "secondary",
        }

    raw = message.strip()

    # 1. Timeout detection
    if "TimeoutExpired" in raw or "زمان اجرای برنامه بیش از حد مجاز" in raw:
        status_label, status_tone = _STATUS_BADGES["timeout"]
        return {
            "kind": "timeout",
            "is_comparison": False,
            "is_traceback": False,
            "is_timeout": True,
            "is_rtl_text": False,
            "is_raw_only": False,
            "status_key": "timeout",
            "status_label": status_label,
            "status_tone": status_tone,
            "note_rtl": raw,
            "timeout_hint": "برنامه در زمان مجاز تمام نشده است؛ حلقه تکرار (while/for) یا تعداد input() را بررسی کنید.",
        }

    # 2. Python traceback / syntax error cleaner (skip if ANSI escapes break line matching)
    if not _ANSI_RE.search(raw):
        tb = _parse_traceback(raw)
        if tb is not None:
            return tb

        # 3. pytest assert diff
        py_diff = _parse_pytest_diff(raw)
        if py_diff is not None:
            return py_diff

        # 4. Persian author message comparison patterns
        fa_comp = _parse_persian_comparison(raw)
        if fa_comp is not None:
            return fa_comp

        # 5. Plain Persian text (avoid <pre dir="ltr"> BiDi reversal)
        if _PERSIAN_CHAR_RE.search(raw):
            status_label, status_tone = _STATUS_BADGES["failed"]
            return {
                "kind": "rtl_text",
                "is_comparison": False,
                "is_traceback": False,
                "is_timeout": False,
                "is_rtl_text": True,
                "is_raw_only": False,
                "status_key": "failed",
                "status_label": status_label,
                "status_tone": status_tone,
                "note_rtl": raw,
            }

    # 6. Unparsed ANSI or non-Persian grader output
    status_label, status_tone = _STATUS_BADGES["failed"]
    return {
        "kind": "raw",
        "is_comparison": False,
        "is_traceback": False,
        "is_timeout": False,
        "is_rtl_text": False,
        "is_raw_only": True,
        "status_key": "failed",
        "status_label": status_label,
        "status_tone": status_tone,
    }


def detect_global_error(tests: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Collapse identical crash/syntax/timeout/missing-file messages repeated across all tests."""
    if len(tests) < 2:
        return None
    if not all(t.get("is_failed") for t in tests):
        return None

    first_raw = (tests[0].get("_raw_text") or "").strip()
    if not first_raw:
        return None
    if not all((t.get("_raw_text") or "").strip() == first_raw for t in tests):
        return None

    kind = tests[0].get("kind")
    if kind not in ("traceback", "timeout", "rtl_text"):
        return None

    return dict(tests[0])
