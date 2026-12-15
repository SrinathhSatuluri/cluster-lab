import { describe, expect, it } from 'vitest';
import { GossipCluster } from './gossip.ts';
import { Rng } from './rng.ts';
import { overrides, type MemberView } from './swim.ts';

function run(cluster: GossipCluster, ticks: number) {
  for (let i = 0; i < ticks; i++) cluster.step();
}

function snapshot(cluster: GossipCluster): string {
  return cluster.nodes
    .map((n) => `${n.incarnation}:` + n.members.map((m) => `${m.status[0]}${m.incarnation}`).join(','))
    .join('|');
}

describe('update precedence', () => {
  const view = (status: MemberView['status'], incarnation: number): MemberView => ({ status, incarnation, since: 0 });

  it('lets alive win only with a higher incarnation', () => {
    expect(overrides({ member: 1, status: 'alive', incarnation: 2 }, view('suspect', 1))).toBe(true);
    expect(overrides({ member: 1, status: 'alive', incarnation: 1 }, view('suspect', 1))).toBe(false);
    expect(overrides({ member: 1, status: 'alive', incarnation: 2 }, view('dead', 1))).toBe(true);
  });

  it('lets suspect override alive at the same incarnation, but never dead', () => {
    expect(overrides({ member: 1, status: 'suspect', incarnation: 1 }, view('alive', 1))).toBe(true);
    expect(overrides({ member: 1, status: 'suspect', incarnation: 0 }, view('alive', 1))).toBe(false);
    expect(overrides({ member: 1, status: 'suspect', incarnation: 5 }, view('dead', 1))).toBe(false);
  });

  it('lets dead override anything at the same incarnation or higher', () => {
    expect(overrides({ member: 1, status: 'dead', incarnation: 1 }, view('alive', 1))).toBe(true);
    expect(overrides({ member: 1, status: 'dead', incarnation: 1 }, view('suspect', 1))).toBe(true);
    expect(overrides({ member: 1, status: 'dead', incarnation: 0 }, view('alive', 1))).toBe(false);
  });
});

describe('SWIM failure detection', () => {
  it('never declares a healthy member dead on a reliable network', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const cluster = new GossipCluster(seed);
      run(cluster, 1500);
      expect(cluster.falsePositives(), `seed ${seed}`).toBe(0);
      expect(cluster.converged(), `seed ${seed}`).toBe(true);
    }
  });

  it('gets every live member to declare a crashed member dead', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const cluster = new GossipCluster(seed);
      run(cluster, 60);
      cluster.crash(4);
      run(cluster, 250);
      const d = cluster.detections[0];
      expect(d.firstSuspectAt, `seed ${seed}`).toBeDefined();
      expect(d.firstDeadAt!).toBeGreaterThanOrEqual(d.firstSuspectAt! + cluster.config.suspicionTimeout);
      expect(d.allDeadAt, `seed ${seed}`).toBeDefined();
      expect(cluster.converged()).toBe(true);
      expect(cluster.falsePositives()).toBe(0);
    }
  });

  it('declares dead at once, with no suspect stage, when suspicion is off', () => {
    const cluster = new GossipCluster(7);
    cluster.configure({ suspicionTimeout: 0 });
    run(cluster, 60);
    cluster.crash(2);
    run(cluster, 200);
    expect(cluster.events.some((e) => e.member === 2 && e.to === 'suspect')).toBe(false);
    expect(cluster.detections[0].allDeadAt).toBeDefined();
  });

  it('lets a suspected member refute by raising its incarnation', () => {
    const cluster = new GossipCluster(3);
    run(cluster, 60);
    cluster.setLag(1, 5);
    run(cluster, 600);
    const suspected = cluster.events.some((e) => e.member === 1 && e.to === 'suspect');
    expect(suspected).toBe(true);
    expect(cluster.nodes[1].incarnation).toBeGreaterThan(0);
    cluster.setLag(1, 0);
    run(cluster, 300);
    expect(cluster.converged()).toBe(true);
  });

  it('shows suspicion and indirect probes cutting false positives on a slow member', () => {
    const falseDeaths = (config: Parameters<GossipCluster['configure']>[0]) => {
      let total = 0;
      for (let seed = 1; seed <= 10; seed++) {
        const cluster = new GossipCluster(seed);
        cluster.configure(config);
        run(cluster, 50);
        cluster.setLag(2, 5);
        run(cluster, 800);
        total += cluster.falsePositives();
      }
      return total;
    };
    const full = falseDeaths({});
    const noSuspicion = falseDeaths({ suspicionTimeout: 0 });
    expect(full * 10).toBeLessThan(noSuspicion);
  });

  it('shows indirect probes cutting false positives under message loss', () => {
    const falseDeaths = (indirectProbes: number) => {
      let total = 0;
      for (let seed = 1; seed <= 10; seed++) {
        const cluster = new GossipCluster(seed);
        cluster.configure({ indirectProbes });
        cluster.setDropRate(0.05);
        run(cluster, 800);
        total += cluster.falsePositives();
      }
      return total;
    };
    expect(falseDeaths(3) * 10).toBeLessThan(falseDeaths(0));
  });

  it('merges a healed partition and readmits a restarted member', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const cluster = new GossipCluster(seed);
      run(cluster, 50);
      cluster.partition([[0, 1, 2], [3, 4, 5, 6, 7]]);
      run(cluster, 300);
      expect(cluster.verdicts.some((v) => v.partitioned)).toBe(true);
      cluster.heal();
      cluster.crash(6);
      run(cluster, 300);
      cluster.restart(6);
      run(cluster, 400);
      expect(cluster.converged(), `seed ${seed}`).toBe(true);
    }
  });

  it('keeps per-member traffic constant as the cluster grows', () => {
    const perMember = (size: number) => {
      const cluster = new GossipCluster(1, { size });
      run(cluster, 600);
      return cluster.network.sent / 600 / size;
    };
    const small = perMember(4);
    const large = perMember(32);
    expect(large).toBeLessThan(small * 1.5);
  });
});

describe('random faults', () => {
  it('converges once faults stop, for every seed', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const faults = new Rng(seed * 7919);
      const cluster = new GossipCluster(seed);
      cluster.setDropRate(0.05);
      for (let t = 0; t < 600; t++) {
        const roll = faults.float();
        const node = faults.int(0, cluster.nodes.length - 1);
        if (roll < 0.006) cluster.crash(node);
        else if (roll < 0.012) cluster.restart(node);
        else if (roll < 0.015) cluster.setLag(node, faults.int(0, 6));
        else if (roll < 0.017) cluster.partition([faults.shuffle([0, 1, 2, 3, 4, 5, 6, 7]).slice(0, faults.int(1, 4))]);
        else if (roll < 0.022) cluster.heal();
        cluster.step();
      }
      cluster.heal();
      cluster.setDropRate(0);
      for (const node of cluster.nodes) cluster.setLag(node.id, 0);
      run(cluster, 800);
      expect(cluster.converged(), `seed ${seed}`).toBe(true);
    }
  });
});

describe('replay', () => {
  it('rebuilds a run exactly from its seed and actions', () => {
    const cluster = new GossipCluster(11);
    run(cluster, 40);
    cluster.crash(3);
    run(cluster, 30);
    cluster.setLag(5, 4);
    cluster.configure({ indirectProbes: 1 });
    run(cluster, 50);
    cluster.partition([[0, 1]]);
    run(cluster, 40);
    cluster.heal();
    cluster.restart(3);
    run(cluster, 100);

    const replayed = GossipCluster.replay(11, cluster.actions, cluster.now);
    expect(replayed.now).toBe(cluster.now);
    expect(snapshot(replayed)).toBe(snapshot(cluster));
    expect(replayed.verdicts).toEqual(cluster.verdicts);
  });
});
