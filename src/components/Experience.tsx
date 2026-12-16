import { useMemo, useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { EffectComposer, Bloom } from '@react-three/postprocessing';
import * as THREE from 'three';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Observer } from 'gsap/Observer';
import { DitherEffect } from './DitherEffect';

gsap.registerPlugin(ScrollTrigger, Observer);

// A five-node cluster acting out Raft: the leader sends heartbeats and gets
// acks, then crashes, and after a pause another node takes over.
const SIZE = 5;
const RING_X = 4.6;
const RING_Z = 3.0;
const TERM_SECONDS = 7;
const ELECTION_SECONDS = 1.3; // end of each term, with the leader down
const BEAT_SECONDS = 1.6;
const STARS = 140;

const NODES = Array.from({ length: SIZE }, (_, i) => {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / SIZE;
  return new THREE.Vector3(Math.cos(a) * RING_X, 0, Math.sin(a) * RING_Z);
});

const LINKS = NODES.flatMap((a, i) => NODES.slice(i + 1).map((b) => ({ a, b })));

const UP = new THREE.Vector3(0, 1, 0);

function Link({ a, b }: { a: THREE.Vector3; b: THREE.Vector3 }) {
  const { mid, quat, length } = useMemo(() => {
    const dir = b.clone().sub(a);
    return {
      mid: a.clone().add(b).multiplyScalar(0.5),
      length: dir.length(),
      quat: new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize()),
    };
  }, [a, b]);
  return (
    <mesh position={mid} quaternion={quat}>
      <cylinderGeometry args={[0.03, 0.03, length, 6]} />
      <meshBasicMaterial color="#6ef3c5" transparent opacity={0.8} />
    </mesh>
  );
}

export default function Experience() {
  const { camera, size } = useThree();
  // Shrink the ring to fit narrow screens.
  const fit = Math.min(1, size.width / size.height / 1.55);
  const group = useRef<THREE.Group>(null);
  const nodes = useRef<Array<THREE.Mesh | null>>([]);
  const halo = useRef<THREE.Mesh>(null);
  const packets = useRef<Array<THREE.Mesh | null>>([]);

  const stars = useMemo(() => {
    const pos = new Float32Array(STARS * 3);
    for (let i = 0; i < STARS; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 26;
      pos[i * 3 + 1] = (Math.random() - 0.5) * 13;
      pos[i * 3 + 2] = -5 - Math.random() * 4;
    }
    return new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3));
  }, []);

  useEffect(() => {
    const xTo = gsap.quickTo(camera.position, 'x', { duration: 1.4, ease: 'power2.out' });
    const yTo = gsap.quickTo(camera.position, 'y', { duration: 1.4, ease: 'power2.out' });
    const obs = Observer.create({
      target: window,
      onMove: (e) => {
        if (e.x !== undefined && e.y !== undefined) {
          xTo((e.x / size.width - 0.5) * 1.6);
          yTo((e.y / size.height - 0.5) * -1.0);
        }
      },
    });
    const st = gsap.to(camera.position, {
      z: 6.5, ease: 'none',
      scrollTrigger: { start: 'top top', end: '900px top', scrub: true },
    });
    return () => { obs.kill(); st.kill(); };
  }, [camera, size]);

  useFrame((state, dt) => {
    const t = state.clock.elapsedTime;
    const term = Math.floor(t / TERM_SECONDS);
    const inTerm = t - term * TERM_SECONDS;
    const leader = (2 + term * 2) % SIZE;
    const down = inTerm > TERM_SECONDS - ELECTION_SECONDS;
    const ease = 1 - Math.exp(-dt * 7);

    if (group.current) group.current.rotation.y = Math.sin(t * 0.22) * 0.35;

    nodes.current.forEach((m, i) => {
      if (!m) return;
      const leading = i === leader;
      m.scale.setScalar(THREE.MathUtils.lerp(m.scale.x, leading ? (down ? 0.45 : 1.5) : 0.85, ease));
      m.position.y = Math.sin(t * 0.9 + i * 1.7) * 0.12;
      const mat = m.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = THREE.MathUtils.lerp(mat.emissiveIntensity, leading && !down ? 0.7 : 0.02, ease);
    });

    if (halo.current) {
      const beat = (inTerm % BEAT_SECONDS) / BEAT_SECONDS;
      halo.current.visible = !down;
      halo.current.position.copy(NODES[leader]);
      halo.current.scale.setScalar(1 + beat * 1.5);
      (halo.current.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - beat);
    }

    // Each beat: out to the follower in the first half, ack back in the second.
    packets.current.forEach((m, k) => {
      if (!m) return;
      const follower = (leader + k + 1) % SIZE;
      const p = (((inTerm - k * 0.07) / BEAT_SECONDS) % 1 + 1) % 1;
      m.visible = !down;
      m.position.lerpVectors(NODES[leader], NODES[follower], p < 0.5 ? p * 2 : 2 - p * 2);
      m.scale.setScalar(p < 0.5 ? 1 : 0.65);
    });
  });

  const dither = useMemo(
    () => new DitherEffect(),
    []
  );

  return (
    <>
      <color attach="background" args={['#000']} />
      <ambientLight intensity={0.35} />
      <directionalLight position={[-4, 6, 5]} intensity={2.8} />

      <points geometry={stars}>
        <pointsMaterial color="#6ef3c5" size={0.06} transparent opacity={0.8} />
      </points>

      <group position={[0, 0.35, 0]} rotation={[0.62, 0, 0]} scale={fit}>
        <group ref={group}>
          {LINKS.map((l, i) => <Link key={i} {...l} />)}
          {NODES.map((p, i) => (
            <group key={i} position={p}>
              <mesh ref={(el) => { nodes.current[i] = el; }}>
                <sphereGeometry args={[0.62, 48, 48]} />
                <meshStandardMaterial color="#9ef0d0" emissive="#6ef3c5" emissiveIntensity={0.02} roughness={0.8} />
              </mesh>
            </group>
          ))}
          <mesh ref={halo} rotation={[Math.PI / 2, 0, 0]}>
            <ringGeometry args={[1.08, 1.14, 96]} />
            <meshBasicMaterial color="#6ef3c5" transparent side={THREE.DoubleSide} />
          </mesh>
          {NODES.slice(1).map((_, k) => (
            <mesh key={k} ref={(el) => { packets.current[k] = el; }}>
              <sphereGeometry args={[0.13, 16, 16]} />
              <meshBasicMaterial color="#e6fff6" />
            </mesh>
          ))}
        </group>
      </group>

      <EffectComposer multisampling={0}>
        <Bloom intensity={0.35} luminanceThreshold={0.5} luminanceSmoothing={0.3} mipmapBlur />
        <primitive object={dither} />
      </EffectComposer>
    </>
  );
}
