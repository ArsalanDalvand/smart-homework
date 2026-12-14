from pathlib import Path
import json

from pl_efficiency_metrics import analyze_python_sources, merge_metrics_into_results


def test_analyze_python_sources_computes_metrics_and_hints():
    code = """
def solve(n):
    total = 0
    for i in range(n):
        if i % 2 == 0:
            if i > 10:
                if i % 3 == 0:
                    total += i
    return total
"""
    metrics = analyze_python_sources([code])
    assert metrics["sloc"] == 8
    assert metrics["function_count"] == 1
    assert metrics["cyclomatic_complexity"] >= 5
    assert metrics["max_nesting_depth"] >= 4
    assert metrics["ast_node_count"] > 20
    assert any("تودرتویی" in h for h in metrics["hints"])


def test_analyze_python_sources_handles_syntax_error_safely():
    metrics = analyze_python_sources(["def broken(:\n    pass\n"])
    assert metrics["sloc"] == 2
    assert metrics["cyclomatic_complexity"] == 0
    assert metrics["max_nesting_depth"] == 0


def test_merge_metrics_into_results_roundtrip(tmp_path: Path):
    results_file = tmp_path / "results.json"
    results_file.write_text(json.dumps({"succeeded": True, "score": 1.0}), encoding="utf-8")

    metrics_file = tmp_path / "metrics.json"
    metrics_file.write_text(
        json.dumps({"runtime_ms": 1.425, "cpu_ms": 18.2, "peak_memory_kb": 24576}),
        encoding="utf-8",
    )

    student_dir = tmp_path / "student"
    student_dir.mkdir()
    (student_dir / "vscode_solution.py").write_text("x = int(input())\nprint(x * 2)\n", encoding="utf-8")

    assert merge_metrics_into_results(results_file, student_dir, metrics_file) is True
    merged = json.loads(results_file.read_text(encoding="utf-8"))
    assert merged["runtime_ms"] == 1.425
    assert merged["cpu_ms"] == 18.2
    assert merged["peak_memory_kb"] == 24576
    assert merged["code_metrics"]["sloc"] == 2
    assert merged["code_metrics"]["cyclomatic_complexity"] == 1
