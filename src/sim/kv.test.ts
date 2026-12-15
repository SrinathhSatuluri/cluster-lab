import { describe, expect, it } from 'vitest';
import { HashRing, countMoved, hash32, modOwner } from './ring.ts';
import { KEYS, KEY_COUNT, KvCluster, MAX_NODES } from './kv.ts';

function run(cluster: KvCluster, ticks: number) {
  for (let i = 0; i < ticks; i++) cluster.step();
}

describe('consistent hash ring', () => {
  it('hashes deterministically and spreads nearby keys apart', () => {
    expect(hash32('k0001')).toBe(hash32('k0001'));
    expect(hash32('k0001')).not.toBe(hash32('k0002'));
    const buckets = new Array(8).fill(0);
    for (const k of KEYS) buckets[hash32(k) % 8] += 1;
    for (const b of buckets) expect(b).toBeGreaterThan(KEY_COUNT / 8 / 1.4);
  });

  it('returns distinct replicas, owner first, never more than there are nodes', () => {
    const ring = new HashRing(16, [0, 1, 2, 3]);
    for (const k of KEYS.slice(0, 200)) {
      const owners = ring.owners(k, 3);
      expect(new Set(owners).size).toBe(3);
      expect(owners[0]).toBe(ring.owner(k));
    }
    expect(ring.owners('k0001', 9)).toHaveLength(4);
  });

  it('moves about 1/n of the keys when a node joins, where mod n moves most', () => {
    const before = new HashRing(64, [0, 1, 2, 3, 4, 5]);
    const after = new HashRing(64, [0, 1, 2, 3, 4, 5, 6]);
    const moved = countMoved(KEYS, (k) => before.owner(k), (k) => after.owner(k));
    expect(moved / KEY_COUNT).toBeGreaterThan(0.08);
    expect(moved / KEY_COUNT).toBeLessThan(0.22);
    // Every key that moved went to the new node.
    for (const k of KEYS) {
      if (before.owner(k) !== after.owner(k)) expect(after.owner(k)).toBe(6);
    }
    const modMoved = countMoved(KEYS, (k) => modOwner(k, [0, 1, 2, 3, 4, 5]), (k) => modOwner(k, [0, 1, 2, 3, 4, 5, 6]));
    expect(modMoved / KEY_COUNT).toBeGreaterThan(0.75);
  });

  it('evens out ownership as virtual nodes increase', () => {
    const spread = (vnodes: number) => {
      const shares = [...new HashRing(vnodes, [0, 1, 2, 3, 4, 5]).shares().values()];
      expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
      return Math.max(...shares) / Math.min(...shares);
    };
    expect(spread(128)).toBeLessThan(spread(1));
    expect(spread(128)).toBeLessThan(1.6);
  });
});

describe('sharded store', () => {
  it('serves its default load without queueing or rejecting', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const cluster = new KvCluster(seed);
      run(cluster, 300);
      const s = cluster.summary();
      expect(s.rejectedRate, `seed ${seed}`).toBe(0);
      expect(s.unavailableRate).toBe(0);
      expect(s.p99).toBeLessThanOrEqual(3);
    }
  });

  it('overloads one node when a key goes viral, and spreading reads relieves it', () => {
    const viral = new KvCluster(1, { config: { viral: 'k0042' } });
    run(viral, 300);
    const owner = viral.node(viral.replicas('k0042')[0])!;
    expect(viral.utilization(owner)).toBeGreaterThan(0.95);
    expect(viral.summary().rejectedRate).toBeGreaterThan(0.02);

    const spread = new KvCluster(1, { config: { viral: 'k0042', spreadReads: true } });
    run(spread, 300);
    expect(spread.summary().rejectedRate).toBeLessThan(viral.summary().rejectedRate / 4);
  });

  it('splits a hot key into sub-keys, and merges it when it cools', () => {
    const cluster = new KvCluster(1, { config: { viral: 'k0042', splitHot: true } });
    run(cluster, 100);
    expect(cluster.split.has('k0042')).toBe(true);
    expect(cluster.placements('k0042')).toHaveLength(cluster.config.splitWays);
    cluster.configure({ viral: null });
    run(cluster, 300);
    expect(cluster.split.has('k0042')).toBe(false);
  });

  it('loses keys only when every replica is down', () => {
    const one = new KvCluster(1, { config: { replication: 1 } });
    one.crash(2);
    expect(one.keysUnavailable()).toBe(one.keysOwned().get(2));
    run(one, 100);
    expect(one.summary().unavailableRate).toBeGreaterThan(0);

    const two = new KvCluster(1, { config: { replication: 2 } });
    two.crash(2);
    expect(two.keysUnavailable()).toBe(0);
    two.crash(3);
    const both = KEYS.filter((k) => two.replicas(k).every((id) => id === 2 || id === 3)).length;
    expect(two.keysUnavailable()).toBe(both);
  });

  it('records how many keys move on membership changes', () => {
    const cluster = new KvCluster(1);
    const id = cluster.addNode()!;
    const added = cluster.rebalances.at(-1)!;
    expect(added.moved).toBe(cluster.keysOwned().get(id));
    expect(added.modMoved!).toBeGreaterThan(added.moved * 3);
    cluster.removeNode(0);
    expect(cluster.nodes.some((n) => n.id === 0)).toBe(false);
    while (cluster.addNode() !== null);
    expect(cluster.nodes).toHaveLength(MAX_NODES);
  });

  it('re-routes a decommissioned node’s queue instead of dropping it', () => {
    const cluster = new KvCluster(1, { config: { viral: 'k0042' } });
    run(cluster, 50);
    const owner = cluster.replicas('k0042')[0];
    const queued = cluster.node(owner)!.queue.length;
    expect(queued).toBeGreaterThan(0);
    const before = cluster.nodes.reduce((a, n) => a + n.queue.length, 0);
    cluster.removeNode(owner);
    const after = cluster.nodes.reduce((a, n) => a + n.queue.length, 0);
    expect(after).toBeGreaterThan(before - queued);
  });

  it('replays a run exactly from its seed and actions', () => {
    const cluster = new KvCluster(9);
    run(cluster, 30);
    cluster.configure({ viral: 'k0100', splitHot: true });
    run(cluster, 40);
    cluster.crash(1);
    cluster.addNode();
    run(cluster, 30);
    cluster.configure({ vnodes: 64, spreadReads: true });
    cluster.restart(1);
    run(cluster, 50);

    const replayed = KvCluster.replay(9, cluster.actions, cluster.now);
    expect(replayed.summary()).toEqual(cluster.summary());
    expect(replayed.nodes.map((n) => [n.id, n.queue.length, n.served.join()])).toEqual(
      cluster.nodes.map((n) => [n.id, n.queue.length, n.served.join()]),
    );
    expect(replayed.rebalances).toEqual(cluster.rebalances);
  });
});
