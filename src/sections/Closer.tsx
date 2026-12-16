import { Suspense, useRef, type MouseEvent } from 'react';
import { Canvas } from '@react-three/fiber';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import ScrambleTextPlugin from 'gsap/ScrambleTextPlugin';
import SolarSystem from '../components/SolarSystem';
import StardustWordmark from '../components/StardustWordmark';
import { useInView } from '../hooks/useInView';

gsap.registerPlugin(ScrollTrigger, ScrambleTextPlugin);

const CHARS = '!#*_?,/ABCDEFGHIJKLMNOPQRSTUVXYZabcdefghijklmnopqrstuvxyz';

export default function Closer() {
  const container = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const inView = useInView(stageRef);
  const scene = useRef(0);
  const mark = useRef(0);

  const { contextSafe } = useGSAP(() => {
    gsap.fromTo('.closer-stage',
      { yPercent: 50, scale: 1.5, rotate: -100 },
      {
        yPercent: 0, scale: 1, rotate: 0, ease: 'none',
        scrollTrigger: {
          trigger: container.current,
          start: 'top bottom', end: 'top top', scrub: 1.2,
        },
      });

    // The finale: hold the scene while the greeting clears, the system banks
    // away, and the wordmark gathers underneath it.
    const tl = gsap.timeline({
      defaults: { ease: 'none' },
      scrollTrigger: {
        trigger: container.current,
        start: 'top top', end: '+=130%', pin: true, scrub: 0.6,
      },
    });
    tl.to({}, { duration: 0.12 })
      .to('.closer-text', { opacity: 0, yPercent: -40, filter: 'blur(10px)', duration: 0.25 })
      .to(scene, { current: 1, duration: 0.5 }, '<')
      .to(mark, { current: 1, duration: 0.55 }, '<+=0.12')
      .to({}, { duration: 0.12 });
  }, { scope: container });

  const scramble = contextSafe((e: MouseEvent<HTMLSpanElement>) => {
    const el = e.currentTarget;
    if (gsap.isTweening(el)) return;
    gsap.to(el, {
      duration: 0.4, ease: 'none',
      scrambleText: { text: el.textContent || '', chars: CHARS, speed: 4 },
    });
  });

  return (
    <section className="closer" ref={container}>
      <div className="closer-stage" ref={stageRef}>
        <Canvas
          dpr={[1, 1.5]}
          // Layout size, not the on-screen box, which GSAP is scaling when this mounts.
          resize={{ offsetSize: true }}
          frameloop={inView ? 'always' : 'never'}
          camera={{ position: [0, 0, 10], fov: 45 }}>
          <Suspense fallback={null}><SolarSystem progress={scene} /></Suspense>
        </Canvas>
      </div>
      <h2 className="closer-text">
        <span onMouseEnter={scramble}>Welcome to the world of </span>
        <span className="closer-emph" onMouseEnter={scramble}>distributed systems</span>
        <span onMouseEnter={scramble}>.</span>
      </h2>
      <StardustWordmark progress={mark} />
    </section>
  );
}
