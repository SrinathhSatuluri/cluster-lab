# Cluster-Lab

Three in-browser distributed-systems labs, each a seeded, deterministic
simulation you can fault and replay:

| Lab | Route | What you do |
|---|---|---|
| Raft consensus | `#/raft` | Kill or partition the leader mid-write; watch election, replication and recovery tick by tick, with Raft's safety properties checked every tick. |
| Gossip & SWIM | `#/gossip` | Crash, slow down or cut off members, drop messages and retune the failure detector; see how fast crashes are caught and how often the living are declared dead. |
| Sharded KV store | `#/kv` | Run skewed traffic over a consistent-hash ring; add and remove nodes, change replication and virtual nodes, make a key go viral and try the remedies. |

```
npm install
npm run dev        # then open http://localhost:5173/#/raft, #/gossip or #/kv
```

Any lab takes a seed in its URL, such as `#/gossip?seed=7`, and its Replay
button rebuilds the run from that seed and the actions taken, and confirms
the result is identical.

## Raft consensus

- `src/sim/network.ts` is a deterministic, tick-based network. Each tick
  delivers the messages due that tick in send order, then runs every live
  node's timers. Messages take 1 to 3 ticks and may be dropped. A crashed node
  hears nothing; a partition splits nodes into groups, and a message in flight
  is lost if a partition separates its ends before it lands.
- `src/sim/raft.ts` is one Raft server, following Figure 2 of the paper:
  randomized election timeouts, RequestVote with the election restriction,
  AppendEntries with the `prevLogIndex`/`prevLogTerm` consistency check,
  truncation only at a real conflict, and a commit rule that counts replicas
  only of entries from the leader's own term. A new leader appends a no-op so
  entries left by earlier terms commit. `currentTerm`, `votedFor` and the log
  survive a restart; nothing else does.
- `src/sim/cluster.ts` runs a cluster on the network, routes client writes to
  the leader, and tracks each write as pending, committed or lost. Every write,
  crash, restart, partition and heal is recorded with its tick.
- `src/sim/checker.ts` checks the four safety properties of the Raft paper
  after every tick: Election Safety, Log Matching, Leader Completeness and
  State Machine Safety. It keeps its own history of who led each term and of
  every entry ever seen committed.
- `src/lab/RaftLab.tsx` is the simulator page.

### Deterministic replay

All randomness (delays, drops, election timeouts) comes from one seeded
generator owned by the network, and nodes never read a clock: time is the tick
number passed in. A run is therefore a pure function of its seed and its
action log. `RaftCluster.replay(seed, actions, tick)` rebuilds it exactly; the
page's Replay button does that and confirms the result is identical, and its
timeline rewinds by replaying up to the chosen tick.

### Fuzzing

`npm run fuzz -- [seeds] [first-seed]` runs one randomized scenario per seed:
600 ticks of random writes, crashes, restarts, partitions into two or three
groups, heals and 5% message loss, with the checker running every tick; then
every node restarts on a reliable network and the cluster must elect one
leader, commit a new write, and bring every node's committed log level. Like
a real Raft client, the fuzzer retries that write if it is rejected, lost, or
left with a leader that has since been deposed. A failing seed is printed and
replays exactly.

CI runs 2,000 new seeds on every push, alongside typecheck, unit tests and
build. A local run:

```
raft fuzz: 2,000 seeds from 1, 5 nodes each
  ticks simulated            2,000,000
  crashes / restarts         8,746 / 5,156
  partitions / heals         8,961 / 8,903
  leaders elected            7,346 (highest term 32)
  writes attempted           119,871
  writes committed           80,491
  writes lost, uncommitted   4,824
  safety violations          0
  liveness failures          0
  time                       11.8s
```

Lost writes are expected: a write accepted by a leader that is then cut off
from the majority never commits, and a later leader overwrites it. Raft only
promises that a committed write is never lost, and the checker enforces that.

#### Does the checker catch real bugs?

Breaking Raft on purpose and running the fuzzer:

| Bug introduced | Caught |
|---|---|
| Vote for any candidate, ignoring the election restriction | Seed 5: Leader Completeness, a new leader lacked a committed entry |
| Vote for more than one candidate in a term | Seed 5: Election Safety, two leaders in term 1 |
| Commit an earlier term's entry by counting its replicas (Figure 8) | Not caught in 80,000 seeds |

The third bug is the one Raft's no-op guards against. Because a new leader
appends a no-op from its own term and sends it in the same AppendEntries as
the older entries, an old-term entry almost never reaches a majority without
the no-op right behind it, so the unsafe commit has nothing to break. Showing
the bug would need a scripted schedule, or the no-op turned off.

## Gossip & SWIM

- `src/sim/swim.ts` is one member of a SWIM failure detector (Das, Gupta and
  Motivala, 2002). Each protocol period it probes one other member,
  round-robin over a shuffled list. With no direct ack by the probe timeout
  it asks k others to probe for it (ping-req); with no ack by the end of the
  period the target becomes suspect, and a suspect not cleared within the
  suspicion timeout is declared dead. A member that hears it is suspected
  refutes by raising its incarnation number. Membership updates ride on the
  pings, acks and ping-reqs, each sent `ceil(3 log2(n+1))` times, so there is
  no separate gossip traffic and the cost per member is flat however large
  the cluster grows.
- Two additions keep views from staying wrong forever. Plain SWIM never
  probes a member it holds dead, so a healed partition would stay split;
  here every fourth probe rechecks a dead member, in turn. And every ack
  vouches for its sender at its current incarnation: random-fault runs found
  that a prober could hold "dead" at an incarnation already refuted, after
  the refutation had stopped being gossiped, and never learn better.
- `src/sim/gossip.ts` runs eight members on the network and scores the
  detector. Every death verdict counts as a false positive if the member was
  up and reachable from the observer, and as a partition death if it was up
  but cut off, which no detector can tell from a crash. Each crash records
  when it was first suspected, first declared dead, and dead in every live
  view.
- The network gained one fault for this lab: a slow node, whose every
  message takes extra ticks. The extra delay is added after the random draw,
  so existing Raft seeds replay unchanged.

With default settings and a reliable network, 30 seeds of 2,000 ticks see no
false positives, and a crash is dead in every view 53 to 98 ticks later.
Making one member 5 ticks slower, over 20 seeds of 1,000 ticks:

| Settings | False deaths |
|---|---|
| SWIM: 3 indirect probes, 36-tick suspicion | 71 |
| No indirect probes | 2,391 |
| No suspicion | 9,716 |

With 5% message loss instead, indirect probes cut false deaths from 1,145 to
13. After random crashes, restarts, slowdowns and partitions under 5% loss,
every one of 1,000 seeds converges once the faults stop: every live member
sees every up member alive and every crashed one dead. The unit tests run 60
of those seeds.

## Sharded KV store

- `src/sim/ring.ts` is consistent hashing with virtual nodes. Each node puts
  `vnodes` points on a 32-bit ring; a key's owner is the first point
  clockwise from its hash and its replicas the next distinct nodes. Adding a
  seventh node to six moves about a seventh of the keys, all to the new
  node, where `hash mod n` moves over three quarters of them.
- `src/sim/kv.ts` puts 2,000 keys on the ring and drives them with a seeded
  client: Zipf-skewed keys, 90% reads, a read to one live replica and a
  write to all of them. Each node serves 4 requests a tick and queues up to
  40 more; past that it rejects. A key with no live replica is unavailable.
  Crashing a node keeps it on the ring, so its keys fail over to replicas;
  removing it takes it off, so its keys move, and its queue is re-routed.
- A key can go viral, taking 30% of traffic, which saturates its owner while
  the rest of the ring idles. Two remedies: spreading reads over every live
  replica, and splitting any key whose decayed share of traffic passes 4%
  into four sub-keys placed independently on the ring, which reads pick from
  and writes must all update. Every membership or vnode change records how
  many keys changed owner, and what `hash mod n` would have moved.

The default load keeps every node below capacity, so what breaks it is the
hot key, the crash or the change you make: on seed 1 a viral key gets 9% of
requests rejected with a p99 of 9 ticks queued, and spreading reads brings
that to none with a p99 of 2.

## Not modelled

In the Raft lab: log compaction and snapshots, membership changes, client sessions and
duplicate detection, and linearizable reads. Durable state survives a crash
whole; there is no torn or lost write to disk.

In the SWIM lab: joining and leaving the group (membership is the fixed eight
members), Lifeguard's local health awareness, and push-pull state sync.

In the KV lab: the data itself, so there is no consistency to violate: a
write is counted as served when its replicas accept it, and stale reads,
quorums, hinted handoff and the time it takes to copy moved keys are not
modelled.
