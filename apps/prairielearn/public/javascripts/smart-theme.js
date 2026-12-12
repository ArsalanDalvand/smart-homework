(function () {
  var STORAGE_KEY = 'sh-theme';
  var root = document.documentElement;
  if (!root) return;

  var mediaQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;

  function readStoredTheme() {
    try {
      var val = window.localStorage.getItem(STORAGE_KEY);
      return val === 'light' || val === 'dark' ? val : null;
    } catch (_err) {
      return null;
    }
  }

  function resolveEffectiveTheme() {
    var stored = readStoredTheme();
    if (stored) return stored;
    return mediaQuery && mediaQuery.matches ? 'dark' : 'light';
  }

  function syncToggleButtons(theme) {
    var isDark = theme === 'dark';
    var nextLabel = isDark ? 'تغییر به حالت روشن' : 'تغییر به حالت تاریک';
    var buttons = document.querySelectorAll('[data-sh-theme-toggle]');
    buttons.forEach(function (btn) {
      btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
      btn.setAttribute('aria-label', nextLabel);
      btn.setAttribute('title', nextLabel);
    });
  }

  function syncAceEditors(theme) {
    if (!window.ace || typeof window.ace.edit !== 'function') return;
    try {
      if (window.localStorage.getItem('pl-file-editor-theme')) return;
    } catch (_err) {
      // Ignore storage errors
    }
    var targetTheme = theme === 'dark' ? 'ace/theme/github_dark' : 'ace/theme/github_light_default';
    document.querySelectorAll('.ace_editor').forEach(function (el) {
      try {
        window.ace.edit(el).setTheme(targetTheme);
      } catch (_err) {
        // Ignore uninitialized editors
      }
    });
  }

  function applyTheme(theme) {
    root.setAttribute('data-bs-theme', theme);
    root.style.colorScheme = theme;
    syncToggleButtons(theme);
    syncAceEditors(theme);
    try {
      document.dispatchEvent(new CustomEvent('sh-theme-change', { detail: { theme: theme } }));
    } catch (_err) {
      // Ignore CustomEvent error in legacy browsers
    }
  }

  function onToggleClick(event) {
    var btn = event && event.target && event.target.closest
      ? event.target.closest('[data-sh-theme-toggle]')
      : null;
    if (!btn) return;
    var current = root.getAttribute('data-bs-theme') === 'dark' ? 'dark' : 'light';
    var next = current === 'dark' ? 'light' : 'dark';
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch (_err) {
      // Ignore storage errors in restricted contexts
    }
    applyTheme(next);
    // Avoid leaving a sticky focus outline/background on mouse click
    if (event.detail > 0 && typeof btn.blur === 'function') {
      btn.blur();
    }
  }

  function init() {
    applyTheme(resolveEffectiveTheme());
    document.addEventListener('click', onToggleClick);

    if (mediaQuery) {
      var onMediaChange = function (event) {
        if (!readStoredTheme()) {
          applyTheme(event.matches ? 'dark' : 'light');
        }
      };
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', onMediaChange);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(onMediaChange);
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
