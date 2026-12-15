#!/usr/bin/env python3
"""Lightweight runtime, memory, benchmark, and AST code-craft metrics for PrairieLearn."""

from __future__ import annotations

import argparse
import ast
import io
import json
import math
import os
import re
import resource
import shutil
import statistics
import subprocess
import sys
import time
import tokenize
from pathlib import Path
from typing import Any

METRICS_TMP_PATH = "/tmp/pl_eff_metrics.json"
RUNS_TMP_PATH = "/tmp/.pl_eff_runs.jsonl"

_TEST_DURATIONS_MS: list[float] = []


def pytest_runtest_call(item: Any) -> None:
    """Measure pure test execution phase duration (excludes Docker/pytest boot)."""
    del item


try:
    import pytest  # type: ignore[import-not-found]

    @pytest.hookimpl(hookwrapper=True)
    def pytest_runtest_call(item: Any) -> Any:  # type: ignore[no-redef]
        del item
        start = time.perf_counter_ns()
        try:
            yield
        finally:
            elapsed_ms = max(0.001, (time.perf_counter_ns() - start) / 1_000_000.0)
            _TEST_DURATIONS_MS.append(elapsed_ms)

except Exception:
    # Safe when imported standalone for CLI --merge or unit testing.
    pass


def aggregate_runtimes_ms(values: list[float]) -> float | None:
    """Aggregate per-test durations cleanly: jitter-immune yet sensitive to stress tests."""
    clean = sorted(
        v for v in values if isinstance(v, (int, float)) and math.isfinite(v) and v > 0
    )
    if not clean:
        return None
    if len(clean) == 1:
        return round(clean[0], 3)

    med = statistics.median(clean)
    mx = clean[-1]
    if mx >= 5.0 and mx >= 5.0 * max(0.05, med):
        return round(mx, 3)
    if len(clean) >= 4:
        return round(statistics.median(clean[-3:]), 3)
    return round(med, 3)


def pytest_sessionfinish(session: Any, exitstatus: int) -> None:
    """Record per-test durations, child CPU time, and child RSS memory."""
    del session, exitstatus
    try:
        ru_child = resource.getrusage(resource.RUSAGE_CHILDREN)
        child_cpu_ms = max(
            0.0, (float(ru_child.ru_utime) + float(ru_child.ru_stime)) * 1000.0
        )
        child_maxrss_kb = int(ru_child.ru_maxrss)
        payload = {
            "test_durations_ms": [round(d, 4) for d in _TEST_DURATIONS_MS],
            "child_cpu_ms": round(child_cpu_ms, 3),
            "child_maxrss_kb": child_maxrss_kb if child_maxrss_kb > 0 else None,
        }
        Path(METRICS_TMP_PATH).write_text(json.dumps(payload), encoding="utf-8")
    except Exception:
        pass


_BRANCH_NODES = (
    ast.If,
    ast.While,
    ast.For,
    ast.AsyncFor,
    ast.ExceptHandler,
    ast.With,
    ast.AsyncWith,
    ast.IfExp,
)

_NESTING_NODES = (
    ast.If,
    ast.While,
    ast.For,
    ast.AsyncFor,
    ast.Try,
    ast.With,
    ast.AsyncWith,
    ast.FunctionDef,
    ast.AsyncFunctionDef,
    ast.ClassDef,
)

_ALLOWED_SHORT_VARS = frozenset({
    "i",
    "j",
    "k",
    "n",
    "m",
    "x",
    "y",
    "z",
    "a",
    "b",
    "c",
    "r",
    "s",
    "t",
    "f",
    "_",
})

_EXIT_STMT_NODES = (ast.Return, ast.Break, ast.Continue, ast.Raise)

_RUFF_SELECT = (
    "F401,F841,E501,E702,E711,E712,E722,SIM102,SIM103,RET505,B007,PIE810,C400,C401,C416"
)

_RUFF_PENALTY_WEIGHTS: dict[str, int] = {
    "F401": 2,
    "F841": 2,
    "E702": 3,
    "E501": 2,
    "E711": 1,
    "E712": 1,
    "E722": 2,
    "SIM102": 1,
    "SIM103": 1,
    "RET505": 1,
    "B007": 1,
    "PIE810": 1,
    "C400": 1,
    "C401": 1,
    "C416": 1,
}

_RUFF_HINT_PRIORITY: dict[str, int] = {
    "E711": 1,
    "E712": 1,
    "E722": 1,
    "SIM103": 1,
    "F401": 2,
    "F841": 2,
    "E702": 2,
    "SIM102": 2,
    "RET505": 2,
    "B007": 2,
    "PIE810": 2,
    "C400": 2,
    "C401": 2,
    "C416": 2,
    "E501": 3,
}


def _find_else_line(src_lines: list[str], if_node: ast.If) -> int:
    start = min(len(src_lines), max(1, if_node.orelse[0].lineno))
    end = max(1, getattr(if_node.body[-1], "end_lineno", if_node.body[-1].lineno))
    for ln in range(start, end, -1):
        if src_lines[ln - 1].lstrip().startswith("else:"):
            return ln
    return if_node.orelse[0].lineno


def _format_ruff_message(code: str, ln: int, raw_msg: str) -> str:
    sym_match = re.search(r"`([^`]+)`", raw_msg)
    sym = sym_match.group(1) if sym_match else ""
    if code == "F401":
        return (
            f"خط {ln}: ماژول «{sym}» ایمپورت شده اما استفاده نشده است."
            if sym
            else f"خط {ln}: یک ماژول ایمپورت شده اما استفاده نشده است."
        )
    if code == "F841":
        return (
            f"خط {ln}: متغیر «{sym}» تعریف شده اما استفاده نشده است."
            if sym
            else f"خط {ln}: یک متغیر تعریف شده اما استفاده نشده است."
        )
    static_messages: dict[str, str] = {
        "E702": f"خط {ln}: نوشتن چند دستور با «;» در یک سطر خوانایی کد را کم می‌کند.",
        "E501": f"خط {ln}: سطر خیلی طولانی است؛ شکستن عبارت خوانایی را بهتر می‌کند.",
        "E711": f"خط {ln}: برای بررسی None از «is None» یا «is not None» استفاده کنید.",
        "E712": f"خط {ln}: مقایسه مستقیم با True یا False لازم نیست؛ خود شرط را بنویسید.",
        "E722": f"خط {ln}: نوشتن except بدون نوع خطا ممکن است خطاهای واقعی را پنهان کند.",
        "SIM102": f"خط {ln}: دو شرط تودرتو را می‌توان با «and» در یک شرط نوشت.",
        "SIM103": f"خط {ln}: به‌جای if/else می‌توان مستقیم مقدار شرط را return کرد.",
        "RET505": f"خط {ln}: پس از return نیازی به بلوک else نیست و تورفتگی کمتر می‌شود.",
        "B007": f"خط {ln}: متغیر حلقه استفاده نشده؛ در صورت بی‌نیازی از «_» استفاده کنید.",
        "PIE810": f"خط {ln}: چند بررسی startswith/endswith را می‌توان با یک تاپل ترکیب کرد.",
    }
    if code in static_messages:
        return static_messages[code]
    return f"خط {ln}: این عبارت را می‌توان ساده‌تر و مستقیم‌تر نوشت."


def _run_ruff_on_source(src: str) -> tuple[int, list[tuple[int, int, str]], bool]:
    """Run Ruff on a single Python source string using isolated CS1 rules."""
    ruff_bin = shutil.which("ruff")
    if not ruff_bin:
        return 0, [], False
    try:
        proc = subprocess.run(
            [
                ruff_bin,
                "check",
                "--output-format",
                "json",
                "--no-cache",
                "--isolated",
                "--line-length",
                "100",
                "--select",
                _RUFF_SELECT,
                "--stdin-filename",
                "solution.py",
                "-",
            ],
            check=False,
            input=src,
            capture_output=True,
            text=True,
            timeout=2.0,
        )
    except Exception:
        return 0, [], False

    if proc.returncode not in (0, 1) or not proc.stdout.strip():
        if proc.returncode == 0:
            return 0, [], True
        return 0, [], False

    try:
        items = json.loads(proc.stdout)
    except Exception:
        return 0, [], False
    if not isinstance(items, list):
        return 0, [], False

    penalty = 0
    hints: list[tuple[int, int, str]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        code = str(item.get("code") or "")
        if code not in _RUFF_PENALTY_WEIGHTS:
            continue
        loc = item.get("location")
        row = int(loc.get("row", 1)) if isinstance(loc, dict) else 1
        raw_msg = str(item.get("message") or "")
        penalty += _RUFF_PENALTY_WEIGHTS[code]
        prio = _RUFF_HINT_PRIORITY.get(code, 2)
        hints.append((prio, row, _format_ruff_message(code, row, raw_msg)))

    return penalty, hints, True


def _compute_ast_depth(node: ast.AST, depth: int = 0) -> int:
    next_depth = depth + 1 if isinstance(node, _NESTING_NODES) else depth
    max_d = next_depth
    for child in ast.iter_child_nodes(node):
        child_d = _compute_ast_depth(child, next_depth)
        max_d = max(max_d, child_d)
    return max_d


def _is_bool_constant(node: ast.AST) -> bool:
    return isinstance(node, ast.Constant) and isinstance(node.value, bool)


def _find_semicolon_and_comment_lines(src: str) -> tuple[list[int], set[int]]:
    """Return sorted lines containing semicolon multi-statements and comment/docstring lines."""
    semi_lines: list[int] = []
    ignore_long_lines: set[int] = set()
    try:
        tokens = list(tokenize.generate_tokens(io.StringIO(src).readline))
    except Exception:
        return semi_lines, ignore_long_lines

    seen_semi_on_line: set[int] = set()
    skip_tokens = {
        tokenize.COMMENT,
        tokenize.NL,
        tokenize.NEWLINE,
        tokenize.INDENT,
        tokenize.DEDENT,
        tokenize.ENDMARKER,
    }
    for idx, tok in enumerate(tokens):
        if tok.type == tokenize.COMMENT:
            # Skip lines where only comment or leading whitespace appears.
            line_text = (
                src.splitlines()[tok.start[0] - 1]
                if tok.start[0] <= len(src.splitlines())
                else ""
            )
            if line_text.lstrip().startswith("#"):
                ignore_long_lines.add(tok.start[0])
        elif tok.type == tokenize.OP and tok.string == ";":
            line_no = tok.start[0]
            if line_no in seen_semi_on_line:
                continue
            for nxt in tokens[idx + 1 :]:
                if nxt.start[0] != line_no:
                    break
                if nxt.type not in skip_tokens:
                    semi_lines.append(line_no)
                    seen_semi_on_line.add(line_no)
                    break
    return semi_lines, ignore_long_lines


def _collect_load_names(node: ast.AST) -> set[str]:
    names: set[str] = set()
    for sub in ast.walk(node):
        if isinstance(sub, ast.Name) and isinstance(sub.ctx, ast.Load):
            names.add(sub.id)
        elif isinstance(sub, (ast.Global, ast.Nonlocal)):
            names.update(sub.names)
    return names


def _collect_target_names(target: ast.AST) -> list[tuple[str, int]]:
    out: list[tuple[str, int]] = []
    if isinstance(target, ast.Name) and isinstance(target.ctx, ast.Store):
        out.append((target.id, target.lineno))
    elif isinstance(target, (ast.Tuple, ast.List)):
        for elt in target.elts:
            out.extend(_collect_target_names(elt))
    elif isinstance(target, ast.Starred):
        out.extend(_collect_target_names(target.value))
    return out


def _collect_assigned_in_stmts(
    stmts: list[ast.stmt], *, is_module: bool
) -> list[tuple[str, int]]:
    assigned: list[tuple[str, int]] = []
    seen: set[str] = set()

    def _add(name: str, lineno: int) -> None:
        if name.startswith("_") or name in ("__all__", "__name__"):
            return
        if is_module and name.isupper():
            return
        if name not in seen:
            seen.add(name)
            assigned.append((name, lineno))

    def _visit_stmt(stmt: ast.stmt) -> None:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            return
        if isinstance(stmt, ast.Assign):
            for tgt in stmt.targets:
                for nm, ln in _collect_target_names(tgt):
                    _add(nm, ln)
        elif isinstance(stmt, ast.AnnAssign) and stmt.value is not None:
            for nm, ln in _collect_target_names(stmt.target):
                _add(nm, ln)
        elif isinstance(stmt, (ast.If, ast.While, ast.For, ast.AsyncFor)):
            for child in stmt.body:
                _visit_stmt(child)
            for child in stmt.orelse:
                _visit_stmt(child)
        elif isinstance(stmt, (ast.With, ast.AsyncWith)):
            for child in stmt.body:
                _visit_stmt(child)
        elif isinstance(stmt, ast.Try):
            for child in stmt.body:
                _visit_stmt(child)
            for handler in stmt.handlers:
                for child in handler.body:
                    _visit_stmt(child)
            for child in stmt.orelse:
                _visit_stmt(child)
            for child in stmt.finalbody:
                _visit_stmt(child)

    for s in stmts:
        _visit_stmt(s)
    return assigned


def _find_unused_symbols(
    tree: ast.Module, *, module_vars_only: bool = False
) -> list[tuple[int, str]]:
    """Find unused imports and unused variable assignments in module and functions."""
    unused: list[tuple[int, str]] = []
    module_loads = _collect_load_names(tree)

    if not module_vars_only:
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    bound = alias.asname or alias.name.split(".")[0]
                    if not bound.startswith("_") and bound not in module_loads:
                        unused.append((node.lineno, bound))
            elif isinstance(node, ast.ImportFrom):
                if node.module == "__future__":
                    continue
                for alias in node.names:
                    if alias.name == "*":
                        continue
                    bound = alias.asname or alias.name
                    if not bound.startswith("_") and bound not in module_loads:
                        unused.append((node.lineno, bound))

    for nm, ln in _collect_assigned_in_stmts(tree.body, is_module=True):
        if nm not in module_loads:
            unused.append((ln, nm))

    if not module_vars_only:
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                fn_loads: set[str] = set()
                for child in node.body:
                    fn_loads.update(_collect_load_names(child))
                for nm, ln in _collect_assigned_in_stmts(node.body, is_module=False):
                    if nm not in fn_loads:
                        unused.append((ln, nm))

    return sorted(set(unused), key=lambda item: (item[0], item[1]))


def _is_range_len_loop(node: ast.For) -> bool:
    """Detect `for idx in range(len(seq)):` where idx is only used as `seq[idx]`."""
    if not isinstance(node.target, ast.Name):
        return False
    idx_name = node.target.id
    if idx_name.startswith("_"):
        return False

    iter_call = node.iter
    if not (
        isinstance(iter_call, ast.Call)
        and isinstance(iter_call.func, ast.Name)
        and iter_call.func.id == "range"
        and len(iter_call.args) == 1
        and not iter_call.keywords
    ):
        return False

    len_call = iter_call.args[0]
    if not (
        isinstance(len_call, ast.Call)
        and isinstance(len_call.func, ast.Name)
        and len_call.func.id == "len"
        and len(len_call.args) == 1
        and isinstance(len_call.args[0], ast.Name)
    ):
        return False

    seq_name = len_call.args[0].id
    parent_map: dict[ast.AST, ast.AST] = {}
    for stmt in node.body:
        for cur in ast.walk(stmt):
            for ch in ast.iter_child_nodes(cur):
                parent_map[ch] = cur

    uses = 0
    for stmt in node.body:
        for sub in ast.walk(stmt):
            if isinstance(sub, ast.Name) and sub.id == idx_name:
                if not isinstance(sub.ctx, ast.Load):
                    return False
                parent = parent_map.get(sub)
                if not (
                    isinstance(parent, ast.Subscript)
                    and parent.slice is sub
                    and isinstance(parent.value, ast.Name)
                    and parent.value.id == seq_name
                    and isinstance(parent.ctx, ast.Load)
                ):
                    return False
                uses += 1

    return uses > 0


def _inspect_source_style_and_hints(
    src: str, *, use_ruff: bool = True
) -> tuple[int, list[tuple[int, int, str]]]:
    """Compute anti-code-golf penalty and prioritized `(priority, lineno, message)` hints."""
    penalty = 0
    candidates: list[tuple[int, int, str]] = []

    ruff_ran = False
    if use_ruff:
        ruff_penalty, ruff_hints, ruff_ran = _run_ruff_on_source(src)
        penalty += ruff_penalty
        candidates.extend(ruff_hints)

    if not ruff_ran:
        semi_lines, comment_only_lines = _find_semicolon_and_comment_lines(src)
        if semi_lines:
            penalty += 3 * len(semi_lines)
            candidates.append((
                2,
                semi_lines[0],
                f"خط {semi_lines[0]}: نوشتن چند دستور با «;» در یک سطر خوانایی کد را کم می‌کند.",
            ))
    else:
        comment_only_lines = set()

    try:
        tree: ast.Module | None = ast.parse(src)
    except SyntaxError:
        tree = None

    if not ruff_ran:
        pure_string_lines: set[int] = set()
        if tree is not None:
            for node in ast.walk(tree):
                if (
                    isinstance(node, ast.Expr)
                    and isinstance(node.value, ast.Constant)
                    and isinstance(node.value.value, str)
                ):
                    start_ln = getattr(node, "lineno", 0)
                    end_ln = getattr(node, "end_lineno", start_ln)
                    pure_string_lines.update(range(start_ln, end_ln + 1))

        long_lines: list[int] = []
        for idx, line in enumerate(src.splitlines(), start=1):
            if idx in comment_only_lines or idx in pure_string_lines:
                continue
            if len(line.rstrip()) > 100:
                long_lines.append(idx)
        if long_lines:
            penalty += 2 * len(long_lines)
            candidates.append((
                3,
                long_lines[0],
                f"خط {long_lines[0]}: سطر خیلی طولانی است؛ شکستن عبارت خوانایی کد را بهتر می‌کند.",
            ))

    if tree is None:
        return min(30, penalty), candidates

    src_lines = src.splitlines()
    nested_ternaries = 0
    bool_cmp_lines: list[int] = []
    bool_ret_lines: list[int] = []
    extra_else_lines: list[int] = []
    range_len_lines: list[int] = []
    distinct_vars: set[str] = set()

    for node in ast.walk(tree):
        if isinstance(node, ast.IfExp):
            for child in (node.test, node.body, node.orelse):
                if isinstance(child, ast.IfExp):
                    nested_ternaries += 1
        elif (
            not ruff_ran
            and isinstance(node, ast.Compare)
            and len(node.ops) == 1
            and isinstance(node.ops[0], (ast.Eq, ast.NotEq, ast.Is, ast.IsNot))
            and (
                _is_bool_constant(node.left)
                or any(_is_bool_constant(c) for c in node.comparators)
            )
        ):
            bool_cmp_lines.append(node.lineno)
        elif not ruff_ran and isinstance(node, ast.If):
            if (
                len(node.body) == 1
                and isinstance(node.body[0], ast.Return)
                and _is_bool_constant(node.body[0].value or ast.Constant(None))
                and len(node.orelse) == 1
                and isinstance(node.orelse[0], ast.Return)
                and _is_bool_constant(node.orelse[0].value or ast.Constant(None))
            ):
                bool_ret_lines.append(node.lineno)
            elif (
                node.body
                and isinstance(node.body[-1], _EXIT_STMT_NODES)
                and node.orelse
                and not (len(node.orelse) == 1 and isinstance(node.orelse[0], ast.If))
            ):
                extra_else_lines.append(_find_else_line(src_lines, node))
        elif isinstance(node, ast.For) and _is_range_len_loop(node):
            range_len_lines.append(node.lineno)

        if (
            isinstance(node, ast.Name)
            and isinstance(node.ctx, ast.Store)
            and node.id != "_"
        ):
            distinct_vars.add(node.id)

    if nested_ternaries > 0:
        penalty += 3 * nested_ternaries

    unused_syms = _find_unused_symbols(tree, module_vars_only=ruff_ran)
    if unused_syms:
        penalty += 2 * len(unused_syms)
        ln, nm = unused_syms[0]
        candidates.append((
            2,
            ln,
            f"خط {ln}: «{nm}» تعریف شده اما در ادامه کد استفاده نشده است.",
        ))

    if len(distinct_vars) >= 4:
        bad_short = sum(
            1 for v in distinct_vars if len(v) == 1 and v not in _ALLOWED_SHORT_VARS
        )
        if bad_short / len(distinct_vars) > 0.6:
            penalty += 3

    if bool_cmp_lines:
        ln = min(bool_cmp_lines)
        candidates.append((
            1,
            ln,
            f"خط {ln}: مقایسه مستقیم با True یا False لازم نیست؛ خود شرط را بنویسید.",
        ))
    if bool_ret_lines:
        ln = min(bool_ret_lines)
        candidates.append((
            1,
            ln,
            f"خط {ln}: به‌جای if/else می‌توان مستقیم مقدار شرط را return کرد.",
        ))
    if extra_else_lines:
        ln = min(extra_else_lines)
        candidates.append((
            2,
            ln,
            f"خط {ln}: پس از return یا break نیازی به بلوک else نیست و تورفتگی کمتر می‌شود.",
        ))
    if range_len_lines:
        ln = min(range_len_lines)
        candidates.append((
            2,
            ln,
            f"خط {ln}: به‌جای range(len(...)) می‌توانید مستقیم روی خود عناصر پیمایش کنید.",
        ))

    return min(30, penalty), candidates


_ADVANCED_STDLIB_MODULES = frozenset({
    "itertools",
    "functools",
    "collections",
    "re",
    "heapq",
    "bisect",
    "typing",
    "dataclasses",
    "enum",
    "pathlib",
    "operator",
    "contextlib",
    "asyncio",
})


def detect_python_constructs(sources: list[str]) -> list[dict[str, Any]]:
    """Detect Python language constructs present in student sources with first line number."""
    first_lines: dict[str, int] = {}

    def _record(code: str, lineno: int) -> None:
        ln = max(1, int(lineno or 1))
        if code not in first_lines or ln < first_lines[code]:
            first_lines[code] = ln

    for src in sources:
        try:
            tree = ast.parse(src)
        except SyntaxError:
            continue

        for node in ast.walk(tree):
            lineno = getattr(node, "lineno", 1)
            if isinstance(node, (ast.For, ast.AsyncFor)):
                _record("for_loop", lineno)
            elif isinstance(node, ast.While):
                _record("while_loop", lineno)
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                _record("function_def", lineno)
                if node.returns is not None or any(
                    a.annotation is not None for a in node.args.args
                ):
                    _record("type_hints", lineno)
                if (
                    node.body
                    and isinstance(node.body[0], ast.Expr)
                    and isinstance(node.body[0].value, ast.Constant)
                    and isinstance(node.body[0].value.value, str)
                    and len(node.body[0].value.value.strip()) >= 20
                ):
                    _record("docstring", getattr(node.body[0], "lineno", lineno))
                for sub in ast.walk(node):
                    if (
                        isinstance(sub, ast.Call)
                        and isinstance(sub.func, ast.Name)
                        and sub.func.id == node.name
                    ):
                        _record("recursion", getattr(sub, "lineno", lineno))
            elif isinstance(node, ast.ClassDef):
                _record("class_def", lineno)
            elif isinstance(node, ast.Import):
                _record("import_stmt", lineno)
                for alias in node.names:
                    mod_root = alias.name.split(".")[0]
                    if mod_root in _ADVANCED_STDLIB_MODULES:
                        _record("advanced_stdlib", lineno)
            elif isinstance(node, ast.ImportFrom):
                if node.module != "__future__":
                    _record("import_stmt", lineno)
                    mod_root = (node.module or "").split(".")[0]
                    if mod_root == "sys" and any(a.name == "stdin" for a in node.names):
                        _record("sys_stdin", lineno)
                    elif mod_root in _ADVANCED_STDLIB_MODULES:
                        _record("advanced_stdlib", lineno)
            elif isinstance(node, ast.Try):
                _record("try_except", lineno)
            elif isinstance(
                node, (ast.ListComp, ast.DictComp, ast.SetComp, ast.GeneratorExp)
            ):
                _record("comprehension", lineno)
            elif isinstance(node, ast.Lambda):
                _record("lambda", lineno)
            elif isinstance(node, ast.NamedExpr):
                _record("walrus", lineno)
            elif isinstance(node, ast.AnnAssign):
                _record("type_hints", lineno)
            elif isinstance(node, ast.FormattedValue) and node.format_spec is not None:
                _record("fstring_format", lineno)
            elif isinstance(node, ast.List):
                _record("list_type", lineno)
            elif isinstance(node, (ast.Dict, ast.Set)):
                _record("dict_set_type", lineno)
            elif isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Slice):
                if node.slice.step is not None:
                    _record("slicing_step", lineno)
            elif isinstance(node, ast.If):
                if (
                    isinstance(node.test, ast.Compare)
                    and isinstance(node.test.left, ast.Name)
                    and node.test.left.id == "__name__"
                ):
                    _record("main_guard", lineno)
            elif isinstance(node, ast.Attribute):
                if (
                    isinstance(node.value, ast.Name)
                    and node.value.id == "sys"
                    and node.attr == "stdin"
                ):
                    _record("sys_stdin", lineno)
            elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                if node.func.id == "open":
                    _record("file_io", lineno)
                elif node.func.id == "list":
                    _record("list_type", lineno)
                elif node.func.id in ("dict", "set"):
                    _record("dict_set_type", lineno)

    return sorted(
        [{"code": code, "line": ln} for code, ln in first_lines.items()],
        key=lambda item: (item["line"], item["code"]),
    )


def analyze_python_sources(
    sources: list[str], *, use_ruff: bool = True
) -> dict[str, Any]:
    """Compute SLOC, cyclomatic complexity, nesting depth, AST count, style penalty, and hints."""
    sloc = 0
    cyclomatic = 1
    max_nesting = 0
    ast_nodes = 0
    function_count = 0
    parsed_any = False
    style_penalty = 0
    raw_hints: list[tuple[int, int, str]] = []

    for src in sources:
        for line in src.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#"):
                sloc += 1

        src_penalty, src_hints = _inspect_source_style_and_hints(src, use_ruff=use_ruff)
        style_penalty += src_penalty
        raw_hints.extend(src_hints)

        try:
            tree = ast.parse(src)
            parsed_any = True
        except SyntaxError:
            continue

        file_depth = _compute_ast_depth(tree, 0)
        max_nesting = max(max_nesting, file_depth)

        for node in ast.walk(tree):
            ast_nodes += 1
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                function_count += 1
            if isinstance(node, _BRANCH_NODES):
                cyclomatic += 1
            elif isinstance(node, ast.BoolOp):
                cyclomatic += max(0, len(node.values) - 1)
            elif isinstance(node, ast.comprehension):
                cyclomatic += len(node.ifs)

    if not parsed_any:
        cyclomatic = 0

    if max_nesting >= 4:
        raw_hints.append((
            1,
            999_999,
            "تودرتویی شرط و حلقه بالاست؛ با برعکس کردن شرط یا بازگشت زودهنگام خوانایی بهتر می‌شود.",
        ))
    if cyclomatic >= 10:
        raw_hints.append((
            2,
            999_999,
            "تعداد شاخه‌های شرطی زیاد است؛ شکستن منطق به توابع کوچک‌تر کد را ساده‌تر می‌کند.",
        ))

    raw_hints.sort(key=lambda item: (item[0], item[1]))
    deduped_hints: list[str] = []
    for _, _, msg in raw_hints:
        if msg not in deduped_hints:
            deduped_hints.append(msg)
        if len(deduped_hints) >= 3:
            break

    return {
        "sloc": sloc,
        "cyclomatic_complexity": cyclomatic,
        "max_nesting_depth": max_nesting,
        "ast_node_count": ast_nodes,
        "function_count": function_count,
        "style_penalty": min(30, style_penalty),
        "hints": deduped_hints,
        "detected_constructs": detect_python_constructs(sources),
    }


def collect_student_python_sources(student_dir: Path) -> list[str]:
    sources: list[str] = []
    if not student_dir.is_dir():
        return sources
    for root, dirs, files in os.walk(student_dir):
        dirs[:] = [
            d
            for d in sorted(dirs)
            if d not in ("__pycache__", ".venv", ".git") and not d.startswith(".")
        ]
        for fname in sorted(files):
            if not fname.endswith(".py") or fname.startswith(("test_", ".")):
                continue
            fpath = Path(root) / fname
            try:
                if fpath.stat().st_size <= 256 * 1024:
                    sources.append(fpath.read_text(encoding="utf-8", errors="replace"))
            except OSError:
                continue
    return sources


def _read_trace_runs(runs_path: Path) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    if not runs_path.is_file():
        return entries
    try:
        lines = runs_path.read_text(encoding="utf-8", errors="ignore").splitlines()
    except OSError:
        return entries
    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue
        rt = obj.get("runtime_ms")
        mem = obj.get("peak_memory_kb")
        if (
            isinstance(rt, (int, float))
            and math.isfinite(rt)
            and 0 < rt <= 60_000
            and isinstance(mem, (int, float))
            and math.isfinite(mem)
            and mem >= 1
        ):
            entries.append(obj)
    return entries


def merge_metrics_into_results(
    results_path: Path,
    student_dir: Path,
    metrics_path: Path,
    runs_path: Path = Path(RUNS_TMP_PATH),
) -> bool:
    if not results_path.is_file():
        return False
    try:
        results = json.loads(results_path.read_text(encoding="utf-8"))
        if not isinstance(results, dict):
            return False

        trace_entries = _read_trace_runs(runs_path)
        benchmark_entries = [e for e in trace_entries if e.get("mode") == "benchmark"]
        subprocess_entries = [e for e in trace_entries if e.get("mode") == "subprocess"]
        chosen_entries = benchmark_entries or subprocess_entries

        if chosen_entries:
            rt_vals = [float(e["runtime_ms"]) for e in chosen_entries]
            mem_vals = [
                max(1, round(float(e["peak_memory_kb"]))) for e in chosen_entries
            ]
            cpu_vals = [
                float(e["cpu_ms"])
                for e in chosen_entries
                if isinstance(e.get("cpu_ms"), (int, float))
                and math.isfinite(e["cpu_ms"])
                and e["cpu_ms"] >= 0
            ]
            agg_rt = aggregate_runtimes_ms(rt_vals)
            if agg_rt is not None:
                results["runtime_ms"] = agg_rt
            results["peak_memory_kb"] = max(mem_vals)
            if cpu_vals:
                pos_cpus = [c for c in cpu_vals if c > 0]
                results["cpu_ms"] = (
                    aggregate_runtimes_ms(pos_cpus)
                    if pos_cpus
                    else round(statistics.median(cpu_vals), 3)
                )
            results["metrics_version"] = 2
        elif metrics_path.is_file():
            try:
                raw_m = json.loads(metrics_path.read_text(encoding="utf-8"))
                if isinstance(raw_m, dict):
                    if "test_durations_ms" in raw_m:
                        raw_durs = raw_m.get("test_durations_ms")
                        if isinstance(raw_durs, list):
                            agg_rt = aggregate_runtimes_ms([
                                float(d)
                                for d in raw_durs
                                if isinstance(d, (int, float))
                            ])
                            if agg_rt is not None:
                                results["runtime_ms"] = agg_rt
                        child_cpu = raw_m.get("child_cpu_ms")
                        if isinstance(child_cpu, (int, float)) and child_cpu >= 0:
                            results["cpu_ms"] = round(float(child_cpu), 3)
                        child_rss = raw_m.get("child_maxrss_kb")
                        if isinstance(child_rss, int) and child_rss > 0:
                            results["peak_memory_kb"] = child_rss
                        results["metrics_version"] = 2
                    else:
                        if (
                            isinstance(raw_m.get("runtime_ms"), (int, float))
                            and raw_m["runtime_ms"] > 0
                        ):
                            results["runtime_ms"] = round(float(raw_m["runtime_ms"]), 3)
                        if (
                            isinstance(raw_m.get("cpu_ms"), (int, float))
                            and raw_m["cpu_ms"] >= 0
                        ):
                            results["cpu_ms"] = round(float(raw_m["cpu_ms"]), 3)
                        if (
                            isinstance(raw_m.get("peak_memory_kb"), int)
                            and raw_m["peak_memory_kb"] > 0
                        ):
                            results["peak_memory_kb"] = raw_m["peak_memory_kb"]
            except Exception:
                pass

        sources = collect_student_python_sources(student_dir)
        if sources:
            results["code_metrics"] = analyze_python_sources(sources)

        tmp_out = results_path.with_suffix(".json.tmp")
        tmp_out.write_text(json.dumps(results), encoding="utf-8")
        tmp_out.replace(results_path)
        return True
    except Exception:
        return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Merge PrairieLearn Python efficiency metrics."
    )
    parser.add_argument("--merge", required=True, help="Path to results.json")
    parser.add_argument(
        "--student-dir", required=True, help="Path to student source folder"
    )
    parser.add_argument(
        "--metrics-file", default=METRICS_TMP_PATH, help="Temporary pytest metrics file"
    )
    parser.add_argument(
        "--runs-file",
        default=RUNS_TMP_PATH,
        help="Subprocess/benchmark JSONL trace file",
    )
    args = parser.parse_args(argv)
    merge_metrics_into_results(
        Path(args.merge),
        Path(args.student_dir),
        Path(args.metrics_file),
        Path(args.runs_file),
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
