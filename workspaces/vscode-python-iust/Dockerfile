ARG BASE_IMAGE=prairielearn/workspace-vscode-python:latest
FROM ${BASE_IMAGE}

USER coder

RUN mkdir -p /home/coder/.local/share/code-server/User
COPY --chown=root:coder --chmod=0644 settings.json /home/coder/.local/share/code-server/User/settings.json

# Disable extensions gallery / marketplace inside offline student workspaces
ENV EXTENSIONS_GALLERY='{}'

# Lightweight terminal python-run & bypass-category counter for process telemetry
# (counts invocations/categories only — never records command arguments or secrets)
USER root
RUN cat <<'EOF' >> /etc/bash.bashrc

__pl_count_py() {
  local hc num c
  hc=$(HISTTIMEFORMAT= history 1 2>/dev/null)
  num=$(printf '%s' "$hc" | awk '{print $1}')
  [ -n "$num" ] && [ "$num" != "$__pl_last_histcmd" ] || return 0
  __pl_last_histcmd="$num"
  c=$(printf '%s' "$hc" | sed 's/^[ ]*[0-9]*[ ]*//')
  case "$c" in
    python*|*/python*|pytest*|*/pytest*)
      echo 1 >> /home/coder/workspace/.pl_term_runs 2>/dev/null || true
      ;;
  esac
  case "$c" in
    *curl\ *|*wget\ *|*scp\ *|*rsync\ *)
      echo net >> /home/coder/workspace/.pl_term_flags 2>/dev/null || true
      ;;
    *git\ clone*)
      echo git >> /home/coder/workspace/.pl_term_flags 2>/dev/null || true
      ;;
    *base64*)
      echo b64 >> /home/coder/workspace/.pl_term_flags 2>/dev/null || true
      ;;
  esac
}
PROMPT_COMMAND="__pl_count_py${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
EOF
USER coder

WORKDIR /home/coder/workspace
