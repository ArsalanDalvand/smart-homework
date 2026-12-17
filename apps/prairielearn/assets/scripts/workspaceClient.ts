import { io } from 'socket.io-client';

import { onDocumentReady } from '@prairielearn/browser-utils';

function getNumericalAttribute(element: HTMLElement, name: string, defaultValue: number): number {
  const value = element.getAttribute(name);
  if (value === null) {
    return defaultValue;
  }
  const parsedValue = Number.parseFloat(value);
  if (Number.isNaN(parsedValue)) {
    return defaultValue;
  }
  return parsedValue;
}

const STATE_LABELS: Record<string, { label: string; cls: string } | undefined> = {
  running: { label: 'در حال اجرا', cls: 'ws-state-running' },
  launching: { label: 'در حال راه‌اندازی...', cls: 'ws-state-launching' },
  stopped: { label: 'متوقف‌شده', cls: 'ws-state-stopped' },
  uninitialized: { label: 'آماده‌سازی...', cls: 'ws-state-launching' },
};

function translateStatusMessage(rawMessage: string): string {
  const msg = rawMessage.trim();
  if (!msg) return '';
  const lower = msg.toLowerCase();
  if (lower.includes('launching container') || lower.includes('starting container')) {
    return 'در حال راه‌اندازی کانتینر...';
  }
  if (lower.includes('downloading files') || lower.includes('copying files')) {
    return 'در حال بارگذاری فایل‌های تمرین...';
  }
  if (lower.includes('waiting for') || lower.includes('connecting')) {
    return 'در حال اتصال به محیط VS Code...';
  }
  if (lower.includes('stopped') || lower.includes('inactivity')) {
    return 'محیط به دلیل عدم فعالیت متوقف شد.';
  }
  if (lower.includes('error') || lower.includes('failed')) {
    return `خطا در راه‌اندازی محیط کاری: ${msg}`;
  }
  return msg;
}

onDocumentReady(function () {
  const browserBlockedFrame = document.getElementById(
    'ws-browser-blocked',
  ) as HTMLDivElement | null;
  const loadingFrame = document.getElementById('loading') as HTMLDivElement;
  const stoppedFrame = document.getElementById('stopped') as HTMLDivElement;
  const failedFrame = document.getElementById('failed') as HTMLDivElement;
  const workspaceFrame = document.getElementById('workspace') as HTMLIFrameElement;

  const setFrameVisible = (frame: 'blocked' | 'loading' | 'stopped' | 'failed' | 'workspace') => {
    const show = (el: HTMLElement | null, visible: boolean) => {
      if (!el) return;
      el.style.setProperty('display', visible ? 'flex' : 'none', 'important');
    };
    show(browserBlockedFrame, frame === 'blocked');
    show(loadingFrame, frame === 'loading');
    show(stoppedFrame, frame === 'stopped');
    show(failedFrame, frame === 'failed');
    show(workspaceFrame, frame === 'workspace');
  };

  // Preflight browser compatibility check (Safari Lockdown Mode disables FileReader).
  if (typeof window.FileReader === 'undefined') {
    setFrameVisible('blocked');
    const stateBadge = document.getElementById('state');
    const statusPill = document.getElementById('ws-status-pill');
    if (stateBadge) stateBadge.textContent = 'نیاز به تنظیم مرورگر';
    if (statusPill) {
      statusPill.classList.remove('ws-state-running', 'ws-state-launching');
      statusPill.classList.add('ws-state-stopped');
    }
    return;
  }

  // OS-aware save shortcut label (Mac uses Cmd+S).
  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const saveKbdEl = document.getElementById('ws-save-kbd');
  if (saveKbdEl) {
    saveKbdEl.textContent = isMac ? 'Cmd+S' : 'Ctrl+S';
  }

  // Fullscreen toggle with WebKit Safari fallback.
  const fsBtn = document.getElementById('ws-fullscreen-btn');
  if (fsBtn) {
    const docEl = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const getFullscreenElement = () => doc.fullscreenElement || doc.webkitFullscreenElement || null;
    const updateFsIcon = () => {
      const isFs = Boolean(getFullscreenElement());
      const ic = fsBtn.querySelector('i');
      const lbl = fsBtn.querySelector('span');
      if (ic) ic.className = isFs ? 'fas fa-compress' : 'fas fa-expand';
      if (lbl) lbl.textContent = isFs ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه';
    };
    fsBtn.addEventListener('click', () => {
      if (!getFullscreenElement()) {
        if (typeof docEl.requestFullscreen === 'function') {
          void docEl.requestFullscreen().catch(() => {});
        } else if (typeof docEl.webkitRequestFullscreen === 'function') {
          void Promise.resolve(docEl.webkitRequestFullscreen()).catch(() => {});
        }
      } else if (typeof doc.exitFullscreen === 'function') {
        void doc.exitFullscreen().catch(() => {});
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        void Promise.resolve(doc.webkitExitFullscreen()).catch(() => {});
      }
    });
    document.addEventListener('fullscreenchange', updateFsIcon);
    document.addEventListener('webkitfullscreenchange', updateFsIcon);
  }

  const socketToken = document.body.getAttribute('data-socket-token');
  const workspaceId = document.body.getAttribute('data-workspace-id');
  const heartbeatIntervalSec = getNumericalAttribute(
    document.body,
    'data-heartbeat-interval-sec',
    60,
  );
  const visibilityTimeoutSec = getNumericalAttribute(
    document.body,
    'data-visibility-timeout-sec',
    30 * 60,
  );

  const socket = io('/workspace', {
    auth: {
      token: socketToken,
      workspace_id: workspaceId,
    },
  });

  const statusPill = document.getElementById('ws-status-pill');
  const stateBadge = document.getElementById('state') as HTMLSpanElement;
  const messageBadge = document.getElementById('message') as HTMLSpanElement;
  const failedMessage = document.getElementById('failed-message')!;
  const reloadButton = document.getElementById('reload') as HTMLButtonElement;
  const reconnectBanner = document.getElementById('ws-reconnect-banner');
  const reconnectReloadBtn = document.getElementById('ws-reconnect-reload');
  reconnectReloadBtn?.addEventListener('click', () => location.reload());

  function setMessage(rawMessage: string) {
    const message = translateStatusMessage(rawMessage);
    messageBadge.textContent = message;
    failedMessage.textContent = message;
    stateBadge.classList.toggle('badge-prepend', !!message);
  }

  const pageLoadedAt = Date.now();
  let autoRecoveredOnce = false;
  let previousState: null | string = null;
  let proxyRetryCount = 0;
  let proxyRetryTimer: number | null = null;

  const getWorkspaceContainerUrl = () =>
    new URL(`/pl/workspace/${workspaceId}/container/`, window.location.href).href;

  function setState(state: string) {
    // Simplify the state machine by ignoring duplicate states.
    if (state === previousState) return;

    if (state === 'running') {
      proxyRetryCount = 0;
      setFrameVisible('workspace');

      const workspaceFrameSrc = getWorkspaceContainerUrl();
      if (workspaceFrame.src !== workspaceFrameSrc) {
        workspaceFrame.src = workspaceFrameSrc;
      }
    } else if (state === 'launching') {
      setFrameVisible('loading');
    } else if (state === 'stopped') {
      workspaceFrame.src = 'about:blank';
      if (previousState === 'running') {
        if (!autoRecoveredOnce && Date.now() - pageLoadedAt < 15_000) {
          autoRecoveredOnce = true;
          setFrameVisible('loading');
          socket.emit('startWorkspace');
        } else {
          setFrameVisible('stopped');
        }
      } else if (previousState === 'launching') {
        setFrameVisible('failed');
      }
    }

    const mapped = STATE_LABELS[state.toLowerCase()];
    if (statusPill && mapped) {
      statusPill.classList.remove('ws-state-running', 'ws-state-launching', 'ws-state-stopped');
      statusPill.classList.add(mapped.cls);
    }
    stateBadge.textContent = mapped ? mapped.label : state;
    previousState = state;
  }

  socket.on('change:state', (msg) => {
    setState(msg.state);
    setMessage(msg.message);
  });

  socket.on('change:message', (msg) => {
    setMessage(msg.message);
  });

  socket.on('disconnect', () => {
    reconnectBanner?.classList.remove('d-none');
  });

  socket.on('connect_error', () => {
    reconnectBanner?.classList.remove('d-none');
  });

  // Whenever we establish or reestablish a connection, join the workspace room.
  socket.on('connect', () => {
    reconnectBanner?.classList.add('d-none');
    socket.emit('joinWorkspace', (msg: any) => {
      if (msg.errorMessage) {
        setMessage('Error joining workspace: ' + msg.errorMessage);
      } else {
        setState(msg.state);
      }
    });
  });

  // Only start the workspace when the page is first loaded, not on reconnects.
  socket.emit('startWorkspace');

  let lastVisibleTime = Date.now();
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      lastVisibleTime = Date.now();
    }
    if (Date.now() < lastVisibleTime + visibilityTimeoutSec * 1000) {
      socket.emit('heartbeat');
    }
  }, heartbeatIntervalSec * 1000);

  document.addEventListener('visibilitychange', () => {
    lastVisibleTime = Date.now();
  });

  reloadButton.addEventListener('click', () => {
    location.reload();
  });

  // Wrong-file & save-status guard: poll file_status.json every 20s and on window focus.
  const wrongFileBanner = document.getElementById('ws-wrong-file-banner');
  const wrongFileText = document.getElementById('ws-wrong-file-text');
  const wrongFileDismiss = document.getElementById('ws-wrong-file-dismiss');
  const lastSavedBadge = document.getElementById('ws-last-saved-badge');
  let wrongFileDismissedSig = '';

  wrongFileDismiss?.addEventListener('click', () => {
    wrongFileBanner?.classList.add('d-none');
    if (wrongFileBanner?.dataset.sig) {
      wrongFileDismissedSig = wrongFileBanner.dataset.sig;
    }
  });

  const pollFileStatus = async () => {
    if (previousState !== 'running' || document.visibilityState !== 'visible') return;
    try {
      const statusUrl = new URL(
        'file_status.json',
        `${window.location.pathname.replace(/\/$/, '')}/`,
      );
      const resp = await fetch(statusUrl.pathname, { credentials: 'same-origin' });
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        expectedFiles?: {
          name: string;
          exists: boolean;
          codeLines: number;
          updatedAtMs: number | null;
        }[];
        extraPythonFiles?: { name: string; codeLines: number }[];
      };
      const expected = data.expectedFiles ?? [];
      const extraPy = data.extraPythonFiles ?? [];

      const latestUpdated = expected.reduce<number | null>((acc, f) => {
        if (f.updatedAtMs == null) return acc;
        return acc === null || f.updatedAtMs > acc ? f.updatedAtMs : acc;
      }, null);

      if (lastSavedBadge && latestUpdated !== null) {
        const diffSec = Math.max(0, Math.round((Date.now() - latestUpdated) / 1000));
        lastSavedBadge.textContent =
          diffSec < 15
            ? 'هم‌اکنون ذخیره شد ✓'
            : diffSec < 60
              ? `ذخیره: ${diffSec} ثانیه پیش`
              : `ذخیره: ${Math.round(diffSec / 60)} دقیقه پیش`;
        lastSavedBadge.classList.remove('d-none');
      }

      const allExpectedEmpty = expected.length > 0 && expected.every((f) => f.codeLines === 0);
      if (allExpectedEmpty && extraPy.length > 0 && wrongFileBanner && wrongFileText) {
        const expectedNames = expected.map((f) => f.name).join('، ');
        const extraNames = extraPy.map((f) => f.name).join('، ');
        const sig = `${expectedNames}|${extraNames}`;
        if (sig !== wrongFileDismissedSig) {
          wrongFileBanner.dataset.sig = sig;
          wrongFileText.textContent = `کد شما در فایل «${extraNames}» ذخیره شده اما «${expectedNames}» خالی است. برای تصحیح، کد را به «${expectedNames}» منتقل و ذخیره کنید.`;
          wrongFileBanner.classList.remove('d-none');
        }
      } else {
        wrongFileBanner?.classList.add('d-none');
      }
    } catch {
      // Ignore transient poll errors.
    }
  };

  setInterval(() => {
    void pollFileStatus();
  }, 20_000);
  window.addEventListener('focus', () => {
    void pollFileStatus();
  });

  // Preset-aware integrity banner & soft paste nudge.
  const csrfToken = document.body.getAttribute('data-csrf-token') ?? '';
  const integrityNoticeEnabled = document.body.getAttribute('data-integrity-notice') === 'true';
  const integrityPreset =
    document.body.getAttribute('data-integrity-preset') ?? 'standard_homework';
  const courseInstanceId = document.body.getAttribute('data-course-instance-id') ?? 'default';
  const expectedFilesAttr = (document.body.getAttribute('data-expected-files') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const NOTICE_ACK_KEY = `pl_ws_integrity_notice_ack_v2:${courseInstanceId}`;
  const PASTE_NUDGE_THRESHOLD_CHARS = 200;
  const PASTE_NUDGE_COOLDOWN_MS = 120_000;
  let lastPasteNudgeAt = 0;
  let pasteNudgeTimer: number | null = null;

  const integrityBanner = document.getElementById('ws-integrity-banner');
  const integrityBannerDismiss = document.getElementById('ws-integrity-banner-dismiss');
  if (integrityNoticeEnabled && integrityBanner) {
    let acked = false;
    try {
      acked = window.localStorage.getItem(NOTICE_ACK_KEY) === '1';
    } catch {
      // Ignore storage access errors in restricted browsers.
    }
    if (!acked) {
      integrityBanner.classList.remove('d-none');
    }
    integrityBannerDismiss?.addEventListener('click', () => {
      integrityBanner.classList.add('d-none');
      try {
        window.localStorage.setItem(NOTICE_ACK_KEY, '1');
      } catch {
        // Ignore storage write errors.
      }
    });
  }

  const pasteNudgeEl = document.getElementById('ws-paste-nudge');
  const pasteNudgeTextEl = document.getElementById('ws-paste-nudge-text');
  const pasteNudgeClose = document.getElementById('ws-paste-nudge-close');
  const hidePasteNudge = () => {
    pasteNudgeEl?.classList.add('d-none');
    if (pasteNudgeTimer !== null) {
      window.clearTimeout(pasteNudgeTimer);
      pasteNudgeTimer = null;
    }
  };
  pasteNudgeClose?.addEventListener('click', hidePasteNudge);

  const showSoftPasteNudge = (chars: number) => {
    if (!integrityNoticeEnabled || !pasteNudgeEl || !pasteNudgeTextEl) return;
    if (integrityPreset === 'local_ide_allowed') return;
    const now = Date.now();
    if (now - lastPasteNudgeAt < PASTE_NUDGE_COOLDOWN_MS) return;
    lastPasteNudgeAt = now;
    pasteNudgeTextEl.textContent =
      integrityPreset === 'ai_assisted_allowed'
        ? `قطعه کد بزرگی جای‌گذاری شد (${chars} کاراکتر). منطق خط‌به‌خط آن را مرور و تست کنید.`
        : `قطعه کد بزرگی جای‌گذاری شد (${chars} کاراکتر). یادتان باشد کد نهایی باید با درک و نگارش خودتان باشد.`;
    pasteNudgeEl.classList.remove('d-none');
    if (pasteNudgeTimer !== null) window.clearTimeout(pasteNudgeTimer);
    pasteNudgeTimer = window.setTimeout(hidePasteNudge, 9_000);
  };

  type SourceArea = 'editor' | 'terminal' | 'other';
  interface AreaCounters {
    typed: number;
    backspaces: number;
    undos: number;
    cursorNavs: number;
    pauses5s: number;
    focusLosses: number;
    blurTypingCycles: number;
    activeSeconds: number;
  }

  const makeCounters = (): AreaCounters => ({
    typed: 0,
    backspaces: 0,
    undos: 0,
    cursorNavs: 0,
    pauses5s: 0,
    focusLosses: 0,
    blurTypingCycles: 0,
    activeSeconds: 0,
  });

  const pendingByArea: Record<SourceArea, AreaCounters> = {
    editor: makeCounters(),
    terminal: makeCounters(),
    other: makeCounters(),
  };

  let lastActivityAt = 0;
  let lastActivityArea: SourceArea = 'editor';
  let lastKeydownAt = 0;
  let lastKeydownTypedAt = 0;
  let lastBeforeInputTypedAt = 0;
  let lastLineSnapshotScanAt = 0;
  let lastPasteRecordedAt = 0;
  let externalBlurAtMs = 0;
  let pendingReturnCycleDeadlineMs = 0;
  let typedSinceReturn = 0;

  const isWorkspaceFocused = (): boolean => {
    try {
      if (document.visibilityState !== 'visible') return false;
      return document.hasFocus() || (workspaceFrame.contentDocument?.hasFocus() ?? false);
    } catch {
      return document.visibilityState === 'visible' && document.hasFocus();
    }
  };

  const handleExternalBlur = () => {
    if (externalBlurAtMs === 0) {
      externalBlurAtMs = Date.now();
      pendingByArea.editor.focusLosses += 1;
    }
  };

  const handleExternalFocusReturn = () => {
    if (externalBlurAtMs === 0) return;
    const now = Date.now();
    const awayMs = now - externalBlurAtMs;
    externalBlurAtMs = 0;
    if (awayMs >= 2_000 && awayMs <= 60_000) {
      pendingReturnCycleDeadlineMs = now + 20_000;
      typedSinceReturn = 0;
    }
  };

  const recordEditorTypedForBlurCycle = (addedChars: number) => {
    if (addedChars <= 0 || pendingReturnCycleDeadlineMs === 0) return;
    const now = Date.now();
    if (now > pendingReturnCycleDeadlineMs) {
      pendingReturnCycleDeadlineMs = 0;
      typedSinceReturn = 0;
      return;
    }
    typedSinceReturn += addedChars;
    if (typedSinceReturn >= 4) {
      pendingByArea.editor.blurTypingCycles += 1;
      pendingReturnCycleDeadlineMs = 0;
      typedSinceReturn = 0;
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      handleExternalBlur();
    } else if (document.visibilityState === 'visible') {
      handleExternalFocusReturn();
    }
  });

  window.addEventListener('blur', () => {
    // Delay check so focusing inside the code-server iframe never registers as leaving the workspace.
    window.setTimeout(() => {
      if (!isWorkspaceFocused()) {
        handleExternalBlur();
      }
    }, 120);
  });

  window.addEventListener('focus', () => {
    handleExternalFocusReturn();
  });

  // In-memory FNV-1a hashes of recent internal copy/cut snippets & seen editor lines (never leaves browser).
  const recentInternalHashes: string[] = [];
  const recentEditorLineHashes = new Set<string>();
  const hashSnippetFnv1a = (text: string): string => {
    const normalized = text.replaceAll('\r\n', '\n');
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < normalized.length; i += 1) {
      const ch = normalized.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= ch + i;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `${normalized.length}:${h1 >>> 0}:${h2 >>> 0}`;
  };

  const rememberInternalSnippet = (text: string) => {
    if (text.length < 15) return;
    const sig = hashSnippetFnv1a(text);
    const existingIdx = recentInternalHashes.indexOf(sig);
    if (existingIdx !== -1) recentInternalHashes.splice(existingIdx, 1);
    recentInternalHashes.push(sig);
    if (recentInternalHashes.length > 24) recentInternalHashes.shift();
  };

  const rememberEditorLine = (trimmedLine: string) => {
    if (trimmedLine.length < 8) return;
    const sig = hashSnippetFnv1a(trimmedLine);
    if (recentEditorLineHashes.has(sig)) return;
    if (recentEditorLineHashes.size >= 400) {
      const oldest = recentEditorLineHashes.values().next().value;
      if (oldest !== undefined) recentEditorLineHashes.delete(oldest);
    }
    recentEditorLineHashes.add(sig);
  };

  const captureVisibleEditorLines = (doc: Document) => {
    try {
      const lineEls = doc.querySelectorAll('.view-lines .view-line');
      for (const el of lineEls) {
        const line = el.textContent.replaceAll('\u00a0', ' ').trim();
        if (line.length >= 8) {
          rememberEditorLine(line);
        }
      }
    } catch {
      // Ignore DOM read errors in restricted frames.
    }
  };

  const classifyTargetArea = (target: EventTarget | null): SourceArea => {
    // Target originates inside the embedded code-server iframe Window, so
    // `instanceof Element` against the parent Window always returns false.
    const el =
      target && typeof (target as { closest?: unknown }).closest === 'function'
        ? (target as Element)
        : null;
    if (!el) return 'other';
    if (
      el.closest('.monaco-editor, .view-lines, .inputarea, .native-edit-context, [role="code"]')
    ) {
      return 'editor';
    }
    if (el.closest('.xterm, .xterm-helper-textarea, .terminal-outer-container')) {
      return 'terminal';
    }
    return 'other';
  };

  setInterval(() => {
    if (document.visibilityState === 'visible' && Date.now() - lastActivityAt < 15_000) {
      pendingByArea[lastActivityArea].activeSeconds += 5;
    }
  }, 5_000);

  const collectPendingBatches = () => {
    const events: {
      event_type: 'activity_batch';
      source_area: SourceArea;
      typed_chars: number;
      backspace_count: number;
      undo_count: number;
      cursor_nav_count: number;
      pause_count_5s: number;
      focus_loss_count: number;
      blur_typing_cycles: number;
      active_seconds: number;
    }[] = [];

    for (const area of ['editor', 'terminal', 'other'] as const) {
      const c = pendingByArea[area];
      if (
        c.typed === 0 &&
        c.backspaces === 0 &&
        c.undos === 0 &&
        c.cursorNavs === 0 &&
        c.pauses5s === 0 &&
        c.focusLosses === 0 &&
        c.blurTypingCycles === 0 &&
        c.activeSeconds === 0
      ) {
        continue;
      }
      events.push({
        event_type: 'activity_batch',
        source_area: area,
        typed_chars: c.typed,
        backspace_count: c.backspaces,
        undo_count: c.undos,
        cursor_nav_count: c.cursorNavs,
        pause_count_5s: c.pauses5s,
        focus_loss_count: c.focusLosses,
        blur_typing_cycles: c.blurTypingCycles,
        active_seconds: c.activeSeconds,
      });
      pendingByArea[area] = makeCounters();
    }
    return events;
  };

  const flushActivityTelemetry = (useBeacon = false) => {
    const events = collectPendingBatches();
    if (events.length === 0) return;

    if (useBeacon && csrfToken && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob(
        [
          JSON.stringify({
            __action: 'telemetry',
            __csrf_token: csrfToken,
            events,
          }),
        ],
        { type: 'application/json' },
      );
      if (navigator.sendBeacon(window.location.pathname, blob)) {
        return;
      }
    }

    for (const ev of events) {
      socket.emit('telemetry', ev);
    }
  };

  setInterval(() => flushActivityTelemetry(false), 20_000);
  window.addEventListener('pagehide', () => flushActivityTelemetry(true));

  const recordInsertedText = (text: string, area: SourceArea) => {
    const now = Date.now();
    // Deduplicate paste + beforeinput firing together for the same user action.
    if (now - lastPasteRecordedAt < 100) return;
    const chars = text.length;
    if (chars < 15) return;
    lastPasteRecordedAt = now;
    lastActivityAt = now;
    lastActivityArea = area;

    const lines = text.split(/\r\n|\r|\n/).length;
    let isInternal = recentInternalHashes.includes(hashSnippetFnv1a(text));
    if (!isInternal) {
      const pastedLines = text
        .split(/\r\n|\r|\n/)
        .map((ln) => ln.replaceAll('\u00a0', ' ').trim())
        .filter((ln) => ln.length >= 8);
      if (pastedLines.length >= 2) {
        const matched = pastedLines.filter((ln) =>
          recentEditorLineHashes.has(hashSnippetFnv1a(ln)),
        ).length;
        if (matched / pastedLines.length >= 0.75) {
          isInternal = true;
        }
      }
    }

    socket.emit('telemetry', {
      event_type: isInternal ? 'internal_paste' : 'paste',
      source_area: area,
      pasted_chars: chars,
      pasted_lines: lines,
    });

    if (!isInternal && area === 'editor' && chars >= PASTE_NUDGE_THRESHOLD_CHARS) {
      showSoftPasteNudge(chars);
    }
  };

  workspaceFrame.addEventListener('load', () => {
    try {
      const iframeDoc = workspaceFrame.contentDocument;
      if (!iframeDoc || workspaceFrame.src === 'about:blank') return;

      // Auto-recover transient 502/504 / "Error proxying workspace request" proxy glitches.
      const bodyText = iframeDoc.body.innerText.trim();
      const looksLikeProxyError =
        bodyText.includes('Error proxying workspace request') ||
        (bodyText.length < 300 && /\b(502 Bad Gateway|504 Gateway Time-out)\b/i.test(bodyText));
      if (looksLikeProxyError) {
        if (proxyRetryCount < 3) {
          proxyRetryCount += 1;
          setFrameVisible('loading');
          setMessage(`اتصال مجدد به کانتینر (تلاش ${proxyRetryCount} از ۳)...`);
          if (proxyRetryTimer !== null) window.clearTimeout(proxyRetryTimer);
          proxyRetryTimer = window.setTimeout(() => {
            workspaceFrame.src = getWorkspaceContainerUrl();
          }, proxyRetryCount * 2000);
        } else {
          setMessage('ارتباط با محیط کاری برقرار نشد. «راه‌اندازی مجدد» را بزنید.');
          setFrameVisible('failed');
        }
        return;
      }

      proxyRetryCount = 0;
      void pollFileStatus();

      // Open the primary target file automatically on initial load if no editor tab is open.
      if (expectedFilesAttr.length > 0) {
        const targetName = expectedFilesAttr[0].split('/').pop() ?? expectedFilesAttr[0];
        let attempts = 0;
        const autoOpenTimer = window.setInterval(() => {
          attempts += 1;
          try {
            if (iframeDoc.querySelector('.tabs-container .tab') || attempts > 15) {
              window.clearInterval(autoOpenTimer);
              return;
            }
            const rows = iframeDoc.querySelectorAll('.monaco-list-row');
            for (const row of rows) {
              const aria = row.getAttribute('aria-label') ?? '';
              const labelText = (row.querySelector('.label-name')?.textContent ?? '').trim();
              if (
                labelText === targetName ||
                aria === targetName ||
                aria.startsWith(`${targetName},`)
              ) {
                if (row instanceof HTMLElement) row.click();
                window.clearInterval(autoOpenTimer);
                return;
              }
            }
          } catch {
            window.clearInterval(autoOpenTimer);
          }
        }, 500);
      }

      const handleCopyOrCut = (event: ClipboardEvent) => {
        captureVisibleEditorLines(iframeDoc);
        const fromClip = event.clipboardData?.getData('text') ?? '';
        const selected = iframeDoc.getSelection()?.toString() ?? '';
        const activeEl = iframeDoc.activeElement;
        const ta = activeEl && 'value' in activeEl ? (activeEl as HTMLTextAreaElement) : null;
        const selStart = ta?.selectionStart;
        const selEnd = ta?.selectionEnd;
        const inputSelected =
          ta &&
          typeof ta.value === 'string' &&
          typeof selStart === 'number' &&
          typeof selEnd === 'number'
            ? ta.value.slice(selStart, selEnd)
            : '';
        rememberInternalSnippet(fromClip || selected || inputSelected);
      };
      // Register in bubble phase so Monaco has already populated clipboardData/selection.
      iframeDoc.addEventListener('copy', handleCopyOrCut, false);
      iframeDoc.addEventListener('cut', handleCopyOrCut, false);
      iframeDoc.addEventListener('focusin', handleExternalFocusReturn, true);

      iframeDoc.addEventListener(
        'paste',
        (event) => {
          handleExternalFocusReturn();
          const text = event.clipboardData?.getData('text') ?? '';
          recordInsertedText(text, classifyTargetArea(event.target));
        },
        true,
      );

      iframeDoc.addEventListener(
        'beforeinput',
        (event) => {
          handleExternalFocusReturn();
          const area = classifyTargetArea(event.target);
          if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromDrop') {
            const text = event.data ?? event.dataTransfer?.getData('text') ?? '';
            recordInsertedText(text, area);
            return;
          }
          if (
            event.inputType === 'insertText' ||
            event.inputType === 'insertCompositionText' ||
            event.inputType === 'insertLineBreak'
          ) {
            const now = Date.now();
            if (now - lastKeydownTypedAt > 50) {
              const addedChars =
                event.inputType === 'insertLineBreak' ? 1 : Math.min(20, (event.data ?? '').length);
              if (addedChars > 0) {
                pendingByArea[area].typed += addedChars;
                if (area === 'editor') {
                  recordEditorTypedForBlurCycle(addedChars);
                }
                lastActivityAt = now;
                lastActivityArea = area;
                lastBeforeInputTypedAt = now;
              }
            }
          }
        },
        true,
      );

      iframeDoc.addEventListener(
        'compositionend',
        (event) => {
          const now = Date.now();
          if (now - lastKeydownTypedAt <= 50 || now - lastBeforeInputTypedAt <= 50) return;
          const text = event.data;
          if (text.length > 0 && text.length <= 20) {
            const area = classifyTargetArea(event.target);
            pendingByArea[area].typed += text.length;
            if (area === 'editor') {
              recordEditorTypedForBlurCycle(text.length);
            }
            lastActivityAt = now;
            lastActivityArea = area;
          }
        },
        true,
      );

      iframeDoc.addEventListener(
        'drop',
        (event) => {
          const text = event.dataTransfer?.getData('text') ?? '';
          recordInsertedText(text, classifyTargetArea(event.target));
        },
        true,
      );

      iframeDoc.addEventListener(
        'keydown',
        (event) => {
          if (event.repeat) return;
          handleExternalFocusReturn();
          const now = Date.now();
          const area = classifyTargetArea(event.target);
          const counters = pendingByArea[area];

          if (area === 'editor' && now - lastLineSnapshotScanAt > 2_000) {
            lastLineSnapshotScanAt = now;
            captureVisibleEditorLines(iframeDoc);
          }

          if (lastKeydownAt > 0) {
            const gapMs = now - lastKeydownAt;
            if (gapMs >= 5_000 && gapMs <= 120_000) {
              counters.pauses5s += 1;
            }
          }
          lastKeydownAt = now;
          lastActivityAt = now;
          lastActivityArea = area;

          if ((event.ctrlKey || event.metaKey) && !event.altKey) {
            const k = event.key.toLowerCase();
            if (k === 'z' && !event.shiftKey) {
              counters.undos += 1;
            }
            return;
          }

          if (event.key === 'Backspace' || event.key === 'Delete') {
            counters.backspaces += 1;
          } else if (
            event.key === 'ArrowUp' ||
            event.key === 'ArrowDown' ||
            event.key === 'PageUp' ||
            event.key === 'PageDown'
          ) {
            counters.cursorNavs += 1;
          } else if (!event.altKey && event.key.length === 1) {
            lastKeydownTypedAt = now;
            counters.typed += 1;
            if (area === 'editor') {
              recordEditorTypedForBlurCycle(1);
            }
          }
        },
        true,
      );
    } catch {
      // Ignore cross-origin or transient iframe access errors.
    }
  });

  const directSubmitBtn = document.getElementById(
    'ws-direct-submit-btn',
  ) as HTMLButtonElement | null;
  const directSubmitForm = document.getElementById(
    'ws-direct-submit-form',
  ) as HTMLFormElement | null;
  if (directSubmitBtn && directSubmitForm) {
    const defaultLabel = directSubmitBtn.innerHTML;
    directSubmitBtn.addEventListener('click', () => {
      directSubmitBtn.disabled = true;
      directSubmitBtn.textContent = 'در حال ذخیره...';
      try {
        const iframeDoc = workspaceFrame.contentDocument;
        iframeDoc?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 's',
            code: 'KeyS',
            ctrlKey: !isMac,
            metaKey: isMac,
            bubbles: true,
          }),
        );
      } catch {
        // Ignore transient iframe access error and rely on auto-save + disk check.
      }
      window.setTimeout(() => {
        void pollFileStatus().finally(() => {
          if (wrongFileBanner && !wrongFileBanner.classList.contains('d-none')) {
            directSubmitBtn.disabled = false;
            directSubmitBtn.innerHTML = defaultLabel;
            return;
          }
          directSubmitForm.submit();
          window.setTimeout(() => {
            directSubmitBtn.disabled = false;
            directSubmitBtn.innerHTML = defaultLabel;
          }, 1500);
        });
      }, 600);
    });
  }
});
