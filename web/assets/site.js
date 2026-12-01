// Progressive enhancement only: every page is fully readable without this script.
(() => {
  const doc = document.documentElement;
  doc.classList.add('js');
  const header = document.querySelector('.site-header');
  const onScroll = () => header?.classList.toggle('scrolled', window.scrollY > 8);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
  const items = document.querySelectorAll('.reveal');
  if (!('IntersectionObserver' in window)) { items.forEach((el) => el.classList.add('in')); return; }
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  items.forEach((el) => io.observe(el));
  // Safety net: never leave content hidden if the observer does not fire (print, odd viewports).
  setTimeout(() => items.forEach((el) => el.classList.add('in')), 2500);
})();
