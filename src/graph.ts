import type { SimulationNodeDatum } from "d3-force";
import { nameKey } from "./name-key";
import type { Noise } from "./noise-index";
import { Physics } from "./physics";

type NodeState = "idle" | "loading" | "expanded" | "empty" | "missing";

export interface Node extends SimulationNodeDatum {
  key: string;
  name: string;
  artistId?: number;
  state: NodeState;
  noise?: Noise;
  color: string;
  r: number;
  appear: number;
  focus: number;
  spin: number;
}

export interface Link {
  source: Node;
  target: Node;
  weight: number;
  appear: number;
}

const neutral = "#85858b";

export class Graph {
  nodes: Node[] = [];
  links: Link[] = [];

  private byKey = new Map<string, Node>();
  private byId = new Map<number, Node>();
  neighbors = new Map<Node, Set<Node>>();

  // where node colors come from, like the everynoise artist index
  constructor(private lookup: (artistId: number | undefined, name: string) => Noise | undefined) {}

  physics = new Physics(this);

  degree(node: Node) {
    return this.neighbors.get(node)?.size ?? 0;
  }

  // the nearest node to a point, within a radius
  nearest(x: number, y: number, radius: number) {
    let found: Node | undefined;
    let best = radius * radius;

    for (const node of this.nodes) {
      const d = (node.x! - x) ** 2 + (node.y! - y) ** 2;
      if (d < best) [found, best] = [node, d];
    }

    return found;
  }

  get(key: string) {
    return this.byKey.get(key);
  }

  find(artistId: number | undefined, name: string) {
    return (artistId && this.byId.get(artistId)) || this.byKey.get(nameKey(name));
  }

  // reuses an existing node when the artist is already on the canvas
  addNode(artist: { name: string; artistId?: number; noise?: Noise }, x: number, y: number, vx = 0, vy = 0) {
    const existing = this.find(artist.artistId, artist.name);

    if (existing) {
      if (!existing.artistId && artist.artistId) this.setId(existing, artist.artistId);
      return existing;
    }

    const node: Node = {
      // the node's place in the worker's physics
      index: this.nodes.length,
      key: nameKey(artist.name),
      name: artist.name,
      artistId: artist.artistId,
      state: "idle",
      noise: artist.noise,
      color: neutral,
      x,
      y,
      vx,
      vy,
      r: 0,
      appear: 0,
      focus: 1,
      spin: Math.random() * Math.PI * 2,
    };

    this.nodes.push(node);
    this.byKey.set(node.key, node);
    if (node.artistId) this.byId.set(node.artistId, node);
    this.neighbors.set(node, new Set());
    this.paint(node);

    return node;
  }

  setId(node: Node, artistId: number) {
    node.artistId = artistId;
    this.byId.set(artistId, node);
    this.paint(node);
  }

  // new ones bloom out of the parent in a ring. ones already on the canvas get a link that pulls them together
  grow(parent: Node, others: { name: string; artistId?: number; noise?: Noise; weight: number }[]) {
    const offset = Math.random() * Math.PI * 2;

    others.forEach((other, i) => {
      const angle = offset + (i / others.length) * Math.PI * 2;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const node = this.addNode(other, parent.x! + cos * 14, parent.y! + sin * 14, cos * 9, sin * 9);
      this.addLink(parent, node, other.weight);
    });

    this.commit(0.9);
  }

  addLink(a: Node, b: Node, weight: number) {
    if (a === b || this.neighbors.get(a)!.has(b)) return;

    this.links.push({ source: a, target: b, weight, appear: 0 });
    this.neighbors.get(a)!.add(b);
    this.neighbors.get(b)!.add(a);
  }

  // strongest first, so a big web can draw the ones that matter most and stop
  linksByWeight: Link[] = [];

  commit(energy = 0.7) {
    this.linksByWeight = [...this.links].sort((a, b) => b.weight - a.weight);
    this.physics.commit(energy);
  }

  // the fewest hops from one node to another, both ends included. undefined when the web does not connect them yet.
  // via nodes have to be somewhere on the path in any order, avoid nodes nowhere at all
  pathBetween(
    from: Node,
    to: Node,
    { via = [], avoid = [] }: { via?: Node[]; avoid?: Node[] } = {},
  ) {
    const blocked = new Set(avoid);

    // an end already counts as passed through. the order of the rest is picked by the table below,
    // so cap their count before the subset table gets too big for a field update
    const stops = [...new Set(via)].filter((node) => node !== from && node !== to);
    if (stops.length > maxStops) return;

    const start = this.walk(from, blocked);
    if (!stops.length) return pathTo(start.parent, from, to);

    // one search per possible leg start, so the best order of the via nodes is cheap to pick
    const searches = [start, ...stops.map((stop) => this.walk(stop, blocked))];
    const terminals = [from, ...stops, to];
    const last = stops.length + 1;
    const full = (1 << stops.length) - 1;
    const distance = (a: number, b: number) => searches[a].distance.get(terminals[b]) ?? Infinity;

    // dp[mask][i] is the fewest hops from the start to via i, having passed the via nodes in mask
    const dp = Array.from({ length: full + 1 }, () => new Array<number>(stops.length).fill(Infinity));
    const previous = Array.from({ length: full + 1 }, () => new Array<number>(stops.length).fill(-1));

    for (let i = 0; i < stops.length; i++) dp[1 << i][i] = distance(0, i + 1);

    for (let mask = 1; mask <= full; mask++) {
      for (let i = 0; i < stops.length; i++) {
        if (!(mask & (1 << i)) || dp[mask][i] === Infinity) continue;

        for (let j = 0; j < stops.length; j++) {
          if (mask & (1 << j)) continue;

          const next = mask | (1 << j);
          const candidate = dp[mask][i] + distance(i + 1, j + 1);
          if (candidate >= dp[next][j]) continue;

          dp[next][j] = candidate;
          previous[next][j] = i;
        }
      }
    }

    let best = Infinity;
    let lastStop = -1;

    for (let i = 0; i < stops.length; i++) {
      const candidate = dp[full][i] + distance(i + 1, last);
      if (candidate >= best) continue;

      best = candidate;
      lastStop = i;
    }

    if (lastStop < 0) return;

    // walk the table backwards to the order the via nodes are visited in
    const order: number[] = [];
    let mask = full;

    while (mask) {
      order.unshift(lastStop);
      const prev = previous[mask][lastStop];
      mask ^= 1 << lastStop;
      lastStop = prev;
    }

    // then stitch the shortest path for each leg together
    const route = [0, ...order.map((stop) => stop + 1), last];
    const path: Node[] = [];

    for (let i = 0; i < route.length - 1; i++) {
      const leg = pathTo(searches[route[i]].parent, terminals[route[i]], terminals[route[i + 1]]);
      if (!leg) return;

      path.push(...(path.at(-1) === leg[0] ? leg.slice(1) : leg));
    }

    return path;
  }

  // breadth first from one node, through everything not avoided
  private walk(from: Node, blocked: Set<Node>) {
    const parent = new Map<Node, Node | undefined>([[from, undefined]]);
    const distance = new Map<Node, number>([[from, 0]]);
    const queue = [from];

    for (let i = 0; i < queue.length; i++) {
      const node = queue[i];

      for (const next of this.neighbors.get(node)!) {
        if (blocked.has(next) || parent.has(next)) continue;

        parent.set(next, node);
        distance.set(next, distance.get(node)! + 1);
        queue.push(next);
      }
    }

    return { parent, distance };
  }

  private paint(node: Node) {
    node.noise ??= this.lookup(node.artistId, node.name);
    node.color = node.noise?.color ?? neutral;
  }

  recolor() {
    this.nodes.forEach((node) => this.paint(node));
  }
}


// follows parent pointers back from the end to the start
function pathTo(parent: Map<Node, Node | undefined>, from: Node, to: Node) {
  if (!parent.has(to)) return;

  const path = [to];
  while (path[0] !== from) path.unshift(parent.get(path[0])!);
  return path;
}

export const maxStops = 16;

export function targetRadius(node: Node, graph: Graph) {
  const degree = graph.degree(node);
  const base = node.state === "expanded" ? 11 : 6;
  return base + Math.sqrt(degree) * 1.8;
}
