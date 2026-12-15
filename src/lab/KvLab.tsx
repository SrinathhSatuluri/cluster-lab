// The sharded key-value store lab: a consistent-hash ring of nodes serving
// Zipf-skewed traffic, with replication, hot-key remedies and live
// membership changes.
//
// The ring is drawn as arcs coloured by owner, so adding a node or changing
// the number of virtual nodes shows exactly which ranges change hands. The
// hottest keys sit inside the ring at their hash position. Per-node load,
// queues and latency show what a balanced ring does not promise: balanced
// traffic.

import { useCallback, useRef, useState } from 'react';
import { DEFAULT_KV, KEYS, KEY_COUNT, KvCluster, MAX_NODES, WINDOW, type KvConfig } from '../sim/kv.ts';
import { hash32 } from '../sim/ring.ts';
import { randomSeed, seedFromHash, useSimLoop } from './useSimLoop.ts';
import Slider from './Slider.tsx';
import './lab.css';

const SPEEDS = [5, 10, 20, 40];
const VNODES = [1, 4, 16, 64, 128];
const NODE_COLORS = [
  '#6ef3c5', '#7aa2ff', '#f5c76b', '#ff8fa3', '#b892ff',
  '#5fd4f0', '#9be36b', '#ff9f5a', '#e6e6e6', '#d98cf0',
];

const VIEW = 440;
const CENTER = VIEW / 2;
const RING = 176;
const HOT_RING = RING - 44;

function color(id: number) {
  return NODE_COLORS[id % NODE_COLORS.length];
}

function angleOf(hash: number) {
  return (hash / 2 ** 32) * 2 * Math.PI - Math.PI / 2;
}

function at(hash: number, r: number) {
  const a = angleOf(hash);
  return { x: CENTER + r * Math.cos(a), y: CENTER + r * Math.sin(a) };
}

/** An SVG arc along the ring from hash `a` clockwise to hash `b`. */
function arcPath(a: number, b: number, r: number) {
  const span = (b - a + 2 ** 32) % 2 ** 32 || 2 ** 32;
  const p = at(a, r);
  if (span >= 2 ** 32 - 1) {
    const q = at(a + 2 ** 31, r);
    return `M ${p.x} ${p.y} A ${r} ${r} 0 1 1 ${q.x} ${q.y} A ${r} ${r} 0 1 1 ${p.x} ${p.y}`;
  }
  const q = at(b, r);
  return `M ${p.x} ${p.y} A ${r} ${r} 0 ${span > 2 ** 31 ? 1 : 0} 1 ${q.x} ${q.y}`;
}

const pct = (x: number, digits = 0) => `${(x * 100).toFixed(digits)}%`;
const fmt = (n: number) => n.toLocaleString('en-US');

interface Scenario {
  name: string;
  text: string;
  run: (c: KvCluster) => string;
}

function randomKey() {
  return KEYS[Math.floor(Math.random() * KEYS.length)];
}

const SCENARIOS: Scenario[] = [
  {
    name: 'A key goes viral',
    text: 'One key takes 30% of all traffic. Its owner saturates, its queue fills and requests are rejected, while the rest of the ring idles.',
    run: (c) => {
      const key = randomKey();
      c.configure({ viral: key });
      return `${key} went viral`;
    },
  },
  {
    name: 'Spread the reads',
    text: 'Send each read to any live replica, not just the owner. Raise replication to 3 for more room.',
    run: (c) => {
      c.configure({ spreadReads: true });
      return 'Reads now go to any live replica';
    },
  },
  {
    name: 'Split hot keys',
    text: 'A key above 4% of traffic is stored as 4 sub-keys on different nodes. Reads pick one; writes must update all four.',
    run: (c) => {
      c.configure({ splitHot: true });
      return 'Splitting hot keys';
    },
  },
  {
    name: 'Scale out',
    text: 'Add a node. Only the arcs it takes over change hands: compare with hash mod n.',
    run: (c) => {
      const id = c.addNode();
      return id === null ? `At most ${MAX_NODES} nodes` : `N${id} joined`;
    },
  },
  {
    name: 'One vnode each',
    text: 'With one point per node, arcs are wildly uneven, and so is load, even with uniform keys.',
    run: (c) => {
      c.configure({ vnodes: 1 });
      return 'One virtual node per node';
    },
  },
  {
    name: 'Crash with one copy',
    text: 'With replication 1, crashing a node makes every key it owns unavailable. Try again with 2.',
    run: (c) => {
      c.configure({ replication: 1 });
      const owned = c.keysOwned();
      const victim = c.nodes.filter((n) => n.up).sort((a, b) => (owned.get(b.id) ?? 0) - (owned.get(a.id) ?? 0))[0];
      if (!victim) return 'Nothing left to crash';
      c.crash(victim.id);
      return `Replication 1; crashed N${victim.id}`;
    },
  },
];

export default function KvLab() {
  const [seed, setSeed] = useState(() => seedFromHash(3));
  const sim = useRef(new KvCluster(seed));
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(10);
  const [note, setNote] = useState<string | null>(null);

  const step = useCallback(() => sim.current.step(), []);
  const { rerender } = useSimLoop(step, playing, speed);
  const cluster = sim.current;
  const config = cluster.config;

  const flash = (text: string) => {
    setNote(text);
    window.setTimeout(() => setNote((n) => (n === text ? null : n)), 3500);
  };

  const act = (fn: () => string | void) => {
    const text = fn();
    if (text) flash(text);
    rerender();
  };

  const tune = (patch: Partial<KvConfig>) => act(() => cluster.configure(patch));

  const restartWith = (next: number) => {
    setSeed(next);
    sim.current = new KvCluster(next);
    history.replaceState(null, '', `#/kv?seed=${next}`);
    rerender();
  };

  const replay = () => {
    const replayed = KvCluster.replay(seed, cluster.actions, cluster.now);
    const fp = (c: KvCluster) => JSON.stringify([c.summary(), c.nodes.map((n) => [n.id, n.queue.length, n.served])]);
    flash(
      fp(replayed) === fp(cluster)
        ? `Replayed ${cluster.now} ticks from seed ${seed} and ${cluster.actions.length} actions: identical`
        : 'Replay diverged',
    );
  };

  // ---- derived view state -------------------------------------------------

  const summary = cluster.summary();
  const owned = cluster.keysOwned();
  const shares = cluster.ring.shares();
  const unavailableKeys = cluster.keysUnavailable();
  const hot = cluster.hottest(10);
  const maxShare = Math.max(0.01, ...hot.map((h) => h.share));
  const lastRebalances = cluster.rebalances.slice(-3).reverse();
  const isUp = (id: number) => cluster.node(id)?.up ?? false;

  // Merge consecutive ring points with one owner into a single arc.
  const points = cluster.ring.ring();
  const arcs: { from: number; to: number; node: number }[] = [];
  points.forEach((p, i) => {
    const prev = points[(i - 1 + points.length) % points.length];
    const last = arcs[arcs.length - 1];
    if (last && last.node === p.node) last.to = p.hash;
    else arcs.push({ from: prev.hash, to: p.hash, node: p.node });
  });
  if (arcs.length > 1 && arcs[0].node === arcs[arcs.length - 1].node) {
    arcs[0].from = arcs.pop()!.from;
  }

  const feed = [
    ...cluster.events.slice(-12),
    ...cluster.rebalances.slice(-6).map((r) => ({
      tick: r.tick,
      text: `${r.label}: ${fmt(r.moved)} keys changed owner${r.modMoved !== undefined ? ` (mod n: ${fmt(r.modMoved)})` : ''}`,
    })),
  ]
    .sort((a, b) => b.tick - a.tick)
    .slice(0, 10);

  return (
    <div className="lab">
      <header className="lab-head">
        <a className="lab-back" href="#">← Cluster-Lab</a>
        <h1>
          Sharded <span className="accent">KV store</span>
        </h1>
        <p className="lab-sub">
          {fmt(KEY_COUNT)} keys on a consistent-hash ring, under skewed traffic. Add and remove
          nodes, change replication and virtual nodes, make a key go viral, and watch which node
          melts and what fixes it.
        </p>
      </header>

      <section className="lab-bar" aria-label="Simulation controls">
        <button type="button" onClick={() => setPlaying((p) => !p)}>{playing ? 'Pause' : 'Play'}</button>
        <button type="button" onClick={() => { step(); rerender(); }} disabled={playing}>Step</button>
        <label>
          Speed
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
            {SPEEDS.map((s) => <option key={s} value={s}>{s} ticks/s</option>)}
          </select>
        </label>
        <span className="lab-tick mono">tick {cluster.now}</span>
        <label className="lab-seed">
          Seed
          <input type="number" value={seed} min={1} onChange={(e) => { const v = Number(e.target.value); if (v > 0) restartWith(v); }} />
        </label>
        <button type="button" onClick={() => restartWith(randomSeed())}>New run</button>
        <button type="button" onClick={replay}>Replay</button>
      </section>

      <section className="lab-bar faults" aria-label="Cluster changes">
        <button type="button" className="primary" onClick={() => act(() => { const id = cluster.addNode(); return id === null ? `At most ${MAX_NODES} nodes` : `N${id} joined the ring`; })} disabled={cluster.nodes.length >= MAX_NODES}>
          Add node
        </button>
        {config.viral ? (
          <button type="button" onClick={() => tune({ viral: null })}>Calm {config.viral} down</button>
        ) : (
          <button type="button" onClick={() => act(() => { const k = randomKey(); cluster.configure({ viral: k }); return `${k} went viral`; })}>Make a key go viral</button>
        )}
        <label>
          vnodes per node
          <select value={config.vnodes} onChange={(e) => tune({ vnodes: Number(e.target.value) })}>
            {VNODES.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label>
          Replication
          <select value={config.replication} onChange={(e) => tune({ replication: Number(e.target.value) })}>
            {[1, 2, 3].map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={config.spreadReads} onChange={(e) => tune({ spreadReads: e.target.checked })} />
          Spread reads
        </label>
        <label className="check">
          <input type="checkbox" checked={config.splitHot} onChange={(e) => tune({ splitHot: e.target.checked })} />
          Split hot keys
        </label>
        {note && <span className="lab-note">{note}</span>}
      </section>

      <div className="lab-grid">
        <section className="lab-panel ring" aria-label="Hash ring">
          <svg viewBox={`0 0 ${VIEW} ${VIEW}`} role="img" aria-label="The hash ring: arcs coloured by owning node, hot keys inside">
            <circle cx={CENTER} cy={CENTER} r={RING} className="ring-base" />
            {arcs.map((a, i) => (
              <path key={i} d={arcPath(a.from, a.to, RING)} className={`arc${isUp(a.node) ? '' : ' down'}`} style={{ stroke: color(a.node) }}>
                <title>N{a.node}</title>
              </path>
            ))}
            {points.map((p, i) => {
              const inner = at(p.hash, RING - 11);
              const outer = at(p.hash, RING + 11);
              return <line key={i} x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} className="vnode" style={{ stroke: color(p.node) }} />;
            })}
            {hot.map(({ key, share }, i) => {
              const subs = cluster.placements(key);
              const owner = cluster.replicas(key)[0];
              const p = at(hash32(key), HOT_RING);
              const r = 3 + 11 * Math.sqrt(share / maxShare);
              return (
                <g key={key} className="hotkey">
                  {subs.length > 1 && subs.map((s) => {
                    const q = at(hash32(s), HOT_RING - 26);
                    return (
                      <g key={s}>
                        <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} className="split-link" />
                        <circle cx={q.x} cy={q.y} r={4} style={{ fill: color(cluster.replicas(s)[0]) }} />
                      </g>
                    );
                  })}
                  <circle cx={p.x} cy={p.y} r={r} style={{ fill: color(owner) }} className={key === config.viral ? 'viral' : ''}>
                    <title>{key}: {pct(share, 1)} of traffic, on N{cluster.replicas(key).join(', N')}</title>
                  </circle>
                  {i < 3 && <text x={p.x} y={p.y - r - 4} className="hot-label">{key}</text>}
                </g>
              );
            })}
            <circle cx={CENTER} cy={CENTER} r={56} className="ring-hub" />
            <text x={CENTER} y={CENTER - 2} className="ring-center mono">{pct(summary.okRate, 1)}</text>
            <text x={CENTER} y={CENTER + 18} className="ring-sub">served · p99 {summary.p99} ticks</text>
          </svg>
          <p className="lab-hint">
            Each arc belongs to the node of its colour; tick marks are virtual nodes. Dots inside
            are the hottest keys, sized by traffic{config.splitHot ? ', with their sub-keys when split' : ''}.
          </p>
        </section>

        <section className="lab-panel" aria-label="Traffic">
          <h2>Workload</h2>
          <Slider label="Requests per tick" value={config.rate} min={4} max={30} onChange={(v) => tune({ rate: v })}
            help={`Cluster capacity: ${cluster.nodes.filter((n) => n.up).length * config.capacity} per tick, before replicated writes.`} />
          <Slider label="Key skew (Zipf s)" value={config.skew} display={config.skew === 0 ? 'uniform' : config.skew.toFixed(1)} min={0} max={1.4} step={0.1}
            onChange={(v) => tune({ skew: v })} help="Higher: a few keys get most of the traffic." />
          <Slider label="Reads" value={config.readRatio} display={pct(config.readRatio)} min={0.5} max={1} step={0.05}
            onChange={(v) => tune({ readRatio: v })} help="Writes go to every replica, so they cost more." />

          <h2>Last {WINDOW} ticks</h2>
          <dl className="score">
            <div className={summary.rejectedRate > 0.01 ? 'bad' : ''}>
              <dt>Rejected</dt>
              <dd className="mono">{pct(summary.rejectedRate, 1)}</dd>
              <small>queue full</small>
            </div>
            <div className={summary.unavailableRate > 0 ? 'bad' : ''}>
              <dt>Unavailable</dt>
              <dd className="mono">{pct(summary.unavailableRate, 1)}</dd>
              <small>{fmt(unavailableKeys)} keys with no live replica</small>
            </div>
            <div className={summary.p99 > 4 ? 'bad' : ''}>
              <dt>Latency p50 / p99</dt>
              <dd className="mono">{summary.p50} / {summary.p99}</dd>
              <small>ticks queued</small>
            </div>
          </dl>

          <h2>Hottest keys</h2>
          <ul className="hotlist">
            {hot.slice(0, 5).map(({ key, share }) => (
              <li key={key}>
                <span className="mono">{key}</span>
                <span className="bar"><span style={{ width: pct(share / maxShare), background: color(cluster.replicas(key)[0]) }} /></span>
                <span className="mono lab-small">{pct(share, 1)}</span>
                <span className="lab-small">N{cluster.replicas(key).join(' N')}</span>
                {cluster.split.has(key) && <span className="pill split">split</span>}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="lab-panel" aria-label="Nodes">
        <h2>Nodes</h2>
        <div className="log-scroll">
          <table className="nodes-table">
            <thead>
              <tr>
                <th>node</th>
                <th>keys owned</th>
                <th>ring share</th>
                <th>load</th>
                <th>queue</th>
                <th>rejected</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cluster.nodes.map((n) => {
                const util = cluster.utilization(n);
                const queue = n.queue.length / config.queueLimit;
                return (
                  <tr key={n.id} className={n.up ? '' : 'down'}>
                    <th className="mono"><i className="swatch" style={{ background: color(n.id) }} /> N{n.id}</th>
                    <td className="mono">{fmt(owned.get(n.id) ?? 0)}</td>
                    <td className="mono">{pct(shares.get(n.id) ?? 0, 1)}</td>
                    <td>
                      <span className={`bar wide${util > 0.95 ? ' hot' : ''}`}><span style={{ width: pct(Math.min(1, util)) }} /></span>
                      <span className="mono lab-small"> {n.up ? pct(util) : 'down'}</span>
                    </td>
                    <td>
                      <span className={`bar${queue > 0.8 ? ' hot' : ''}`}><span style={{ width: pct(queue) }} /></span>
                      <span className="mono lab-small"> {n.queue.length}</span>
                    </td>
                    <td className="mono">{fmt(n.rejected)}</td>
                    <td className="row-actions">
                      <button type="button" onClick={() => act(() => { if (n.up) { cluster.crash(n.id); return `Crashed N${n.id}`; } cluster.restart(n.id); return `Restarted N${n.id}`; })}>
                        {n.up ? 'Crash' : 'Restart'}
                      </button>
                      <button type="button" disabled={cluster.nodes.length <= 1} onClick={() => act(() => { cluster.removeNode(n.id); return `N${n.id} left the ring`; })}>
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="lab-small">
          Load is the share of the node's capacity ({config.capacity} requests a tick) used over the
          last {WINDOW} ticks. Crash keeps a node on the ring, so its keys fail over to replicas;
          Remove takes it off, so its keys move.
        </p>
      </section>

      <div className="lab-grid">
        <section className="lab-panel" aria-label="Rebalancing">
          <h2>Rebalancing</h2>
          {lastRebalances.length === 0 ? (
            <p className="lab-small">Add or remove a node, or change the vnodes, to see how many keys change owner.</p>
          ) : (
            <ul className="rebalances">
              {lastRebalances.map((r, i) => (
                <li key={i}>
                  <span className="mono lab-small">t{r.tick}</span>
                  <span>{r.label}</span>
                  <span className="moved">
                    <span className="bar wide"><span style={{ width: pct(r.moved / KEY_COUNT) }} /></span>
                    <span className="mono">{fmt(r.moved)} keys ({pct(r.moved / KEY_COUNT)})</span>
                  </span>
                  {r.modMoved !== undefined && (
                    <span className="moved mod">
                      <span className="bar wide hot"><span style={{ width: pct(r.modMoved / KEY_COUNT) }} /></span>
                      <span className="mono">hash mod n: {fmt(r.modMoved)} ({pct(r.modMoved / KEY_COUNT)})</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}

          <h2>Events</h2>
          <ul className="feed">
            {feed.map((f, i) => (
              <li key={i}><span className="mono lab-small">t{f.tick}</span> {f.text}</li>
            ))}
          </ul>
        </section>

        <section className="lab-panel" aria-label="Experiments">
          <h2>Try this</h2>
          <ul className="scenarios">
            {SCENARIOS.map((s) => (
              <li key={s.name}>
                <button type="button" onClick={() => act(() => s.run(cluster))}>{s.name}</button>
                <span className="lab-small">{s.text}</span>
              </li>
            ))}
          </ul>
          <button type="button" className="reset" onClick={() => act(() => { cluster.configure({ ...DEFAULT_KV }); return 'Settings reset'; })}>
            Reset settings
          </button>
          <p className="lab-small mono">seed {seed} · {cluster.actions.length} actions</p>
        </section>
      </div>
    </div>
  );
}
