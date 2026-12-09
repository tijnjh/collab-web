// pick two nodes and trace the shortest path between them across the web
import { maxStops, type Graph, type Node } from "./graph";
import { icon } from "./icon";
import { nameKey } from "./name-key";
import { createSearch } from "./search";

interface View {
  showPath(nodes: Node[]): void;
  focusOn(node: Node): void;
  selected(): Node | undefined;
  onChange(listener: () => void): void;
}

type Constraint = "via" | "avoid";

interface ConstraintField {
  kind: Constraint;
  input: HTMLInputElement;
  chips: HTMLDivElement;
}

const labels: Record<Constraint, string> = {
  via: "must pass through",
  avoid: "avoid",
};

export function createPath(graph: Graph, web: View) {
  const panel = document.querySelector<HTMLDivElement>("#path")!;
  const toggle = document.querySelector<HTMLButtonElement>("#path-toggle")!;
  const result = document.querySelector<HTMLDivElement>("#path-result")!;
  const inputs = ["#path-from", "#path-to"].map((id) => document.querySelector<HTMLInputElement>(id)!);

  const ends: (Node | undefined)[] = [undefined, undefined];

  const chosen: Record<Constraint, Node[]> = { via: [], avoid: [] };

  const fields = (["via", "avoid"] as Constraint[]).map((kind): ConstraintField => {
    const input = document.querySelector<HTMLInputElement>(`#path-${kind}`)!;
    return { kind, input, chips: document.querySelector<HTMLDivElement>(`#path-${kind}-chips`)! };
  });

  const isOpen = () => panel.hasAttribute("data-show");

  function searchNodes(term: string, exclude = new Set<Node>()) {
    const key = nameKey(term);
    const matches = graph.nodes.filter((node) => !exclude.has(node) && node.key.includes(key));

    // exact first, then names that start with the term, then the best connected
    const rank = (node: Node) => (node.key === key ? 0 : node.key.startsWith(key) ? 1 : 2);
    return matches.sort((a, b) => rank(a) - rank(b) || graph.degree(b) - graph.degree(a)).slice(0, 8);
  }

  inputs.forEach((input, i) => {
    createSearch<Node>({
      input,
      results: input.nextElementSibling as HTMLUListElement,
      search: async (term) => searchNodes(term),
      show: (node) => ({ name: node.name, color: node.color, meta: node.noise?.genre }),
      pick: (node) => setEnd(i, node),
    });

    // emptying a field forgets that end
    input.addEventListener("input", () => {
      if (!input.value.trim() && ends[i]) setEnd(i, undefined);
    });

    // half typed text goes back to the picked name
    input.addEventListener("blur", () => (input.value = ends[i]?.name ?? ""));
  });

  for (const { kind, input } of fields) {
    createSearch<Node>({
      input,
      results: input.nextElementSibling as HTMLUListElement,
      // a node cannot be both an end and a constraint, or be both via and avoided
      search: async (term) =>
        searchNodes(term, new Set([...chosen.via, ...chosen.avoid, ...ends.filter((end) => end !== undefined)])),
      show: (node) => ({ name: node.name, color: node.color, meta: node.noise?.genre }),
      pick: (node) => {
        addConstraint(kind, node);
        input.value = "";
      },
    });

    // a constraint is a chip, so the field itself starts empty again
    input.addEventListener("blur", () => (input.value = ""));
  }

  function setEnd(i: number, node: Node | undefined) {
    ends[i] = node;
    inputs[i].value = node?.name ?? "";

    // an end is not a constraint, and a trace cannot avoid where it starts or ends
    if (node) {
      removeConstraint("via", node);
      removeConstraint("avoid", node);
    }

    trace();
  }

  function addConstraint(kind: Constraint, node: Node) {
    if (chosen[kind].includes(node)) return;

    chosen[kind].push(node);
    renderConstraints();
    trace();
  }

  function removeConstraint(kind: Constraint, node: Node) {
    const list = chosen[kind];
    const i = list.indexOf(node);
    if (i < 0) return;

    list.splice(i, 1);
    renderConstraints();
  }

  function renderConstraints() {
    for (const { kind, chips } of fields) {
      chips.replaceChildren(
        ...chosen[kind].map((node) => {
          const chip = document.createElement("span");
          chip.className = "inline-flex max-w-full items-center gap-1 border border-line bg-bg py-0.5 pr-0.5 pl-2 text-xs";

          const name = document.createElement("span");
          name.className = "truncate";
          name.textContent = node.name;

          const remove = document.createElement("button");
          remove.type = "button";
          remove.className =
            "focus-ring grid size-5 flex-none cursor-pointer place-items-center text-muted transition-colors duration-150 ease-out hover:bg-raised hover:text-ink";
          remove.setAttribute("aria-label", `remove ${node.name} from ${labels[kind]}`);
          remove.textContent = "✕";
          remove.addEventListener("click", () => {
            removeConstraint(kind, node);
            trace();
          });

          chip.append(icon(node.color), name, remove);
          return chip;
        }),
      );
    }

    const full = chosen.via.length >= maxStops;
    const via = fields.find((field) => field.kind === "via")!.input;
    via.disabled = full;
    via.placeholder = full ? `at most ${maxStops} stops` : labels.via;
  }

  function open(show: boolean) {
    panel.toggleAttribute("data-show", show);
    toggle.setAttribute("aria-pressed", String(show));

    if (!show) {
      ends.fill(undefined);
      inputs.forEach((input) => (input.value = ""));
      chosen.via.length = 0;
      chosen.avoid.length = 0;
      renderConstraints();
      trace();
      return;
    }

    // the node you were looking at is a good place to start
    const selected = web.selected();
    if (selected && !ends[0]) setEnd(0, selected);

    // on a phone the keyboard would cover the web you want to tap on
    if (matchMedia("(pointer: fine)").matches) inputs[ends[0] ? 1 : 0].focus();
  }

  toggle.addEventListener("click", () => open(!isOpen()));
  document.querySelector("#path-close")!.addEventListener("click", () => open(false));

  // the path on screen, so a web that grows only moves the camera when the path changes
  let shown = "";

  function trace() {
    const [from, to] = ends;
    const path =
      from && to ? graph.pathBetween(from, to, { via: chosen.via, avoid: chosen.avoid }) : undefined;
    const id = path?.map((node) => node.key).join("|") ?? "";

    if (id !== shown) {
      shown = id;
      web.showPath(path ?? []);
    }

    renderResult(path);
  }

  function renderResult(path: Node[] | undefined) {
    result.innerHTML = "";

    if (!path) {
      const hint = document.createElement("p");
      hint.className = "text-sm text-muted";
      hint.textContent =
        ends[0] && ends[1]
          ? chosen.via.length || chosen.avoid.length
            ? "no path matches those constraints yet. remove one, or grow more of the web"
            : "not connected yet. grow more of the web, the path shows up once they connect"
          : "search for two, or tap them on the web";
      result.append(hint);
      return;
    }

    const steps = path.length - 1;
    const count = document.createElement("p");
    count.className = "mb-2 text-sm text-soft tabular-nums";
    count.textContent = `${steps} step${steps === 1 ? "" : "s"}`;

    const list = document.createElement("ol");
    list.className = "border-b border-line";

    // a via node at a dead end makes the path go there and back
    const seen = new Set<Node>();

    for (const node of path) {
      const row = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className =
        "focus-ring flex h-9 w-full cursor-pointer items-center gap-3 border-x border-t border-line bg-bg px-3 text-left transition-colors duration-150 ease-out hover:bg-raised";

      const name = document.createElement("span");
      name.className = "truncate";
      name.textContent = node.name;

      button.append(icon(node.color), name);
      button.addEventListener("click", () => web.focusOn(node));

      const isVia = chosen.via.includes(node) && node !== ends[0] && node !== ends[1];
      const label = seen.has(node) ? "back" : isVia ? "via" : undefined;
      seen.add(node);

      if (label) {
        const tag = document.createElement("span");
        tag.className = "ml-auto text-xs text-muted";
        tag.textContent = label;
        button.append(tag);
      }

      row.append(button);
      list.append(row);
    }

    result.append(count, list);
  }

  // the web grows while the panel is open, which can connect the two ends or make the path shorter
  let links = 0;

  web.onChange(() => {
    if (graph.links.length === links) return;
    links = graph.links.length;
    if (ends[0] && ends[1]) trace();
  });

  renderResult(undefined);

  return {
    // while picking, a tap on the web fills the next empty end instead of growing the node
    tap(node: Node) {
      const i = ends.findIndex((end) => !end);
      if (!isOpen() || i < 0) return false;
      setEnd(i, node);
      return true;
    },
  };
}
