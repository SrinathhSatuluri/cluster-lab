// A sharded key-value store on a consistent-hash ring, under skewed load.
//
// Every tick a seeded client sends `rate` requests over a fixed key space,
// drawn from a Zipf distribution, so a few keys get most of the traffic, as
// in real workloads. Each key lives on `replication` nodes: its owner on the
// ring and the next distinct nodes clockwise. A read goes to one live
// replica, a write to every live replica. Every node serves at most
// `capacity` requests a tick, first come first served, and queues the rest
// up to `queueLimit`; past that it rejects them. A key whose replicas are
// all down is unavailable.
//
// The point is to see load, not just keys, decide what breaks: a perfectly
// balanced ring still melts one node if one key is hot. Two remedies can be
// switched on. Spreading reads sends each read to any live replica, not
// only the first. Splitting hot keys watches a decayed traffic count per
// key and, while a key's share is above a threshold, stores it as several
// sub-keys placed independently on the ring: reads pick one, and writes
// must update all of them, which is the price.

import { Rng } from './rng.ts';
import { HashRing, countMoved, modOwner } from './ring.ts';

export interface KvConfig {
  /** Requests the client sends each tick. */
  rate: number;
  /** Zipf exponent of key popularity; 0 is uniform. */
  skew: number;
  /** Fraction of requests that are reads. */
  readRatio: number;
  /** Requests one node serves per tick. */
  capacity: number;
  /** Requests one node will queue before rejecting more. */
  queueLimit: number;
  /** Copies of each key. */
  replication: number;
  /** Points each node places on the ring. */
  vnodes: number;
  /** Send each read to any live replica rather than the first. */
  spreadReads: boolean;
  /** Split keys whose share of traffic passes `hotShare` into `splitWays` sub-keys. */
  splitHot: boolean;
  splitWays: number;
  hotShare: number;
  /** A key forced to take `viralShare` of all traffic, or null. */
  viral: string | null;
  viralShare: number;
}

export const DEFAULT_KV: KvConfig = {
  rate: 12,
  skew: 0.9,
  readRatio: 0.9,
  capacity: 4,
  queueLimit: 40,
  replication: 2,
  vnodes: 16,
  spreadReads: false,
  splitHot: false,
  splitWays: 4,
  hotShare: 0.04,
  viral: null,
  viralShare: 0.3,
};

export const KEY_COUNT = 2000;
export const MAX_NODES = 10;
/** Ticks the load and latency figures are averaged over. */
export const WINDOW = 50;
const HEAT_DECAY = 0.97;

export const KEYS: readonly string[] = Array.from({ length: KEY_COUNT }, (_, i) => `k${String(i).padStart(4, '0')}`);

export type KvAction =
  | { tick: number; kind: 'add' }
  | { tick: number; kind: 'remove'; node: number }
  | { tick: number; kind: 'crash'; node: number }
  | { tick: number; kind: 'restart'; node: number }
  | { tick: number; kind: 'config'; config: Partial<KvConfig> };

interface Request {
  key: string;
  read: boolean;
  arrivedAt: number;
}

export interface KvNode {
  id: number;
  up: boolean;
  queue: Request[];
  /** Requests served in each of the last WINDOW ticks, newest last. */
  served: number[];
  rejected: number;
}

interface TickStats {
  sent: number;
  ok: number;
  rejected: number;
  unavailable: number;
  /** How long each request served this tick waited, in ticks. */
  latencies: number[];
}

export interface Rebalance {
  tick: number;
  label: string;
  moved: number;
  /** What `hash mod n` would have moved, for a change in node count. */
  modMoved?: number;
}

export interface KvEvent {
  tick: number;
  text: string;
}

/** Cumulative probabilities of a Zipf distribution over `n` ranks. */
function zipfCdf(n: number, s: number): number[] {
  const weights = Array.from({ length: n }, (_, i) => 1 / Math.pow(i + 1, s));
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  return weights.map((w) => (acc += w / total));
}

export class KvCluster {
  readonly seed: number;
  readonly rng: Rng;
  config: KvConfig;
  ring: HashRing;
  readonly nodes: KvNode[] = [];
  readonly actions: KvAction[] = [];
  readonly events: KvEvent[] = [];
  readonly rebalances: Rebalance[] = [];
  /** Keys currently split, and when each was split. */
  readonly split = new Map<string, number>();
  now = 0;

  private cdf: number[];
  /** Key popularity order: rank i is key KEYS[rankToKey[i]], so hot keys are scattered. */
  private readonly rankToKey: number[];
  private nextNodeId: number;
  private heat = new Map<string, { value: number; at: number }>();
  private totalHeat = 0;
  private window: TickStats[] = [];

  constructor(seed: number, options: { nodes?: number; config?: Partial<KvConfig> } = {}) {
    this.seed = seed;
    this.rng = new Rng(seed);
    this.config = { ...DEFAULT_KV, ...options.config };
    const count = options.nodes ?? 6;
    for (let id = 0; id < count; id++) this.nodes.push(this.newNode(id));
    this.nextNodeId = count;
    this.ring = new HashRing(this.config.vnodes, this.nodes.map((n) => n.id));
    this.cdf = zipfCdf(KEY_COUNT, this.config.skew);
    this.rankToKey = this.rng.shuffle(KEYS.map((_, i) => i));
  }

  static replay(
    seed: number,
    actions: readonly KvAction[],
    until: number,
    options: { nodes?: number; config?: Partial<KvConfig> } = {},
  ): KvCluster {
    const cluster = new KvCluster(seed, options);
    let next = 0;
    while (cluster.now < until) {
      while (next < actions.length && actions[next].tick <= cluster.now) cluster.apply(actions[next++]);
      cluster.step();
    }
    while (next < actions.length && actions[next].tick <= cluster.now) cluster.apply(actions[next++]);
    return cluster;
  }

  private newNode(id: number): KvNode {
    return { id, up: true, queue: [], served: [], rejected: 0 };
  }

  node(id: number): KvNode | undefined {
    return this.nodes.find((n) => n.id === id);
  }

  apply(action: KvAction): void {
    switch (action.kind) {
      case 'add': this.addNode(); return;
      case 'remove': return this.removeNode(action.node);
      case 'crash': return this.crash(action.node);
      case 'restart': return this.restart(action.node);
      case 'config': return this.configure(action.config);
    }
  }

  private log(text: string): void {
    this.events.push({ tick: this.now, text });
    if (this.events.length > 200) this.events.shift();
  }

  // ---- traffic ------------------------------------------------------------

  /** The key at popularity rank `rank` (0 is the most popular). */
  keyAtRank(rank: number): string {
    return KEYS[this.rankToKey[rank]];
  }

  private drawKey(): string {
    if (this.config.viral && this.rng.chance(this.config.viralShare)) return this.config.viral;
    const u = this.rng.float();
    let lo = 0;
    let hi = this.cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.cdf[mid] < u) lo = mid + 1;
      else hi = mid;
    }
    return this.keyAtRank(lo);
  }

  /** The replicas of `key`, owner first, as placed on the ring. */
  replicas(key: string): number[] {
    return this.ring.owners(key, this.config.replication);
  }

  /** Where a request for `key` lands: sub-keys for a split key, else the key. */
  placements(key: string): string[] {
    if (!this.split.has(key)) return [key];
    return Array.from({ length: this.config.splitWays }, (_, j) => `${key}~${j}`);
  }

  step(): void {
    this.now += 1;
    const stats: TickStats = { sent: 0, ok: 0, rejected: 0, unavailable: 0, latencies: [] };

    for (let i = 0; i < this.config.rate; i++) {
      const key = this.drawKey();
      const read = this.rng.chance(this.config.readRatio);
      stats.sent += 1;
      this.warm(key);
      this.route({ key, read, arrivedAt: this.now }, stats);
    }

    for (const node of this.nodes) {
      let served = 0;
      if (node.up) {
        const batch = node.queue.splice(0, this.config.capacity);
        for (const r of batch) stats.latencies.push(this.now - r.arrivedAt);
        served = batch.length;
      }
      node.served.push(served);
      if (node.served.length > WINDOW) node.served.shift();
    }

    this.window.push(stats);
    if (this.window.length > WINDOW) this.window.shift();
    this.retune();
  }

  private route(req: Request, stats: TickStats): void {
    const places = this.placements(req.key);
    if (req.read) {
      const place = places.length > 1 ? this.rng.pick(places) : places[0];
      const live = this.replicas(place).filter((id) => this.node(id)!.up);
      if (live.length === 0) {
        stats.unavailable += 1;
        return;
      }
      const target = this.config.spreadReads ? this.rng.pick(live) : live[0];
      if (this.enqueue(target, req)) stats.ok += 1;
      else stats.rejected += 1;
      return;
    }
    // A write updates every live replica of every placement.
    let reached = 0;
    let accepted = 0;
    for (const place of places) {
      for (const id of this.replicas(place)) {
        if (!this.node(id)!.up) continue;
        reached += 1;
        if (this.enqueue(id, req)) accepted += 1;
      }
    }
    if (reached === 0) stats.unavailable += 1;
    else if (accepted === 0) stats.rejected += 1;
    else stats.ok += 1;
  }

  private enqueue(id: number, req: Request): boolean {
    const node = this.node(id)!;
    if (node.queue.length >= this.config.queueLimit) {
      node.rejected += 1;
      return false;
    }
    node.queue.push(req);
    return true;
  }

  // ---- hot keys -----------------------------------------------------------

  private warm(key: string): void {
    const h = this.heat.get(key);
    const value = h ? h.value * Math.pow(HEAT_DECAY, this.now - h.at) + 1 : 1;
    this.heat.set(key, { value, at: this.now });
    this.totalHeat += 1;
  }

  /** The share of recent traffic that went to `key`. */
  heatShare(key: string): number {
    const h = this.heat.get(key);
    if (!h || this.totalHeat === 0) return 0;
    return (h.value * Math.pow(HEAT_DECAY, this.now - h.at)) / this.totalHeat;
  }

  /** The `count` keys with the most recent traffic, hottest first. */
  hottest(count: number): { key: string; share: number }[] {
    return [...this.heat.keys()]
      .map((key) => ({ key, share: this.heatShare(key) }))
      .sort((a, b) => b.share - a.share)
      .slice(0, count);
  }

  /** Decay the totals and split or merge hot keys. */
  private retune(): void {
    this.totalHeat *= HEAT_DECAY;
    if (this.now % 5 !== 0) return;
    // Forget keys gone cold, so the heat map stays small.
    for (const [key, h] of this.heat) {
      if (h.value * Math.pow(HEAT_DECAY, this.now - h.at) < 0.05) this.heat.delete(key);
    }
    if (!this.config.splitHot) return;
    for (const { key, share } of this.hottest(12)) {
      if (share >= this.config.hotShare && !this.split.has(key)) {
        this.split.set(key, this.now);
        this.log(`${key} is hot (${(share * 100).toFixed(1)}% of traffic): split ${this.config.splitWays} ways`);
      }
    }
    for (const key of [...this.split.keys()]) {
      if (this.heatShare(key) < this.config.hotShare / 2) {
        this.split.delete(key);
        this.log(`${key} cooled down: merged back`);
      }
    }
  }

  // ---- membership and faults ----------------------------------------------

  private liveIds(): number[] {
    return this.nodes.map((n) => n.id);
  }

  /** Change the ring, and report how many keys changed owner. */
  private reshape(label: string, change: () => void, compareMod: boolean): void {
    const beforeRing = new Map(KEYS.map((k) => [k, this.ring.owner(k)]));
    const beforeIds = [...this.ring.nodes()];
    change();
    const moved = countMoved(KEYS, (k) => beforeRing.get(k)!, (k) => this.ring.owner(k));
    const rebalance: Rebalance = { tick: this.now, label, moved };
    if (compareMod) {
      const afterIds = this.ring.nodes();
      rebalance.modMoved = countMoved(KEYS, (k) => modOwner(k, beforeIds), (k) => modOwner(k, afterIds));
    }
    this.rebalances.push(rebalance);
  }

  /** Add a node to the ring, returning its id, or null at the limit. */
  addNode(): number | null {
    if (this.nodes.length >= MAX_NODES) return null;
    const id = this.nextNodeId++;
    this.actions.push({ tick: this.now, kind: 'add' });
    this.nodes.push(this.newNode(id));
    this.reshape(`added N${id}`, () => this.ring.add(id), true);
    this.log(`N${id} joined the ring`);
    return id;
  }

  /** Decommission a node: take it off the ring and re-route its queue. */
  removeNode(id: number): void {
    const node = this.node(id);
    if (!node || this.nodes.length <= 1) return;
    this.actions.push({ tick: this.now, kind: 'remove', node: id });
    this.reshape(`removed N${id}`, () => this.ring.remove(id), true);
    this.nodes.splice(this.nodes.indexOf(node), 1);
    const scratch: TickStats = { sent: 0, ok: 0, rejected: 0, unavailable: 0, latencies: [] };
    for (const req of node.queue) this.route(req, scratch);
    this.log(`N${id} left the ring`);
  }

  /** Crash a node: it stays on the ring, but serves nothing, and its queue is lost. */
  crash(id: number): void {
    const node = this.node(id);
    if (!node || !node.up) return;
    this.actions.push({ tick: this.now, kind: 'crash', node: id });
    node.up = false;
    node.queue = [];
    this.log(`N${id} crashed`);
  }

  restart(id: number): void {
    const node = this.node(id);
    if (!node || node.up) return;
    this.actions.push({ tick: this.now, kind: 'restart', node: id });
    node.up = true;
    this.log(`N${id} restarted`);
  }

  configure(config: Partial<KvConfig>): void {
    this.actions.push({ tick: this.now, kind: 'config', config });
    const prev = this.config;
    this.config = { ...this.config, ...config };
    if (config.skew !== undefined && config.skew !== prev.skew) {
      this.cdf = zipfCdf(KEY_COUNT, this.config.skew);
    }
    if (config.vnodes !== undefined && config.vnodes !== prev.vnodes) {
      this.reshape(`${prev.vnodes} → ${config.vnodes} vnodes per node`, () => {
        this.ring = new HashRing(this.config.vnodes, this.liveIds());
      }, false);
    }
    if (config.splitHot === false && this.split.size > 0) {
      this.split.clear();
      this.log('stopped splitting hot keys');
    }
    if (config.viral !== undefined && config.viral !== prev.viral) {
      this.log(config.viral ? `${config.viral} went viral` : 'the viral key calmed down');
    }
  }

  // ---- figures ------------------------------------------------------------

  /** Keys each node owns as primary. */
  keysOwned(): Map<number, number> {
    const counts = new Map<number, number>(this.nodes.map((n) => [n.id, 0]));
    for (const k of KEYS) {
      const owner = this.ring.owner(k);
      counts.set(owner, (counts.get(owner) ?? 0) + 1);
    }
    return counts;
  }

  /** Keys with no live replica. */
  keysUnavailable(): number {
    let count = 0;
    for (const k of KEYS) {
      if (!this.replicas(k).some((id) => this.node(id)!.up)) count += 1;
    }
    return count;
  }

  /** Fraction of capacity each node used over the window. */
  utilization(node: KvNode): number {
    if (node.served.length === 0) return 0;
    const served = node.served.reduce((a, b) => a + b, 0);
    return served / (node.served.length * this.config.capacity);
  }

  summary() {
    const sum = (f: (s: TickStats) => number) => this.window.reduce((a, s) => a + f(s), 0);
    const sent = sum((s) => s.sent);
    const latencies = this.window.flatMap((s) => s.latencies).sort((a, b) => a - b);
    const pct = (p: number) => (latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))] : 0);
    return {
      ticks: this.window.length,
      sent,
      okRate: sent ? sum((s) => s.ok) / sent : 1,
      rejectedRate: sent ? sum((s) => s.rejected) / sent : 0,
      unavailableRate: sent ? sum((s) => s.unavailable) / sent : 0,
      p50: pct(0.5),
      p99: pct(0.99),
    };
  }
}
