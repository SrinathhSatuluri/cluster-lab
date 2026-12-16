import { Suspense, useRef } from 'react';
import { Canvas } from '@react-three/fiber';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';
import Galaxy from '../components/Galaxy';
import { useInView } from '../hooks/useInView';

gsap.registerPlugin(ScrollTrigger, SplitText);

const COPY = `Cluster-Lab is a sandbox for distributed systems. You'll spin up nodes, break them, partition the network, and watch consensus recover — or fail — in real time. The goal isn't to memorize algorithms; it's to build the instinct for when a system is lying to you.`;

export default function About() {
  const container = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const inView = useInView(stageRef);
  const progress = useRef(0);

  useGSAP(() => {
    const split = new SplitText('.about-copy', { type: 'words' });
    gsap.from(split.words, {
      scrollTrigger: {
        trigger: container.current,
        start: 'top top', end: 'bottom top',
        scrub: true, pin: true,
      },
      opacity: 0.1, filter: 'blur(6px)', stagger: 0.4, ease: 'none',
    });
    gsap.to(progress, {
      current: 1, ease: 'none',
      scrollTrigger: { trigger: container.current, start: 'top bottom', end: 'bottom+=100% top', scrub: true },
    });
  }, { scope: container });

  return (
    <section className="about" id="about" ref={container}>
      <div className="about-stage" ref={stageRef} aria-hidden>
        <Canvas
          dpr={[1, 1.5]}
          frameloop={inView ? 'always' : 'never'}
          camera={{ position: [0, 0, 10], fov: 45 }}>
          <Suspense fallback={null}><Galaxy progress={progress} /></Suspense>
        </Canvas>
      </div>
      <div className="about-inner">
        <h2 className="about-kicker">About<span className="accent">.</span></h2>
        <p className="about-copy">{COPY}</p>
      </div>
    </section>
  );
}
