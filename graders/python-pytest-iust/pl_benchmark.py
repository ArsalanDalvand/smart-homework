"""Optional benchmarking helpers for PrairieLearn algorithmic Python questions."""

from __future__ import annotations

import json
import os
import pwd
import statistics
import subprocess
import time
import tracemalloc
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Callable

_DEFAULT_RUNS_FILE = "/tmp/.pl_eff_runs.jsonl"


def _append_benchmark_record(
    *,
    runs_file: str,
    target_name: str,
    runtime_ms: float,
    peak_memory_kb: int,
    cpu_ms: float | None = None,
) -> None:
    record: dict[str, Any] = {
        "mode": "benchmark",
        "script": target_name,
        "runtime_ms": round(max(0.001, runtime_ms), 4),
        "peak_memory_kb": max(1, int(peak_memory_kb)),
    }
    if cpu_ms is not None:
        record["cpu_ms"] = round(max(0.0, cpu_ms), 4)
    try:
        payload = (json.dumps(record, separators=(",", ":")) + "\n").encode("utf-8")
        fd = os.open(runs_file, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o666)
        try:
            os.write(fd, payload)
        finally:
            os.close(fd)
    except Exception:
        pass


def benchmark_script(
    script_path: str | Path,
    stdin_data: str,
    *,
    runs: int = 3,
    timeout: float = 2.0,
    runs_file: str = _DEFAULT_RUNS_FILE,
) -> tuple[str, float, int]:
    """Run a student script multiple times via subprocess and record median benchmark metrics.

    Returns:
        Tuple of ``(last_stdout, median_runtime_ms, max_peak_memory_kb)``.
    """
    script = Path(script_path)
    n_runs = max(1, int(runs))
    runs_path = Path(runs_file)

    run_kwargs: dict[str, Any] = {}
    if os.geteuid() == 0:
        try:
            pwd.getpwnam("ag")
            run_kwargs["user"] = "ag"
        except KeyError:
            pass

    child_env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "PYTHONIOENCODING": "utf-8",
        "PL_EFF_RUNS_FILE": str(runs_path),
    }
    if os.environ.get("PL_EFF_TRACE_SCRIPT") == "1":
        child_env["PL_EFF_TRACE_SCRIPT"] = "1"
    if "PYTHONPATH" in os.environ:
        child_env["PYTHONPATH"] = os.environ["PYTHONPATH"]

    existing_lines = 0
    if runs_path.is_file():
        existing_lines = len(
            runs_path.read_text(encoding="utf-8", errors="ignore").splitlines()
        )

    last_stdout = ""
    wall_samples_ms: list[float] = []

    for _ in range(n_runs):
        t0 = time.perf_counter_ns()
        proc = subprocess.run(
            ["python3", str(script)],
            check=False,
            input=stdin_data,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=child_env,
            **run_kwargs,
        )
        wall_samples_ms.append(max(0.001, (time.perf_counter_ns() - t0) / 1_000_000.0))
        if proc.returncode != 0:
            raise AssertionError(
                f"برنامه با خطا متوقف شد (کد {proc.returncode}):\n{(proc.stderr or '').strip()}"
            )
        last_stdout = proc.stdout.strip()

    traced_runtimes: list[float] = []
    traced_cpus: list[float] = []
    traced_mems: list[int] = []

    if runs_path.is_file():
        new_lines = runs_path.read_text(encoding="utf-8", errors="ignore").splitlines()[
            existing_lines:
        ]
        for line in new_lines:
            try:
                entry = json.loads(line)
            except Exception:
                continue
            if not isinstance(entry, dict) or entry.get("mode") != "subprocess":
                continue
            rt = entry.get("runtime_ms")
            mem = entry.get("peak_memory_kb")
            cpu = entry.get("cpu_ms")
            if isinstance(rt, (int, float)) and rt > 0:
                traced_runtimes.append(float(rt))
            if isinstance(mem, (int, float)) and mem >= 1:
                traced_mems.append(round(mem))
            if isinstance(cpu, (int, float)) and cpu >= 0:
                traced_cpus.append(float(cpu))

    median_runtime_ms = round(
        statistics.median(traced_runtimes or wall_samples_ms),
        3,
    )
    median_cpu_ms = round(statistics.median(traced_cpus), 3) if traced_cpus else None
    max_peak_kb = max(traced_mems) if traced_mems else 1

    _append_benchmark_record(
        runs_file=str(runs_path),
        target_name=script.name,
        runtime_ms=median_runtime_ms,
        peak_memory_kb=max_peak_kb,
        cpu_ms=median_cpu_ms,
    )
    return last_stdout, median_runtime_ms, max_peak_kb


def benchmark_callable[T](
    fn: Callable[..., T],
    *args: Any,
    runs: int = 5,
    runs_file: str = _DEFAULT_RUNS_FILE,
    **kwargs: Any,
) -> tuple[T, float, int]:
    """Benchmark an in-process callable and record median runtime and peak memory.

    Returns:
        Tuple of ``(last_result, median_runtime_ms, max_peak_memory_kb)``.
    """
    n_runs = max(1, int(runs))
    started_here = False
    if not tracemalloc.is_tracing():
        tracemalloc.start(1)
        started_here = True

    runtimes_ms: list[float] = []
    peaks_kb: list[int] = []
    result: Any = None

    try:
        for _ in range(n_runs):
            tracemalloc.reset_peak()
            t0 = time.perf_counter_ns()
            result = fn(*args, **kwargs)
            elapsed_ms = max(0.001, (time.perf_counter_ns() - t0) / 1_000_000.0)
            _, peak_bytes = tracemalloc.get_traced_memory()
            runtimes_ms.append(elapsed_ms)
            peaks_kb.append(max(1, round(peak_bytes / 1024.0)) if peak_bytes > 0 else 1)
    finally:
        if started_here and tracemalloc.is_tracing():
            tracemalloc.stop()

    median_runtime_ms = round(statistics.median(runtimes_ms), 3)
    max_peak_kb = max(peaks_kb) if peaks_kb else 1

    _append_benchmark_record(
        runs_file=str(runs_file),
        target_name=getattr(fn, "__name__", "callable"),
        runtime_ms=median_runtime_ms,
        peak_memory_kb=max_peak_kb,
    )
    return result, median_runtime_ms, max_peak_kb
