// A SWIM cluster on the simulated network, with faults, an action log that
// replays a run exactly, and a score of how well failures were detected.
//
// Two numbers matter for a failure detector, and they pull against each
// other. Detection time: how long after a member really crashes until every
// live member has declared it dead. Accuracy: how often a member that is up,
// and reachable, gets declared dead anyway (a false positive). Shorter
// timeouts buy the first at the cost of the second.

import { Network, type NetworkConfig } from './network.ts';
import { DEFAULT_SWIM, SwimNode, type MemberStatus, type SwimConfig, type SwimEvent, type SwimMessage } from './swim.ts';

export type GossipAction =
  | { tick: number; kind: 'crash'; node: number }
  | { tick: number; kind: 'restart'; node: number }
  | { tick: number; kind: 'lag'; node: number; extra: number }
  | { tick: number; kind: 'partition'; groups: number[][] }
  | { tick: number; kind: 'heal' }
  | { tick: number; kind: 'drop-rate'; rate: number }
  | { tick: number; kind: 'config'; config: Partial<SwimConfig> };

/** One live member declaring another dead. */
export interface DeathVerdict {
  tick: number;
  observer: number;
  member: number;
  /** The member was up and reachable from the observer: a false positive. */
  falsePositive: boolean;
  /** The member was up but cut off by a partition. */
  partitioned: boolean;
}

/** How long one real crash took to detect. */
export interface Detection {
  member: number;
  crashedAt: number;
  firstSuspectAt?: number;
  firstDeadAt?: number;
  /** Every live member that can reach it has it dead. */
  allDeadAt?: number;
  /** The member came back before everyone had noticed. */
  restartedAt?: number;
}

export interface GossipOptions {
  size?: number;
  swim?: SwimConfig;
  network?: NetworkConfig;
}

export const GOSSIP_NETWORK: NetworkConfig = { minDelay: 1, maxDelay: 2, dropRate: 0 };

export class GossipCluster {
  readonly seed: number;
  readonly network: Network<SwimMessage, SwimNode>;
  readonly actions: GossipAction[] = [];
  readonly events: SwimEvent[] = [];
  readonly verdicts: DeathVerdict[] = [];
  readonly detections: Detection[] = [];
  config: SwimConfig;
  /** Messages sent in each of the last ticks, newest last. */
  readonly traffic: number[] = [];

  constructor(seed: number, options: GossipOptions = {}) {
    this.seed = seed;
    const size = options.size ?? 8;
    this.config = { ...(options.swim ?? DEFAULT_SWIM) };
    this.network = new Network<SwimMessage, SwimNode>(
      seed,
      (id, network) => new SwimNode(id, size, network.rng, this.config, (e) => this.onEvent(e)),
      size,
      options.network ?? GOSSIP_NETWORK,
    );
  }

  static replay(
    seed: number,
    actions: readonly GossipAction[],
    until: number,
    options: GossipOptions = {},
    onStep: (cluster: GossipCluster) => void = () => {},
  ): GossipCluster {
    const cluster = new GossipCluster(seed, options);
    let next = 0;
    while (cluster.now < until) {
      while (next < actions.length && actions[next].tick <= cluster.now) cluster.apply(actions[next++]);
      cluster.step();
      onStep(cluster);
    }
    while (next < actions.length && actions[next].tick <= cluster.now) cluster.apply(actions[next++]);
    return cluster;
  }

  get now(): number {
    return this.network.now;
  }

  get nodes(): SwimNode[] {
    return this.network.nodes;
  }

  step(): void {
    const before = this.network.sent;
    this.network.step();
    this.traffic.push(this.network.sent - before);
    if (this.traffic.length > 120) this.traffic.shift();
    this.trackDetections();
  }

  apply(action: GossipAction): void {
    switch (action.kind) {
      case 'crash': return this.crash(action.node);
      case 'restart': return this.restart(action.node);
      case 'lag': return this.setLag(action.node, action.extra);
      case 'partition': return this.partition(action.groups);
      case 'heal': return this.heal();
      case 'drop-rate': return this.setDropRate(action.rate);
      case 'config': return this.configure(action.config);
    }
  }

  private record(action: GossipAction): void {
    this.actions.push(action);
  }

  crash(node: number): void {
    if (!this.network.isUp(node)) return;
    this.record({ tick: this.now, kind: 'crash', node });
    this.network.crash(node);
    this.detections.push({ member: node, crashedAt: this.now });
  }

  restart(node: number): void {
    if (this.network.isUp(node)) return;
    this.record({ tick: this.now, kind: 'restart', node });
    this.network.restart(node);
    for (const d of this.detections) {
      if (d.member === node && d.restartedAt === undefined && d.allDeadAt === undefined) d.restartedAt = this.now;
    }
  }

  setLag(node: number, extra: number): void {
    this.record({ tick: this.now, kind: 'lag', node, extra });
    this.network.setLag(node, extra);
  }

  partition(groups: number[][]): void {
    this.record({ tick: this.now, kind: 'partition', groups });
    this.network.partition(groups);
  }

  heal(): void {
    this.record({ tick: this.now, kind: 'heal' });
    this.network.heal();
  }

  setDropRate(rate: number): void {
    this.record({ tick: this.now, kind: 'drop-rate', rate });
    this.network.config.dropRate = rate;
  }

  /** Change protocol settings on every member, live. */
  configure(config: Partial<SwimConfig>): void {
    this.record({ tick: this.now, kind: 'config', config });
    this.config = { ...this.config, ...config };
    for (const node of this.nodes) node.config = this.config;
  }

  /** How the live members see `member`: a count of each status. */
  consensus(member: number): Record<MemberStatus, number> {
    const counts: Record<MemberStatus, number> = { alive: 0, suspect: 0, dead: 0 };
    for (const node of this.nodes) {
      if (node.id === member || !this.network.isUp(node.id)) continue;
      counts[node.members[member].status] += 1;
    }
    return counts;
  }

  /** Whether every live member's view matches reality: up is alive, down is dead. */
  converged(): boolean {
    return this.nodes.every((observer) => {
      if (!this.network.isUp(observer.id)) return true;
      return this.nodes.every((m) => {
        if (m.id === observer.id) return true;
        const want = this.network.isUp(m.id) && this.network.canReach(observer.id, m.id) ? 'alive' : 'dead';
        return observer.members[m.id].status === want;
      });
    });
  }

  falsePositives(): number {
    return this.verdicts.filter((v) => v.falsePositive).length;
  }

  private onEvent(e: SwimEvent): void {
    this.events.push(e);
    if (this.events.length > 4000) this.events.splice(0, 2000);
    if (e.to === 'dead') {
      const up = this.network.isUp(e.member);
      const reachable = this.network.canReach(e.observer, e.member);
      this.verdicts.push({
        tick: e.tick,
        observer: e.observer,
        member: e.member,
        falsePositive: up && reachable,
        partitioned: up && !reachable,
      });
    }
    if (e.to === 'suspect' || e.to === 'dead') {
      for (const d of this.detections) {
        if (d.member !== e.member || d.restartedAt !== undefined) continue;
        if (e.to === 'suspect' && d.firstSuspectAt === undefined) d.firstSuspectAt = e.tick;
        if (e.to === 'dead' && d.firstDeadAt === undefined) d.firstDeadAt = e.tick;
      }
    }
  }

  private trackDetections(): void {
    for (const d of this.detections) {
      if (d.allDeadAt !== undefined || d.restartedAt !== undefined) continue;
      const everyone = this.nodes.every(
        (o) =>
          o.id === d.member ||
          !this.network.isUp(o.id) ||
          !this.network.canReach(o.id, d.member) ||
          o.members[d.member].status === 'dead',
      );
      if (everyone) d.allDeadAt = this.now;
    }
  }
}
