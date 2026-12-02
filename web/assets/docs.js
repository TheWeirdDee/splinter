// Docs page enhancements (the page is fully readable without this): copy buttons on code blocks, a scrollspy that marks
// the current section in the sidebar, and closing the compact menu after a link is chosen.
(() => {
  for (const block of document.querySelectorAll('.codeblock')) {
    const head = block.querySelector('.codeblock-head');
    const code = block.querySelector('pre code');
    if (!head || !code || !navigator.clipboard) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy-btn';
    btn.textContent = 'Copy';
    btn.setAttribute('aria-label', `Copy ${head.textContent.trim()} code`);
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        btn.textContent = 'Copied';
        btn.dataset.state = 'done';
      } catch {
        btn.textContent = 'Copy failed';
      }
      setTimeout(() => { btn.textContent = 'Copy'; delete btn.dataset.state; }, 1800);
    });
    head.append(btn);
  }

  const menu = document.querySelector('.docs-menu');
  menu?.addEventListener('click', (e) => { if (e.target.closest('a')) menu.open = false; });

  const sections = [...document.querySelectorAll('.doc-sec[id]')];
  const links = [...document.querySelectorAll('.docs-links a[href^="#"]')];
  if (!sections.length || !('IntersectionObserver' in window)) return;
  const mark = (id) => {
    for (const a of links) {
      if (a.getAttribute('href') === `#${id}`) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    }
  };
  const visible = new Map();
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) visible.set(e.target.id, e.isIntersecting ? e.boundingClientRect.top : null);
    const current = sections.find((s) => visible.get(s.id) !== null && visible.get(s.id) !== undefined);
    if (current) mark(current.id);
  }, { rootMargin: '-80px 0px -60% 0px', threshold: 0 });
  sections.forEach((s) => io.observe(s));
})();
