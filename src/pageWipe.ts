import gsap from 'gsap';

const CELL = 22;

/** 8x8 Bayer threshold, the pattern every scene is dithered with. */
function bayer(x: number, y: number) {
  let v = 0;
  for (let b = 0; b < 3; b++) {
    const xb = (x >> b) & 1, yb = (y >> b) & 1;
    v += (((xb ^ yb) << 1) | yb) << (2 * (2 - b));
  }
  return (v + 0.5) / 64;
}

/**
 * Dissolve the screen to black in dithered cells, run `swap` behind it, then
 * dissolve it back. `up` sends the edge up the screen, otherwise down.
 */
export async function pageWipe(swap: () => Promise<void>, up: boolean) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx || matchMedia('(prefers-reduced-motion: reduce)').matches) return swap();

  canvas.className = 'page-wipe';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  document.body.append(canvas);
  const cols = Math.ceil(canvas.width / CELL), rows = Math.ceil(canvas.height / CELL);

  const draw = (p: number, covering: boolean) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let y = 0; y < rows; y++) {
      const along = (up ? rows - 1 - y : y) / rows;
      for (let x = 0; x < cols; x++) {
        const past = p * 1.12 - (along * 0.6 + bayer(x, y) * 0.4);
        if (covering ? past <= 0 : past > 0) continue;
        // Cells light up mint at the moving edge.
        ctx.fillStyle = Math.abs(past) < 0.07 && p < 1 && p > 0 ? '#6ef3c5' : '#000';
        ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
      }
    }
  };
  const run = (covering: boolean) => {
    const state = { p: 0 };
    return new Promise<void>((done) => {
      gsap.to(state, {
        p: 1, duration: covering ? 0.5 : 0.7, ease: covering ? 'power2.in' : 'power2.out',
        onUpdate: () => draw(state.p, covering), onComplete: () => done(),
      });
    });
  };

  try {
    await run(true);
    await swap();
    await run(false);
  } finally {
    canvas.remove();
  }
}
