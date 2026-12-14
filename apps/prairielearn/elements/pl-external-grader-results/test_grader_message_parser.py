"""Unit tests for grader_message_parser using real course submission samples."""

from grader_message_parser import detect_global_error, parse_grader_message


def test_c01_memory_units_pytest_whitespace_diff() -> None:
    msg = (
        "خروجی در تست تصادفی نادرست بود. | خروجی شما: 2048.0|2097152.0|2147483648.0|17179869184.0\n"
        "assert '2048.0|20971...17179869184.0' == '2048.0 | 209...17179869184.0'\n\n"
        "  - 2048.0 | 2097152.0 | 2147483648.0 | 17179869184.0\n"
        "  ?       - -         - -            - -\n"
        "  + 2048.0|2097152.0|2147483648.0|17179869184.0\n"
    )
    parsed = parse_grader_message(msg)
    assert parsed["is_comparison"] is True
    assert parsed["status_label"] == "تفاوت فاصله"
    assert parsed["status_tone"] == "warning"
    assert parsed["auto_show_ws"] is True
    assert "فاصله" in parsed["diagnostic_hint"]
    assert parsed["note_rtl"] == "خروجی در تست تصادفی نادرست بود."
    assert "2048.0|2097152.0" in parsed["actual_diff_html"]
    assert (
        '2048.0<mark class="pl-egr-diff-ins"> </mark>|<mark class="pl-egr-diff-ins"> </mark>2097152.0'
        in parsed["expected_diff_html"]
    )
    assert "pl-egr-ws-char" in parsed["expected_ws_html"]


def test_c01_best_student_nameerror_cleans_completed_process() -> None:
    msg = (
        "برنامه با خطا متوقف شد: Traceback (most recent call last):\n"
        '    File "/grade/run/test_student/student/vscode_solution.py", line 8, in <module>\n'
        "      b=int(score1==score2)*int(units<units2)\n"
        "                                ^^^^^\n"
        "  NameError: name 'units' is not defined. Did you mean: 'units1'?\n"
        "assert 1 == 0\n"
        " +  where 1 = CompletedProcess(args=['python3', '/grade/run/test_student/student/vscode_solution.py'], returncode=1, stdout='', stderr='...').returncode"
    )
    parsed = parse_grader_message(msg)
    assert parsed["is_traceback"] is True
    assert parsed["tb_location"] == "vscode_solution.py — خط 8"
    assert "/grade/" not in parsed["tb_location"]
    assert "CompletedProcess" not in parsed["tb_code_snippet"]
    assert "NameError: name 'units' is not defined" in parsed["tb_error_line"]
    assert "متغیر" in parsed["tb_hint"]


def test_s1_mobile_normalizer_empty_actual_and_input_copy() -> None:
    msg = "برای ورودی 09123456789 خروجی مورد انتظار 09123456789 بود، اما خروجی شما: "
    parsed = parse_grader_message(msg)
    assert parsed["is_comparison"] is True
    assert parsed["actual_is_empty"] is True
    assert parsed["test_input"] == "09123456789"
    assert parsed["has_test_input"] is True
    assert "09123456789" in parsed["expected_diff_html"]


def test_s1_email_validation_syntax_error_global_dedup() -> None:
    raw_msg = (
        "برنامه با خطا متوقف شد (کد 1):\n"
        'File "/grade/run/test_student/student/vscode_solution.py", line 9\n'
        "    if email == '' or c != 1 or email[0] == @ :\n"
        "                                            ^\n"
        "SyntaxError: invalid syntax"
    )
    tests = []
    for _ in range(4):
        item = parse_grader_message(raw_msg)
        item["is_failed"] = True
        item["_raw_text"] = raw_msg
        tests.append(item)

    global_err = detect_global_error(tests)
    assert global_err is not None
    assert global_err["status_label"] == "خطای نحوی"
    assert global_err["tb_location"] == "vscode_solution.py — خط 9"
    assert "نگارش" in global_err["tb_hint"]


def test_s1_email_validation_valueerror_substring_hint() -> None:
    msg = (
        "برنامه با خطا متوقف شد (کد 1):\n"
        "Traceback (most recent call last):\n"
        '  File "/grade/run/test_student/student/vscode_solution.py", line 14, in <module>\n'
        "    elif email.index('@') == -1 or email.index('.') == -1 :\n"
        "                                   ~~~~~~~~~~~^^^^^\n"
        "ValueError: substring not found"
    )
    parsed = parse_grader_message(msg)
    assert parsed["is_traceback"] is True
    assert ".find()" in parsed["tb_hint"]


def test_plain_persian_and_ansi_fallback() -> None:
    fa_msg = "ایمیل نامعتبر تصادفی به اشتباه VALID تشخیص داده شد."
    fa_parsed = parse_grader_message(fa_msg)
    assert fa_parsed["is_rtl_text"] is True
    assert fa_parsed["note_rtl"] == fa_msg

    ansi_msg = "\x1b[31mFAIL: Assertion failed in test_main.c:42\x1b[0m"
    ansi_parsed = parse_grader_message(ansi_msg)
    assert ansi_parsed["is_raw_only"] is True
