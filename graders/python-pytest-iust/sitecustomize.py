"""Lightweight runtime and memory tracer for student Python subprocess executions.

Auto-loaded via Python's site customization hook from site-packages so it still
runs when test suites isolate PYTHONPATH. Activates strictly for student script
paths inside PrairieLearn grading jobs (or when PL_EFF_TRACE_SCRIPT=1 is set).
"""

from __future__ import annotations

import atexit
import contextlib
import json
import os
import resource
import sys
import time
import tracemalloc

_DEFAULT_RUNS_FILE = "/tmp/.pl_eff_runs.jsonl"
_STUDENT_PREFIXES = (
    "/grade/run/test_student/student/",
    "/grade/student/",
)


def _should_trace_script(argv0: str) -> bool:
    if not argv0 or argv0 in ("-c", "-m", "-"):
        return False
    if os.environ.get("PL_EFF_TRACE_SCRIPT") == "1":
        return True
    try:
        resolved = os.path.abspath(argv0)
    except Exception:
        return False
    if resolved.startswith("/opt/iust_grader/"):
        return False
    if os.path.basename(resolved) == "pytest":
        return False
    return resolved.startswith(_STUDENT_PREFIXES)


def _init_student_tracer() -> None:
    if not sys.argv or not _should_trace_script(sys.argv[0]):
        return

    script_name = os.path.basename(sys.argv[0]) or "solution.py"
    runs_file = os.environ.get("PL_EFF_RUNS_FILE", _DEFAULT_RUNS_FILE)

    tracemalloc.start(1)
    t0_ns = time.perf_counter_ns()
    ru0 = resource.getrusage(resource.RUSAGE_SELF)
    cpu0_s = float(ru0.ru_utime) + float(ru0.ru_stime)
    rss0_kb = int(ru0.ru_maxrss)
    flushed = False

    def _flush() -> None:
        nonlocal flushed
        if flushed:
            return
        flushed = True
        try:
            elapsed_ns = max(0, time.perf_counter_ns() - t0_ns)
            runtime_ms = round(max(0.001, elapsed_ns / 1_000_000.0), 4)

            peak_bytes = 0
            if tracemalloc.is_tracing():
                _, peak_bytes = tracemalloc.get_traced_memory()
                tracemalloc.stop()

            ru1 = resource.getrusage(resource.RUSAGE_SELF)
            cpu_ms = round(
                max(
                    0.0, ((float(ru1.ru_utime) + float(ru1.ru_stime)) - cpu0_s) * 1000.0
                ),
                4,
            )
            rss_kb = int(ru1.ru_maxrss)
            rss_delta_kb = max(0, rss_kb - rss0_kb)

            # C-extension safeguard (e.g., large numpy buffers not tracked by tracemalloc).
            if rss_delta_kb > 4096 and peak_bytes < (rss_delta_kb - 2048) * 1024:
                peak_memory_kb = max(1, rss_delta_kb)
            elif peak_bytes > 0:
                peak_memory_kb = max(1, round(peak_bytes / 1024.0))
            else:
                peak_memory_kb = 1

            record = {
                "mode": "subprocess",
                "script": script_name,
                "runtime_ms": runtime_ms,
                "cpu_ms": cpu_ms,
                "peak_bytes": int(peak_bytes),
                "peak_memory_kb": int(peak_memory_kb),
                "rss_kb": rss_kb,
                "rss_delta_kb": rss_delta_kb,
            }
            payload = (json.dumps(record, separators=(",", ":")) + "\n").encode("utf-8")
            fd = os.open(runs_file, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o666)
            try:
                os.write(fd, payload)
            finally:
                os.close(fd)
        except Exception:
            pass

    atexit.register(_flush)


with contextlib.suppress(Exception):
    _init_student_tracer()
