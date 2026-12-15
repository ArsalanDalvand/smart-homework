import json
import math
import os
import subprocess
import sys
from pathlib import Path

from pl_benchmark import benchmark_callable, benchmark_script
from pl_efficiency_metrics import (
    aggregate_runtimes_ms,
    analyze_python_sources,
    detect_python_constructs,
    merge_metrics_into_results,
)
from pl_syllabus_guard import check_syllabus_constructs


def test_analyze_python_sources_computes_clean_and_nested_metrics() -> None:
    clean = """
def add_pairs(a, b):
    total = a + b
    return total
"""
    clean_metrics = analyze_python_sources([clean])
    assert clean_metrics["sloc"] == 3
    assert clean_metrics["function_count"] == 1
    assert clean_metrics["style_penalty"] == 0
    assert clean_metrics["hints"] == []

    nested = """
def solve(n):
    total = 0
    for i in range(n):
        if i % 2 == 0:
            if i > 10:
                if i % 3 == 0:
                    total += i
    return total
"""
    metrics = analyze_python_sources([nested])
    assert metrics["sloc"] == 8
    assert metrics["function_count"] == 1
    assert metrics["cyclomatic_complexity"] >= 5
    assert metrics["max_nesting_depth"] >= 4
    assert metrics["ast_node_count"] > 20
    assert any("تودرتویی" in h for h in metrics["hints"])


def test_analyze_python_sources_penalizes_code_golf_and_emits_line_hints() -> None:
    golf = "a=1;b=2;c=3;d=4;e=5\n" + "x = " + " + ".join(["1"] * 40) + "\n"
    for use_ruff in (True, False):
        golf_metrics = analyze_python_sources([golf], use_ruff=use_ruff)
        assert golf_metrics["style_penalty"] >= 5
        assert any("خط 1" in h and "خوانایی" in h for h in golf_metrics["hints"])

    ternary_code = "def f(x):\n    return 1 if (True if x > 0 else False) else 0\n"
    assert analyze_python_sources([ternary_code])["style_penalty"] >= 3

    beginner = """import os

module_unused = 99

def check(items, flag):
    unused_var = 42
    if flag == True:
        return True
    else:
        return False
"""
    for use_ruff in (True, False):
        beginner_hints = analyze_python_sources([beginner], use_ruff=use_ruff)["hints"]
        assert len(beginner_hints) >= 2
        assert any(
            "unused_var" in h or "os" in h or "module_unused" in h
            for h in beginner_hints
        )
        assert any("True" in h or "return" in h for h in beginner_hints)

    ruff_specific = """
def validate(a, b, data):
    if data == None:
        return False
    if a > 0:
        if b > 0:
            return True
    return False
"""
    ruff_res = analyze_python_sources([ruff_specific], use_ruff=True)
    assert any("is None" in h and "خط 3" in h for h in ruff_res["hints"])
    assert any("and" in h and "خط 5" in h for h in ruff_res["hints"])

    loop_code = """
def sum_items(nums):
    total = 0
    for i in range(len(nums)):
        total += nums[i]
    return total
"""
    loop_hints = analyze_python_sources([loop_code])["hints"]
    assert any("range(len" in h and "خط 4" in h for h in loop_hints)

    else_after_ret = """
def abs_val(x):
    if x < 0:
        return -x
    else:
        return x
"""
    for use_ruff in (True, False):
        else_hints = analyze_python_sources([else_after_ret], use_ruff=use_ruff)[
            "hints"
        ]
        assert any("else" in h and "خط 5" in h for h in else_hints)


def test_analyze_python_sources_handles_syntax_error_safely() -> None:
    metrics = analyze_python_sources(["def broken(:\n    pass\n"])
    assert metrics["sloc"] == 2
    assert metrics["cyclomatic_complexity"] == 0
    assert metrics["max_nesting_depth"] == 0


def test_aggregate_runtimes_ms_ignores_single_spike_and_keeps_stress_test() -> None:
    # Single OS jitter spike (1.2 ms) among 0.2 ms runs should not blow up median of top 3
    res_jitter = aggregate_runtimes_ms([0.2, 0.21, 0.22, 0.23, 1.2])
    assert res_jitter is not None
    assert math.isclose(res_jitter, 0.23)
    # Genuine heavy stress case (120 ms vs 0.5 ms unit cases) is preserved
    res_stress = aggregate_runtimes_ms([0.3, 0.4, 0.5, 0.6, 120.0])
    assert res_stress is not None
    assert math.isclose(res_stress, 120.0)


def test_sitecustomize_traces_subprocess_and_merges(tmp_path: Path) -> None:
    grader_dir = Path(__file__).parent
    runs_file = tmp_path / "runs.jsonl"

    simple_script = tmp_path / "simple.py"
    simple_script.write_text(
        "first = input().strip()\nlast = input().strip()\nprint(f'{last},{first}')\n",
        encoding="utf-8",
    )

    heavy_script = tmp_path / "heavy.py"
    heavy_script.write_text(
        "arr = [i * 2 for i in range(60000)]\ns = 0\nfor i in range(1500):\n    s += i * i\nprint(len(arr) + s)\n",
        encoding="utf-8",
    )

    env = dict(os.environ)
    env["PYTHONPATH"] = str(grader_dir)
    env["PL_EFF_TRACE_SCRIPT"] = "1"
    env["PL_EFF_RUNS_FILE"] = str(runs_file)

    subprocess.run(
        [sys.executable, str(simple_script)],
        input="ali\nahmad\n",
        text=True,
        capture_output=True,
        check=True,
        env=env,
    )
    entries_simple = [
        json.loads(line)
        for line in runs_file.read_text(encoding="utf-8").splitlines()
        if line
    ]
    assert len(entries_simple) == 1
    assert entries_simple[0]["mode"] == "subprocess"
    assert entries_simple[0]["runtime_ms"] < 25.0
    assert entries_simple[0]["peak_memory_kb"] < 64

    runs_file_heavy = tmp_path / "runs_heavy.jsonl"
    env_heavy = dict(env)
    env_heavy["PL_EFF_RUNS_FILE"] = str(runs_file_heavy)
    subprocess.run(
        [sys.executable, str(heavy_script)],
        input="",
        text=True,
        capture_output=True,
        check=True,
        env=env_heavy,
    )
    entries_heavy = [
        json.loads(line)
        for line in runs_file_heavy.read_text(encoding="utf-8").splitlines()
        if line
    ]
    assert len(entries_heavy) == 1
    assert entries_heavy[0]["peak_memory_kb"] > 500
    assert entries_heavy[0]["runtime_ms"] > entries_simple[0]["runtime_ms"]


def test_benchmark_helpers_and_merge_roundtrip(tmp_path: Path) -> None:
    runs_file = tmp_path / "bench_runs.jsonl"
    student_dir = tmp_path / "student"
    student_dir.mkdir()
    script = student_dir / "vscode_solution.py"
    script.write_text("x = int(input())\nprint(x * 2)\n", encoding="utf-8")

    old_trace = os.environ.get("PL_EFF_TRACE_SCRIPT")
    old_pp = os.environ.get("PYTHONPATH")
    os.environ["PL_EFF_TRACE_SCRIPT"] = "1"
    os.environ["PYTHONPATH"] = str(Path(__file__).parent)
    try:
        out, med_rt, max_mem = benchmark_script(
            script, "21\n", runs=3, runs_file=str(runs_file)
        )
    finally:
        if old_trace is None:
            os.environ.pop("PL_EFF_TRACE_SCRIPT", None)
        else:
            os.environ["PL_EFF_TRACE_SCRIPT"] = old_trace
        if old_pp is None:
            os.environ.pop("PYTHONPATH", None)
        else:
            os.environ["PYTHONPATH"] = old_pp

    assert out == "42"
    assert med_rt > 0
    assert max_mem >= 1

    res, fn_rt, fn_mem = benchmark_callable(
        lambda n: sum(range(n)), 20000, runs=3, runs_file=str(runs_file)
    )
    assert res == sum(range(20000))
    assert fn_rt > 0
    assert fn_mem >= 1

    results_file = tmp_path / "results.json"
    results_file.write_text(
        json.dumps({"succeeded": True, "score": 1.0}), encoding="utf-8"
    )
    metrics_file = tmp_path / "metrics.json"
    metrics_file.write_text(
        json.dumps({"test_durations_ms": [25.0], "child_maxrss_kb": 12000}),
        encoding="utf-8",
    )

    assert (
        merge_metrics_into_results(results_file, student_dir, metrics_file, runs_file)
        is True
    )
    merged = json.loads(results_file.read_text(encoding="utf-8"))
    assert merged["metrics_version"] == 2
    assert merged["runtime_ms"] > 0
    assert merged["peak_memory_kb"] >= 1
    assert merged["code_metrics"]["sloc"] == 2
    assert merged["code_metrics"]["style_penalty"] == 0
    assert isinstance(merged["code_metrics"]["detected_constructs"], list)


def test_detect_constructs_and_syllabus_guard(tmp_path: Path) -> None:
    code = """import math

def fact(n):
    nums = [1, 2, 3]
    rev = nums[::-1]
    for x in rev:
        if x == n:
            return fact(n - 1)
    while False:
        break
    return len(nums)
"""
    detected = detect_python_constructs([code])
    by_code = {item["code"]: item["line"] for item in detected}
    assert by_code["import_stmt"] == 1
    assert by_code["function_def"] == 3
    assert by_code["list_type"] == 4
    assert by_code["slicing_step"] == 5
    assert by_code["for_loop"] == 6
    assert by_code["recursion"] == 8
    assert by_code["while_loop"] == 9

    sol = tmp_path / "solution.py"
    sol.write_text(code, encoding="utf-8")
    warnings = check_syllabus_constructs(
        sol, stage="s1_conditionals", allow=["import_stmt"]
    )
    assert any("حلقه for" in w and "خط 6" in w for w in warnings)
    assert any("حلقه while" in w and "خط 9" in w for w in warnings)
    assert not any("ایمپورت" in w for w in warnings)
