// One member of a SWIM failure detector (Das, Gupta and Motivala, 2002), with
// the suspicion mechanism and incarnation numbers of section 4.2.
//
// Every protocol period a member probes one other member, chosen round-robin
// from a shuffled list. If no ack arrives within the probe timeout it asks k
// other members to probe the target on its behalf (ping-req), and if no ack,
// direct or relayed, arrives by the end of the period the target is
// suspected. A suspect that is not cleared within the suspicion timeout is
// declared dead. A member that hears it is suspected or dead refutes it by
// raising its incarnation number and announcing itself alive.
//
// There is no separate gossip traffic: membership updates ride on pings,
// acks and ping-reqs, each update sent a bounded number of times (λ·log n),
// fewest-sent first, so news spreads like an epidemic at a constant cost per
// member.
//
// SWIM never probes a member it has declared dead, so a healed partition
// would stay split forever. As memberlist does in spirit, a member here
// spends every few probes on a member it thinks is dead, and every ping
// carries the sender's view of its target, so a live member wrongly declared
// dead hears it and refutes it.

import type { Rng } from './rng.ts';
import type { Envelope, SimNode } from './network.ts';

export type MemberStatus = 'alive' | 'suspect' | 'dead';

export interface Update {
  member: number;
  status: MemberStatus;
  incarnation: number;
}

export type SwimMessage =
  | { type: 'ping'; seq: number; updates: Update[] }
  | { type: 'ack'; seq: number; updates: Update[] }
  | { type: 'ping-req'; seq: number; target: number; updates: Update[] };

export interface SwimConfig {
  /** Ticks between the starts of two probes. */
  period: number;
  /** Ticks to wait for a direct ack before asking for help. */
  probeTimeout: number;
  /** Members asked to probe on our behalf; 0 turns indirect probes off. */
  indirectProbes: number;
  /** Ticks a member stays suspect before it is declared dead; 0 skips suspicion. */
  suspicionTimeout: number;
  /** Most updates piggybacked on one message. */
  maxPiggyback: number;
  /** λ: each update is sent ceil(λ·log2(n + 1)) times. */
  retransmitMult: number;
  /** Every this many probes, probe a member believed dead instead. 0: never. */
  deadProbeEvery: number;
}

export const DEFAULT_SWIM: SwimConfig = {
  period: 12,
  probeTimeout: 5,
  indirectProbes: 3,
  suspicionTimeout: 36,
  maxPiggyback: 6,
  retransmitMult: 3,
  deadProbeEvery: 4,
};

export interface MemberView {
  status: MemberStatus;
  incarnation: number;
  /** When this member became suspect, for the suspicion timeout. */
  since: number;
}

export interface SwimEvent {
  tick: number;
  observer: number;
  member: number;
  from: MemberStatus;
  to: MemberStatus;
  incarnation: number;
  /** Set when the observer reached this conclusion itself, not by gossip. */
  firstHand: boolean;
}

interface Probe {
  target: number;
  seq: number;
  sentAt: number;
  indirectSent: boolean;
  acked: boolean;
}

interface Relay {
  requester: number;
  requesterSeq: number;
  expires: number;
}

interface Broadcast {
  update: Update;
  sent: number;
}

/** Return whether `u` should replace `view`, by SWIM's precedence rules. */
export function overrides(u: Update, view: MemberView): boolean {
  switch (u.status) {
    case 'alive':
      return u.incarnation > view.incarnation;
    case 'suspect':
      return (
        (view.status === 'alive' && u.incarnation >= view.incarnation) ||
        (view.status === 'suspect' && u.incarnation > view.incarnation)
      );
    case 'dead':
      return view.status !== 'dead' ? u.incarnation >= view.incarnation : u.incarnation > view.incarnation;
  }
}

export class SwimNode implements SimNode<SwimMessage> {
  readonly id: number;
  private readonly size: number;
  private readonly rng: Rng;
  private readonly emit: (e: SwimEvent) => void;
  config: SwimConfig;

  // Durable: a member must never reuse an incarnation number.
  incarnation = 0;

  // Volatile.
  members: MemberView[] = [];
  probe: Probe | null = null;
  private nextProbeAt = 0;
  private order: number[] = [];
  private probesStarted = 0;
  private lastDeadProbed = -1;
  private nextSeq = 0;
  private relays = new Map<number, Relay>();
  private broadcasts: Broadcast[] = [];

  constructor(
    id: number,
    size: number,
    rng: Rng,
    config: SwimConfig = DEFAULT_SWIM,
    emit: (e: SwimEvent) => void = () => {},
  ) {
    this.id = id;
    this.size = size;
    this.rng = rng;
    this.config = config;
    this.emit = emit;
    this.reset(0);
  }

  /** How many times each update is piggybacked before it is dropped. */
  get retransmitLimit(): number {
    return Math.ceil(this.config.retransmitMult * Math.log2(this.size + 1));
  }

  /** Updates still waiting to be gossiped, fewest-sent first. */
  pendingUpdates(): readonly Update[] {
    return this.broadcasts.map((b) => b.update);
  }

  statusOf(member: number): MemberStatus {
    return member === this.id ? 'alive' : this.members[member].status;
  }

  private reset(now: number): void {
    this.members = Array.from({ length: this.size }, () => ({
      status: 'alive' as MemberStatus,
      incarnation: 0,
      since: now,
    }));
    this.members[this.id].incarnation = this.incarnation;
    this.probe = null;
    this.order = [];
    this.relays.clear();
    this.broadcasts = [];
    // Stagger first probes so members do not all probe in lockstep.
    this.nextProbeAt = now + 1 + this.rng.int(0, this.config.period - 1);
  }

  restart(now: number): void {
    // Come back with a higher incarnation, so "alive" beats any "dead" the
    // others hold about the member's previous life.
    this.incarnation += 1;
    this.reset(now);
    this.queue({ member: this.id, status: 'alive', incarnation: this.incarnation });
  }

  tick(now: number): Envelope<SwimMessage>[] {
    const out: Envelope<SwimMessage>[] = [];

    for (const [seq, relay] of this.relays) {
      if (now >= relay.expires) this.relays.delete(seq);
    }

    // Suspects that were not cleared in time are dead.
    if (this.config.suspicionTimeout > 0) {
      this.members.forEach((m, member) => {
        if (member !== this.id && m.status === 'suspect' && now >= m.since + this.config.suspicionTimeout) {
          this.setView({ member, status: 'dead', incarnation: m.incarnation }, now, true);
        }
      });
    }

    const probe = this.probe;
    if (probe && !probe.acked) {
      // No direct ack in time: ask others to probe the target for us.
      if (!probe.indirectSent && now >= probe.sentAt + this.config.probeTimeout) {
        probe.indirectSent = true;
        const helpers = this.rng
          .shuffle(this.liveMembers().filter((m) => m !== probe.target))
          .slice(0, this.config.indirectProbes);
        for (const helper of helpers) {
          out.push({ to: helper, msg: { type: 'ping-req', seq: probe.seq, target: probe.target, updates: this.piggyback() } });
        }
      }
      // No ack of any kind by the end of the period: the probe failed.
      if (now >= this.nextProbeAt) {
        const view = this.members[probe.target];
        if (view.status === 'alive') {
          const status = this.config.suspicionTimeout > 0 ? 'suspect' : 'dead';
          this.setView({ member: probe.target, status, incarnation: view.incarnation }, now, true);
        } else if (view.status === 'suspect' && this.config.suspicionTimeout === 0) {
          this.setView({ member: probe.target, status: 'dead', incarnation: view.incarnation }, now, true);
        }
      }
    }

    if (now >= this.nextProbeAt) {
      this.probe = null;
      this.nextProbeAt = now + this.config.period;
      const target = this.nextTarget();
      if (target !== null) {
        const seq = this.nextSeq++;
        this.probe = { target, seq, sentAt: now, indirectSent: false, acked: false };
        out.push({ to: target, msg: { type: 'ping', seq, updates: this.piggyback(target) } });
      }
    }

    return out;
  }

  receive(from: number, msg: SwimMessage, now: number): Envelope<SwimMessage>[] {
    for (const u of msg.updates) this.apply(u, now);

    switch (msg.type) {
      case 'ping': {
        // An ack always vouches for its sender at its current incarnation.
        // Without this, a prober holding stale news (dead at an incarnation
        // already refuted, after the refutation stopped being gossiped)
        // would never learn better: the stale news is too old to provoke a
        // fresh refutation.
        const updates = this.piggyback(from).filter((u) => u.member !== this.id);
        updates.push({ member: this.id, status: 'alive', incarnation: this.incarnation });
        return [{ to: from, msg: { type: 'ack', seq: msg.seq, updates } }];
      }

      case 'ping-req': {
        const seq = this.nextSeq++;
        this.relays.set(seq, { requester: from, requesterSeq: msg.seq, expires: now + this.config.period });
        return [{ to: msg.target, msg: { type: 'ping', seq, updates: this.piggyback(msg.target) } }];
      }

      case 'ack': {
        if (this.probe && this.probe.seq === msg.seq) {
          this.probe.acked = true;
          return [];
        }
        const relay = this.relays.get(msg.seq);
        if (relay) {
          this.relays.delete(msg.seq);
          return [{ to: relay.requester, msg: { type: 'ack', seq: relay.requesterSeq, updates: this.piggyback() } }];
        }
        return [];
      }
    }
  }

  /** Members this one believes are not dead, other than itself. */
  private liveMembers(): number[] {
    const out: number[] = [];
    this.members.forEach((m, id) => {
      if (id !== this.id && m.status !== 'dead') out.push(id);
    });
    return out;
  }

  private nextTarget(): number | null {
    this.probesStarted += 1;
    const dead = this.members
      .map((m, id) => (id !== this.id && m.status === 'dead' ? id : -1))
      .filter((id) => id >= 0);
    if (dead.length > 0 && this.config.deadProbeEvery > 0 && this.probesStarted % this.config.deadProbeEvery === 0) {
      // Take the dead in turn, so each is rechecked within a bounded time.
      const next = dead.find((id) => id > this.lastDeadProbed) ?? dead[0];
      this.lastDeadProbed = next;
      return next;
    }
    // Round-robin over a shuffled list, reshuffled each pass (SWIM 4.3), so
    // every member is probed within a bounded number of periods.
    while (this.order.length > 0) {
      const next = this.order.shift()!;
      if (this.members[next].status !== 'dead') return next;
    }
    const live = this.liveMembers();
    if (live.length === 0) return null;
    this.order = this.rng.shuffle(live);
    return this.order.shift()!;
  }

  /** Apply a gossiped update, refuting it if it slanders this member. */
  private apply(u: Update, now: number): void {
    if (u.member === this.id) {
      if (u.status !== 'alive' && u.incarnation >= this.incarnation) {
        this.incarnation = u.incarnation + 1;
        this.members[this.id].incarnation = this.incarnation;
        this.queue({ member: this.id, status: 'alive', incarnation: this.incarnation });
      }
      return;
    }
    if (overrides(u, this.members[u.member])) this.setView(u, now, false);
  }

  private setView(u: Update, now: number, firstHand: boolean): void {
    const view = this.members[u.member];
    const from = view.status;
    view.status = u.status;
    view.incarnation = u.incarnation;
    if (from !== u.status || u.status === 'suspect') view.since = now;
    if (from !== u.status) {
      this.emit({ tick: now, observer: this.id, member: u.member, from, to: u.status, incarnation: u.incarnation, firstHand });
    }
    this.queue(u);
  }

  /** Queue `u` for gossip, replacing any older news about the same member. */
  private queue(u: Update): void {
    this.broadcasts = this.broadcasts.filter((b) => b.update.member !== u.member);
    this.broadcasts.push({ update: u, sent: 0 });
  }

  /**
   * Take the updates to piggyback on one message: the least-sent first, and,
   * when the message goes to `about`, our view of that member, so a live
   * member we hold as suspect or dead learns it and can refute.
   */
  private piggyback(about?: number): Update[] {
    this.broadcasts.sort((a, b) => a.sent - b.sent);
    const chosen = this.broadcasts.slice(0, this.config.maxPiggyback);
    for (const b of chosen) b.sent += 1;
    const limit = this.retransmitLimit;
    this.broadcasts = this.broadcasts.filter((b) => b.sent < limit);
    const updates = chosen.map((b) => b.update);
    if (about !== undefined && about !== this.id) {
      const view = this.members[about];
      if (view.status !== 'alive' && !updates.some((u) => u.member === about)) {
        updates.push({ member: about, status: view.status, incarnation: view.incarnation });
      }
    }
    return updates;
  }
}
