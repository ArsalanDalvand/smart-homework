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

onDocumentReady(function () {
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
  const loadingFrame = document.getElementById('loading') as HTMLDivElement;
  const stoppedFrame = document.getElementById('stopped') as HTMLDivElement;
  const failedFrame = document.getElementById('failed') as HTMLDivElement;
  const workspaceFrame = document.getElementById('workspace') as HTMLIFrameElement;
  const stateBadge = document.getElementById('state') as HTMLSpanElement;
  const messageBadge = document.getElementById('message') as HTMLSpanElement;
  const failedMessage = document.getElementById('failed-message')!;
  const reloadButton = document.getElementById('reload') as HTMLButtonElement;

  const showLoadingFrame = () => {
    loadingFrame.style.setProperty('display', 'flex', 'important');
    stoppedFrame.style.setProperty('display', 'none', 'important');
    failedFrame.style.setProperty('display', 'none', 'important');
    workspaceFrame.style.setProperty('display', 'none', 'important');
  };

  const showStoppedFrame = () => {
    loadingFrame.style.setProperty('display', 'none', 'important');
    stoppedFrame.style.setProperty('display', 'flex', 'important');
    failedFrame.style.setProperty('display', 'none', 'important');
    workspaceFrame.style.setProperty('display', 'none', 'important');
  };

  const showFailedFrame = () => {
    loadingFrame.style.setProperty('display', 'none', 'important');
    stoppedFrame.style.setProperty('display', 'none', 'important');
    failedFrame.style.setProperty('display', 'flex', 'important');
    workspaceFrame.style.setProperty('display', 'none', 'important');
  };

  const showWorkspaceFrame = () => {
    loadingFrame.style.setProperty('display', 'none', 'important');
    stoppedFrame.style.setProperty('display', 'none', 'important');
    failedFrame.style.setProperty('display', 'none', 'important');
    workspaceFrame.style.setProperty('display', 'flex', 'important');
  };

  function setMessage(message: string) {
    messageBadge.textContent = message;
    failedMessage.textContent = message;
    stateBadge.classList.toggle('badge-prepend', !!message);
  }

  const pageLoadedAt = Date.now();
  let autoRecoveredOnce = false;
  let previousState: null | string = null;

  function setState(state: string) {
    // Simplify the state machine by ignoring duplicate states.
    if (state === previousState) return;

    if (state === 'running') {
      showWorkspaceFrame();

      // The container is served from the same URL for both the public and
      // non-public workspace pages, since its base URL is fixed at launch.
      // Avoid unnecessarily reassigning the src attribute, which causes the
      // iframe to reload.
      const workspaceFrameSrc = new URL(
        `/pl/workspace/${workspaceId}/container/`,
        window.location.href,
      ).href;
      if (workspaceFrame.src !== workspaceFrameSrc) {
        workspaceFrame.src = workspaceFrameSrc;
      }
    }
    if (state === 'launching') {
      showLoadingFrame();
    }
    if (state === 'stopped') {
      workspaceFrame.src = 'about:blank';
      if (previousState === 'running') {
        if (!autoRecoveredOnce && Date.now() - pageLoadedAt < 15_000) {
          // If the workspace was stale/dead when the user opened the page,
          // automatically trigger one fresh start instead of forcing a manual reboot.
          autoRecoveredOnce = true;
          showLoadingFrame();
          socket.emit('startWorkspace');
        } else {
          showStoppedFrame();
        }
      } else if (previousState === 'launching') {
        // When the workspace is first created, it will be in the `uninitialized`
        // state. It then transitions to the `stopped` state, and then immediately
        // to `launching`.
        //
        // We don't want to consider the initial transition to `stopped` as a
        // failure, so we specifically only consider transitions from `launching`.
        showFailedFrame();
      }
    }
    stateBadge.textContent = state;

    previousState = state;
  }

  socket.on('change:state', (msg) => {
    setState(msg.state);
    setMessage(msg.message);
  });

  socket.on('change:message', (msg) => {
    setMessage(msg.message);
  });

  // Whenever we establish or reestablish a connection, join the workspace room.
  socket.on('connect', () => {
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

    // Only send a heartbeat if this page was recently visible.
    if (Date.now() < lastVisibleTime + visibilityTimeoutSec * 1000) {
      socket.emit('heartbeat');
    }
  }, heartbeatIntervalSec * 1000);

  document.addEventListener('visibilitychange', () => {
    // Every time we switch to or from this page, record that it was visible.
    // This is needed to capture the visibility when we switch to this page
    // and then quickly switch away again.
    lastVisibleTime = Date.now();
  });

  reloadButton.addEventListener('click', () => {
    location.reload();
  });

  // Lightweight privacy-preserving telemetry on the same-origin workspace iframe:
  // records only counts/sizes (never clipboard text) and distinguishes internal copy/cut moves.
  const csrfToken = document.body.getAttribute('data-csrf-token') ?? '';
  const integrityNoticeEnabled = document.body.getAttribute('data-integrity-notice') === 'true';
  const NOTICE_ACK_KEY = 'pl_ws_integrity_notice_ack_v1';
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
    const now = Date.now();
    if (now - lastPasteNudgeAt < PASTE_NUDGE_COOLDOWN_MS) return;
    lastPasteNudgeAt = now;
    pasteNudgeTextEl.textContent = `قطعه کد بزرگی جای‌گذاری شد (${chars} کاراکتر). اگر از منبعی یا هوش مصنوعی ایده گرفته‌اید، حتماً منطق آن را خودتان بازنویسی کرده و درک کنید تا در بررسی اصالت مشکلی پیش نیاید.`;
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
    activeSeconds: number;
  }

  const makeCounters = (): AreaCounters => ({
    typed: 0,
    backspaces: 0,
    undos: 0,
    cursorNavs: 0,
    pauses5s: 0,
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
  let lastPasteRecordedAt = 0;

  // In-memory FNV-1a hashes of recent internal copy/cut snippets (never leaves the browser).
  const recentInternalHashes: string[] = [];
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
    if (recentInternalHashes.length > 12) recentInternalHashes.shift();
  };

  const classifyTargetArea = (target: EventTarget | null): SourceArea => {
    const el = target instanceof Element ? target : null;
    if (!el) return 'other';
    if (el.closest('.monaco-editor')) return 'editor';
    if (el.closest('.xterm')) return 'terminal';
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
    const isInternal = recentInternalHashes.includes(hashSnippetFnv1a(text));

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

      const handleCopyOrCut = (event: ClipboardEvent) => {
        const fromClip = event.clipboardData?.getData('text') ?? '';
        const selected = iframeDoc.getSelection()?.toString() ?? '';
        rememberInternalSnippet(fromClip || selected);
      };
      iframeDoc.addEventListener('copy', handleCopyOrCut, true);
      iframeDoc.addEventListener('cut', handleCopyOrCut, true);

      iframeDoc.addEventListener(
        'paste',
        (event) => {
          const text = event.clipboardData?.getData('text') ?? '';
          recordInsertedText(text, classifyTargetArea(event.target));
        },
        true,
      );

      iframeDoc.addEventListener(
        'beforeinput',
        (event) => {
          if (event.inputType !== 'insertFromPaste' && event.inputType !== 'insertFromDrop') return;
          const text = event.data ?? event.dataTransfer?.getData('text') ?? '';
          recordInsertedText(text, classifyTargetArea(event.target));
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
          const now = Date.now();
          const area = classifyTargetArea(event.target);
          const counters = pendingByArea[area];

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
            counters.typed += 1;
          }
        },
        true,
      );
    } catch {
      // Ignore cross-origin or transient iframe access errors.
    }
  });
});
