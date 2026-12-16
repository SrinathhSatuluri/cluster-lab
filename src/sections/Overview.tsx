import { useRef, type MouseEvent, type ReactNode } from 'react';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import ScrambleTextPlugin from 'gsap/ScrambleTextPlugin';
import Draggable from 'gsap/Draggable';
import InertiaPlugin from 'gsap/InertiaPlugin';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrambleTextPlugin, Draggable, InertiaPlugin, ScrollTrigger);

const CHARS = '!#*_?,/ABCDEFGHIJKLMNOPQRSTUVXYZabcdefghijklmnopqrstuvxyz';

const TOPICS: { name: string; hint: string; body: ReactNode[] }[] = [
  {
    name: 'Consensus',
    hint: 'Leaders, quorums and split-brain',
    body: [
      <p key="a">Distributed systems aren't magic — they're machines arguing about what happened. Raft is the rulebook that ends the argument.</p>,
      <p key="b">Elect leaders, replicate logs, survive node failures. Watch an election tick-by-tick and kill the leader to force another.</p>,
      <p key="c">By the end you'll know why quorums are sacred and why split-brain is terrifying.</p>,
      <a key="d" className="card__link" href="#/raft">Open the Raft lab &gt;</a>,
    ],
  },
  {
    name: 'Replication',
    hint: 'Copies that agree, eventually or now',
    body: [
      <p key="a">Copy data across nodes and hope they agree. Shard keys over a consistent-hash ring, keep each on several nodes, and see what that buys you.</p>,
      <p key="b">Crash a node with one copy and its keys vanish; with two, reads fail over. Make one key go viral and watch a perfectly balanced ring melt a single node.</p>,
      <p key="c">You'll leave knowing why balanced keys aren't balanced load, and what it costs to fix.</p>,
      <a key="d" className="card__link" href="#/kv">Open the sharded KV lab &gt;</a>,
    ],
  },
  {
    name: 'Failure Detection',
    hint: 'Dead, or just slow?',
    body: [
      <p key="a">Is that node dead, or just slow? The whole field exists because you can't tell. Probes, timeouts, gossip, SWIM.</p>,
      <p key="b">Slow a node down, drop messages, and tighten the timeouts: watch false deaths pile up, then watch suspicion and indirect probes win them back.</p>,
      <p key="c">You'll feel the tradeoff between detecting failures fast and accusing the living.</p>,
      <a key="d" className="card__link" href="#/gossip">Open the SWIM lab &gt;</a>,
    ],
  },
];

export default function Overview() {
  const container = useRef<HTMLDivElement>(null);

  const { contextSafe } = useGSAP(() => {
    Draggable.create('.card__container', {
      type: 'x,y', inertia: true, bounds: container.current,
      cursor: 'default', zIndexBoost: true, allowEventDefault: true,
    });
    gsap.set('.card__container', { display: 'none', opacity: 1 });
    gsap.from('.mbtn', {
      scrollTrigger: { trigger: '.mlist', start: 'top 80%' },
      clipPath: 'inset(0 100% 0 0)', opacity: 0, x: -40,
      duration: 1, ease: 'power4.out', stagger: 0.14, clearProps: 'clipPath',
    });
  }, { scope: container });

  const scrambleOnly = contextSafe((e: MouseEvent<HTMLButtonElement>) => {
    const scramble = e.currentTarget.querySelector('.text__scramble');
    if (!scramble) return;
    if (gsap.isTweening(scramble)) return;
    gsap.to(scramble, {
      duration: 0.4, ease: 'none',
      scrambleText: { text: scramble.textContent || '', speed: 4, chars: CHARS },
    });
  });

  const openModal = contextSafe((e: MouseEvent<HTMLButtonElement>) => {
    const target = e.currentTarget;
    const modal = target.parentElement?.querySelector('.card__container');
    const scramble = target.querySelector('.text__scramble');
    if (!modal || !scramble) return;
    gsap.killTweensOf(scramble);
    gsap.to(scramble, {
      duration: 0.4, ease: 'none',
      scrambleText: { text: scramble.textContent || '', speed: 4, chars: CHARS },
    });
    gsap.fromTo(modal,
      { opacity: 0, scaleX: 0.9, scaleY: 0.9, display: 'flex' },
      { opacity: 1, scaleX: 1, scaleY: 1, ease: 'power4.out', duration: 0.25 });
  });

  const handleClose = contextSafe((e: MouseEvent<HTMLButtonElement>) => {
    const li = e.currentTarget.closest('li');
    const modal = e.currentTarget.closest('.card__container');
    if (!li || !modal) return;
    const scramble = li.querySelector('.text__scramble');
    if (scramble) {
      gsap.killTweensOf(scramble);
      gsap.to(scramble, {
        duration: 0.4, ease: 'none',
        scrambleText: { text: scramble.textContent || '', speed: 4, chars: CHARS, rightToLeft: true },
      });
    }
    gsap.to(modal, { opacity: 0, scale: 0.9, display: 'none', ease: 'power4.out', duration: 0.25 });
  });

  return (
    <div ref={container} className="overview-wrap">
      <section className="modules section-bg section-fade-bottom" id="overview">
        <h2>What you'll learn<span className="accent">.</span></h2>
        <p className="lead">Three ideas every distributed system rests on. Click one for the short version.</p>
        <ul className="mlist">
          {TOPICS.map((t, i) => (
            <li key={t.name} className="mitem">
              <button className="mbtn" type="button" onClick={openModal} onMouseEnter={scrambleOnly}>
                <span className="mitem-n">{String(i + 1).padStart(2, '0')}</span>
                <span className="name text__scramble">{t.name}</span>
                <span className="mitem-hint">{t.hint}</span>
                <span className="arrow">&gt;</span>
              </button>
              <article className="card__container">
                <h3>{t.name}</h3>
                <div className="card__body">{t.body}</div>
                <button className="close" type="button" onClick={handleClose}>Close</button>
              </article>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
