// Step a simulation on animation frames at `speed` ticks a second while
// `playing`, re-rendering every frame. Returns how far the current tick has
// progressed, from 0 to 1, for animating messages between ticks.

import { useCallback, useEffect, useRef, useState } from 'react';

export function useSimLoop(step: () => void, playing: boolean, speed: number) {
  const frac = useRef(0);
  const [, setVersion] = useState(0);
  const rerender = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    const loop = (t: number) => {
      const elapsed = Math.min(t - last, 250);
      last = t;
      frac.current += (elapsed / 1000) * speed;
      while (frac.current >= 1) {
        frac.current -= 1;
        step();
      }
      rerender();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, step, rerender]);

  return { frac, rerender };
}

/** Read `seed` from the hash's query string, e.g. #/gossip?seed=7. */
export function seedFromHash(fallback: number): number {
  const fromUrl = Number(new URLSearchParams(location.hash.split('?')[1]).get('seed'));
  return Number.isFinite(fromUrl) && fromUrl > 0 ? fromUrl : fallback;
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 100000);
}
