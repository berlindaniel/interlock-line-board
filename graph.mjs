// The picture of the work in flight: agents joined to their card, and the card as far from its pull
// request as it has minutes left. Geometry and words only. No DOM here, so tests run it directly.

const RINGS = [15, 30, 60, 120, 240, 480];
const TARGET = 22;
const SHORT_STEPS = {
  compile: 'Plan',
  tests: 'Tests',
  build: 'Build',
  fix: 'Fix',
  revise: 'Revise',
  resolve: 'Merge main',
  sync: 'Merge main',
  review: 'Check',
  gate: 'Gate',
  publish: 'Push',
  propose: 'Pull request',
};
/** Steps a script runs, with no model behind them. */
const SCRIPTS = ['gate', 'publish', 'propose', 'sync'];

export const isScript = (agent) => SCRIPTS.includes(agent.step);
export const stepName = (step) => SHORT_STEPS[step] ?? 'Working';

export function workerName({ by, model }) {
  if (by === 'agy') return 'Gemini';
  if (by !== 'claude') return '';
  const m = /\b(opus|sonnet|haiku|fable)\b/i.exec(model ?? '');
  return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : 'Claude';
}

/** Minutes as far apart as an estimate deserves: to 1 under 10, to 5 under an hour, then to 15. */
export function spanText(minutes) {
  if (minutes < 1) return 'under 1 min';
  const step = minutes < 10 ? 1 : minutes < 58 ? 5 : 15;
  const m = Math.round(minutes / step) * step;
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

/** What is left of a card at `now`, counted down from the pulse that said so. */
export function leftOf(card, pulseAt, now) {
  if (!card.eta) return undefined;
  const gone = Math.max(0, (now - pulseAt) / 60_000);
  return {
    p50: Math.max(0, card.eta.p50 - gone),
    p80: Math.max(0, card.eta.p80 - gone),
    checksAt: card.eta.checksAt,
  };
}

export function etaText(card, pulseAt, now, clock) {
  if (card.wait) return `Waits until ${clock(card.wait.until)}`;
  if (card.over) return 'Longer than usual';
  if (!card.agents.length) return 'Between steps';
  const left = leftOf(card, pulseAt, now);
  if (!left) return 'No estimate yet';
  if (left.p80 < 1) return 'Any minute';
  if (left.p50 < 1) return `Any minute · up to ${spanText(left.p80)}`;
  const [about, most] = [spanText(left.p50), spanText(left.p80)];
  return about === most ? `About ${about}` : `About ${about} · up to ${most}`;
}

/**
 * Where everything goes. `box` is the area of the arcs in the drawing; the pull request sits at the
 * middle of its right edge. Cards fan out in the order given, so no two lines cross.
 */
export function layout(cards, box, pulseAt, now) {
  const cx = box.x + box.width - TARGET - 2;
  const cy = box.y + box.height / 2;
  const reach = box.width - TARGET - 16;
  const lefts = cards.map((c) => (c.wait || c.over ? undefined : leftOf(c, pulseAt, now)));
  const farthest = Math.max(0, ...lefts.map((l) => l?.p80 ?? 0));
  const span = RINGS.find((r) => r >= farthest && r >= 30) ?? RINGS.at(-1);
  // A square root gives the last half hour, where the cards bunch up, more room than the first.
  const near = TARGET + 14;
  const radius = (min) => near + (reach - near) * Math.sqrt(Math.min(min, span) / span);
  const half = box.height / 2 - 34;
  const widest = Math.asin(Math.min(0.94, half / reach));
  // Close to the pull request the fan narrows, so cards keep room for their labels before their angle.
  const apart = Math.min(half, (cards.length - 1) * 17);
  const at = (r, angle) => ({ x: cx - r * Math.cos(angle), y: cy + r * Math.sin(angle) });

  const rings = RINGS.filter((m) => m <= span).map((m) => {
    const r = radius(m);
    const edge = box.height / 2 - 12;
    const angle = r > edge ? Math.asin(edge / r) : Math.PI / 2;
    return { minutes: m, label: spanText(m), from: at(r, -angle), to: at(r, angle), r };
  });
  const hubs = cards.map((c, i) => {
    const left = lefts[i];
    const r = left ? radius(left.p50) : reach;
    const share = cards.length === 1 ? 0 : (2 * i) / (cards.length - 1) - 1;
    const rise = share * Math.max(r * Math.sin(widest), apart);
    const angle = Math.asin(Math.max(-1, Math.min(1, rise / r)));
    // The checks can only be ahead of the card, however long ago the pulse was.
    const checks =
      left?.checksAt !== undefined && left.checksAt < left.p50 ? left.checksAt : undefined;
    return {
      issue: c.issue,
      known: Boolean(left),
      x: cx - r * Math.cos(angle),
      y: cy + rise,
      tail: left && left.p80 > left.p50 ? at(radius(left.p80), angle) : undefined,
      checks: checks === undefined ? undefined : at(radius(checks), angle),
    };
  });
  return { target: { x: cx, y: cy, r: TARGET }, rings, hubs };
}

/** The part of a pulse that, once it changes, means the rest of the board has moved too. */
export const signature = (pulse) =>
  (pulse?.cards ?? [])
    .map((c) => `${c.issue}.${c.round}`)
    .sort()
    .join(' ');

const SETTLE_MS = 20_000;
const IDLE_MS = 5 * 60_000;
/**
 * How long until the next pulse is worth asking for: just after the line is due to write it, never
 * sooner than 45 seconds, and every 5 minutes while nothing runs.
 */
export function nextAskMs(pulse, now) {
  if (!pulse?.cards.length) return IDLE_MS;
  const due = pulse.at + pulse.everyMs + SETTLE_MS - now;
  // A pulse with nothing new is not written again, so a late one is no reason to hurry.
  return due > 0 ? Math.max(45_000, due) : pulse.everyMs;
}
