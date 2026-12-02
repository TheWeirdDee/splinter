// Landing motion (GSAP + ScrollTrigger + MotionPath, self-hosted). Pure enhancement: the page is complete without it,
// and nothing runs when the visitor prefers reduced motion.
(() => {
  const { gsap } = window;
  if (!gsap || !window.ScrollTrigger) return;
  gsap.registerPlugin(window.ScrollTrigger);
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const prepDraw = (el) => { const len = el.getTotalLength(); gsap.set(el, { strokeDasharray: len, strokeDashoffset: len }); return el; };

  const mm = gsap.matchMedia();
  mm.add('(prefers-reduced-motion: no-preference)', () => {
    // ---------- hero intro ----------
    const intro = gsap.timeline({ defaults: { ease: 'power3.out' } });
    intro
      .from('.hero h1 .w', { yPercent: 60, opacity: 0, rotate: 2, duration: .9, stagger: .07 })
      .from('.hero .hl-bg', { scaleX: 0, transformOrigin: '0% 50%', duration: .7, ease: 'power4.inOut' }, '-=.45')
      .from('[data-intro]', { y: 22, opacity: 0, duration: .8, stagger: .1 }, '-=.35')
      .from('.hero-note .hand', { clipPath: 'inset(0 100% 0 0)', duration: 1, ease: 'power2.inOut' }, '-=.6')
      .to($$('.note-arrow .draw').map(prepDraw), { strokeDashoffset: 0, duration: .6, stagger: .25, ease: 'power2.out' }, '<')
      .from('.sticky', { y: -80, rotate: -16, opacity: 0, duration: 1, ease: 'back.out(1.6)' }, '-=.9')
      .from('.checklist li', { x: 30, opacity: 0, duration: .5, stagger: .1 }, '-=.7')
      .to($$('.checklist .tick').map(prepDraw), { strokeDashoffset: 0, duration: .35, stagger: .12, ease: 'power1.out' }, '-=.4')
      .from('.peeker', { yPercent: 100, duration: .9, ease: 'back.out(1.4)' }, '-=.6');

    // flying shard along the dashed path, then a gentle idle float
    // (positions come from the path geometry and are written as an SVG transform attribute, which the CSP allows)
    const path = $('#flight-path');
    const flyer = $('#flyer');
    if (path && flyer && getComputedStyle($('.flight')).display !== 'none') {
      const len = path.getTotalLength();
      const place = (t, bob = 0) => { const p = path.getPointAtLength(t * len); flyer.setAttribute('transform', `translate(${p.x.toFixed(1)} ${(p.y + bob).toFixed(1)})`); };
      place(0);
      gsap.from(path, { opacity: 0, duration: .8, delay: .4 });
      const s = { t: 0, bob: 0 };
      gsap.to(s, {
        t: 1, duration: 3.2, delay: .6, ease: 'power1.inOut', onUpdate: () => place(s.t),
        onComplete: () => gsap.to(s, { bob: -8, duration: 1.6, yoyo: true, repeat: -1, ease: 'sine.inOut', onUpdate: () => place(1, s.bob) }),
      });
    }

    // the shard creature's eyes follow the pointer
    const pupils = $$('.peeker .pupil');
    if (pupils.length) {
      const xs = pupils.map((p) => gsap.quickTo(p, 'x', { duration: .35, ease: 'power3' }));
      const ys = pupils.map((p) => gsap.quickTo(p, 'y', { duration: .35, ease: 'power3' }));
      const onMove = (e) => {
        const r = $('.peeker').getBoundingClientRect();
        const dx = gsap.utils.clamp(-1, 1, (e.clientX - (r.left + r.width / 2)) / 400);
        const dy = gsap.utils.clamp(-1, 1, (e.clientY - (r.top + r.height / 2)) / 400);
        xs.forEach((f) => f(dx * 5)); ys.forEach((f) => f(dy * 5));
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      return () => window.removeEventListener('pointermove', onMove);
    }
  });

  mm.add('(prefers-reduced-motion: no-preference)', () => {
    const onEnter = (trigger, start = 'top 78%') => ({ trigger, start, once: true });

    // generic section heads and copy
    $$('[data-reveal]').forEach((el) => gsap.from(el, { y: 36, opacity: 0, duration: .9, ease: 'power3.out', scrollTrigger: onEnter(el, 'top 85%') }));

    // problem: comments arrive one by one
    gsap.from('[data-comment]', { y: 30, opacity: 0, duration: .7, stagger: .35, ease: 'power3.out', scrollTrigger: onEnter('.thread') });

    // how: each demo plays its own little story when it scrolls in
    for (const demo of $$('[data-demo]')) {
      const kind = demo.dataset.demo;
      const bars = $$('.wave i', demo);
      const wave = gsap.to(bars, { scaleY: () => gsap.utils.random(.25, 1), backgroundColor: '#FF6738', duration: .32, stagger: { each: .05, repeat: -1, yoyo: true }, ease: 'sine.inOut', paused: true });
      const tl = gsap.timeline({ scrollTrigger: { ...onEnter(demo, 'top 70%'), onLeave: () => wave.pause() }, defaults: { ease: 'power3.out' } });
      tl.add(() => wave.play())
        .from($('.bubble', demo), { scale: .6, opacity: 0, transformOrigin: '0% 100%', duration: .5, ease: 'back.out(1.8)' })
        .from($('.pill-reply', demo), { scale: .6, opacity: 0, transformOrigin: '0% 50%', duration: .45, ease: 'back.out(1.8)' }, '+=.35')
        .from($$('h3, .demo-copy > p:last-child', demo), { y: 20, opacity: 0, duration: .6, stagger: .1 }, '-=.1')
        .from($('.window', demo), { y: 50, opacity: 0, duration: .9 }, 0);

      if (kind === 'compare') {
        tl.from($$('.log li', demo), { x: -14, opacity: 0, duration: .35, stagger: .14 }, .5)
          .fromTo($('.hl-miss', demo), { backgroundColor: 'rgba(255,103,56,.45)' }, { backgroundColor: 'rgba(255,103,56,.1)', duration: 1.2, ease: 'power2.out' });
      }
      if (kind === 'crew') {
        tl.from($$('.json .ln', demo), { clipPath: 'inset(0 100% 0 0)', duration: .35, stagger: .16, ease: 'none' }, .5)
          .from($$('.verdicts li', demo), { y: 12, opacity: 0, duration: .4, stagger: .25, ease: 'back.out(2)' });
      }
      if (kind === 'reduce') {
        const counter = { n: 16 };
        const out = $('[data-count]', demo);
        tl.from($$('.chips li', demo), { scale: .7, opacity: 0, duration: .3, stagger: .03 }, .4);
        for (const round of ['1', '2', '3']) {
          const chips = $$(`.chips li[data-cut="${round}"]`, demo);
          tl.to(chips, { opacity: .28, duration: .35, stagger: .05, onStart: () => chips.forEach((c) => c.classList.add('cut')) }, '+=.45')
            .to(counter, { n: counter.n - chips.length, duration: .5, snap: { n: 1 }, onUpdate: () => { out.textContent = Math.round(counter.n); } }, '<');
          counter.n -= chips.length;
        }
        counter.n = 16;
        tl.from($$('.chips .keep', demo), { scale: 1.18, duration: .4, ease: 'back.out(3)', immediateRender: false })
          .from($('.reduce-status', demo), { y: 12, opacity: 0, duration: .5 });
      }
      if (kind === 'verify') {
        tl.from($$('.vlist li', demo), { x: -14, opacity: 0, duration: .35, stagger: .3 }, .5)
          .from($('.bar span', demo), { scaleX: 0, duration: 1.6, ease: 'power1.inOut' }, .6)
          .from($('.download', demo), { y: 16, opacity: 0, scale: .96, duration: .6, ease: 'back.out(1.8)' });
      }
    }

    // who: cards rise, scribbled tags tilt in
    gsap.from('[data-card]', { y: 50, opacity: 0, duration: .8, stagger: .14, ease: 'power3.out', scrollTrigger: onEnter('.who-grid') });
    gsap.from('.who-tag', { rotate: -12, opacity: 0, duration: .6, stagger: .14, delay: .3, ease: 'back.out(2)', scrollTrigger: onEnter('.who-grid') });

    // why: rows slide in, then the Splinter column lights up
    const why = gsap.timeline({ scrollTrigger: onEnter('.compare-table') });
    why.from('[data-row]', { y: 18, opacity: 0, duration: .5, stagger: .1, ease: 'power2.out' })
      .from('.compare-table .us', { backgroundColor: 'rgba(255,103,56,0)', duration: .8, stagger: .06 }, '-=.2');

    // handoff: the terminal types itself line by line
    gsap.from('.term .tl', { opacity: 0, duration: .01, stagger: .32, scrollTrigger: onEnter('.term', 'top 72%') });

    // final: highlight sweeps behind the words
    gsap.from('.final .hl-bg', { scaleX: 0, transformOrigin: '0% 50%', duration: .8, ease: 'power4.inOut', scrollTrigger: onEnter('.final', 'top 70%') });
    gsap.from('.final h2', { y: 40, opacity: 0, duration: .9, ease: 'power3.out', scrollTrigger: onEnter('.final', 'top 75%') });
  });
})();
