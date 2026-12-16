import { useEffect, useRef } from 'react';
import Lenis from 'lenis';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';
import ScrambleLink from './components/ScrambleLink';
import Hero from './sections/Hero';
import About from './sections/About';
import Overview from './sections/Overview';
import Testing from './sections/Testing';
import Begin from './sections/Begin';
import Closer from './sections/Closer';
import { REPO_URL } from './links';

gsap.registerPlugin(ScrollTrigger, SplitText);

export default function App() {
  const main = useRef<HTMLElement>(null);

  // Section headings rise in letter by letter.
  useGSAP(() => {
    gsap.utils.toArray<HTMLElement>('.modules h2, .benefits h2, .begin h2').forEach((h2) => {
      const { chars } = new SplitText(h2, { type: 'words,chars' });
      const lead = h2.nextElementSibling;
      const scrollTrigger = { trigger: h2, start: 'top 85%' };
      gsap.from(chars, {
        scrollTrigger, opacity: 0, yPercent: 60, filter: 'blur(8px)',
        duration: 0.7, ease: 'power3.out', stagger: 0.02,
      });
      if (lead) gsap.from(lead, { scrollTrigger, opacity: 0, y: 24, duration: 0.8, delay: 0.25, ease: 'power3.out' });
    });
    // Text reflows when the fonts arrive, which moves every trigger below it.
    document.fonts.ready.then(() => ScrollTrigger.refresh());
  }, { scope: main });

  useEffect(() => {
    const lenis = new Lenis({ smoothWheel: true, lerp: 0.1 });
    const raf = (time: number) => lenis.raf(time * 1000);
    lenis.on('scroll', ScrollTrigger.update);
    gsap.ticker.add(raf);
    gsap.ticker.lagSmoothing(0);

    // Smooth-scroll section links. Lenis's own `anchors` option would also
    // take `#/raft`, which is a route and not a valid selector.
    const onClick = (e: MouseEvent) => {
      const href = (e.target as Element).closest('a')?.getAttribute('href');
      if (!href || !/^#[a-z]/.test(href)) return;
      e.preventDefault();
      lenis.scrollTo(href);
    };
    document.addEventListener('click', onClick);
    return () => {
      document.removeEventListener('click', onClick);
      gsap.ticker.remove(raf);
      lenis.destroy();
    };
  }, []);

  return (
    <>
      <nav>
        <div className="brand">Cluster-Lab<span className="accent">.</span></div>
        <ul className="nav-center">
          <li><ScrambleLink href="#about">About</ScrambleLink></li>
          <li><ScrambleLink href="#overview">Overview</ScrambleLink></li>
          <li><ScrambleLink href="#testing">Testing</ScrambleLink></li>
          <li><ScrambleLink href="#begin">Begin</ScrambleLink></li>
        </ul>
        <a className="btn nav-cta" href="#/raft">Open simulator</a>
      </nav>
      <main ref={main}>
        <Hero />
        <About />
        <Overview />
        <Testing />
        <Begin />
        <Closer />
      </main>
      <footer>
        <span>© 2026 Srinath Satuluri</span>
        <div className="footer-links">
          <a href="#/raft">Raft</a>
          <a href="#/gossip">Gossip</a>
          <a href="#/kv">Sharded KV</a>
          <a href={REPO_URL} target="_blank" rel="noreferrer">GitHub</a>
        </div>
      </footer>
    </>
  );
}
