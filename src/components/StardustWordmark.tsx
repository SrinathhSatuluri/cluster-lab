import { useEffect, useRef, type RefObject } from 'react';
import { mulberry32 } from './random';

const TEXT = 'Cluster-Lab';
const LEVELS = 12; // opacity steps; dots are drawn one step at a time

interface Dot {
  x0: number; y0: number; // where it drifts in from
  x1: number; y1: number; // where it settles
  delay: number;
  alpha: number;
  loose: number; // 0 fixed in a letter, 1 free in the dust
  phase: number;
}

/** Sample the wordmark into dots: whole on the left, coming apart to the right. */
function buildDots(gw: number, gh: number): Dot[] {
  const canvas = document.createElement('canvas');
  canvas.width = gw;
  canvas.height = gh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.font = '100px Spencer';
  const size = (100 * gw * 0.76) / ctx.measureText(TEXT).width;
  ctx.font = `${size}px Spencer`;
  const left = gw * 0.065;
  const width = ctx.measureText(TEXT).width;
  ctx.fillStyle = '#fff';
  ctx.fillText(TEXT, left, gh * 0.9);
  const mask = ctx.getImageData(0, 0, gw, gh).data;

  const rnd = mulberry32(7);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
  const dots: Dot[] = [];
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (mask[(y * gw + x) * 4 + 3] < 128) continue;
      const p = (x - left) / width;
      const spread = Math.min(1, Math.max(0, (p - 0.3) / 0.75));
      let x1 = x, y1 = y, alpha = 1 - spread * 0.25, loose = 0;
      if (rnd() < spread ** 1.25 * 0.9) {
        const far = rnd() ** 1.8 * gw * 0.3 * (0.25 + spread);
        const angle = -1.05 - far / (gw * 0.42) + gauss() * 0.16;
        x1 = x + Math.cos(angle) * far;
        y1 = y + Math.sin(angle) * far;
        alpha = Math.max(0.12, 0.95 - far / (gw * 0.3));
        loose = Math.min(1, 0.2 + far / (gw * 0.1));
      }
      const a = -0.4 - rnd() * 1.9, r = gw * (0.12 + rnd() * 0.45);
      dots.push({
        x0: x + Math.cos(a) * r, y0: y + Math.sin(a) * r, x1, y1,
        delay: p * 0.35 + rnd() * 0.15, alpha, loose, phase: rnd() * 6.283,
      });
    }
  }
  return dots;
}

/** The wordmark gathering out of stardust as `progress` runs 0 to 1. */
export default function StardustWordmark({ progress }: { progress: RefObject<number> }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    let dots: Dot[] = [];
    let cell = 4;
    let raf = 0;
    let visible = false;
    let gone = false;

    const layout = () => {
      const { offsetWidth: w, offsetHeight: h } = canvas;
      if (!w || !h) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      cell = Math.max(2, Math.round((w > 1000 ? 3 : w > 600 ? 2.5 : 1.5) * dpr));
      dots = buildDots(Math.ceil(canvas.width / cell), Math.ceil(canvas.height / cell));
    };

    const draw = (time: number) => {
      raf = visible ? requestAnimationFrame(draw) : 0;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const p = progress.current;
      if (p <= 0) return;
      const steps: number[][] = Array.from({ length: LEVELS * 2 }, () => []);
      for (const d of dots) {
        const t = Math.min(1, Math.max(0, (p - d.delay) / 0.5));
        if (t <= 0) continue;
        const e = 1 - (1 - t) ** 3;
        const sway = d.loose * 1.6;
        const x = d.x0 + (d.x1 - d.x0) * e + Math.sin(time * 0.0007 + d.phase) * sway;
        const y = d.y0 + (d.y1 - d.y0) * e + Math.cos(time * 0.0006 + d.phase) * sway;
        const level = Math.min(LEVELS - 1, Math.floor(d.alpha * Math.min(1, t * 1.6) * LEVELS));
        // Dots in flight are mint and turn white as they land.
        const mint = d.loose > 0.3 || e < 0.97;
        steps[level + (mint ? LEVELS : 0)].push(Math.round(x) * cell, Math.round(y) * cell);
      }
      steps.forEach((list, i) => {
        const mint = i >= LEVELS;
        ctx.fillStyle = `rgba(${mint ? '140,250,212' : '236,246,242'},${((i % LEVELS) + 1) / LEVELS})`;
        const s = mint ? cell - 1 : cell;
        for (let k = 0; k < list.length; k += 2) ctx.fillRect(list[k], list[k + 1], s, s);
      });
    };

    const inView = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && !raf) raf = requestAnimationFrame(draw);
    });
    const resized = new ResizeObserver(layout);
    document.fonts.load('100px Spencer').then(() => {
      if (gone) return;
      resized.observe(canvas);
      inView.observe(canvas);
    });
    return () => {
      gone = true;
      cancelAnimationFrame(raf);
      inView.disconnect();
      resized.disconnect();
    };
  }, [progress]);

  return <canvas ref={ref} className="wordmark" aria-hidden />;
}
