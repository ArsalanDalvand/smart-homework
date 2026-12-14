import importlib.util
import pathlib
from typing import Any

import ansi2html.style as ansi2html_style
import chevron
import lxml.html
import prairielearn as pl
from ansi2html import Ansi2HTMLConverter
from prairielearn.colors import PLColor

_PARSER_PATH = pathlib.Path(__file__).parent / "grader_message_parser.py"
_PARSER_SPEC = importlib.util.spec_from_file_location(
    "grader_message_parser", _PARSER_PATH
)
assert _PARSER_SPEC is not None
assert _PARSER_SPEC.loader is not None
_PARSER_MOD = importlib.util.module_from_spec(_PARSER_SPEC)
_PARSER_SPEC.loader.exec_module(_PARSER_MOD)
parse_grader_message = _PARSER_MOD.parse_grader_message
detect_global_error = _PARSER_MOD.detect_global_error

# No built-in support for custom schemes, so we'll monkey-patch our own colors
# into the module. Colors borrowed from the "Dark Background" color preset in
# iTerm2; blue tweaked a bit for better legibility on black.
# order: black red green yellow blue magenta cyan white
# first set of 8 is normal, second set of 8 is bright
ansi2html_style.SCHEME["iterm"] = (
    "#000000",
    "#c91b00",
    "#00c200",
    "#c7c400",
    "#0037da",
    "#c930c7",
    "#00c5c7",
    "#c7c7c7",
    "#676767",
    "#ff6d67",
    "#5ff967",
    "#fefb67",
    "#6871ff",
    "#ff76ff",
    "#5ffdff",
    "#feffff",
)

conv: Ansi2HTMLConverter = Ansi2HTMLConverter(inline=True, scheme="iterm")


def ansi_to_html(output: str | None) -> str | None:
    if output is None:
        return None
    try:
        return conv.convert(output, full=False)
    except Exception as exc:
        return f"[Error converting ANSI to HTML: {exc}]\n\n{output}"


def prepare(element_html: str, data: pl.QuestionData) -> None:
    element = lxml.html.fragment_fromstring(element_html)
    required_attribs: list[str] = []
    optional_attribs: list[str] = []
    pl.check_attribs(element, required_attribs, optional_attribs)


def round_value(value: float, digits: int = 2) -> str:
    """
    Round the given value to the specified precision; default is 2 digits.

    Remove trailing 0s and '.'s, e.g., convert "1.00" to "1".

    Returns:
        The value rounded to the specified precision
    """
    return f"{value:.{digits}f}".rstrip("0").rstrip(".")


def render(element_html: str, data: pl.QuestionData) -> str:
    # Early-exit if not the submission panel
    if data["panel"] != "submission":
        return ""

    feedback = data["feedback"]
    results = feedback.get("results", None)

    grading_succeeded = bool(feedback.get("succeeded", False))

    format_errors = data.get("format_errors", {})
    grader_format_errors = format_errors.get("_external_grader", [])

    html_params: dict[str, Any] = {
        "uuid": pl.get_uuid(),
        "graded": bool(feedback),
        "gradable": (
            results["gradable"]
            if (results is not None and "gradable" in results)
            else True
        ),
        "grading_succeeded": grading_succeeded,
        "format_errors": grader_format_errors,
        "has_format_errors": bool(grader_format_errors),
        "has_global_error": False,
        "global_error": None,
        "has_test_summary": False,
    }

    if grading_succeeded and results:
        score_frac = float(results.get("score", 0) or 0)
        html_params["score"] = round_value(score_frac * 100)
        html_params["achieved_max_points"] = score_frac >= 1.0

        html_params["results_color"] = (
            PLColor("correct_green")
            if (score_frac >= 1.0)
            else PLColor("incorrect_red")
        )

        message = results.get("message", None)
        html_params["message"] = ansi_to_html(message)
        html_params["has_message"] = bool(message)
        top_parsed = parse_grader_message(message) if message else None
        html_params["message_is_rtl"] = bool(
            top_parsed and top_parsed.get("is_rtl_text")
        )
        html_params["message_rtl"] = (
            top_parsed.get("note_rtl", "") if top_parsed else ""
        )

        output = results.get("output", None)
        html_params["output"] = ansi_to_html(output)
        html_params["has_output"] = bool(output)

        images = results.get("images", [])
        html_params["images"] = images
        html_params["has_images"] = bool(images)

        html_params["has_message_or_output_or_image"] = (
            html_params["has_message"]
            or html_params["has_output"]
            or html_params["has_images"]
        )

        results_tests = results.get("tests", None)
        html_params["has_tests"] = bool(results_tests)

        if results_tests:
            tests_missing_points = any(
                test.get("points") is None or test.get("max_points") is None
                for test in results_tests
            )
            html_params["tests_missing_points"] = tests_missing_points

            if not tests_missing_points:
                points_sum = sum(test["points"] for test in results_tests)
                html_params["points"] = round_value(points_sum)

                max_points_sum = sum(test["max_points"] for test in results_tests)
                html_params["max_points"] = round_value(max_points_sum)

            tests: list[dict[str, Any]] = []
            passed_count = 0
            failed_count = 0

            for index, results_test in enumerate(results_tests):
                name = results_test.get("name", "")
                message = results_test.get("message", None)
                output = results_test.get("output", None)
                description = results_test.get("description", None)
                images = results_test.get("images", [])

                parsed = parse_grader_message(message)
                raw_message_html = ansi_to_html(message)

                is_failed = False
                is_passed = False

                test: dict[str, Any] = {
                    "index": index,
                    "name": name,
                    "message": raw_message_html,
                    "raw_message": raw_message_html,
                    "has_message": bool(message),
                    "has_raw_fallback": bool(message),
                    "output": ansi_to_html(output),
                    "has_output": bool(output),
                    "description": description,
                    "has_description": bool(description),
                    "show_points": not tests_missing_points,
                    "images": images,
                    "has_images": bool(images),
                    "is_expanded": False,
                    "has_body": False,
                    "deduped_by_global": False,
                    "_raw_text": message or "",
                    **parsed,
                }

                if not tests_missing_points:
                    pts_str = round_value(results_test.get("points"))
                    max_str = round_value(results_test.get("max_points"))
                    test.update(points=pts_str, max_points=max_str)

                    if max_str == "0":
                        test.update(
                            results_color=PLColor("gray3"),
                            results_icon="fa-circle-info",
                        )
                    elif pts_str != max_str:
                        is_failed = True
                        failed_count += 1
                        test.update(
                            results_color=PLColor("incorrect_red"),
                            results_icon="fa-times",
                        )
                    else:
                        is_passed = True
                        passed_count += 1
                        test.update(
                            results_color=PLColor("correct_green"),
                            results_icon="fa-check",
                            status_label="قبول",
                            status_tone="success",
                        )

                test["is_failed"] = is_failed
                test["is_passed"] = is_passed
                test["has_status_label"] = bool(test.get("status_label"))
                test["has_structured_message"] = bool(
                    test["has_message"] and not test.get("is_raw_only")
                )
                test["has_body"] = bool(
                    test["has_description"]
                    or test["has_message"]
                    or test["has_output"]
                    or test["has_images"]
                )
                tests.append(test)

            global_error = detect_global_error(tests)
            if global_error is not None:
                html_params["has_global_error"] = True
                html_params["global_error"] = global_error
                for test in tests:
                    test["deduped_by_global"] = True
                    test["has_body"] = bool(
                        test["has_description"]
                        or test["has_output"]
                        or test["has_images"]
                    )
            else:
                for test in tests:
                    if test["is_failed"] and test["has_body"]:
                        test["is_expanded"] = True
                        break

            total_count = len(tests)
            if not tests_missing_points and total_count > 0:
                html_params["has_test_summary"] = True
                html_params["passed_count"] = passed_count
                html_params["total_count"] = total_count
                html_params["has_multiple_tests"] = total_count > 1
                html_params["all_passed"] = passed_count == total_count
                html_params["pass_percent"] = round((passed_count / total_count) * 100)

            html_params["tests"] = tests
    elif not grading_succeeded:
        raw_fail_msg = feedback.get("message", None)
        html_params["message"] = ansi_to_html(raw_fail_msg)
        fail_parsed = parse_grader_message(raw_fail_msg) if raw_fail_msg else None
        html_params["fail_message_is_rtl"] = bool(
            fail_parsed and fail_parsed.get("is_rtl_text")
        )
        html_params["fail_message_rtl"] = (
            fail_parsed.get("note_rtl", "") if fail_parsed else ""
        )

    template_path = (
        pathlib.Path(__file__).parent / "pl-external-grader-results.mustache"
    )
    with open(template_path, encoding="utf-8") as f:
        return chevron.render(f, html_params).strip()
