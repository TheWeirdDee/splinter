// Landing motion: GSAP 3.13 + ScrollTrigger + ScrollSmoother, self-hosted. Pure enhancement: the page is complete
// without it, and nothing here runs when the visitor prefers reduced motion. CSP-safe: only CSSOM style writes and
// DOM-created elements, never style attributes or injected HTML.
(() => {
  const { gsap, ScrollTrigger, ScrollSmoother } = window;
  if (!gsap || !ScrollTrigger) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  gsap.registerPlugin(ScrollTrigger, ...(ScrollSmoother ? [ScrollSmoother] : []));
  document.documentElement.classList.add('motion-ok');

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const desktop = window.matchMedia('(min-width: 901px)').matches;

  // ---------- smooth scrolling (desktop pointer devices; touch keeps native scrolling) ----------
  let smoother = null;
  if (ScrollSmoother && desktop) {
    smoother = ScrollSmoother.create({ wrapper: '#smooth-wrapper', content: '#smooth-content', smooth: 1.2, effects: true, normalizeScroll: false });
  }
  const scrollToHash = (hash, smooth = true) => {
    const t = hash && hash.length > 1 && document.getElementById(hash.slice(1));
    if (!t) return false;
    if (smoother) smoother.scrollTo(t, smooth, 'top 80px'); else t.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto' });
    return true;
  };
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a || !smoother) return;
    if (scrollToHash(a.getAttribute('href'))) { e.preventDefault(); history.pushState(null, '', a.getAttribute('href')); }
  });
  if (location.hash) window.addEventListener('load', () => scrollToHash(location.hash, false));

  // ---------- text splitting (DOM-built spans) ----------
  // Words for every text node, keeping nested elements (em, .hl) intact as single units.
  const splitWords = (root, cls = 'sw') => {
    const out = [];
    const walk = (node) => {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 3) {
          const parts = child.textContent.split(/(\s+)/);
          const frag = document.createDocumentFragment();
          for (const p of parts) {
            if (!p) continue;
            if (/^\s+$/.test(p)) { frag.appendChild(document.createTextNode(p)); continue; }
            const s = document.createElement('span'); s.className = cls; s.textContent = p; frag.appendChild(s); out.push(s);
          }
          child.replaceWith(frag);
        } else if (child.nodeType === 1 && child.classList.contains('hl')) {
          child.classList.add(cls); out.push(child);
        } else if (child.nodeType === 1) {
          walk(child);
        }
      }
    };
    walk(root);
    return out;
  };
  // Lines for plain-text headings: group words by their rendered row, then wrap each row in a masking block.
  const splitLines = (h) => {
    const words = splitWords(h);
    const rows = [];
    for (const w of words) { const top = w.offsetTop; const row = rows.find((r) => Math.abs(r.top - top) < 4); row ? row.words.push(w) : rows.push({ top, words: [w] }); }
    h.textContent = '';
    rows.forEach((r, i) => {
      const line = document.createElement('span'); line.className = 'sl';
      r.words.forEach((w, j) => { line.appendChild(w); if (j < r.words.length - 1) line.appendChild(document.createTextNode(' ')); });
      h.appendChild(line);
      if (i < rows.length - 1) h.appendChild(document.createTextNode(' '));
    });
    return $$('.sw', h);
  };
  const once = (trigger, start = 'top 82%') => ({ trigger, start, once: true });

  // ---------- hero: intro ----------
  const h1Words = $$('.hero h1 .line').flatMap((l) => splitWords(l));
  const prepDraw = (p) => { const len = p.getTotalLength(); gsap.set(p, { strokeDasharray: len, strokeDashoffset: len }); return p; };
  const intro = gsap.timeline({ defaults: { ease: 'expo.out' }, delay: 0.15 });
  intro
    .from(h1Words, { yPercent: 70, opacity: 0, filter: 'blur(14px)', duration: 1.3, stagger: 0.07 })
    .from('.hero .hl-bg', { scaleX: 0, transformOrigin: '0% 50%', duration: 0.9, ease: 'power4.inOut' }, '-=0.8')
    .from('[data-intro]', { y: 26, opacity: 0, filter: 'blur(8px)', duration: 1, stagger: 0.12 }, '-=0.7')
    .from('.hero-note .hand', { clipPath: 'inset(0 100% 0 0)', duration: 1.1, ease: 'power2.inOut' }, '-=0.9')
    .to($$('.note-arrow .draw').map(prepDraw), { strokeDashoffset: 0, duration: 0.6, stagger: 0.25, ease: 'power2.out' }, '<')
    .from('.sticky', { y: -120, rotate: -22, opacity: 0, duration: 1.3, ease: 'elastic.out(1, 0.6)' }, '-=1')
    .from('.checklist li', { x: 40, opacity: 0, duration: 0.6, stagger: 0.09 }, '-=1.1')
    .to($$('.checklist .tick').map(prepDraw), { strokeDashoffset: 0, duration: 0.35, stagger: 0.1, ease: 'power1.out' }, '-=0.6')
    .from('.scroll-cue', { opacity: 0, y: 10, duration: 0.8 }, '-=0.3');

  // flying shard along the dashed path (positions from the path geometry, written as an SVG transform attribute)
  const path = $('#flight-path');
  const flyer = $('#flyer');
  if (path && flyer && getComputedStyle($('.flight')).display !== 'none') {
    const len = path.getTotalLength();
    const s = { t: 0, bob: 0 };
    const place = () => { const p = path.getPointAtLength(s.t * len); flyer.setAttribute('transform', `translate(${p.x.toFixed(1)} ${(p.y + s.bob).toFixed(1)})`); };
    place();
    gsap.from(path, { opacity: 0, duration: 1, delay: 0.5 });
    gsap.to(s, { t: 1, duration: 3.4, delay: 0.8, ease: 'power2.inOut', onUpdate: place,
      onComplete: () => gsap.to(s, { bob: -9, duration: 1.6, yoyo: true, repeat: -1, ease: 'sine.inOut', onUpdate: place }) });
  }

  // ---------- hero: cinematic exit as you scroll away ----------
  if (desktop) {
    gsap.timeline({ scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: 0.6 } })
      .to('.hero-center', { scale: 0.88, opacity: 0, filter: 'blur(10px)', ease: 'none' }, 0)
      .to('.sticky', { x: -220, y: 140, rotate: -28, ease: 'none' }, 0)
      .to('.checklist', { x: 220, y: 120, rotate: 14, ease: 'none' }, 0)
      .to('.flight', { y: -160, opacity: 0, ease: 'none' }, 0)
      .to('.hero-note, .scroll-cue', { opacity: 0, ease: 'none' }, 0);
  }

  // ---------- section headlines rise out of a mask; small copy blurs in ----------
  for (const h of $$('.split-head')) {
    const words = splitLines(h);
    gsap.from(words, { yPercent: 110, rotate: 3, duration: 1.2, stagger: 0.05, ease: 'expo.out', scrollTrigger: once(h, 'top 86%') });
  }
  for (const el of $$('[data-reveal]')) {
    gsap.from(el, { y: 30, opacity: 0, filter: 'blur(6px)', duration: 1, ease: 'expo.out', scrollTrigger: once(el, 'top 88%') });
  }

  // ---------- problem: the statement lights up word by word as you read ----------
  const stWords = splitWords($('.statement'), 'word');
  gsap.fromTo(stWords, { opacity: 0.13 }, { opacity: 1, stagger: 0.1, ease: 'none',
    scrollTrigger: { trigger: '.statement', start: 'top 82%', end: 'bottom 42%', scrub: 0.5 } });
  gsap.from('[data-pain]', { x: -40, opacity: 0, duration: 0.9, stagger: 0.14, ease: 'expo.out', scrollTrigger: once('.pains') });
  gsap.from('[data-comment]', { y: 40, opacity: 0, scale: 0.96, duration: 0.9, stagger: 0.32, ease: 'expo.out', scrollTrigger: once('.thread', 'top 78%') });

  // ---------- how: each demo is a short scene ----------
  for (const demo of $$('[data-demo]')) {
    const kind = demo.dataset.demo;
    const win = $('.window', demo);
    const bars = $$('.wave i', demo);
    const wave = gsap.to(bars, { scaleY: () => gsap.utils.random(0.25, 1), backgroundColor: '#FF8A1F', duration: 0.3, stagger: { each: 0.05, repeat: -1, yoyo: true }, ease: 'sine.inOut', paused: true });
    ScrollTrigger.create({ trigger: demo, start: 'top 80%', end: 'bottom 20%', onToggle: (st) => (st.isActive ? wave.play() : wave.pause()) });

    // entrance: the window swings up out of perspective while the conversation pops in
    const enter = gsap.timeline({ scrollTrigger: desktop ? { trigger: demo, start: 'top 95%', end: 'top 25%', scrub: 0.8 } : once(demo, 'top 80%'), defaults: { ease: desktop ? 'none' : 'expo.out' } });
    enter.from(win, { rotateX: 24, y: 120, scale: 0.86, opacity: 0, transformOrigin: '50% 100%', duration: 1 }, 0)
      .from($('.bubble', demo), { scale: 0.5, opacity: 0, transformOrigin: '0% 100%', duration: 0.35, ease: desktop ? 'none' : 'back.out(2)' }, 0.15)
      .from($('.pill-reply', demo), { scale: 0.5, opacity: 0, transformOrigin: '0% 50%', duration: 0.3, ease: desktop ? 'none' : 'back.out(2)' }, 0.4)
      .from($$('h3, .demo-copy > p:last-child', demo), { y: 30, opacity: 0, duration: 0.4, stagger: 0.08 }, 0.55);

    // the window's own story: pinned and scrubbed on desktop, played once on small screens
    const play = gsap.timeline({ defaults: { ease: 'power2.out' },
      scrollTrigger: desktop ? { trigger: demo, start: 'center center', end: '+=110%', pin: true, scrub: 0.8, anticipatePin: 1 } : once(win, 'top 88%') });
    if (kind === 'compare') {
      play.from($$('.log li', demo), { x: -24, opacity: 0, duration: 0.3, stagger: 0.12 })
        .fromTo($('.hl-miss', demo), { backgroundColor: 'rgba(255,77,109,0.55)', scale: 1.04 }, { backgroundColor: 'rgba(255,77,109,0.1)', scale: 1, duration: 0.6 })
        .to(win, { boxShadow: 'inset 0 0 0 1px rgba(255,77,109,.45), 0 40px 120px -40px rgba(255,77,109,.45)', duration: 0.5 }, '<');
    }
    if (kind === 'crew') {
      play.from($$('.json .ln', demo), { clipPath: 'inset(0 100% 0 0)', duration: 0.25, stagger: 0.12, ease: 'none' })
        .from($$('.verdicts li', demo), { y: 16, opacity: 0, scale: 0.9, duration: 0.3, stagger: 0.2, ease: 'back.out(2)' });
    }
    if (kind === 'reduce') {
      for (const chip of $$('.chips li[data-cut]', demo)) { const s = document.createElement('span'); s.className = 'strike'; s.setAttribute('aria-hidden', 'true'); chip.appendChild(s); }
      const out = $('[data-count]', demo);
      const n = { v: 16 };
      play.from($$('.chips li', demo), { scale: 0.6, opacity: 0, duration: 0.2, stagger: 0.02 });
      for (const round of ['1', '2', '3']) {
        const chips = $$(`.chips li[data-cut="${round}"]`, demo);
        const target = n.v - chips.length; n.v = target;
        play.to(chips.map((c) => $('.strike', c)), { scaleX: 1, duration: 0.2, stagger: 0.04 }, '+=0.15')
          .to(chips, { opacity: 0.22, scale: 0.94, duration: 0.25, stagger: 0.04 }, '<0.1')
          .to(n, { v: target, duration: 0.3, ease: 'none', onUpdate: () => { out.textContent = Math.round(n.v); } }, '<');
      }
      n.v = 16;
      play.to($$('.chips .keep', demo), { scale: 1.12, duration: 0.2, yoyo: true, repeat: 1 })
        .from($('.reduce-status', demo), { y: 16, opacity: 0, duration: 0.3 });
    }
    if (kind === 'verify') {
      play.from($$('.vlist li', demo), { x: -24, opacity: 0, duration: 0.3, stagger: 0.18 })
        .from($('.bar span', demo), { scaleX: 0, duration: 0.9, ease: 'none' }, 0.1)
        .from($('.download', demo), { y: 20, opacity: 0, scale: 0.94, duration: 0.4, ease: 'back.out(1.8)' });
    }
  }

  // ---------- who: the cards slide sideways while the section is pinned ----------
  const track = $('.who-track');
  if (desktop && track) {
    track.classList.add('is-horizontal');
    const distance = () => Math.max(0, track.scrollWidth - window.innerWidth);
    const slide = gsap.to(track, { x: () => -distance(), ease: 'none',
      scrollTrigger: { trigger: '.who-pin', start: 'top top', end: () => `+=${distance() + window.innerHeight * 0.3}`, pin: true, scrub: 0.8, invalidateOnRefresh: true } });
    for (const card of $$('.who-card', track)) {
      gsap.from(card, { opacity: 0.25, scale: 0.9, rotateY: -12, ease: 'none',
        scrollTrigger: { trigger: card, containerAnimation: slide, start: 'left 95%', end: 'left 55%', scrub: true } });
      gsap.from($('.who-tag', card), { rotate: -14, opacity: 0, ease: 'none',
        scrollTrigger: { trigger: card, containerAnimation: slide, start: 'left 80%', end: 'left 55%', scrub: true } });
    }
  } else {
    gsap.from('.who-card', { y: 50, opacity: 0, duration: 0.9, stagger: 0.14, ease: 'expo.out', scrollTrigger: once('.who-track') });
  }

  // ---------- why: rows deal in, then the Splinter column lights up with the scroll ----------
  gsap.from('[data-row]', { y: 24, opacity: 0, duration: 0.8, stagger: 0.09, ease: 'expo.out', scrollTrigger: once('.compare-table') });
  gsap.fromTo('.compare-table .us', { backgroundColor: 'rgba(255,138,31,0)' }, { backgroundColor: 'rgba(255,138,31,0.12)', stagger: 0.05, ease: 'none',
    scrollTrigger: { trigger: '.compare-table', start: 'top 75%', end: 'bottom 55%', scrub: 0.5 } });

  // ---------- handoff: exit codes, then the terminal types itself ----------
  gsap.from('[data-code]', { x: 30, opacity: 0, duration: 0.7, stagger: 0.1, ease: 'expo.out', scrollTrigger: once('.codes') });
  const lines = $$('.term .tl');
  gsap.set(lines, { opacity: 0 });
  const typing = gsap.timeline({ scrollTrigger: once('.term', 'top 72%') });
  for (const line of lines) {
    const cmd = $('.cmd', line);
    if (cmd) {
      const text = cmd.textContent; cmd.textContent = '';
      const t = { n: 0 };
      typing.set(line, { opacity: 1 })
        .to(t, { n: text.length, duration: Math.min(1.1, text.length * 0.028), ease: 'none', onUpdate: () => { cmd.textContent = text.slice(0, Math.round(t.n)); } })
        .to({}, { duration: 0.25 });
    } else {
      typing.to(line, { opacity: 1, duration: 0.05 }).to({}, { duration: 0.18 });
    }
  }

  // ---------- faq + final ----------
  gsap.from('[data-faq]', { y: 24, opacity: 0, duration: 0.7, stagger: 0.07, ease: 'expo.out', scrollTrigger: once('.faq details') });
  const finalWords = splitWords($('#final-h'));
  gsap.timeline({ scrollTrigger: once('.final', 'top 70%') })
    .from(finalWords, { yPercent: 80, opacity: 0, filter: 'blur(12px)', duration: 1.2, stagger: 0.08, ease: 'expo.out' })
    .from('.final .hl-bg', { scaleX: 0, transformOrigin: '0% 50%', duration: 0.9, ease: 'power4.inOut' }, '-=0.7');

  // ---------- micro-interactions: magnetic buttons, pointer spotlight on windows ----------
  for (const b of $$('.magnetic')) {
    const mx = gsap.quickTo(b, 'x', { duration: 0.4, ease: 'power3' });
    const my = gsap.quickTo(b, 'y', { duration: 0.4, ease: 'power3' });
    b.addEventListener('pointermove', (e) => { const r = b.getBoundingClientRect(); mx((e.clientX - r.left - r.width / 2) * 0.28); my((e.clientY - r.top - r.height / 2) * 0.4); });
    b.addEventListener('pointerleave', () => { mx(0); my(0); });
  }
  for (const w of $$('.window, .term')) {
    w.addEventListener('pointermove', (e) => { const r = w.getBoundingClientRect(); w.style.setProperty('--mx', `${e.clientX - r.left}px`); w.style.setProperty('--my', `${e.clientY - r.top}px`); });
  }

  // fonts change line breaks; recompute trigger positions once they are in
  document.fonts?.ready.then(() => ScrollTrigger.refresh());
})();
