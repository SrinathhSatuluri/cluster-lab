import { Suspense, useRef } from 'react';
import { Canvas } from '@react-three/fiber';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import ScrambleTextPlugin from 'gsap/ScrambleTextPlugin';
import TextPlugin from 'gsap/TextPlugin';
import Experience from '../components/Experience';
import Marquee from '../components/Marquee';
import { useInView } from '../hooks/useInView';
import { REPO_URL } from '../links';

gsap.registerPlugin(ScrollTrigger, ScrambleTextPlugin, TextPlugin);

export default function Hero() {
  const container = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const inView = useInView(stageRef);

  useGSAP(() => {
    const tl = gsap.timeline();
    tl.from('.cli__prompt', {
      duration: 0.6,
      scrambleText: { text: '{original}', chars: 'upperAndLowerCase' },
      ease: 'none',
    })
      .to('.cli__cmd', { delay: 0.3, duration: 0.9, text: './cluster.sh' })
      .fromTo('.stage', { clipPath: 'inset(100%)' }, {
        duration: 1, clipPath: 'inset(0%)', ease: 'power4.out',
      }, '<+=0.1')
      .from('.stage', { scale: 0.4, duration: 1.3, ease: 'power4.inOut' }, '-=1')
      .from('.marquee', {
        yPercent: -40, clipPath: 'inset(50% 0)', opacity: 0, skewX: '15deg',
        duration: 1, ease: 'power3.out',
      }, '-=0.6')
      .from('.text-hero', {
        opacity: 0, yPercent: 40, duration: 1.1, ease: 'power4.out', stagger: 0.1,
      }, '<')
      .from('.stage .cta', {
        opacity: 0, scale: 0.95, yPercent: 40, duration: 0.7, ease: 'power4.out',
      }, '<+=0.15');

    // Fall back into the dark as the galaxy comes up.
    gsap.to(container.current, {
      scale: 0.9, opacity: 0, transformOrigin: '50% 100%', ease: 'none',
      scrollTrigger: { trigger: container.current, start: '15% top', end: 'bottom 15%', scrub: true },
    });
  }, { scope: container });

  return (
    <div className="hero" ref={container}>
      <div className="hero-head">
        <h1 className="text-hero">Begin your <span className="tag">cluster</span> journey.</h1>
        <p className="hero-sub text-hero">
          Raft, gossip and sharding, running in your browser. Kill a leader, split the network,
          melt a hot shard, and watch the cluster recover.
        </p>
      </div>

      <div className="stage" ref={stageRef}>
        <Canvas
          dpr={[1, 1.5]}
          // Layout size, not the on-screen box, which GSAP is scaling when this mounts.
          resize={{ offsetSize: true }}
          frameloop={inView ? 'always' : 'never'}
          camera={{ position: [0, 0, 9], fov: 45 }}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', zIndex: 1 }}
        >
          <Suspense fallback={null}>
            <Experience />
          </Suspense>
        </Canvas>

        <span className="cli-overlay">
          <span className="prompt cli__prompt">user@cluster-lab</span>
          <span className="prompt">:</span>
          <span>~$ </span>
          <span className="cli__cmd"></span>
          <span className="caret"></span>
        </span>

        <div className="cta">
          <a className="btn" href="#/raft">Open simulator</a>
          <a className="btn ghost" href={REPO_URL} target="_blank" rel="noreferrer">View source</a>
        </div>
      </div>

      <Marquee>
        <span>Consensus</span>
        <span>Replication</span>
        <span>Failure Detection</span>
        <span>Partition Tolerance</span>
        <span>Gossip</span>
        <span>Sharding</span>
      </Marquee>
    </div>
  );
}
