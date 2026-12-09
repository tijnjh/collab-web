// the canvas both pages share: physics, camera, drag, taps, the card and the drawing
import { drag } from "d3-drag";
import { select } from "d3-selection";
import "d3-transition";
import { zoom, zoomIdentity, type ZoomTransform } from "d3-zoom";
import { icon } from "./icon";
import { targetRadius, type Graph, type Link, type Node } from "./graph";

interface Options {
  graph: Graph;
  // plural, for the count in the corner
  noun: string;
  onTap(node: Node): void;
  describe(node: Node): { status: string; link?: { href: string; text: string } };
}

export function createWebView({ graph, noun, onTap, describe }: Options) {
  const canvas = document.querySelector<HTMLCanvasElement>("#canvas")!;
  const ctx = canvas.getContext("2d")!;
  const card = document.querySelector<HTMLDivElement>("#card")!;
  const empty = document.querySelector<HTMLDivElement>("#empty")!;
  const stats = document.querySelector<HTMLSpanElement>("#stats")!;
  const toast = document.querySelector<HTMLDivElement>("#toast")!;

  let width = 0;
  let height = 0;
  let dpr = 1;

  function resize() {
    dpr = window.devicePixelRatio || 1;
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }

  resize();
  window.addEventListener("resize", resize);

  const view = select(canvas);

  // world origin starts in the middle of the screen
  const home = () => zoomIdentity.translate(width / 2, height / 2);

  let camera: ZoomTransform = home();

  const zoomer = zoom<HTMLCanvasElement, unknown>()
    .scaleExtent([0.15, 4])
    .on("zoom", ({ transform }) => (camera = transform));

  let hovered: Node | undefined;
  let selected: Node | undefined;
  let dragged: Node | undefined;

  // a traced path between two nodes, lit up over the rest of the web
  let path: Node[] = [];
  let pathNodes = new Set<Node>();
  let pathLinks = new Set<Link>();
  // how many of its steps are drawn so far, so it traces from one end to the other
  let traced = 0;
  let pathVersion = 0;

  function showPath(nodes: Node[]) {
    path = nodes;
    pathNodes = new Set(nodes);

    // a node can be on the path twice, so look at each step, not at the first place of a node
    const steps = new Map<Node, Set<Node>>();

    nodes.forEach((node, i) => {
      for (const other of [nodes[i - 1], nodes[i + 1]]) {
        if (other) (steps.get(node) ?? steps.set(node, new Set()).get(node)!).add(other);
      }
    });

    pathLinks = new Set(graph.links.filter(({ source, target }) => steps.get(source)?.has(target)));
    traced = 0;
    pathVersion++;
    if (nodes.length) fit(nodes);
  }

  const changeListeners: (() => void)[] = [];

  function nodeAt(sx: number, sy: number) {
    const [x, y] = camera.invert([sx, sy]);
    return graph.nearest(x, y, 30 / camera.k);
  }

  let toastTimer: number | undefined;

  function showToast(message: string) {
    toast.textContent = message;
    toast.toggleAttribute("data-show", true);
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.toggleAttribute("data-show", false), 2600);
  }

  function updateChrome() {
    empty.classList.toggle("opacity-0", graph.nodes.length > 0);
    stats.textContent = graph.nodes.length ? `${graph.nodes.length} ${noun} · ${graph.links.length} links` : "";
    renderCard();
    changeListeners.forEach((listener) => listener());
  }

  function renderCard() {
    const node = hovered ?? selected;

    if (!node) {
      card.toggleAttribute("data-show", false);
      return;
    }

    const { status, link } = describe(node);

    card.innerHTML = "";

    // the icon is the one place the chrome borrows a color from the web
    const title = document.createElement("div");
    title.className = "flex items-center gap-2 font-medium";
    const name = document.createElement("span");
    name.className = "truncate";
    name.textContent = node.name;
    title.append(icon(node.color), name);

    const meta = document.createElement("div");
    meta.className = "mt-1 pl-6 text-sm text-soft";
    meta.textContent = [node.noise?.genre, status].filter(Boolean).join(" · ");

    card.append(title, meta);

    if (link) {
      const anchor = document.createElement("a");
      anchor.href = link.href;
      anchor.target = "_blank";
      anchor.rel = "noreferrer";
      anchor.className =
        "focus-ring link mt-2 ml-6 inline-block text-sm text-soft hover:text-ink";
      anchor.textContent = link.text;
      card.append(anchor);
    }

    card.toggleAttribute("data-show", true);
  }

  // drag starts only on a node, so drags on the background go to zoom and pan
  view
    .call(
      // d3 adds the pointer's movement to the subject's x and y, so they start at the pointer, not at the node
      drag<HTMLCanvasElement, unknown, { node: Node; x: number; y: number } | undefined>()
        .container(canvas)
        .subject((event) => {
          const node = nodeAt(event.x, event.y);
          return node && { node, x: event.x, y: event.y };
        })
        .on("drag", (event) => {
          const { node } = event.subject!;
          dragged = node;
          graph.physics.hold(node, ...camera.invert([event.x, event.y]));
        })
        .on("end", () => {
          if (dragged) graph.physics.release(dragged);
          dragged = undefined;
        }),
    )
    .call(zoomer)
    .call(zoomer.transform, camera)
    .on("dblclick.zoom", null);

  // not "click": d3 cancels it on touch when the finger moves a pixel
  let tap: { id: number; x: number; y: number } | undefined;

  canvas.addEventListener("pointerdown", (event) => {
    // a second finger means a pinch, not a tap
    tap = event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY } : undefined;
  });

  canvas.addEventListener("pointerup", (event) => {
    const isTap = tap?.id === event.pointerId && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < 10;
    tap = undefined;
    if (!isTap) return;

    selected = nodeAt(event.clientX, event.clientY);
    if (selected) onTap(selected);
    updateChrome();
  });

  canvas.addEventListener("pointercancel", () => (tap = undefined));

  canvas.addEventListener("pointermove", (event) => {
    const node = nodeAt(event.clientX, event.clientY);
    if (node === hovered) return;
    hovered = node;
    canvas.style.cursor = node ? "pointer" : "grab";
    renderCard();
  });

  canvas.addEventListener("pointerleave", () => {
    hovered = undefined;
    renderCard();
  });

  function fit(nodes = graph.nodes) {
    if (!nodes.length) return;

    const xs = nodes.map((n) => n.x!);
    const ys = nodes.map((n) => n.y!);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];

    const k = Math.max(0.15, Math.min(1.4, (width - 120) / (maxX - minX + 80), (height - 200) / (maxY - minY + 80)));
    const fitted = home().scale(k).translate(-(minX + maxX) / 2, -(minY + maxY) / 2);
    view.transition().duration(600).call(zoomer.transform, fitted);
  }

  document.querySelector("#fit")!.addEventListener("click", () => fit());

  // selects a node and glides the camera to it
  function focusOn(node: Node) {
    selected = node;
    view.transition().duration(600).call(zoomer.translateTo, node.x!, node.y!);
    updateChrome();
  }

  // a spot for a new node: the middle of the screen, a bit off so a new web does not start inside another one
  function freeSpot(): [number, number] {
    const offset = graph.nodes.length ? 160 / camera.k : 0;
    const angle = Math.random() * Math.PI * 2;
    const [cx, cy] = camera.invert([width / 2, height / 2]);
    return [cx + Math.cos(angle) * offset, cy + Math.sin(angle) * offset];
  }

  const lerp = (from: number, to: number, t: number) => from + (to - from) * t;

  function withAlpha(hex: string, alpha: number) {
    return hex + Math.round(alpha * 255).toString(16).padStart(2, "0");
  }

  // frames since anything moved. a still web stops drawing, which matters once it has thousands of nodes
  let quietFrames = 0;
  let lastState = "";

  function frame() {
    requestAnimationFrame(frame);

    const moving = graph.physics.frame() || !!dragged;

    const focus = hovered ?? dragged;
    const state = `${camera}|${focus?.key}|${selected?.key}|${graph.nodes.length}|${graph.links.length}|${pathVersion}`;
    const loading = graph.nodes.some((node) => node.state === "loading");
    const tracing = traced < path.length - 1;
    if (tracing) traced = Math.min(path.length - 1, traced + 0.12);

    quietFrames = moving || loading || tracing || state !== lastState ? 0 : quietFrames + 1;
    lastState = state;

    // a second of frames lets the fades and growing nodes finish
    if (quietFrames > 60) return;
    const near = focus && graph.neighbors.get(focus);

    for (const node of graph.nodes) {
      node.appear = lerp(node.appear, 1, 0.08);
      node.r = lerp(node.r, targetRadius(node, graph), 0.12);
      const lit = focus
        ? node === focus || near!.has(node) || pathNodes.has(node)
        : !pathNodes.size || pathNodes.has(node);
      node.focus = lerp(node.focus, lit ? 1 : 0.18, 0.15);
      node.spin += 0.08;
    }

    draw(focus);
  }

  // above this, links are one plain stroke and only the focused ones get their colors
  const manyLinks = 1500;

  // above this, only zooming in shows every label
  const manyNodes = 300;

  // the part of the world on screen, with a margin so nothing pops at the edge
  let view0 = [0, 0];
  let view1 = [0, 0];

  const onScreen = (node: Node) =>
    node.x! > view0[0] && node.x! < view1[0] && node.y! > view0[1] && node.y! < view1[1];

  function draw(focus: Node | undefined) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ctx.translate(camera.x, camera.y);
    ctx.scale(camera.k, camera.k);

    const margin = 60;
    view0 = camera.invert([-margin, -margin]);
    view1 = camera.invert([width + margin, height + margin]);

    if (graph.links.length > manyLinks) {
      drawPlainLinks(focus);
    } else {
      for (const link of graph.links) if (!pathLinks.has(link)) drawLink(link, focus);
    }

    drawPath();

    for (const node of graph.nodes) if (onScreen(node)) drawNode(node);
    for (const node of graph.nodes) if (onScreen(node)) drawLabel(node, focus);
  }

  // a frame draws at most this many links, strongest first. zoomed in, fewer links are on screen and all of them fit.
  // 3000 takes about 30ms without a GPU
  const linkBudget = 3000;

  // one path with thousands of crossing lines rasterizes much slower than many small paths
  const linksPerPath = 100;

  function drawPlainLinks(focus: Node | undefined) {
    ctx.strokeStyle = `rgba(161,161,166,${focus || path.length ? 0.05 : 0.14})`;
    ctx.lineWidth = 1 / camera.k;
    ctx.beginPath();

    let drawn = 0;

    for (const link of graph.linksByWeight) {
      const { source: a, target: b } = link;
      if (a === focus || b === focus || pathLinks.has(link) || !(onScreen(a) || onScreen(b))) continue;

      ctx.moveTo(a.x!, a.y!);
      ctx.lineTo(b.x!, b.y!);

      if (++drawn === linkBudget) break;

      if (drawn % linksPerPath === 0) {
        ctx.stroke();
        ctx.beginPath();
      }
    }

    ctx.stroke();

    if (!focus) return;

    for (const link of graph.links) {
      if ((link.source === focus || link.target === focus) && !pathLinks.has(link)) drawLink(link, focus);
    }
  }

  // a slight bend reads as more organic than a ruler line
  const bend = 0.08;

  function control(a: Node, b: Node): [number, number] {
    const dx = b.x! - a.x!;
    const dy = b.y! - a.y!;
    return [(a.x! + b.x!) / 2 - dy * bend, (a.y! + b.y!) / 2 + dx * bend];
  }

  // thick and in full color, with a soft glow, so it reads at any zoom
  function drawPath() {
    const width = Math.max(3, 2.5 / camera.k);
    ctx.lineCap = "round";

    for (let i = 0; i < Math.ceil(traced); i++) {
      const a = path[i];
      const b = path[i + 1];
      const t = Math.min(1, traced - i);

      // the first part of the curve, up to t, for the step that is tracing now
      const [cx, cy] = control(a, b);
      const qx = lerp(a.x!, cx, t);
      const qy = lerp(a.y!, cy, t);
      const ex = lerp(qx, lerp(cx, b.x!, t), t);
      const ey = lerp(qy, lerp(cy, b.y!, t), t);

      ctx.beginPath();
      ctx.moveTo(a.x!, a.y!);
      ctx.quadraticCurveTo(qx, qy, ex, ey);

      ctx.strokeStyle = "rgba(255,255,255,0.14)";
      ctx.lineWidth = width + 8 / camera.k;
      ctx.stroke();

      const gradient = ctx.createLinearGradient(a.x!, a.y!, b.x!, b.y!);
      gradient.addColorStop(0, a.color);
      gradient.addColorStop(1, b.color);
      ctx.strokeStyle = gradient;
      ctx.lineWidth = width;
      ctx.stroke();
    }

    ctx.lineCap = "butt";
  }

  function drawLink(link: Link, focus: Node | undefined) {
    link.appear = lerp(link.appear, 1, 0.06);

    const { source: a, target: b } = link;
    const lit = focus && (a === focus || b === focus);
    const alpha = (lit ? 0.75 : 0.22) * link.appear * Math.min(a.focus, b.focus) ** (lit ? 0 : 1);

    const gradient = ctx.createLinearGradient(a.x!, a.y!, b.x!, b.y!);
    gradient.addColorStop(0, withAlpha(a.color, alpha));
    gradient.addColorStop(1, withAlpha(b.color, alpha));

    ctx.beginPath();
    ctx.moveTo(a.x!, a.y!);
    ctx.quadraticCurveTo(...control(a, b), b.x!, b.y!);
    ctx.strokeStyle = gradient;
    ctx.lineWidth = (0.8 + Math.log2(1 + link.weight) * 0.7) * (lit ? 1.4 : 1);
    ctx.stroke();
  }

  function drawNode(node: Node) {
    const r = node.r * node.appear;
    if (r <= 0.1) return;

    const x = node.x!;
    const y = node.y!;
    const alpha = node.focus;

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);

    if (node.state === "expanded") {
      ctx.fillStyle = withAlpha(node.color, alpha);
      ctx.fill();
    } else {
      ctx.fillStyle = withAlpha(node.color, (node.state === "idle" || node.state === "loading" ? 0.3 : 0.12) * alpha);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = withAlpha(node.color, (node.state === "missing" ? 0.4 : 0.9) * alpha);
      ctx.setLineDash(node.state === "missing" || node.state === "empty" ? [2, 3] : []);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (node.state === "loading") {
      ctx.beginPath();
      ctx.arc(x, y, r + 4, node.spin, node.spin + Math.PI * 1.2);
      ctx.strokeStyle = withAlpha(node.color, 0.9);
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.stroke();
    }

    if (node === selected || node === path[0] || node === path.at(-1)) {
      ctx.beginPath();
      ctx.arc(x, y, r + 3.5, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  function drawLabel(node: Node, focus: Node | undefined) {
    const important =
      node === focus || node === selected || pathNodes.has(node) || (node.state === "expanded" && graph.nodes.length < manyNodes);
    const zoomedIn = camera.k > 0.75;
    const nearFocus = focus && graph.neighbors.get(focus)?.has(node);

    if (!important && !zoomedIn && !nearFocus) return;

    // labels stay the same size on screen
    const size = (important ? 13 : 11) / camera.k;
    ctx.font = `${important ? 500 : 400} ${size}px "Geist Mono Variable", ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";

    const alpha = node.focus * node.appear * (important ? 1 : 0.75);
    const y = node.y! + node.r + 5 / camera.k;

    ctx.lineWidth = 3 / camera.k;
    ctx.strokeStyle = `rgba(9,9,11,${0.85 * alpha})`;
    ctx.strokeText(node.name, node.x!, y);
    ctx.fillStyle = `rgba(237,237,237,${alpha})`;
    ctx.fillText(node.name, node.x!, y);
  }

  updateChrome();
  requestAnimationFrame(frame);

  return {
    showToast,
    updateChrome,
    fit,
    focusOn,
    freeSpot,
    showPath,
    selected: () => selected,
    onChange: (listener: () => void) => changeListeners.push(listener),
  };
}
