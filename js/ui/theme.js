/**
 * Visual polish effects: lightweight ambient particle canvas, glass spotlight,
 * subtle desktop dropzone tilt, button ripple, and celebration confetti.
 * Strictly respects prefers-reduced-motion and pauses when tab is hidden.
 */

import { rafThrottle } from '../core/utils.js';

const REDUCED_MOTION = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let confettiRafId = 0;

export function initVisualEffects() {
  initAmbientCanvas();
  initGlassSpotlight();
  initDropzoneTilt();
  initButtonRipple();
}

function initAmbientCanvas() {
  const canvas = document.getElementById('bg');
  if (!canvas || REDUCED_MOTION()) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let particles = [];
  let rafId = 0;
  let mx = -9999;
  let my = -9999;

  const init = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    width = canvas.width = Math.floor(window.innerWidth * dpr);
    height = canvas.height = Math.floor(window.innerHeight * dpr);
    const count = Math.min(55, Math.max(18, Math.round((window.innerWidth * window.innerHeight) / 28000)));
    particles = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: (Math.random() * 1.6 + 0.7) * dpr,
      vx: (Math.random() - 0.5) * 0.16 * dpr,
      vy: (-Math.random() * 0.28 - 0.05) * dpr,
      hue: 265 + Math.random() * 95,
    }));
  };

  const stop = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const draw = () => {
    rafId = 0;
    if (document.hidden || REDUCED_MOTION()) return;

    ctx.clearRect(0, 0, width, height);
    const repulseDist = 120 * dpr;

    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;

      if (p.y < -10) {
        p.y = height + 10;
        p.x = Math.random() * width;
      }
      if (p.x < -10) p.x = width + 10;
      else if (p.x > width + 10) p.x = -10;

      const dx = p.x - mx;
      const dy = p.y - my;
      const d = Math.hypot(dx, dy);
      if (d > 0 && d < repulseDist) {
        p.x += (dx / d) * 1.1;
        p.y += (dy / d) * 1.1;
      }

      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue}, 90%, 76%, ${d < repulseDist ? 0.8 : 0.35})`;
      ctx.fill();
    }

    rafId = requestAnimationFrame(draw);
  };

  const start = () => {
    if (!rafId && !document.hidden && !REDUCED_MOTION()) {
      rafId = requestAnimationFrame(draw);
    }
  };

  window.addEventListener('resize', rafThrottle(init), { passive: true });
  window.addEventListener(
    'pointermove',
    rafThrottle((e) => {
      if (e.pointerType !== 'touch') {
        mx = e.clientX * dpr;
        my = e.clientY * dpr;
      }
    }),
    { passive: true }
  );
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else start();
  });

  init();
  start();
}

function initGlassSpotlight() {
  if (REDUCED_MOTION()) return;
  const onMove = rafThrottle((e) => {
    if (e.pointerType === 'touch') return;
    const glass = e.target?.closest?.('.glass');
    if (!glass) return;
    const rect = glass.getBoundingClientRect();
    glass.style.setProperty('--mx', `${(e.clientX - rect.left).toFixed(0)}px`);
    glass.style.setProperty('--my', `${(e.clientY - rect.top).toFixed(0)}px`);
  });
  document.addEventListener('pointermove', onMove, { passive: true });
}

function initDropzoneTilt() {
  if (REDUCED_MOTION()) return;
  for (const el of document.querySelectorAll('.tilt')) {
    el.addEventListener(
      'pointermove',
      rafThrottle((e) => {
        if (e.pointerType === 'touch') return;
        const rect = el.getBoundingClientRect();
        const px = (e.clientX - rect.left) / rect.width - 0.5;
        const py = (e.clientY - rect.top) / rect.height - 0.5;
        el.style.transform = `perspective(900px) rotateX(${(-py * 3.5).toFixed(2)}deg) rotateY(${(px * 5).toFixed(2)}deg)`;
      }),
      { passive: true }
    );
    el.addEventListener('pointerleave', () => {
      el.style.transform = '';
    });
  }
}

function initButtonRipple() {
  if (REDUCED_MOTION()) return;
  document.addEventListener('pointerdown', (e) => {
    const btn = e.target?.closest?.('.btn');
    if (!btn || btn.disabled) return;
    const rect = btn.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const ripple = document.createElement('i');
    ripple.className = 'ripple';
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
    btn.append(ripple);
    setTimeout(() => ripple.remove(), 600);
  });
}

export function launchConfetti() {
  if (REDUCED_MOTION()) return;
  const canvas = document.getElementById('fx');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  if (confettiRafId) {
    cancelAnimationFrame(confettiRafId);
    confettiRafId = 0;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;

  const colors = ['#ff7ac6', '#8b5cf6', '#22d3ee', '#fbbf24', '#4ade80', '#ffffff'];
  const pieces = Array.from({ length: 110 }, () => ({
    x: window.innerWidth / 2 + (Math.random() - 0.5) * 160,
    y: window.innerHeight * 0.34,
    vx: (Math.random() - 0.5) * 14,
    vy: -Math.random() * 14 - 4,
    s: Math.random() * 7 + 4,
    r: Math.random() * 6,
    vr: (Math.random() - 0.5) * 0.35,
    c: colors[Math.floor(Math.random() * colors.length)],
  }));

  let frame = 0;
  const step = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    frame += 1;
    const alpha = Math.max(0, 1 - frame / 115);

    for (const p of pieces) {
      p.vy += 0.34;
      p.vx *= 0.99;
      p.x += p.vx;
      p.y += p.vy;
      p.r += p.vr;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      ctx.restore();
    }

    if (frame < 115) {
      confettiRafId = requestAnimationFrame(step);
    } else {
      confettiRafId = 0;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };

  confettiRafId = requestAnimationFrame(step);
}
