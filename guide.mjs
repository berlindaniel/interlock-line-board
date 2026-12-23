// The Guide tab's text, read into blocks for app.mjs to draw. No DOM here. The text comes from a
// comment only the line writes (scripts/line/guide.mts), and still nothing in it reaches the page
// as markup: a construct this does not know stays the characters it is.

const DOCS = 'https://github.com/berlindaniel/datagolf/blob/main/docs/guide/';

/** A link the guide may carry: one inside this repo on GitHub, or a doc named relative to it. */
export function guideHref(to) {
  try {
    const url = new URL(to, DOCS);
    return url.href.startsWith('https://github.com/berlindaniel/datagolf/') ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** One line of text as runs: plain, `code`, **strong** or a link. */
export function runs(text) {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    const href = m[4] ? guideHref(m[4]) : undefined;
    if (m[4] && !href) continue;
    if (m.index > from) out.push({ text: text.slice(from, m.index) });
    if (m[1]) out.push({ kind: 'code', text: m[1] });
    else if (m[2]) out.push({ kind: 'strong', runs: runs(m[2]) });
    else out.push({ kind: 'link', text: m[3], href });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}

export const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const cells = (row) =>
  row
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => runs(c.trim()));

/** The guide's sections, each with its blocks; a `###` heading opens a topic inside its section. */
export function parseGuide(text) {
  const lines = String(text ?? '').split('\n');
  const guide = { title: '', sections: [] };
  let blocks = [];
  let i = 0;
  const take = (ok) => {
    const got = [];
    while (i < lines.length && ok(lines[i])) got.push(lines[i++]);
    return got;
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) i++;
    else if (line.startsWith('```')) {
      i++;
      const code = take((l) => !l.startsWith('```')).join('\n');
      i++;
      const flow = line.startsWith('```mermaid') ? parseFlow(code) : undefined;
      blocks.push(flow ? { kind: 'flow', flow } : { kind: 'code', text: code });
    } else if (line.startsWith('# ')) {
      guide.title = line.slice(2).trim();
      i++;
    } else if (line.startsWith('## ')) {
      const title = line.slice(3).trim();
      blocks = [];
      guide.sections.push({ id: slug(title), title, blocks });
      i++;
    } else if (line.startsWith('### ')) {
      const topic = { kind: 'topic', title: line.slice(4).trim(), blocks: [] };
      guide.sections.at(-1)?.blocks.push(topic);
      blocks = topic.blocks;
      i++;
    } else if (line.startsWith('|')) {
      const [head, , ...rows] = take((l) => l.startsWith('|'));
      blocks.push({ kind: 'table', head: cells(head), rows: rows.map(cells) });
    } else if (line.startsWith('- ')) {
      const items = take((l) => l.startsWith('- '));
      blocks.push({ kind: 'list', items: items.map((l) => runs(l.slice(2))) });
    } else {
      const words = take((l) => l.trim() && !/^(```|#{1,3} |\||- )/.test(l));
      // A line that looks like a block but is none is still text, so the read always moves on.
      if (!words.length) words.push(lines[i++]);
      blocks.push({ kind: 'text', runs: runs(words.join(' ')) });
    }
  }
  return guide;
}

/**
 * The one flowchart: lanes (`subgraph`) of boxes, a solid way through and dotted ways back. Each
 * box stands one step past the last solid arrow into it, or under a dotted one when it has no other.
 */
export function parseFlow(code) {
  const lanes = [];
  const nodes = new Map();
  const edges = [];
  for (const raw of code.split('\n')) {
    const line = raw.trim();
    let m;
    if ((m = /^subgraph \w+\["([^"]+)"\]$/.exec(line))) lanes.push(m[1]);
    else if ((m = /^(\w+)\["([^"]+)"\]$/.exec(line)))
      nodes.set(m[1], { id: m[1], label: m[2], lane: Math.max(0, lanes.length - 1), step: 0 });
    else if ((m = /^(\w+) (-->|-\.->)(?:\|"([^"]+)"\|)? (\w+)$/.exec(line)))
      edges.push({ from: m[1], to: m[4], back: m[2] === '-.->', label: m[3] ?? '' });
  }
  if (!nodes.size || edges.some((e) => !nodes.has(e.from) || !nodes.has(e.to))) return undefined;
  const push = (some) => {
    for (let n = 0; n < nodes.size; n++) {
      for (const e of some) {
        const [a, b] = [nodes.get(e.from), nodes.get(e.to)];
        b.step = Math.max(b.step, a.step + 1);
      }
    }
  };
  push(edges.filter((e) => !e.back));
  const reached = new Set(edges.filter((e) => !e.back).flatMap((e) => [e.from, e.to]));
  push(edges.filter((e) => e.back && !reached.has(e.to)));
  return {
    lanes,
    nodes: [...nodes.values()].sort((a, b) => a.step - b.step),
    edges,
    steps: Math.max(...[...nodes.values()].map((n) => n.step)) + 1,
  };
}

/**
 * The arrows as SVG paths between boxes `{ x, y, w, h }`. `across` is a wide screen, where steps
 * run left to right; on a phone they run down, and the same corners are taken with the axes swapped.
 */
export function routes(flow, boxes, across) {
  const lane = new Map(flow.nodes.map((n) => [n.id, n.lane]));
  // Along the way the steps run, then across the lanes.
  const flip = (b) => (across ? b : { x: b.y, y: b.x, w: b.h, h: b.w });
  const at = (x, y) => (across ? [x, y] : [y, x]);
  return flow.edges.map((e) => {
    const [a, b] = [flip(boxes.get(e.from)), flip(boxes.get(e.to))];
    const [ay, by] = [a.y + a.h / 2, b.y + b.h / 2];
    const down = by > ay;
    const near = 6;
    let points;
    let label;
    if (lane.get(e.from) === lane.get(e.to)) {
      points = [at(a.x + a.w, ay), at(b.x - near, by)];
    } else if (e.back && !down) {
      // Out through the lanes first, then along.
      const x = a.x + a.w / 2 - 12;
      points = [at(x, a.y), at(x, by), at(b.x - near, by)];
      label = at((x + b.x) / 2, by);
    } else {
      const ahead = b.x > a.x;
      const x = b.x + b.w / 2 + (e.back ? 12 : 0);
      points = [
        at(ahead ? a.x + a.w : a.x, ay),
        at(x, ay),
        at(x, down ? b.y - near : b.y + b.h + near),
      ];
      label = at(x + (a.x - x) / 2, ay);
    }
    const [p, q] = points.slice(-2);
    const turn = Math.round((Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI);
    return {
      d: corners(points),
      back: e.back,
      label: e.label,
      at: label ?? points[0],
      tip: [q[0], q[1], turn],
    };
  });
}

/** A path through the points with its corners rounded. */
function corners(points) {
  const n = (v) => Math.round(v * 10) / 10;
  let d = `M${n(points[0][0])} ${n(points[0][1])}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [p, c, q] = [points[i - 1], points[i], points[i + 1]];
    const step = (to) => {
      const len = Math.hypot(to[0] - c[0], to[1] - c[1]) || 1;
      const r = Math.min(10, len / 2);
      return [c[0] + ((to[0] - c[0]) * r) / len, c[1] + ((to[1] - c[1]) * r) / len];
    };
    const [from, to] = [step(p), step(q)];
    d += `L${n(from[0])} ${n(from[1])}Q${n(c[0])} ${n(c[1])} ${n(to[0])} ${n(to[1])}`;
  }
  const end = points.at(-1);
  return `${d}L${n(end[0])} ${n(end[1])}`;
}
