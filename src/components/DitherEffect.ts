import { Effect } from 'postprocessing';
import { Color, Uniform } from 'three';

// Ordered Bayer 8x8 dithering with a colour ramp. The scene is pixelated, each
// cell's luminance is compared against the Bayer matrix, and lit cells are
// coloured by brightness: teal in the dim parts, mint, then near-white. The
// undithered scene shows faintly between the dots, so they sit in their own glow.
const fragment = `
uniform vec3 uRamp[4];
uniform float uPixel;
uniform float uGlow;

// Built up from the 2x2 matrix, which is far cheaper per pixel than a table.
float bayer2(vec2 p) { p = floor(p); return fract(p.x / 2.0 + p.y * p.y * 0.75); }
float bayer8(vec2 p) {
  // Half a step up, so pure black never passes the lowest threshold.
  return (bayer2(p / 4.0) / 4.0 + bayer2(p / 2.0)) / 4.0 + bayer2(p) + 0.5 / 64.0;
}

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

vec3 ramp(float l) {
  vec3 c = mix(uRamp[0], uRamp[1], smoothstep(0.0, 0.3, l));
  c = mix(c, uRamp[2], smoothstep(0.25, 0.6, l));
  return mix(c, uRamp[3], smoothstep(0.65, 1.0, l));
}

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec2 px = uv * resolution;
  vec2 cell = floor(px / uPixel);
  float lum = min(1.0, luma(texture2D(inputBuffer, (cell + 0.5) * uPixel / resolution).rgb));

  // Leave a one-pixel gap between dots.
  vec2 inner = px - cell * uPixel;
  float inDot = step(inner.x, uPixel - 1.0) * step(inner.y, uPixel - 1.0);
  float bit = step(bayer8(cell), lum) * inDot;

  float soft = min(1.0, luma(inputColor.rgb));
  vec3 glow = ramp(soft) * soft * uGlow;
  outputColor = vec4(mix(glow, ramp(lum), bit), 1.0);
}
`;

const RAMP = ['#16545c', '#3ebea0', '#6ef3c5', '#f0fff9'];

export interface DitherProps {
  pixel?: number; // cell size in device pixels
  glow?: number; // strength of the undithered scene between the dots
}

export class DitherEffect extends Effect {
  constructor({ pixel = 4, glow = 0.4 }: DitherProps = {}) {
    super('DitherEffect', fragment, {
      uniforms: new Map<string, Uniform>([
        ['uRamp', new Uniform(RAMP.map((c) => new Color(c)))],
        ['uPixel', new Uniform(pixel)],
        ['uGlow', new Uniform(glow)],
      ]),
    });
  }
}
