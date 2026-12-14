ARG BASE_IMAGE=prairielearn/grader-python-pytest:lite
FROM ${BASE_IMAGE}

RUN mkdir -p /opt/iust_grader && chmod 0755 /opt/iust_grader
COPY --chmod=0644 pl_efficiency_metrics.py /opt/iust_grader/pl_efficiency_metrics.py

ENV PYTHONPATH="/opt/iust_grader:/grade/serverFilesCourse/"
ENV PYTEST_ADDOPTS="-p pl_efficiency_metrics"

RUN mv /run.sh /run_upstream.sh && \
    chmod 0755 /run_upstream.sh && \
    cat <<'EOF' > /run.sh
#!/bin/sh
/bin/sh /run_upstream.sh "$@"
RC=$?
python3 /opt/iust_grader/pl_efficiency_metrics.py \
  --merge /grade/results/results.json \
  --student-dir /grade/run/test_student/student \
  --metrics-file /tmp/pl_eff_metrics.json >/dev/null 2>&1 || true
exit "$RC"
EOF
RUN chmod 0755 /run.sh
