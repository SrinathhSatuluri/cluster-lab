// The SWIM failure-detection lab: eight members on the seeded network,
// probing each other and gossiping membership changes on the same messages.
//
// The question SWIM answers is whether a member is dead or just slow, and it
// can never be sure. The page lets you crash, slow down or cut off members,
// lose messages, and retune the protocol live, and scores the result: how
// long real crashes took to detect, and how many live members were declared
// dead anyway.

import { useCallback, useRef, useState } from 'react';
import { GossipCluster, type GossipAction } from '../sim/gossip.ts';
import { DEFAULT_SWIM, type MemberStatus, type SwimConfig, type SwimMessage } from '../sim/swim.ts';
import type { InFlight } from '../sim/network.ts';
import { randomSeed, seedFromHash, useSimLoop } from './useSimLoop.ts';
import Slider from './Slider.tsx';
import './lab.css';

const SIZE = 8;
const SPEEDS = [5, 10, 20, 40];
const DROP_RATES = [0, 0.05, 0.15, 0.3];
const SLOW_LAG = 5;

const VIEW = 440;
const CENTER = VIEW / 2;
const RING = 160;
const NODE_R = 27;

interface Preset {
  name: string;
  blurb: string;
  config: SwimConfig;
}

const PRESETS: Preset[] = [
  { name: 'SWIM', blurb: 'Indirect probes and suspicion, as in the paper.', config: DEFAULT_SWIM },
  {
    name: 'Naive heartbeat',
    blurb: 'Probe once, no help, no suspicion: one missed ack is a death.',
    config: { ...DEFAULT_SWIM, indirectProbes: 0, suspicionTimeout: 0 },
  },
  {
    name: 'Trigger-happy',
    blurb: 'Fast period, short timeouts: quick to detect, quick to be wrong.',
    config: { ...DEFAULT_SWIM, period: 6, probeTimeout: 2, suspicionTimeout: 10 },
  },
];

interface Scenario {
  name: string;
  text: string;
  run: (c: GossipCluster) => string;
}

const SCENARIOS: Scenario[] = [
  {
    name: 'Crash a member',
    text: 'Watch one member suspect it, then the news spread until every row agrees it is dead.',
    run: (c) => {
      const victim = c.nodes.find((n) => c.network.isUp(n.id))?.id ?? 0;
      c.crash(victim);
      return `Crashed N${victim}`;
    },
  },
  {
    name: 'Slow, not dead',
    text: `N3's links get ${SLOW_LAG} ticks slower. It gets suspected, hears about it, and refutes by raising its incarnation.`,
    run: (c) => {
      c.setLag(3, SLOW_LAG);
      return `N3 is slow: +${SLOW_LAG} ticks each way`;
    },
  },
  {
    name: 'Slow, without suspicion',
    text: 'Same slow member, suspicion off. Count the false deaths.',
    run: (c) => {
      c.configure({ suspicionTimeout: 0 });
      c.setLag(3, SLOW_LAG);
      return `Suspicion off; N3 is slow`;
    },
  },
  {
    name: 'Lossy network, no helpers',
    text: '15% of messages lost and indirect probes off. Then turn indirect probes back on.',
    run: (c) => {
      c.setDropRate(0.15);
      c.configure({ indirectProbes: 0 });
      return '15% loss, indirect probes off';
    },
  },
  {
    name: 'Partition, then heal',
    text: 'Each side declares the other dead. After healing, rechecks of the dead merge the views.',
    run: (c) => {
      c.partition([[0, 1, 2]]);
      return 'Partitioned N0 N1 N2 from the rest';
    },
  },
];

function nodePosition(id: number) {
  const angle = -Math.PI / 2 + (id * 2 * Math.PI) / SIZE;
  return { x: CENTER + RING * Math.cos(angle), y: CENTER + RING * Math.sin(angle) };
}

function messageClass(m: SwimMessage): string {
  const gossip = m.updates.some((u) => u.status !== 'alive') ? ' news' : '';
  return `msg ${m.type}${gossip}`;
}

const STATUS_MARK: Record<MemberStatus, string> = { alive: '', suspect: '?', dead: '✗' };

export default function GossipLab() {
  const [seed, setSeed] = useState(() => seedFromHash(7));
  const sim = useRef(new GossipCluster(seed));
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(10);
  const [note, setNote] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);

  const step = useCallback(() => sim.current.step(), []);
  const { frac, rerender } = useSimLoop(step, playing, speed);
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

  // ---- controls -----------------------------------------------------------

  const restartWith = (next: number) => {
    setSeed(next);
    sim.current = new GossipCluster(next);
    frac.current = 0;
    history.replaceState(null, '', `#/gossip?seed=${next}`);
    rerender();
  };

  const replay = () => {
    const replayed = GossipCluster.replay(seed, cluster.actions, cluster.now);
    const fp = (c: GossipCluster) => c.nodes.map((n) => `${n.incarnation}:${n.members.map((m) => m.status + m.incarnation).join()}`).join('|');
    flash(
      fp(replayed) === fp(cluster)
        ? `Replayed ${cluster.now} ticks from seed ${seed} and ${cluster.actions.length} actions: identical`
        : 'Replay diverged',
    );
  };

  const rewind = (tick: number) => {
    const kept: GossipAction[] = cluster.actions.filter((a) => a.tick < tick);
    sim.current = GossipCluster.replay(seed, kept, tick);
    frac.current = 0;
    rerender();
  };

  const toggleNode = (id: number) =>
    act(() => {
      setSelected(id);
      if (cluster.network.isUp(id)) {
        cluster.crash(id);
        return `Crashed N${id}`;
      }
      cluster.restart(id);
      return `Restarted N${id}`;
    });

  const tune = (patch: Partial<SwimConfig>) => act(() => cluster.configure(patch));

  // ---- derived view state -------------------------------------------------

  const groups = cluster.network.groups();
  const partitioned = groups.length > 1;
  const groupOf = new Map<number, number>();
  groups.forEach((g, i) => g.forEach((id) => groupOf.set(id, i)));
  const anySlow = cluster.nodes.some((n) => cluster.network.lagOf(n.id) > 0);
  const anyDown = cluster.nodes.some((n) => !cluster.network.isUp(n.id));

  const falseDeaths = cluster.falsePositives();
  const partitionDeaths = cluster.verdicts.filter((v) => v.partitioned).length;
  const recentTraffic = cluster.traffic.slice(-60);
  const perTick = recentTraffic.length ? recentTraffic.reduce((a, b) => a + b, 0) / recentTraffic.length : 0;
  const preset = PRESETS.find((p) => (Object.keys(p.config) as (keyof SwimConfig)[]).every((k) => p.config[k] === config[k]));

  const feed = [
    ...cluster.events.slice(-30).map((e) => ({
      tick: e.tick,
      bad: e.to === 'dead' && cluster.network.isUp(e.member),
      text:
        e.to === 'alive'
          ? `N${e.observer} hears N${e.member} is alive (incarnation ${e.incarnation})`
          : `N${e.observer} ${e.firstHand ? 'finds' : 'hears'} N${e.member} ${e.to}`,
    })),
    ...cluster.actions.slice(-10).map((a) => ({ tick: a.tick, bad: false, text: describe(a) })),
  ]
    .sort((x, y) => y.tick - x.tick)
    .slice(0, 12);

  return (
    <div className="lab">
      <header className="lab-head">
        <a className="lab-back" href="#">← Cluster-Lab</a>
        <h1>
          Gossip <span className="accent">&amp; SWIM</span>
        </h1>
        <p className="lab-sub">
          Is that member dead, or just slow? Eight members probe each other and gossip what they
          learn. Crash one, slow one down or drop messages, retune the timeouts, and watch the
          tradeoff between catching failures fast and accusing the living.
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

      <section className="lab-bar faults" aria-label="Faults">
        <label>
          Member
          <select value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
            {cluster.nodes.map((n) => <option key={n.id} value={n.id}>N{n.id}</option>)}
          </select>
        </label>
        {cluster.network.isUp(selected) ? (
          <button type="button" onClick={() => act(() => { cluster.crash(selected); return `Crashed N${selected}`; })}>Crash</button>
        ) : (
          <button type="button" onClick={() => act(() => { cluster.restart(selected); return `Restarted N${selected}`; })}>Restart</button>
        )}
        {cluster.network.lagOf(selected) > 0 ? (
          <button type="button" onClick={() => act(() => { cluster.setLag(selected, 0); return `N${selected} is back to normal speed`; })}>Make normal</button>
        ) : (
          <button type="button" onClick={() => act(() => { cluster.setLag(selected, SLOW_LAG); return `N${selected} is slow: +${SLOW_LAG} ticks each way`; })}>Make slow</button>
        )}
        <button type="button" onClick={() => act(() => { cluster.partition([[0, 1, 2]]); return 'Partitioned N0 N1 N2 from the rest'; })}>Partition 3 | 5</button>
        <button type="button" onClick={() => act(() => { cluster.heal(); return 'Network healed'; })} disabled={!partitioned}>Heal</button>
        <button
          type="button"
          disabled={!anyDown && !anySlow}
          onClick={() => act(() => {
            for (const n of cluster.nodes) {
              cluster.restart(n.id);
              if (cluster.network.lagOf(n.id) > 0) cluster.setLag(n.id, 0);
            }
            return 'Every member up and at normal speed';
          })}
        >
          Restore all
        </button>
        <label>
          Message loss
          <select value={cluster.network.config.dropRate} onChange={(e) => act(() => cluster.setDropRate(Number(e.target.value)))}>
            {DROP_RATES.map((r) => <option key={r} value={r}>{Math.round(r * 100)}%</option>)}
          </select>
        </label>
        {note && <span className="lab-note">{note}</span>}
      </section>

      <div className="lab-grid">
        <section className="lab-panel ring" aria-label="Cluster">
          <svg viewBox={`0 0 ${VIEW} ${VIEW}`} role="img" aria-label="Eight SWIM members, who each is probing, and the messages between them">
            {cluster.nodes.map((a) =>
              cluster.nodes.filter((b) => b.id > a.id).map((b) => {
                const pa = nodePosition(a.id);
                const pb = nodePosition(b.id);
                const cut = !cluster.network.canReach(a.id, b.id);
                return <line key={`${a.id}-${b.id}`} x1={pa.x} y1={pa.y} x2={pb.x} y2={pb.y} className={cut ? 'link cut' : 'link faint'} />;
              }),
            )}
            {cluster.nodes.map((n) => {
              if (!n.probe || n.probe.acked || !cluster.network.isUp(n.id)) return null;
              const a = nodePosition(n.id);
              const b = nodePosition(n.probe.target);
              return <line key={`p${n.id}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={n.probe.indirectSent ? 'probe late' : 'probe'} />;
            })}
            {cluster.network.messages().map((m: InFlight<SwimMessage>) => {
              const from = nodePosition(m.from);
              const to = nodePosition(m.to);
              const span = Math.max(1, m.deliverAt - m.sentAt);
              const t = Math.min(1, Math.max(0, (cluster.now + frac.current - m.sentAt) / span));
              return (
                <circle
                  key={m.id}
                  cx={from.x + (to.x - from.x) * t}
                  cy={from.y + (to.y - from.y) * t}
                  r={m.msg.updates.length > 1 ? 5 : 3.5}
                  className={messageClass(m.msg)}
                />
              );
            })}
            {cluster.nodes.map((node) => {
              const { x, y } = nodePosition(node.id);
              const up = cluster.network.isUp(node.id);
              const lag = cluster.network.lagOf(node.id);
              const seen = cluster.consensus(node.id);
              const verdict = seen.dead > 0 ? 'dead' : seen.suspect > 0 ? 'suspect' : 'alive';
              const state = !up ? 'down' : lag > 0 ? 'slow' : 'up';
              return (
                <g
                  key={node.id}
                  className={`node swim ${state} seen-${verdict}${node.id === selected ? ' selected' : ''}`}
                  transform={`translate(${x} ${y})`}
                  onClick={() => toggleNode(node.id)}
                  role="button"
                  tabIndex={0}
                  aria-label={`N${node.id}, ${state}, incarnation ${node.incarnation}; ${seen.alive} see it alive, ${seen.suspect} suspect, ${seen.dead} dead. Click to ${up ? 'crash' : 'restart'}.`}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') toggleNode(node.id); }}
                >
                  <circle r={NODE_R + 6} className="halo" />
                  <circle r={NODE_R} className="body" />
                  <text y={-3} className="label">N{node.id}</text>
                  <text y={13} className="term">{!up ? 'down' : lag > 0 ? `slow +${lag}` : `inc ${node.incarnation}`}</text>
                  {partitioned && (
                    <text y={NODE_R + 20} className="group">{String.fromCharCode(65 + (groupOf.get(node.id) ?? 0))}</text>
                  )}
                </g>
              );
            })}
          </svg>
          <p className="lab-hint">
            Click a member to crash or restart it. The halo is how the others see it: amber if
            anyone suspects it, red if anyone has declared it dead. Lines show probes waiting on an ack.
          </p>
          <div className="lab-legend">
            <span><i className="msg ping" /> ping</span>
            <span><i className="msg ack" /> ack</span>
            <span><i className="msg ping-req" /> ping-req</span>
            <span><i className="msg news" /> carrying suspect/dead news</span>
          </div>
        </section>

        <section className="lab-panel" aria-label="Protocol settings and score">
          <h2>Protocol</h2>
          <div className="presets">
            {PRESETS.map((p) => (
              <button key={p.name} type="button" className={preset === p ? 'on' : ''} title={p.blurb} onClick={() => tune(p.config)}>
                {p.name}
              </button>
            ))}
          </div>
          <Slider label="Protocol period" display={`${config.period} ticks`} min={4} max={30} value={config.period}
            onChange={(v) => tune({ period: v, probeTimeout: Math.min(config.probeTimeout, v - 1) })}
            help="How often each member probes one other." />
          <Slider label="Probe timeout" display={`${config.probeTimeout} ticks`} min={1} max={config.period - 1} value={config.probeTimeout}
            onChange={(v) => tune({ probeTimeout: v })}
            help="Wait this long for an ack before asking others to try." />
          <Slider label="Indirect probes (k)" min={0} max={6} value={config.indirectProbes}
            onChange={(v) => tune({ indirectProbes: v })}
            help="Members asked to probe on your behalf. 0: trust only your own link." />
          <Slider label="Suspicion timeout" display={config.suspicionTimeout === 0 ? 'off' : `${config.suspicionTimeout} ticks`} min={0} max={120} step={2} value={config.suspicionTimeout}
            onChange={(v) => tune({ suspicionTimeout: v })}
            help={config.suspicionTimeout === 0 ? 'Off: a failed probe is an immediate death.' : 'Time a suspect has to refute before it is declared dead.'} />

          <h2>Score</h2>
          <dl className="score">
            <div className={falseDeaths > 0 ? 'bad' : ''}>
              <dt>False deaths</dt>
              <dd className="mono">{falseDeaths}</dd>
              <small>live, reachable members declared dead</small>
            </div>
            <div>
              <dt>Partition deaths</dt>
              <dd className="mono">{partitionDeaths}</dd>
              <small>live but cut off: indistinguishable</small>
            </div>
            <div>
              <dt>Messages / member / tick</dt>
              <dd className="mono">{(perTick / SIZE).toFixed(2)}</dd>
              <small>flat however large the cluster</small>
            </div>
          </dl>

          <h2>Crashes detected</h2>
          {cluster.detections.length === 0 ? (
            <p className="lab-small">No crashes yet. Crash a member to time its detection.</p>
          ) : (
            <table className="detections">
              <thead>
                <tr><th>member</th><th>suspected</th><th>first dead</th><th>all agree</th></tr>
              </thead>
              <tbody>
                {cluster.detections.slice(-5).reverse().map((d, i) => (
                  <tr key={i}>
                    <td className="mono">N{d.member} <span className="lab-small">t{d.crashedAt}</span></td>
                    <td className="mono">{since(d.crashedAt, d.firstSuspectAt)}</td>
                    <td className="mono">{since(d.crashedAt, d.firstDeadAt)}</td>
                    <td className="mono">{d.restartedAt !== undefined && d.allDeadAt === undefined ? 'restarted' : since(d.crashedAt, d.allDeadAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <div className="lab-grid">
        <section className="lab-panel" aria-label="Membership views">
          <h2>Who thinks what</h2>
          <p className="lab-small">
            Each row is one member's view of the cluster; each column, a member. Gossip is the
            rows converging. The number is the incarnation each view holds.
          </p>
          <div className="log-scroll">
            <table className="matrix">
              <thead>
                <tr>
                  <th />
                  {cluster.nodes.map((n) => <th key={n.id} className="mono">N{n.id}</th>)}
                </tr>
              </thead>
              <tbody>
                {cluster.nodes.map((o) => {
                  const up = cluster.network.isUp(o.id);
                  return (
                    <tr key={o.id} className={up ? '' : 'down'}>
                      <th className="mono">N{o.id}</th>
                      {cluster.nodes.map((m) => {
                        if (m.id === o.id) return <td key={m.id}><span className="cell self">{o.incarnation}</span></td>;
                        const v = o.members[m.id];
                        const wrong = up && v.status === 'dead' && cluster.network.isUp(m.id) && cluster.network.canReach(o.id, m.id);
                        return (
                          <td key={m.id}>
                            <span className={`cell ${v.status}${wrong ? ' wrong' : ''}`} title={`N${o.id} sees N${m.id} as ${v.status}, incarnation ${v.incarnation}`}>
                              {STATUS_MARK[v.status]}{v.incarnation}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="lab-legend left">
            <span><i className="cell alive" /> alive</span>
            <span><i className="cell suspect" /> suspect</span>
            <span><i className="cell dead" /> dead</span>
            <span><i className="cell dead wrong" /> dead, but it isn't</span>
          </div>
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
          <p className="lab-small">
            Start each from a fresh run (New run, or the SWIM preset and Restore all) to compare them fairly.
          </p>
        </section>
      </div>

      <div className="lab-grid">
        <section className="lab-panel" aria-label="Timeline">
          <h2>Timeline</h2>
          <p className="lab-small">
            Every probe target, delay and drop comes from the seed, so rewinding replays the run to
            the chosen tick and drops any action after it.
          </p>
          <input className="scrub" type="range" min={0} max={cluster.now} value={cluster.now}
            onChange={(e) => { setPlaying(false); rewind(Number(e.target.value)); }} aria-label="Rewind to tick" />
          <p className="lab-small mono">seed {seed} · {cluster.actions.length} actions · {cluster.verdicts.length} death verdicts</p>
        </section>

        <section className="lab-panel" aria-label="Events">
          <h2>Events</h2>
          <ul className="feed">
            {feed.map((f, i) => (
              <li key={i} className={f.bad ? 'bad' : ''}>
                <span className="mono lab-small">t{f.tick}</span> {f.text}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function since(from: number, at: number | undefined): string {
  return at === undefined ? '…' : `+${at - from}`;
}

function describe(a: GossipAction): string {
  switch (a.kind) {
    case 'crash': return `N${a.node} crashed`;
    case 'restart': return `N${a.node} restarted`;
    case 'lag': return a.extra > 0 ? `N${a.node} slowed by ${a.extra} ticks` : `N${a.node} back to normal speed`;
    case 'partition': return `partition ${a.groups.map((g) => g.map((id) => `N${id}`).join(' ')).join(' | ')}`;
    case 'heal': return 'network healed';
    case 'drop-rate': return `message loss ${Math.round(a.rate * 100)}%`;
    case 'config': return `set ${Object.entries(a.config).map(([k, v]) => `${k}=${v}`).join(', ')}`;
  }
}
