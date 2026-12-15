// Consistent hashing with virtual nodes (Karger et al., 1997; as in Dynamo
// and Cassandra).
//
// Each node places `vnodes` points on a 32-bit ring. A key belongs to the
// first point clockwise from the key's own hash, and its replicas to the
// next distinct nodes after that. Adding or removing a node moves only the
// keys in the arcs it gains or loses, about 1/n of them, where `hash mod n`
// placement moves almost all of them. More virtual nodes per node make the
// arcs, and so the load, more even.

/** FNV-1a, then murmur3's finalizer to spread nearby inputs apart. */
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export interface RingPoint {
  hash: number;
  node: number;
}

export class HashRing {
  readonly vnodes: number;
  private points: RingPoint[] = [];
  private members: number[] = [];

  constructor(vnodes: number, nodes: readonly number[] = []) {
    this.vnodes = vnodes;
    for (const node of nodes) this.add(node);
  }

  nodes(): readonly number[] {
    return this.members;
  }

  ring(): readonly RingPoint[] {
    return this.points;
  }

  add(node: number): void {
    if (this.members.includes(node)) return;
    this.members = [...this.members, node].sort((a, b) => a - b);
    for (let v = 0; v < this.vnodes; v++) {
      this.points.push({ hash: hash32(`node-${node}#${v}`), node });
    }
    this.points.sort((a, b) => a.hash - b.hash || a.node - b.node);
  }

  remove(node: number): void {
    this.members = this.members.filter((n) => n !== node);
    this.points = this.points.filter((p) => p.node !== node);
  }

  /** Index of the first point at or clockwise after `hash`. */
  private successor(hash: number): number {
    let lo = 0;
    let hi = this.points.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.points[mid].hash < hash) lo = mid + 1;
      else hi = mid;
    }
    return lo === this.points.length ? 0 : lo;
  }

  /** The first `count` distinct nodes clockwise from `key`: its owner, then its replicas. */
  owners(key: string, count = 1): number[] {
    const out: number[] = [];
    if (this.points.length === 0) return out;
    const want = Math.min(count, this.members.length);
    const start = this.successor(hash32(key));
    for (let i = 0; out.length < want && i < this.points.length; i++) {
      const node = this.points[(start + i) % this.points.length].node;
      if (!out.includes(node)) out.push(node);
    }
    return out;
  }

  owner(key: string): number {
    return this.owners(key, 1)[0];
  }

  /** The fraction of the ring each node owns, as primary. */
  shares(): Map<number, number> {
    const shares = new Map<number, number>(this.members.map((n) => [n, 0]));
    const n = this.points.length;
    for (let i = 0; i < n; i++) {
      const prev = this.points[(i - 1 + n) % n].hash;
      const arc = (this.points[i].hash - prev + 2 ** 32) % 2 ** 32 || (n === 1 ? 2 ** 32 : 0);
      shares.set(this.points[i].node, shares.get(this.points[i].node)! + arc / 2 ** 32);
    }
    return shares;
  }
}

/** The naive alternative: `hash mod n` over the sorted node list. */
export function modOwner(key: string, nodes: readonly number[]): number {
  return nodes[hash32(key) % nodes.length];
}

/** How many of `keys` change primary owner between two placements. */
export function countMoved(keys: readonly string[], before: (k: string) => number, after: (k: string) => number): number {
  let moved = 0;
  for (const k of keys) if (before(k) !== after(k)) moved += 1;
  return moved;
}
