// Builds the site, then writes the share images: page screenshots and the
// galaxy poster to screenshots/linkedin/, and the link preview to public/og.png.
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { mkdirSync } from 'node:fs';

const OUT = 'screenshots/linkedin';
const URL = 'http://localhost:4199';
mkdirSync(OUT, { recursive: true });

await build({ logLevel: 'error' });
await preview({ preview: { port: 4199, strictPort: true }, logLevel: 'error' });
const browser = await chromium.launch({
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});

const newPage = async (width, height, scale = 2) => {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  page.on('pageerror', (e) => console.log('page error:', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('console error:', m.text()));
  return page;
};
const shot = (page, name) => page.screenshot({ path: `${OUT}/${name}.png` });

// ---- the galaxy poster ----------------------------------------------------

/** Runs in the page: draw the poster and return it as a PNG data URL. */
async function drawPoster({ W, H, cell, seed, scene }) {
  await document.fonts.load("200px 'Spencer'");
  let s = seed;
  const rnd = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
  const bayer = (x, y) => {
    let v = 0;
    for (let b = 0; b < 3; b++) {
      const xb = (x >> b) & 1, yb = (y >> b) & 1;
      v += (((xb ^ yb) << 1) | yb) << (2 * (2 - b));
    }
    return (v + 0.5) / 64;
  };

  const gw = Math.ceil(W / cell), gh = Math.ceil(H / cell);
  const field = new Float32Array(gw * gh);
  const splat = (x, y, v) => {
    const i = Math.floor(x), j = Math.floor(y);
    if (i >= 0 && j >= 0 && i < gw && j < gh) field[j * gw + i] += v;
  };

  // Smooth value noise, for the clumps and dust.
  const hash = (x, y) => {
    const h = Math.sin(x * 127.1 + y * 311.7 + seed) * 43758.5453;
    return h - Math.floor(h);
  };
  const noise = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y);
    const u = (x - i) ** 2 * (3 - 2 * (x - i)), v = (y - j) ** 2 * (3 - 2 * (y - j));
    return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v) +
      (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
  };
  const cloud = (x, y) => noise(x, y) * 0.55 + noise(x * 2.1, y * 2.1) * 0.3 + noise(x * 4.3, y * 4.3) * 0.15;

  /** A tilted spiral: two main arms, two faint ones, dust lanes and a bulge. */
  const galaxy = () => {
    const cx = gw * 0.6, cy = gh * 0.36, R = gw * 0.5;
    const tilt = 0.5, roll = -0.36, wind = 2.5, r0 = R * 0.07;
    const place = (r, a, lift) => {
      const x = Math.cos(a) * r, y = Math.sin(a) * r * tilt + lift;
      return [cx + x * Math.cos(roll) - y * Math.sin(roll), cy + x * Math.sin(roll) + y * Math.cos(roll)];
    };
    const N = gw * gh * 9;
    for (let k = 0; k < N; k++) {
      const u = rnd();
      let r, a, v;
      if (u < 0.1) {
        r = Math.abs(gauss()) * R * 0.06; a = rnd() * 6.283; v = 0.8;
      } else if (u < 0.34) {
        r = -Math.log(1 - rnd() * 0.985) * R * 0.25; a = rnd() * 6.283; v = 0.4;
      } else {
        const f = Math.pow(rnd(), 0.85), minor = rnd() < 0.3;
        r = r0 + R * 0.95 * f;
        const off = gauss() * (0.2 + 0.1 * f);
        if (off < -0.06 && off > -0.2 && rnd() < 0.7) continue; // dust on the inner edge
        a = (rnd() < 0.5 ? 0 : Math.PI) + (minor ? 1.5 : 0) + Math.log(r / r0) * wind + off;
        v = (minor ? 0.4 : 0.95) * (1 - f * 0.6);
      }
      const px = Math.cos(a) * r / R, py = Math.sin(a) * r / R;
      const c = cloud(px * 19 + 40, py * 19 + 40);
      if (r > R * 0.1) v *= Math.max(0.3, (c - 0.2) * 2.3);
      const [x, y] = place(r, a, gauss() * R * 0.006);
      splat(x, y, v * 0.62);
    }
    for (let k = 0; k < 130; k++) { // young clusters along the arms
      const f = 0.12 + rnd() * 0.82, r = R * f;
      const a = (rnd() < 0.5 ? 0 : Math.PI) + Math.log(r / r0) * wind + gauss() * 0.16;
      const [x, y] = place(r, a, 0);
      const size = 0.5 + rnd() * 1.5;
      for (let q = 0; q < 45; q++) splat(x + gauss() * size, y + gauss() * size, 0.9);
    }
  };

  /** The site's closing scene: a sun, its planets on their orbits, meteors. */
  const orbits = () => {
    const cx = gw * 0.6, cy = gh * 0.37, flat = 0.42, roll = -0.2;
    const put = (r, a) => {
      const x = Math.cos(a) * r, y = Math.sin(a) * r * flat;
      return [cx + x * Math.cos(roll) - y * Math.sin(roll), cy + x * Math.sin(roll) + y * Math.cos(roll)];
    };
    const add = (x, y, v) => {
      if (x >= 0 && y >= 0 && x < gw && y < gh) field[y * gw + x] = v;
    };
    const sun = gw * 0.062;
    const rings = [0.13, 0.2, 0.285, 0.38, 0.5].map((k) => k * gw);
    for (const r of rings) {
      for (let q = 0; q < r * 26; q++) {
        const [x, y] = put(r + gauss() * 0.35, rnd() * 6.283);
        splat(x, y, 1.1);
      }
    }
    for (let q = 0; q < gw * gh * 0.5; q++) { // dust in the plane
      const r = sun + Math.pow(rnd(), 0.8) * gw * 0.52;
      const [x, y] = put(r, rnd() * 6.283);
      splat(x, y, 1.5 * cloud(x * 0.04, y * 0.07));
    }
    const ball = (x0, y0, rad, light) => {
      for (let y = Math.floor(y0 - rad); y <= y0 + rad; y++) {
        for (let x = Math.floor(x0 - rad); x <= x0 + rad; x++) {
          const dx = (x - x0) / rad, dy = (y - y0) / rad, d = dx * dx + dy * dy;
          if (d <= 1) add(x, y, light(dx, dy, Math.sqrt(1 - d)));
        }
      }
    };
    const planets = [[0, 0.9, 0.011], [1, 3.6, 0.019], [2, 5.75, 0.016], [3, 3.05, 0.031], [4, 3.75, 0.02]];
    for (const [k, a, size] of planets) {
      const [x, y] = put(rings[k], a);
      const len = Math.hypot(cx - x, cy - y), lx = (cx - x) / len, ly = (cy - y) / len;
      const rad = size * gw;
      const band = (front) => { // ringed planet: far half first, near half after
        for (let q = 0; q < rad * 260; q++) {
          const t = rnd() * 6.283, rr = rad * (1.45 + rnd() * 0.65);
          if (Math.sin(t) > 0 !== front) continue;
          const bx = Math.cos(t) * rr, by = Math.sin(t) * rr * 0.3;
          splat(x + bx * 0.94 + by * 0.34, y - bx * 0.34 + by * 0.94, 2.2);
        }
      };
      if (k === 3) band(false);
      ball(x, y, rad, (dx, dy, dz) => 1.5 + 26 * Math.max(0, dx * lx * 0.85 + dy * ly * 0.85 + dz * 0.5));
      if (k === 3) band(true);
    }
    ball(cx, cy, sun, (dx, dy, dz) => 22 + 40 * dz);
    for (const [mx, my, len] of [[0.2, 0.2, 0.13], [0.36, 0.1, 0.07], [0.9, 0.7, 0.1]]) {
      for (let q = 0; q < gw * 3; q++) {
        const t = Math.pow(rnd(), 1.6);
        splat(gw * (mx + t * len) + gauss() * (1 - t) * 1.1, gh * my - gw * t * len * 0.42 + gauss() * (1 - t) * 1.1, 1.3 * (1 - t));
      }
    }
  };

  if (scene === 'orbits') orbits();
  else galaxy();

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);

  // Deep teal at the rim, mint in the arms, near-white in the core.
  const stops = [[0, [22, 84, 92]], [0.35, [62, 190, 160]], [0.68, [110, 243, 197]], [1, [240, 255, 249]]];
  const ramp = (v) => {
    for (let k = 1; k < stops.length; k++) {
      if (v <= stops[k][0]) {
        const [p, a] = stops[k - 1], [q, b] = stops[k];
        const t = (v - p) / (q - p);
        return a.map((c, n) => Math.round(c + (b[n] - c) * t));
      }
    }
    return stops[stops.length - 1][1];
  };

  // Smooth glow under the dither, so the dots sit in light rather than on black.
  const glow = document.createElement('canvas');
  glow.width = gw; glow.height = gh;
  const gg = glow.getContext('2d');
  const img = gg.createImageData(gw, gh);
  const tone = new Float32Array(gw * gh);
  for (let i = 0; i < field.length; i++) {
    tone[i] = 1 - Math.exp(-field[i] * 0.085);
    const [r, gr, b] = ramp(tone[i]);
    img.data.set([r, gr, b, 255 * Math.pow(tone[i], 1.1)], i * 4);
  }
  gg.putImageData(img, 0, 0);
  g.imageSmoothingQuality = 'high';
  g.globalCompositeOperation = 'lighter';
  for (const [blur, alpha] of [[W * 0.004, 0.3], [W * 0.016, 0.4], [W * 0.05, 0.42]]) {
    g.filter = `blur(${blur}px)`; g.globalAlpha = alpha;
    g.drawImage(glow, 0, 0, W, H);
  }
  g.filter = 'none'; g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';

  const dot = (x, y, color, scale = 1) => {
    const d = Math.max(1, (cell - 1) * scale);
    g.fillStyle = color;
    g.fillRect(x * cell + (cell - d) / 2, y * cell + (cell - d) / 2, d, d);
  };
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const v = tone[y * gw + x];
      if (v > bayer(x, y)) dot(x, y, `rgb(${ramp(Math.min(1, v * 1.05)).join()})`);
    }
  }
  for (let k = 0; k < gw * 0.75; k++) {
    const b = Math.pow(rnd(), 3);
    const x = Math.floor(rnd() * gw), y = Math.floor(rnd() * gh);
    dot(x, y, `rgba(200,245,228,${0.18 + b * 0.8})`);
    if (b > 0.82) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) dot(x + dx, y + dy, 'rgba(110,243,197,.45)');
  }

  // The wordmark, sampled to the same grid. It is whole on the left and
  // breaks up to the right, its dots drifting up into the galaxy.
  const tc = document.createElement('canvas');
  tc.width = gw; tc.height = gh;
  const t = tc.getContext('2d', { willReadFrequently: true });
  let size = 100;
  t.font = `${size}px Spencer`;
  size *= (gw * 0.74) / t.measureText('Cluster-Lab').width;
  t.font = `${size}px Spencer`;
  t.fillStyle = '#fff';
  const left = gw * 0.065, base = gh * 0.885;
  t.fillText('Cluster-Lab', left, base);
  const width = t.measureText('Cluster-Lab').width;
  const mask = t.getImageData(0, 0, gw, gh).data;

  // Darken behind the letters so they stay readable over the arms.
  g.save();
  g.filter = `blur(${W * 0.018}px)`; g.globalAlpha = 0.92;
  const fade = g.createLinearGradient(left * cell, 0, (left + width) * cell, 0);
  fade.addColorStop(0, '#000'); fade.addColorStop(0.5, '#000'); fade.addColorStop(1, 'transparent');
  g.fillStyle = fade; g.font = `${size * cell}px Spencer`;
  g.fillText('Cluster-Lab', left * cell, base * cell);
  g.restore();

  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (mask[(y * gw + x) * 4 + 3] < 128) continue;
      const p = (x - left) / width;
      const loose = Math.min(1, Math.max(0, (p - 0.3) / 0.75));
      const gone = Math.pow(loose, 1.25) * 0.9;
      if (rnd() > gone) {
        g.fillStyle = `rgba(236,246,242,${1 - loose * 0.25})`;
        g.fillRect(x * cell, y * cell, cell, cell);
      } else {
        const far = Math.pow(rnd(), 1.8) * gw * 0.3 * (0.25 + loose);
        const ang = -1.05 - far / (gw * 0.42) + gauss() * 0.16;
        const a = Math.max(0.12, 0.95 - far / (gw * 0.3));
        dot(Math.round(x + Math.cos(ang) * far), Math.round(y + Math.sin(ang) * far),
          far < gw * 0.03 ? `rgba(236,246,242,${a})` : `rgba(140,250,212,${a})`);
      }
    }
  }
  return canvas.toDataURL('image/png');
}

{
  const page = await newPage(1200, 675, 1);
  await page.goto(URL);
  const { writeFileSync } = await import('node:fs');
  const save = async (path, opts) => {
    const url = await page.evaluate(drawPoster, opts);
    writeFileSync(path, Buffer.from(url.split(',')[1], 'base64'));
  };
  await save(`${OUT}/00-galaxy.png`, { W: 2880, H: 1620, cell: 4, seed: 7 });
  await save(`${OUT}/00-orbits.png`, { W: 2880, H: 1620, cell: 4, seed: 7, scene: 'orbits' });
  await save('public/og.png', { W: 1200, H: 627, cell: 2, seed: 7, scene: 'orbits' });
  await page.close();
  if (process.argv.includes('--poster')) process.exit(0);
}

// ---- the landing page -----------------------------------------------------

{
  const page = await newPage(1440, 810);
  await page.goto(URL);
  await page.waitForTimeout(6000);
  await shot(page, '01-landing');
  const at = async (selector, offset, name) => {
    // Twice: pinning the About section shifts everything below it.
    for (let i = 0; i < 2; i++) {
      await page.evaluate(([q, o]) => {
        window.scrollTo(0, document.querySelector(q).getBoundingClientRect().top + window.scrollY + o);
      }, [selector, offset]);
      await page.waitForTimeout(1800);
    }
    await page.waitForTimeout(1500);
    await shot(page, name);
  };
  await at('.benefits h2', -80, '04-fuzz-testing');
  await at('.closer', 0, '05-closer');
  await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.28));
  await page.waitForTimeout(4000);
  await shot(page, '06-finale');
  await page.close();
}

// ---- the simulator --------------------------------------------------------

{
  const page = await newPage(1664, 936);
  await page.goto(`${URL}/#/raft?seed=42`);
  const press = (name) => page.getByRole('button', { name, exact: true }).click();
  const tick = async (n) => { for (let i = 0; i < n; i++) await press('Step'); };
  await press('Pause');
  await tick(30);
  for (let i = 0; i < 4; i++) { await press('Client write'); await tick(4); }
  await page.mouse.move(5, 5);
  await page.waitForTimeout(4000); // let the last note clear
  await shot(page, '02-simulator');
  await press('Partition leader into minority');
  await press('Client write');
  for (let i = 0; i < 80 && !(await page.locator('.node.stale').count()); i++) await tick(1);
  await tick(6);
  for (let i = 0; i < 2; i++) { await press('Client write'); await tick(3); }
  await page.waitForTimeout(4000);
  await shot(page, '03-network-partition');
  await page.screenshot({ path: `${OUT}/03b-full-simulator.png`, fullPage: true });
  await page.close();
}

await browser.close();
process.exit(0);
