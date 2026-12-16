import { useMemo, useRef, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { EffectComposer, Bloom } from '@react-three/postprocessing';
import * as THREE from 'three';
import { mulberry32 } from './random';
import { DitherEffect } from './DitherEffect';

// A two-armed spiral with dust lanes and a bright bulge, the same recipe as
// the poster in scripts/linkedin.mjs.
const COUNT = 32000;
const RADIUS = 6;
const CORE = RADIUS * 0.07;
const WIND = 2.5;

function spiral() {
  const rnd = mulberry32(7);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
  const hash = (x: number, y: number) => {
    const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return h - Math.floor(h);
  };
  const noise = (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y);
    const u = (x - i) ** 2 * (3 - 2 * (x - i)), v = (y - j) ** 2 * (3 - 2 * (y - j));
    return (hash(i, j) * (1 - u) + hash(i + 1, j) * u) * (1 - v)
      + (hash(i, j + 1) * (1 - u) + hash(i + 1, j + 1) * u) * v;
  };

  const pos = new Float32Array(COUNT * 3);
  const light = new Float32Array(COUNT);
  for (let k = 0; k < COUNT; k++) {
    const u = rnd();
    let r: number, a: number, v: number;
    if (u < 0.08) {
      r = Math.abs(gauss()) * RADIUS * 0.06; a = rnd() * Math.PI * 2; v = 0.9;
    } else if (u < 0.3) {
      r = -Math.log(1 - rnd() * 0.985) * RADIUS * 0.25; a = rnd() * Math.PI * 2; v = 0.35;
    } else {
      const f = rnd() ** 0.85;
      const minor = rnd() < 0.3;
      let off = gauss() * (0.2 + 0.1 * f);
      if (off < -0.06 && off > -0.2) off = -off; // dust lane on the inner edge
      r = CORE + RADIUS * 0.95 * f;
      a = (rnd() < 0.5 ? 0 : Math.PI) + (minor ? 1.5 : 0) + Math.log(r / CORE) * WIND + off;
      v = (minor ? 0.4 : 1) * (1 - f * 0.55);
    }
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (r > RADIUS * 0.1) v *= Math.max(0.3, (noise(x * 3 + 40, z * 3 + 40) - 0.15) * 1.9);
    pos.set([x, gauss() * 0.05, z], k * 3);
    light[k] = v;
  }
  return new THREE.BufferGeometry()
    .setAttribute('position', new THREE.BufferAttribute(pos, 3))
    .setAttribute('light', new THREE.BufferAttribute(light, 1));
}

/** `progress` runs 0 to 1 as the section scrolls: the view tips over and closes in. */
export default function Galaxy({ progress }: { progress: RefObject<number> }) {
  const tilt = useRef<THREE.Group>(null);
  const disc = useRef<THREE.Points>(null);
  const eased = useRef(0);
  const { size, gl } = useThree();
  const geom = useMemo(spiral, []);
  const dither = useMemo(() => new DitherEffect({ glow: 0.45 }), []);

  const mat = useMemo(() => new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 1 } },
    vertexShader: `
      attribute float light;
      varying float vLight;
      uniform float uScale;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vLight = light;
        gl_PointSize = uScale * 10.0 / -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying float vLight;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        gl_FragColor = vec4(vec3(0.4, 0.9, 0.7) * vLight * smoothstep(0.5, 0.0, d) * 0.56, 1.0);
      }
    `,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  }), []);

  useFrame((_, dt) => {
    eased.current = THREE.MathUtils.damp(eased.current, progress.current, 4, dt);
    const p = eased.current;
    mat.uniforms.uScale.value = (size.height * gl.getPixelRatio()) / 100;
    if (disc.current) disc.current.rotation.y += dt * 0.05;
    if (tilt.current) {
      tilt.current.rotation.set(0.5 + p * 0.45, 0, 0.36 - p * 0.2);
      tilt.current.position.set(1.8 + p * 1.2, 1.2 - p * 0.9, -1.5 + p * 2.8);
    }
  });

  return (
    <>
      <color attach="background" args={['#000']} />
      <group ref={tilt}>
        <points ref={disc} geometry={geom} material={mat} />
      </group>
      <EffectComposer multisampling={0}>
        <Bloom intensity={0.7} luminanceThreshold={0.25} luminanceSmoothing={0.4} mipmapBlur />
        <primitive object={dither} />
      </EffectComposer>
    </>
  );
}
