// Decorative ghosts. Original bedsheet ghosts placed at randomised spots in each [data-ghosts] section, each with its own
// behaviour: float, peek in from an edge, wander, or dodge the pointer; all of them blink and watch the cursor.
// Purely decorative (aria-hidden, pointer-events: none). Built with DOM APIs only, so the strict CSP holds.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const el = (tag, attrs = {}, parent) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); parent?.appendChild(n); return n; };

  // x/y are percentages of the section box; s is the base width in px.
  const SPOTS = {
    hero: [
      { x: 9, y: 34, s: 58, mode: 'float', desk: true },
      { x: 88, y: 52, s: 42, mode: 'float', faint: true, desk: true },
      { x: 60, y: 100, s: 74, mode: 'peek', edge: 'bottom' },
      { x: 30, y: 16, s: 40, mode: 'wander', desk: true },
    ],
    problem: [
      { x: 100, y: 10, s: 58, mode: 'peek', edge: 'right' },
      { x: 2, y: 78, s: 40, mode: 'float', faint: true, desk: true },
    ],
    how: [
      { x: 3, y: 18, s: 46, mode: 'float', desk: true },
      { x: 95, y: 45, s: 54, mode: 'shy', glass: true },
      { x: 4, y: 82, s: 40, mode: 'float', faint: true, desk: true },
    ],
    who: [{ x: 92, y: 8, s: 60, mode: 'float' }],
    why: [{ x: 0, y: 62, s: 54, mode: 'peek', edge: 'left' }],
    handoff: [{ x: 90, y: 8, s: 48, mode: 'shy', glass: true, desk: true }],
    faq: [
      { x: 7, y: 40, s: 44, mode: 'float', faint: true, desk: true },
      { x: 92, y: 72, s: 40, mode: 'wander', faint: true },
    ],
    final: [
      { x: 14, y: 28, s: 72, mode: 'float' },
      { x: 84, y: 22, s: 60, mode: 'float' },
      { x: 76, y: 80, s: 46, mode: 'wander', faint: true },
      { x: 22, y: 78, s: 42, mode: 'shy', desk: true },
    ],
  };

  function makeGhost({ glass }) {
    const svg = el('svg', { viewBox: '-6 0 128 130', 'aria-hidden': 'true', focusable: 'false' });
    const body = el('g', { class: 'body' }, svg);
    // arms, then the sheet with a three-point wavy hem
    el('path', { class: 'sheet', d: 'M14 62c-9-1-14 6-12 13 4-1 9-4 12-8z' }, body);
    el('path', { class: 'sheet', d: 'M86 62c9-1 14 6 12 13-4-1-9-4-12-8z' }, body);
    el('path', { class: 'sheet', d: 'M50 4C25 4 12 23 12 50v58c0 5 5 7 8 4l9-9 8 9c3 3 6 3 9 0l4-5 4 5c3 3 6 3 9 0l8-9 9 9c3 3 8 1 8-4V50C88 23 75 4 50 4z' }, body);
    el('path', { class: 'hem-shadow', d: 'M12 96c10 6 24 9 38 9s28-3 38-9v12c0 5-5 7-8 4l-9-9-8 9c-3 3-6 3-9 0l-4-5-4 5c-3 3-6 3-9 0l-8-9-9 9c-3 3-8 1-8-4z' }, body);
    const eyes = el('g', { class: 'eyes' }, body);
    el('ellipse', { class: 'eye', cx: 38, cy: 48, rx: 6.5, ry: 9.5 }, eyes);
    el('ellipse', { class: 'eye', cx: 62, cy: 48, rx: 6.5, ry: 9.5 }, eyes);
    el('ellipse', { class: 'eye mouth', cx: 50, cy: 70, rx: 4.5, ry: 6 }, body);
    if (glass) {
      const g = el('g', { class: 'glass' }, body);
      el('path', { d: 'M93 86l11 12', fill: 'none' }, g);
      el('circle', { cx: 88, cy: 78, r: 11 }, g);
    }
    return { svg, eyes };
  }

  const ghosts = [];
  const small = window.matchMedia('(max-width: 640px)').matches;
  for (const section of document.querySelectorAll('[data-ghosts]')) {
    const spots = SPOTS[section.dataset.ghosts] || [];
    for (const spot of spots) {
      if (small && spot.desk) continue;
      const g = { ...spot };
      g.x = spot.x + rand(-2.5, 2.5);
      g.y = spot.y + rand(-5, 5);
      g.s = Math.round(spot.s * rand(0.85, 1.15) * (small ? 0.8 : 1.25));
      const root = document.createElement('div');
      root.className = `ghost ${pick(['tint-lilac', 'tint-lilac', 'tint-pumpkin', 'tint-lime'])}${spot.faint ? ' faint' : ''}`;
      root.setAttribute('aria-hidden', 'true');
      root.setAttribute('data-speed', String(rand(0.82, 1.18).toFixed(2)));
      root.style.setProperty('--gw', `${g.s}px`);
      root.style.left = `calc(${g.x}% - ${g.s / 2}px)`;
      root.style.top = `calc(${g.y}% - ${g.s * 0.6}px)`;
      const flee = document.createElement('div');
      const float = document.createElement('div');
      const { svg, eyes } = makeGhost(spot);
      float.appendChild(svg); flee.appendChild(float); root.appendChild(flee);
      if (spot.mode === 'peek') {
        // sit mostly outside the edge; the section clips the hidden part
        if (spot.edge === 'right') root.style.left = `calc(100% - ${g.s * 0.35}px)`;
        if (spot.edge === 'left') root.style.left = `${-g.s * 0.65}px`;
        if (spot.edge === 'bottom') root.style.top = `calc(100% - ${g.s * 0.55}px)`;
      }
      section.appendChild(root);
      ghosts.push({ ...g, root, flee, float, svg, eyes });
    }
  }
  window.__ghosts = ghosts;

  const { gsap } = window;
  if (!gsap || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  for (const g of ghosts) {
    // idle float + sway, desynchronised
    gsap.to(g.float, { y: rand(-18, -8), duration: rand(1.8, 3.2), yoyo: true, repeat: -1, ease: 'sine.inOut', delay: rand(0, 1.5) });
    if (g.mode !== 'peek') gsap.fromTo(g.float, { rotate: rand(-7, -3) }, { rotate: rand(3, 7), duration: rand(2.2, 3.8), yoyo: true, repeat: -1, ease: 'sine.inOut', delay: rand(0, 1) });
    // blink at random intervals
    const blink = () => {
      gsap.to(g.eyes, { scaleY: 0.1, transformOrigin: '50% 50%', duration: 0.07, yoyo: true, repeat: Math.random() < 0.25 ? 3 : 1, ease: 'power1.inOut' });
      gsap.delayedCall(rand(2, 6), blink);
    };
    gsap.delayedCall(rand(0.5, 4), blink);

    if (g.mode === 'peek') {
      const axis = g.edge === 'bottom' ? 'y' : 'x';
      const out = g.edge === 'bottom' ? g.s * 0.9 : g.edge === 'right' ? g.s * 0.7 : -g.s * 0.7;
      gsap.set(g.flee, { [axis]: out });
      const tl = gsap.timeline({ repeat: -1, repeatDelay: rand(1.5, 3.5), delay: rand(0.6, 2) });
      tl.to(g.flee, { [axis]: 0, duration: 0.9, ease: 'back.out(1.7)' })
        .to(g.float, { rotate: g.edge === 'left' ? 14 : -14, duration: 0.5, ease: 'sine.inOut', yoyo: true, repeat: 1 }, '+=0.4')
        .to(g.flee, { [axis]: out, duration: 0.6, ease: 'power2.in' }, `+=${rand(1.2, 2.6)}`);
    }
    if (g.mode === 'wander') {
      // the root's transform belongs to the scroll parallax, so wandering moves the inner layer
      const roam = () => gsap.to(g.flee, { x: rand(-90, 90), y: rand(-50, 50), duration: rand(4, 7), ease: 'sine.inOut', onComplete: roam });
      roam();
    }
  }

  // eyes follow the pointer; shy ghosts dodge it
  const shy = ghosts.filter((g) => g.mode === 'shy' || g.mode === 'float');
  const eyeX = ghosts.map((g) => gsap.quickTo(g.eyes, 'x', { duration: 0.3, ease: 'power3' }));
  const eyeY = ghosts.map((g) => gsap.quickTo(g.eyes, 'y', { duration: 0.3, ease: 'power3' }));
  const fx = new Map(shy.map((g) => [g, gsap.quickTo(g.flee, 'x', { duration: 0.6, ease: 'power3' })]));
  const fy = new Map(shy.map((g) => [g, gsap.quickTo(g.flee, 'y', { duration: 0.6, ease: 'power3' })]));
  let raf = 0;
  window.addEventListener('pointermove', (e) => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      ghosts.forEach((g, i) => {
        const r = g.svg.getBoundingClientRect();
        if (r.bottom < -200 || r.top > innerHeight + 200) return;
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const dx = e.clientX - cx, dy = e.clientY - cy, d = Math.hypot(dx, dy) || 1;
        eyeX[i](gsap.utils.clamp(-3.5, 3.5, (dx / d) * 3.5));
        eyeY[i](gsap.utils.clamp(-3, 3, (dy / d) * 3));
        if (fx.has(g)) {
          const reach = g.mode === 'shy' ? 190 : 120;
          const push = d < reach ? (reach - d) / reach : 0;
          fx.get(g)(-(dx / d) * push * (g.mode === 'shy' ? 90 : 40));
          fy.get(g)(-(dy / d) * push * (g.mode === 'shy' ? 70 : 30));
        }
      });
    });
  }, { passive: true });
})();
