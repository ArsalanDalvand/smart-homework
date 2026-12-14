#!/usr/bin/env python3
"""Lightweight runtime, memory, and AST code-craft metrics for PrairieLearn Python grader."""

from __future__ import annotations

import argparse
import ast
import json
import os
import resource
import sys
import time
from pathlib import Path
from typing import Any

METRICS_TMP_PATH = "/tmp/pl_eff_metrics.json"
_CALL_NS = 0


def pytest_runtest_call(item: Any) -> None:
    """Measure pure test execution phase duration (excludes Docker/pytest boot)."""
    del item


try:
    import pytest  # type: ignore[import-not-found]

    @pytest.hookimpl(hookwrapper=True)
    def pytest_runtest_call(item: Any):  # type: ignore[no-redef]
        global _CALL_NS
        start = time.perf_counter_ns()
        try:
            yield
        finally:
            _CALL_NS += max(0, time.perf_counter_ns() - start)

except Exception:
    # Safe when imported standalone for CLI --merge or unit testing.
    pass


def pytest_sessionfinish(session: Any, exitstatus: int) -> None:
    """Record accumulated runtime, CPU time, and peak RSS memory from pytest and worker child."""
    del session, exitstatus
    try:
        ru_self = resource.getrusage(resource.RUSAGE_SELF)
        ru_child = resource.getrusage(resource.RUSAGE_CHILDREN)
        cpu_ms = (
            ru_self.ru_utime
            + ru_self.ru_stime
            + ru_child.ru_utime
            + ru_child.ru_stime
        ) * 1000.0
        peak_memory_kb = int(max(ru_self.ru_maxrss, ru_child.ru_maxrss))
        payload = {
            "runtime_ms": round(max(0.001, _CALL_NS / 1_000_000.0), 3) if _CALL_NS > 0 else None,
            "cpu_ms": round(max(0.0, cpu_ms), 3),
            "peak_memory_kb": peak_memory_kb if peak_memory_kb > 0 else None,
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


def _compute_ast_depth(node: ast.AST, depth: int = 0) -> int:
    next_depth = depth + 1 if isinstance(node, _NESTING_NODES) else depth
    max_d = next_depth
    for child in ast.iter_child_nodes(node):
        child_d = _compute_ast_depth(child, next_depth)
        if child_d > max_d:
            max_d = child_d
    return max_d


def analyze_python_sources(sources: list[str]) -> dict[str, Any]:
    """Compute SLOC, cyclomatic complexity, nesting depth, AST node count, and educational hints."""
    sloc = 0
    cyclomatic = 1
    max_nesting = 0
    ast_nodes = 0
    function_count = 0
    parsed_any = False

    for src in sources:
        for line in src.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#"):
                sloc += 1
        try:
            tree = ast.parse(src)
            parsed_any = True
        except SyntaxError:
            continue

        file_depth = _compute_ast_depth(tree, 0)
        if file_depth > max_nesting:
            max_nesting = file_depth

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

    hints: list[str] = []
    if max_nesting >= 4:
        hints.append("تودرتویی بلوک‌ها بالاست؛ استفاده از بازگشت زودهنگام (early return) خوانایی را بهتر می‌کند.")
    if cyclomatic >= 10:
        hints.append("پیچیدگی شرطی زیاد است؛ شکستن منطق به توابع کوچک‌تر نگهداری کد را ساده‌تر می‌کند.")
    if not hints and parsed_any and sloc >= 3:
        hints.append("ساختار کد تمیز و خوانا با پیچیدگی متعادل است.")

    return {
        "sloc": sloc,
        "cyclomatic_complexity": cyclomatic,
        "max_nesting_depth": max_nesting,
        "ast_node_count": ast_nodes,
        "function_count": function_count,
        "hints": hints[:2],
    }


def collect_student_python_sources(student_dir: Path) -> list[str]:
    sources: list[str] = []
    if not student_dir.is_dir():
        return sources
    for root, dirs, files in os.walk(student_dir):
        dirs[:] = [d for d in sorted(dirs) if d not in ("__pycache__", ".venv", ".git") and not d.startswith(".")]
        for fname in sorted(files):
            if not fname.endswith(".py") or fname.startswith("test_") or fname.startswith("."):
                continue
            fpath = Path(root) / fname
            try:
                if fpath.stat().st_size <= 256 * 1024:
                    sources.append(fpath.read_text(encoding="utf-8", errors="replace"))
            except OSError:
                continue
    return sources


def merge_metrics_into_results(results_path: Path, student_dir: Path, metrics_path: Path) -> bool:
    if not results_path.is_file():
        return False
    try:
        results = json.loads(results_path.read_text(encoding="utf-8"))
        if not isinstance(results, dict):
            return False

        if metrics_path.is_file():
            try:
                raw_m = json.loads(metrics_path.read_text(encoding="utf-8"))
                if isinstance(raw_m, dict):
                    if isinstance(raw_m.get("runtime_ms"), (int, float)) and raw_m["runtime_ms"] > 0:
                        results["runtime_ms"] = round(float(raw_m["runtime_ms"]), 3)
                    if isinstance(raw_m.get("cpu_ms"), (int, float)) and raw_m["cpu_ms"] >= 0:
                        results["cpu_ms"] = round(float(raw_m["cpu_ms"]), 3)
                    if isinstance(raw_m.get("peak_memory_kb"), int) and raw_m["peak_memory_kb"] > 0:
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
    parser = argparse.ArgumentParser(description="Merge PrairieLearn Python efficiency metrics.")
    parser.add_argument("--merge", required=True, help="Path to results.json")
    parser.add_argument("--student-dir", required=True, help="Path to student source folder")
    parser.add_argument("--metrics-file", default=METRICS_TMP_PATH, help="Temporary pytest metrics file")
    args = parser.parse_args(argv)
    merge_metrics_into_results(Path(args.merge), Path(args.student_dir), Path(args.metrics_file))
    return 0


if __name__ == "__main__":
    sys.exit(main())
