import { Suspense, useRef } from 'react';
import { Canvas } from '@react-three/fiber';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import ClusterGraph from '../components/ClusterGraph';
import { useInView } from '../hooks/useInView';

gsap.registerPlugin(ScrollTrigger);

// From `npm run fuzz -- 2000 1`, which is deterministic. Rerun it and update
// these if the simulator changes.
const STATS = [
  { pos: 'tl', value: 2_000_000, header: 'ticks simulated', body: '2,000 seeded scenarios, each one replayable from its seed.' },
  { pos: 'tr', value: 17_707, header: 'crashes and partitions', body: 'Injected at random, with 5% of messages dropped on top.' },
  { pos: 'bl', value: 7_346, header: 'leaders elected', body: 'Up to 32 terms deep in a single run.' },
  { pos: 'br', value: 0, header: 'safety violations', body: 'Election Safety, Log Matching, Leader Completeness, State Machine Safety.' },
];

const format = (n: number) => Math.round(n).toLocaleString('en-US');

export default function Testing() {
  const container = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const inView = useInView(stageRef);

  useGSAP(() => {
    gsap.from('.b-stage', {
      scrollTrigger: { trigger: container.current, start: 'top 70%' },
      scale: 0.8, opacity: 0, duration: 1.1, ease: 'power4.out',
    });
    gsap.utils.toArray<HTMLElement>('.b-stat').forEach((el, i) => {
      const scrollTrigger = { trigger: container.current, start: 'top 70%' };
      const delay = 0.3 + i * 0.1;
      gsap.from(el, { scrollTrigger, opacity: 0, y: 30, duration: 0.9, delay, ease: 'power4.out' });

      const label = el.querySelector('.b-value');
      const count = { n: 0 };
      gsap.to(count, {
        scrollTrigger, n: STATS[i].value, duration: 1.6, delay, ease: 'power3.out',
        onUpdate: () => { if (label) label.textContent = format(count.n); },
      });
    });
  }, { scope: container });

  return (
    <section className="benefits section-bg section-fade-bottom" id="testing" ref={container}>
      <h2>Tested by breaking it<span className="accent">.</span></h2>
      <p className="lead">A fuzzer crashes nodes and splits the network at random, while a checker verifies Raft's safety rules after every tick.</p>

      <div className="b-grid">
        {STATS.map((s) => (
          <div key={s.pos} className={`b-stat b-${s.pos}`}>
            <div className="b-value">{format(s.value)}</div>
            <div className="b-header">{s.header}</div>
            <p className="b-body">{s.body}</p>
          </div>
        ))}
        <div className="b-stage" ref={stageRef}>
          <Canvas
            dpr={[1, 1.5]}
            // Layout size, not the on-screen box, which GSAP is scaling when this mounts.
            resize={{ offsetSize: true }}
            frameloop={inView ? 'always' : 'never'}
            camera={{ position: [0, 0, 6.6], fov: 45 }}
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}>
            <ambientLight intensity={0.6} />
            <Suspense fallback={null}><ClusterGraph /></Suspense>
          </Canvas>
          <div className="b-label">RAFT FUZZ · 2,000 SEEDS · 5 NODES</div>
        </div>
      </div>
    </section>
  );
}
