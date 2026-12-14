(() => {
  if (window.__plEgrBound) return;
  window.__plEgrBound = true;

  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const btn = target.closest('[data-pl-egr-action]');
    if (!(btn instanceof HTMLButtonElement)) return;

    const action = btn.getAttribute('data-pl-egr-action');
    if (action === 'toggle-ws') {
      const comp = btn.closest('.pl-egr-comp');
      if (!comp) return;
      const shown = comp.classList.toggle('pl-egr-show-ws');
      btn.textContent = shown ? 'مخفی کردن فاصله‌ها' : 'نمایش فاصله‌ها';
      return;
    }

    if (action === 'copy-input') {
      const val = btn.getAttribute('data-pl-egr-input') ?? '';
      if (!navigator.clipboard) return;
      const origText = btn.textContent || 'کپی ورودی';
      void navigator.clipboard
        .writeText(val)
        .then(() => {
          btn.textContent = 'کپی شد';
          window.setTimeout(() => {
            btn.textContent = origText;
          }, 1500);
        })
        .catch(() => {});
      return;
    }

    if (action === 'toggle-all') {
      const selector = btn.getAttribute('data-pl-egr-target');
      if (!selector) return;
      const container = document.querySelector(selector);
      if (!container) return;
      const panels = container.querySelectorAll('.collapse');
      const shouldOpen = Array.from(panels).some((p) => !p.classList.contains('show'));
      panels.forEach((panel) => {
        const bsCollapse = window.bootstrap?.Collapse?.getOrCreateInstance(panel, { toggle: false });
        if (bsCollapse) {
          if (shouldOpen) bsCollapse.show();
          else bsCollapse.hide();
        } else {
          panel.classList.toggle('show', shouldOpen);
        }
      });
      btn.textContent = shouldOpen ? 'بستن همه' : 'باز کردن همه';
    }
  });
})();
