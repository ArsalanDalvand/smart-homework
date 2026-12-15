ARG BASE_IMAGE=prairielearn/grader-python-pytest:lite
FROM ${BASE_IMAGE}

RUN uv pip install --system --no-cache ruff && ruff --version
RUN mkdir -p /opt/iust_grader && chmod 0755 /opt/iust_grader
COPY --chmod=0644 pl_efficiency_metrics.py /opt/iust_grader/pl_efficiency_metrics.py
COPY --chmod=0644 pl_benchmark.py /opt/iust_grader/pl_benchmark.py
COPY --chmod=0644 pl_syllabus_guard.py /opt/iust_grader/pl_syllabus_guard.py
COPY --chmod=0644 sitecustomize.py /opt/iust_grader/sitecustomize.py

# Install sitecustomize.py into both system Python and pytest virtualenv site-packages
# so tracing still attaches even when test_student.py overrides PYTHONPATH.
RUN SYS_SITE="$(python3 -c 'import sysconfig; print(sysconfig.get_path("purelib"))')" && \
    VENV_SITE="$(uv run python -c 'import sysconfig; print(sysconfig.get_path("purelib"))')" && \
    cp /opt/iust_grader/sitecustomize.py "$SYS_SITE/sitecustomize.py" && \
    chmod 0644 "$SYS_SITE/sitecustomize.py" && \
    if [ "$VENV_SITE" != "$SYS_SITE" ]; then \
      cp /opt/iust_grader/sitecustomize.py "$VENV_SITE/sitecustomize.py" && \
      chmod 0644 "$VENV_SITE/sitecustomize.py"; \
    fi

ENV PYTHONPATH="/opt/iust_grader:/grade/serverFilesCourse/"
ENV PYTEST_ADDOPTS="-p pl_efficiency_metrics"

RUN mv /run.sh /run_upstream.sh && \
    chmod 0755 /run_upstream.sh && \
    cat <<'EOF' > /run.sh
#!/bin/sh
rm -f /tmp/.pl_eff_runs.jsonl /tmp/pl_eff_metrics.json
touch /tmp/.pl_eff_runs.jsonl
chmod 0666 /tmp/.pl_eff_runs.jsonl
/bin/sh /run_upstream.sh "$@"
RC=$?
python3 /opt/iust_grader/pl_efficiency_metrics.py \
  --merge /grade/results/results.json \
  --student-dir /grade/run/test_student/student \
  --metrics-file /tmp/pl_eff_metrics.json \
  --runs-file /tmp/.pl_eff_runs.jsonl >/dev/null 2>&1 || true
exit "$RC"
EOF
RUN chmod 0755 /run.sh
