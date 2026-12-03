// Progressive enhancement only: every page is fully readable without this script.
(() => {
  const doc = document.documentElement;
  doc.classList.add('js');
  const theme = document.createElement('button'); theme.type='button'; theme.className='btn btn-ghost theme-toggle'; theme.textContent='Switch theme';
  let saved; try { saved=localStorage.getItem('splinter-theme'); } catch {}
  doc.dataset.theme=saved ?? (matchMedia('(prefers-color-scheme: light)').matches?'light':'dark');
  theme.addEventListener('click',()=>{doc.dataset.theme=doc.dataset.theme==='light'?'dark':'light';try{localStorage.setItem('splinter-theme',doc.dataset.theme);}catch{}});
  // Inside the footer's own container so it aligns with the rest of the row.
  (document.querySelector('footer .footer-fine') ?? document.querySelector('footer .wrap') ?? document.querySelector('footer'))?.append(theme);
  const header = document.querySelector('.site-header');
  const onScroll = () => header?.classList.toggle('scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  // Tabs (WAI-ARIA tabs pattern): click or arrow keys switch the showcase pane.
  for (const list of document.querySelectorAll('[role="tablist"]')) {
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    const select = (tab, focus) => {
      for (const t of tabs) {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        const pane = document.getElementById(t.getAttribute('aria-controls'));
        if (pane) pane.hidden = !on;
      }
      if (focus) tab.focus();
    };
    list.addEventListener('click', (e) => { const t = e.target.closest('[role="tab"]'); if (t) select(t, false); });
    list.addEventListener('keydown', (e) => {
      const i = tabs.indexOf(document.activeElement);
      if (i < 0) return;
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      select(tabs[(next + tabs.length) % tabs.length], true);
    });
  }

  const items = document.querySelectorAll('.reveal');
  if (!('IntersectionObserver' in window)) { items.forEach((el) => el.classList.add('in')); return; }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  items.forEach((el) => io.observe(el));
  // Safety net: never leave content hidden if the observer does not fire (print, odd viewports).
  setTimeout(() => items.forEach((el) => el.classList.add('in')), 2500);
})();
