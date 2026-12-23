// The board page. Its one write is an answer to a stuck card. It draws with createElement and textContent only, so nothing from an issue or PR is markup.
import {
  PULSE_QUERY,
  STALE_MINUTES,
  parseBoard,
  parsePulse,
  queryProblem,
  queryRequest,
  replyRequest,
  tokenKindProblem,
  tokenProblem,
} from './board.mjs';
import {
  etaText,
  isScript,
  layout,
  nextAskMs,
  signature,
  spanText,
  stepName,
  workerName,
} from './graph.mjs';
import { parseGuide, routes, runs, slug } from './guide.mjs';

const KEY = 'line-board-token';
const LAST = 'line-board-last';
const DRAFTS = 'line-board-drafts';
const root = document.getElementById('root');

function read() {
  try {
    return localStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
}

function keep(token) {
  try {
    if (token) localStorage.setItem(KEY, token);
    else {
      localStorage.removeItem(KEY);
      localStorage.removeItem(LAST);
    }
  } catch {
    /* private window: the token lasts until the page closes */
  }
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function textNode(t) {
  return document.createTextNode ? document.createTextNode(t) : el('span', '', t);
}

async function call(token, req) {
  let res;
  try {
    res = await fetch(req.url, {
      method: req.method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: req.body,
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw Object.assign(new Error("Can't reach GitHub."), { offline: true });
  }
  if (res.status === 401) {
    keep('');
    throw new Error('GitHub no longer accepts this token. Sign in again.');
  }
  if (!res.ok) {
    const why = res.status === 403 ? await res.json().catch(() => null) : null;
    throw Object.assign(new Error(`GitHub answered ${res.status}.`), {
      refused: /not accessible/i.test(why?.message ?? ''),
    });
  }
  return res;
}

async function readJson(res) {
  const raw = await res.json();
  const problem = queryProblem(raw);
  if (problem) throw new Error(problem);
  return raw;
}

// ---- motion ----
// Something moves here only when something happened, or while a pointer or focus is on it.

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';

/** Where every card stands, by issue, with the section it stands in. */
function places() {
  const at = new Map();
  for (const c of root.querySelectorAll('article[data-card]')) {
    const { left, top, width } = c.getBoundingClientRect();
    const section = c.getAttribute('data-section');
    at.set(c.getAttribute('data-card'), { left, top, width, section });
  }
  return at;
}

/**
 * After a redraw, a card travels from where it stood. One that changed section goes over the others
 * and is ringed, which stays when motion is reduced. One that only changed width fades in place.
 */
function travel(before) {
  if (!before.size) return;
  for (const c of root.querySelectorAll('article[data-card]')) {
    const now = c.getBoundingClientRect();
    if (!c.animate || now.top > innerHeight || now.bottom < 0) continue;
    const was = before.get(c.getAttribute('data-card'));
    const moved = was && was.section !== c.getAttribute('data-section');
    if (moved) {
      const ring = (color) => ({ outline: `3px solid ${color}` });
      c.animate([ring('var(--accent)'), ring('transparent')], {
        duration: 1400,
        easing: 'ease-in',
      });
    }
    if (still()) continue;
    if (!was || (!moved && Math.abs(was.width - now.width) > 1)) {
      c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: EASE });
      continue;
    }
    const [x, y] = [was.left - now.left, was.top - now.top];
    if (Math.abs(x) + Math.abs(y) < 1) continue;
    const zIndex = moved ? 1 : 0;
    c.animate(
      [
        { transform: `translate(${x}px, ${y}px)`, zIndex },
        { transform: 'none', zIndex },
      ],
      { duration: 420, easing: EASE },
    );
  }
}

// ---- the head of the page ----

const ABOUT =
  'The interlock line turns approved cards into pull requests for Interlock Golf. Claude or Gemini builds each one, the other checks it, and you step in when it needs an answer or a merge.';

/** The Interlock mark. Its bars part while the page reads GitHub, and close when it has the news. */
function markOf(cls) {
  const svg = shape('svg', `mark ${cls}`, { viewBox: '0 0 100 100', 'aria-hidden': 'true' });
  const plus = shape('g', 'plus', {});
  plus.append(
    shape('rect', 'bar', { x: 30.5, y: 38, width: 39, height: 9, rx: 4.5 }),
    shape('rect', 'bar', { x: 45.5, y: 23, width: 9, height: 39, rx: 4.5 }),
  );
  svg.append(
    shape('rect', 'tile', { width: 100, height: 100, rx: 22.4 }),
    plus,
    shape('rect', 'bar minus', { x: 30.5, y: 68, width: 39, height: 9, rx: 4.5 }),
  );
  return svg;
}

function brand(cls, about = ABOUT) {
  const box = el('div', 'brand');
  const h1 = el('h1', 'wordmark', 'interlock line');
  h1.setAttribute('tabindex', '-1');
  const name = el('div', 'name');
  name.append(markOf(cls), h1);
  box.append(name);
  if (about) box.append(el('p', 'about', about));
  return box;
}

const busy = (on) => {
  for (const m of root.querySelectorAll('svg')) {
    if (/^mark\b/.test(m.getAttribute('class'))) m.setAttribute('class', on ? 'mark busy' : 'mark');
  }
};

function signIn(message) {
  shown = undefined;
  graph?.end();
  graph = undefined;
  root.replaceChildren();
  const box = el('div', 'signin');
  const input = el('input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Token');
  const go = el('button', 'go', 'Sign in');
  go.type = 'button';
  const err = el('p', 'error', message || '');
  const submit = async () => {
    const token = input.value.trim();
    if (!token) return;
    go.disabled = true;
    err.textContent = '';
    try {
      const kind = tokenKindProblem(token);
      if (kind) throw new Error(kind);
      const res = await call(token, queryRequest());
      const bad =
        tokenKindProblem(token, res.headers.get('x-oauth-scopes')) ||
        tokenProblem(res.headers.get('github-authentication-token-expiration'), Date.now());
      if (bad) throw new Error(bad);
      const now = Date.now();
      const board = parseBoard(await readJson(res), now);
      keep(token);
      remember(board, now);
      draw(board, now);
    } catch (e) {
      err.textContent = e.message;
      go.disabled = false;
    }
  };
  go.addEventListener('click', submit);
  input.addEventListener('keydown', (ev) => {
    if (ev?.key === 'Enter') submit();
  });
  box.append(brand('closing', ''), input, go, err);
  root.append(box);
}

function ageText(min) {
  if (min === null || min === undefined) return '';
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  if (min < 2880) return `${Math.floor(min / 60)}h ago`;
  return `${Math.floor(min / 1440)}d ago`;
}

function when(at) {
  return new Date(at).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function externalLink(href, label, ariaLabel, cls) {
  const a = el('a', cls, label);
  a.setAttribute('href', href);
  a.setAttribute('target', '_blank');
  a.setAttribute('rel', 'noreferrer noopener');
  a.setAttribute('aria-label', ariaLabel);
  return a;
}

function alertCard(a) {
  const card = el('article', 'card alert');
  const head = el('div', 'head');
  head.append(el('div', 'title', a.text));
  const meta = el('div', 'meta');
  meta.append(el('span', 'pill pill-attention', 'Alert'));
  head.append(meta);
  card.append(head);
  // Keep CLI flags such as --apply unbroken without wrapping mid-URL hyphens.
  const todo = el('p', 'status', 'Do · ');
  for (const part of a.todo.split(/((?<!\S)--[\w-]+(?=[\s.,;:!?)]|$))/)) {
    if (!part) continue;
    todo.append(/^--[\w-]+$/.test(part) ? el('span', 'flag', part) : textNode(part));
  }
  card.append(todo);
  return card;
}

const CHECK_TONE = { pass: 'proposed', fail: 'attention', pending: 'healing' };
const pill = (text, tone) => el('span', `pill pill-${tone ?? 'queued'}`, text);
const checkPill = (name, state) => pill(`${name} · ${state}`, CHECK_TONE[state]);

function tagRow(...tags) {
  const row = el('div', 'tags');
  row.append(...tags.filter(Boolean));
  return row;
}

function sizeText({ additions, deletions, files, visuals }) {
  return [
    additions === undefined || deletions === undefined ? '' : `+${additions}/-${deletions}`,
    files === undefined ? '' : `${files} ${files === 1 ? 'file' : 'files'}`,
    visuals === undefined ? '' : `${visuals} ${visuals === 1 ? 'visual' : 'visuals'}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function triageBlocks(t) {
  const blocks = [
    tagRow(
      t.tier && pill(t.tier),
      t.surface && pill(t.surface),
      checkPill('gate', t.gate),
      checkPill('review/check', t.review),
      t.conflicting && pill('CONFLICTING', 'attention'),
    ),
  ];
  const size = sizeText(t);
  if (size) blocks.push(el('p', 'meta-item', size));
  if (t.decisions.length) {
    const box = el('div', 'decisions');
    const list = el('ul');
    for (const d of t.decisions) list.append(el('li', '', d));
    box.append(el('h3', '', 'High-Leverage Decisions'), list);
    blocks.push(box);
  }
  return blocks;
}

function queueTags(card) {
  const blocker = ({ number, state }) =>
    state === 'closed'
      ? pill(`#${number} closed`)
      : pill(`Blocked by #${number}`, state === 'open' ? 'healing' : 'queued');
  return tagRow(
    ...(card.blockedBy ?? []).map(blocker),
    ...(card.priority ?? []).map((p) => pill(p, 'attention')),
    card.tier && pill(card.tier),
    card.surface && pill(card.surface),
  );
}

function stuckDetails(sections, key) {
  const box = el('details', 'why');
  box.setAttribute('data-key', key);
  box.append(el('summary', '', 'Details'));
  for (const s of sections) {
    if (s.heading) box.append(el('h3', '', s.heading));
    if (s.text) box.append(el('p', 'status prose', s.text));
  }
  return box;
}

function questionOf(sections) {
  const box = el('div', 'question');
  for (const s of sections) {
    if (s.heading) box.append(put(el('h3'), runs(s.heading)));
    if (s.text) box.append(put(el('p', 'status prose'), runs(s.text)));
  }
  return box;
}

// ---- answering a stuck card ----

/** How long an answer may wait before the box comes back: the line looks every 2 minutes. */
const REPLY_WAIT_MS = 10 * 60_000;
const LOOK_AGAIN_MS = 150_000;
const SETTINGS_PAGE = 'https://github.com/settings/personal-access-tokens';

/** What he has typed, by issue. Kept on the device so a redraw, a reload or a new sign-in loses none. */
const drafts = new Map();
try {
  for (const [n, text] of Object.entries(JSON.parse(localStorage.getItem(DRAFTS) || '{}'))) {
    drafts.set(Number(n), { text: String(text) });
  }
} catch {
  /* nothing kept */
}
const boxes = new Map();

function saveDrafts() {
  try {
    const kept = [...drafts].filter(([, d]) => d.text.trim()).map(([n, d]) => [n, d.text]);
    if (kept.length) localStorage.setItem(DRAFTS, JSON.stringify(Object.fromEntries(kept)));
    else localStorage.removeItem(DRAFTS);
  } catch {
    /* private window: the draft lasts until the page closes */
  }
}

/** A redraw would close a phone's keyboard, so the page does not redraw itself under his typing. */
const typing = () => [...boxes.values()].some((b) => b.input === document.activeElement);

const replyWaits = (reply) => Boolean(reply) && Date.now() - reply.at < REPLY_WAIT_MS;

function answerBox(card) {
  const n = card.number;
  if (!drafts.has(n)) drafts.set(n, { text: '' });
  const draft = drafts.get(n);
  const box = el('div', 'answer');

  const input = el('textarea');
  input.value = draft.text;
  input.setAttribute('rows', '3');
  input.setAttribute('aria-label', `Answer #${n}`);
  input.setAttribute('placeholder', 'Your answer');
  const go = el('button', 'go', 'Send');
  go.type = 'button';
  const err = el('p', 'error');
  err.setAttribute('role', 'alert');

  const sent = (row) => {
    const h = el(
      'h3',
      '',
      `Your answer · ${ageText(Math.floor((Date.now() - row.reply.at) / 60_000))}`,
    );
    h.setAttribute('tabindex', '-1');
    box.replaceChildren(h, el('p', 'status prose', row.reply.text));
    return h;
  };
  const sync = () => {
    input.readOnly = Boolean(draft.sending);
    go.disabled = Boolean(draft.sending) || !draft.text.trim();
    go.textContent = draft.sending ? 'Sending' : 'Send';
    err.replaceChildren(textNode(draft.error ?? ''));
    if (draft.refused) {
      err.append(
        textNode(' '),
        externalLink(SETTINGS_PAGE, 'Open tokens', 'Open tokens on GitHub', ''),
      );
    }
  };
  input.addEventListener('input', () => {
    draft.text = input.value;
    saveDrafts();
    sync();
  });
  input.addEventListener('keydown', (ev) => {
    if (ev?.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault();
      send(card);
    }
  });
  go.addEventListener('click', () => send(card));

  if (card.reply) sent(card);
  if (!replyWaits(card.reply)) box.append(input, go, err);
  sync();
  boxes.set(n, { input, sync, sent });
  return box;
}

async function send(card) {
  const n = card.number;
  const draft = drafts.get(n);
  if (!draft?.text.trim() || draft.sending) return;
  Object.assign(draft, { sending: true, error: '', refused: false });
  boxes.get(n)?.sync();
  try {
    // The page can be half an hour old, and an answer to a card that moved on would go unread.
    const res = await call(read(), queryRequest());
    const now = Date.now();
    const board = parseBoard(await readJson(res), now);
    const live = board.attention.find((r) => r.number === n);
    if (!live?.asks) throw new Error('This card is no longer stuck. Nothing was sent.');
    // The line takes only the latest answer, so one from another device is not posted over.
    const answered = replyWaits(live.reply) && live.reply.at !== card.reply?.at;
    if (answered || live.asks !== card.asks) {
      const error = answered ? '' : 'The question changed. Nothing was sent.';
      Object.assign(draft, { sending: false, error });
      remember(board, now);
      draw(board, now);
      boxes.get(n)?.input.focus();
      return;
    }
    const text = draft.text.trim();
    await call(read(), replyRequest(n, text));
    drafts.delete(n);
    saveDrafts();
    const row = shown?.board.attention.find((r) => r.number === n);
    if (!row) return;
    row.reply = { text, at: Date.now() };
    remember(shown.board, shown.at);
    fullAt = Date.now() + LOOK_AGAIN_MS;
    const at = boxes.get(n)?.sent(row);
    if (!typing()) at?.focus();
    if (at && !still()) {
      const rise = [
        { opacity: 0, transform: 'translateY(16px)' },
        { opacity: 1, transform: 'none' },
      ];
      for (const part of [at, at.nextSibling]) {
        part?.animate?.(rise, { duration: 320, easing: EASE });
      }
    }
  } catch (e) {
    draft.sending = false;
    if (!read()) return signIn(e.message);
    draft.refused = Boolean(e.refused);
    draft.error = e.refused
      ? 'This token can only read. Set its Issues permission to Read and write.'
      : e.message;
    boxes.get(n)?.sync();
  }
}

function workCard(card) {
  const cls = card.section === 'attention' ? 'card card-attention' : 'card';
  const elCard = el('article', cls);
  elCard.setAttribute('data-card', String(card.number));
  elCard.setAttribute('data-section', card.section);

  const head = el('div', 'head');
  head.append(el('div', 'title', `#${card.number} ${card.title}`));
  const meta = el('div', 'meta');
  meta.append(el('span', `pill pill-${card.tone}`, card.phase));
  const age = ageText(card.updatedMinutes);
  const details = [
    card.round && card.round >= 1 ? `Round ${card.round}` : '',
    age ? `Updated ${age}` : '',
  ].filter(Boolean);
  if (details.length) meta.append(el('span', 'meta-item', details.join(' · ')));
  head.append(meta);
  elCard.append(head);

  if (card.section === 'queued') {
    const tags = queueTags(card);
    if (tags.children.length) elCard.append(tags);
  }
  if (card.triage) elCard.append(...triageBlocks(card.triage));

  if (card.status) {
    elCard.append(el('p', 'status', card.status));
  }
  if (card.question?.length) elCard.append(questionOf(card.question));
  if (card.details?.length) elCard.append(stuckDetails(card.details, `why-${card.number}`));
  if (card.asks) elCard.append(answerBox(card));

  const links = el('div', 'links');
  if (card.url) {
    links.append(
      externalLink(
        card.url,
        `Issue #${card.number}`,
        `Issue #${card.number}: ${card.title}`,
        'link-btn',
      ),
    );
  }
  if (card.pr?.url) {
    const state = card.pr.draft === true ? ' · Draft' : card.pr.draft === false ? ' · Ready' : '';
    const prCls =
      card.section === 'proposed' ? 'link-btn link-pr link-pr-primary' : 'link-btn link-pr';
    links.append(
      externalLink(
        card.pr.url,
        `PR #${card.pr.number}${state}`,
        `PR #${card.pr.number}: ${card.title}`,
        prCls,
      ),
    );
  }
  if (links.children.length) elCard.append(links);
  return elCard;
}

// ---- the agents at work ----

const SVG = 'http://www.w3.org/2000/svg';
const GLIDE_MS = 700;
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function shape(tag, cls, attrs, text) {
  const e = document.createElementNS(SVG, tag);
  e.setAttribute('class', cls);
  for (const [k, v] of Object.entries(attrs)) {
    e.setAttribute(k, typeof v === 'number' ? String(Math.round(v * 10) / 10) : v);
  }
  if (text !== undefined) e.textContent = text;
  return e;
}

function agentRow(name, doing, cls) {
  const row = el('li', cls);
  row.append(name);
  if (doing) row.append(el('span', 'doing', doing));
  return row;
}

/**
 * The cards in flight that the pulse tells of, each with its agents, beside the arcs that show how
 * long each has left. One of these lives from one full load to the next.
 */
function agentGraph(rows, pulse, from, fresh) {
  const byIssue = new Map(rows.map((r) => [r.number, r]));
  const box = el('div', 'flight');
  const blocks = el('div', 'blocks');
  const arcs = el('div', 'arcs');
  const svg = shape('svg', 'graph', { 'aria-hidden': 'true' });
  box.append(blocks, arcs, svg);

  let cards = [];
  let dots = [];
  let ticking = [];
  // A redraw makes a new graph, whose cards glide on from where the last one had them.
  let hubs = from ?? new Map();
  let frame = 0;
  let gliding = hubs.size > 0;
  // A spark runs from each agent to the PR mark once for each piece of news, and while a card is lit.
  let news = fresh;
  let lit;

  const light = (issue) => {
    if (lit === issue) return;
    lit = issue;
    news = false;
    svg.setAttribute('class', svgClass());
    for (const w of svg.children) wire(w);
    for (const b of blocks.children) {
      b.setAttribute('data-lit', String(b.getAttribute('data-card') === String(lit)));
    }
  };
  const svgClass = () => `graph${news && !gliding ? ' news' : ''}${lit ? ' has-lit' : ''}`;
  const wire = (w) => {
    const n = w.getAttribute('data-issue');
    if (n) w.setAttribute('class', n === String(lit) ? 'wire lit' : 'wire');
  };
  const issueAt = (ev) =>
    Number(ev.target.closest?.('[data-issue]')?.getAttribute('data-issue')) || undefined;
  svg.addEventListener('pointerover', (ev) => light(issueAt(ev)));
  svg.addEventListener('pointerleave', () => light(undefined));
  svg.addEventListener('click', (ev) => {
    const b = [...blocks.children].find((x) => x.getAttribute('data-card') === String(issueAt(ev)));
    b?.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' });
    b?.querySelector('a')?.focus({ preventScroll: true });
  });

  const write = () => {
    for (const { node, say } of ticking) {
      const text = say();
      if (node.textContent !== text) node.textContent = text;
    }
  };

  function paint(plan, wide) {
    const { target, rings } = plan;
    const parts = [];
    for (const r of rings) {
      const [a, b] = [r.from, r.to];
      parts.push(
        shape('path', 'ring', { d: `M${a.x} ${a.y}A${r.r} ${r.r} 0 0 0 ${b.x} ${b.y}` }),
        shape('text', 'ring-label', { x: b.x, y: b.y + 4 }, r.label),
      );
    }
    for (const h of plan.hubs) {
      const card = cards.find((c) => c.issue === h.issue);
      const tone = h.known ? '' : ' unknown';
      const g = shape('g', 'wire', { 'data-issue': String(h.issue) });
      wire(g);
      const own = [];
      own.push(shape('line', `path${tone}`, { x1: h.x, y1: h.y, x2: target.x, y2: target.y }));
      if (h.tail) own.push(shape('line', 'tail', { x1: h.x, y1: h.y, x2: h.tail.x, y2: h.tail.y }));
      if (h.checks) {
        own.push(shape('circle', 'ahead', { cx: h.checks.x, cy: h.checks.y, r: 4 }));
        // A phone has no room for it beside the cards' own numbers.
        if (wide) {
          own.push(shape('text', 'ahead-label', { x: h.checks.x, y: h.checks.y + 19 }, 'Checks'));
        }
      }
      const mine = dots.filter((d) => d.issue === h.issue);
      mine.forEach((d, i) => {
        // On a phone the list is below the arcs, so a card's agents sit around it instead.
        const spread = (i - (mine.length - 1) / 2) * 11;
        const p = wide ? d.at : { x: h.x - 24, y: h.y + spread };
        const from = d.parent && wide ? d.parent.at : { x: h.x, y: h.y };
        const bend = d.parent ? p.x : (p.x + from.x) / 2;
        const way = `M${p.x} ${p.y}C${bend} ${p.y} ${d.parent ? p.x : bend} ${from.y} ${from.x} ${from.y}`;
        own.push(
          shape('path', 'edge', { d: way }),
          shape('path', 'spark', { d: way, pathLength: '100' }),
        );
        if (wide) own.push(shape('line', 'lead', { x1: d.end, y1: p.y, x2: p.x, y2: p.y }));
        const size = d.parent ? 3.5 : wide ? 6 : 4.5;
        own.push(
          d.script
            ? shape('rect', 'agent script', {
                x: p.x - size,
                y: p.y - size,
                width: size * 2,
                height: size * 2,
                rx: 2,
              })
            : shape('circle', 'agent', { cx: p.x, cy: p.y, r: size }),
        );
      });
      own.push(
        shape('circle', `hub${card?.wait ? ' waiting' : tone}`, { cx: h.x, cy: h.y, r: 8 }),
        shape(
          'text',
          wide ? 'hub-label' : 'hub-label start',
          { x: wide ? h.x : h.x - 8, y: h.y - 15 },
          `#${h.issue}`,
        ),
        shape('path', 'spark onward', {
          d: `M${h.x} ${h.y}L${target.x} ${target.y}`,
          pathLength: '100',
        }),
        shape('circle', 'hit', { cx: h.x, cy: h.y, r: 22 }),
      );
      g.append(...own);
      parts.push(g);
    }
    parts.push(
      shape('circle', 'target', { cx: target.x, cy: target.y, r: target.r }),
      shape('text', 'target-label', { x: target.x, y: target.y + 4.5 }, 'PR'),
    );
    svg.replaceChildren(...parts);
    svg.setAttribute('class', svgClass());
  }

  function place(glide) {
    const all = box.getBoundingClientRect();
    const area = arcs.getBoundingClientRect();
    if (!all.width || !cards.length) return;
    // Side by side, the arcs start to the right of the list's left edge.
    const wide = area.left > all.left + 1;
    for (const d of dots) {
      const r = d.row.getBoundingClientRect();
      const x = area.left - all.left - (d.parent ? 18 : 0);
      d.end = d.row.children[0].getBoundingClientRect().right - all.left + 10;
      d.at = { x, y: r.top - all.top + Math.min(12, r.height / 2) };
    }
    svg.setAttribute('viewBox', `0 0 ${all.width} ${all.height}`);
    const inset = wide ? 56 : 0;
    const to = layout(
      cards,
      {
        x: area.left - all.left + inset,
        y: area.top - all.top,
        width: area.width - inset,
        height: area.height,
      },
      pulse.at,
      Date.now(),
    );
    cancelAnimationFrame(frame);
    // Where each card is drawn now: a resize in the middle of a glide carries on from there.
    const from = hubs;
    const draw = (now) => {
      hubs = new Map(now.map((h) => [h.issue, h]));
      paint({ ...to, hubs: now }, wide);
    };
    gliding = (glide || gliding) && !still() && to.hubs.some((h) => from.has(h.issue));
    if (!gliding) return draw(to.hubs);
    const start = performance.now();
    const step = (t) => {
      const k = 1 - (1 - Math.min(1, Math.max(0, t - start) / GLIDE_MS)) ** 4;
      const mix = (h) => {
        const was = from.get(h.issue);
        if (!was) return h;
        return { ...h, x: was.x + (h.x - was.x) * k, y: was.y + (h.y - was.y) * k };
      };
      gliding = k < 1;
      draw(to.hubs.map(mix));
      if (gliding) frame = requestAnimationFrame(step);
    };
    step(start);
  }

  function block(card) {
    const row = byIssue.get(card.issue);
    const b = el('article', 'block');
    b.setAttribute('data-card', String(card.issue));
    b.setAttribute('data-section', 'active');
    b.addEventListener('pointerenter', () => light(card.issue));
    b.addEventListener('pointerleave', () => light(undefined));
    b.addEventListener('focusin', () => light(card.issue));
    b.addEventListener('focusout', () => light(undefined));
    const title = externalLink(
      row.url,
      `#${row.number} ${row.title}`,
      `Issue #${row.number}: ${row.title}`,
      'block-title',
    );
    const facts = el('p', 'block-facts');
    const eta = el('strong', card.wait || card.over ? 'eta late' : 'eta');
    ticking.push({ node: eta, say: () => etaText(card, pulse.at, Date.now(), clock) });
    facts.append(eta);
    if (card.wait?.reason) facts.append(el('span', '', card.wait.reason));
    if (card.round > 1) facts.append(el('span', '', `Round ${card.round}`));
    if (row.pr?.url) {
      const name = `PR #${row.pr.number}`;
      facts.append(externalLink(row.pr.url, name, `${name}: ${row.title}`, 'block-pr'));
    }
    const agents = el('ul', 'agents');
    for (const a of card.agents) {
      const name = el('span', 'who');
      name.append(el('strong', '', stepName(a.step)));
      const facts = () =>
        [
          workerName(a),
          a.plan ? `${a.plan.done} of ${a.plan.total}` : '',
          Number.isFinite(a.since) ? spanText((Date.now() - a.since) / 60_000) : '',
        ]
          .filter(Boolean)
          .join(' · ');
      const more = el('span', 'who-facts');
      ticking.push({ node: more, say: facts });
      name.append(more);
      const agentLine = agentRow(name, a.doing, 'agent-row');
      agents.append(agentLine);
      const dot = { issue: card.issue, row: agentLine, script: isScript(a) };
      dots.push(dot);
      for (const s of a.subs) {
        const sub = agentRow(el('span', 'who', s.name), s.doing, 'agent-row sub');
        agents.append(sub);
        dots.push({ issue: card.issue, row: sub, parent: dot });
      }
    }
    b.append(title, facts, agents);
    return b;
  }

  function show(next, glide) {
    pulse = next;
    cards = pulse.cards.filter((c) => byIssue.has(c.issue)).sort((a, b) => a.issue - b.issue);
    dots = [];
    ticking = [];
    const focused = document.activeElement?.getAttribute?.('href');
    const held = blocks.contains(document.activeElement);
    blocks.replaceChildren(...cards.map(block));
    arcs.style.setProperty('--cards', String(cards.length));
    write();
    if (held && focused) {
      for (const a of blocks.querySelectorAll('a'))
        if (a.getAttribute('href') === focused) a.focus();
    }
    place(glide);
  }

  show(pulse, false);
  const watch = new ResizeObserver(() => place(false));
  watch.observe(box);
  return {
    box,
    at: () => hubs,
    /** Draws it at once now that it is on the page, so no frame goes by without it. */
    settle: () => place(false),
    show: (next) => {
      news = true;
      show(next, true);
    },
    /** Time passed: the figures count down and the cards move up, with nothing asked of GitHub. */
    pass: () => {
      news = false;
      write();
      place(false);
    },
    end: () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
    },
  };
}

/** The cards the graph shows. A pulse the line stopped renewing says nothing about now. */
function inFlight(board) {
  const { pulse } = board;
  if (!pulse || Date.now() - pulse.at > STALE_MINUTES * 60_000) return [];
  const told = new Set(pulse.cards.map((c) => c.issue));
  return board.active.filter((r) => told.has(r.number));
}

let graph;
let shown;

function flightSection(rows, pulse, from, fresh) {
  const sec = el('section', 'section flying');
  sec.append(el('h2', '', `Active · ${rows.length}`));
  graph = agentGraph(rows, pulse, from, fresh);
  sec.append(graph.box);
  return sec;
}

// ---- keeping up ----

const BEAT_MS = 30_000;
const FULL_MS = 30 * 60_000;
let timer;
let askAt = Infinity;
/** When to read the whole board again: sooner when an answer should have been taken up by then. */
let fullAt = Infinity;

/** While the page is in view: figures every 30 seconds, and GitHub only when the line has news. */
function beat() {
  clearTimeout(timer);
  if (document.visibilityState === 'hidden' || !shown || onGuide()) return;
  if (Date.now() >= fullAt) return load(true);
  if (Date.now() >= askAt) return ask();
  if (graph && !typing() && !inFlight(shown.board).length)
    return draw(shown.board, shown.at, shown.offlineAt);
  graph?.pass();
  timer = setTimeout(beat, BEAT_MS);
}

async function ask() {
  const from = shown;
  askAt = Date.now() + 2 * 60_000;
  try {
    const pulse = parsePulse(await readJson(await call(read(), queryRequest(PULSE_QUERY))));
    if (shown !== from) return;
    askAt = Date.now() + nextAskMs(pulse, Date.now());
    if (
      signature(pulse) !== signature(from.board.pulse) ||
      (pulse && !inFlight(from.board).length && pulse.cards.length)
    ) {
      return load(true);
    }
    from.board.pulse = pulse;
    remember(from.board, from.at);
    if (graph && pulse) graph.show(pulse);
  } catch (e) {
    if (!read()) return signIn(e.message);
    // Out of reach for now. The figures keep counting, and a stale pulse takes itself down.
  }
  // Not a beat yet: it would redraw at once and cut the glide short.
  clearTimeout(timer);
  timer = setTimeout(beat, BEAT_MS);
}

document.addEventListener('visibilitychange', beat);

const address = () => globalThis.location?.hash ?? '';
/** The Guide tab and every heading in it: `#guide`, `#guide-limits`. The rest is the board. */
const onGuide = () => /^#guide(-|$)/.test(address());

function tabs() {
  const nav = el('nav', 'tabs');
  nav.setAttribute('aria-label', 'Pages');
  for (const [href, label, here] of [
    ['#board', 'Board', !onGuide()],
    ['#guide', 'Guide', onGuide()],
  ]) {
    const a = el('a', 'tab', label);
    a.setAttribute('href', href);
    if (here) a.setAttribute('aria-current', 'page');
    nav.append(a);
  }
  return nav;
}

/** Brings the heading the address names into view, open if it is one that folds. */
function settle() {
  const at = document.getElementById(address().slice(1));
  if (at?.tagName === 'DETAILS') at.setAttribute('open', '');
  if (at) at.scrollIntoView?.();
  else globalThis.scrollTo?.(0, 0);
}

let wasGuide = onGuide();
globalThis.addEventListener?.('hashchange', () => {
  const turned = wasGuide !== onGuide();
  wasGuide = onGuide();
  if (turned && shown) {
    draw(shown.board, shown.at, shown.offlineAt);
    beat();
  }
  if (turned || wasGuide) settle();
});

function put(parent, some) {
  for (const r of some) {
    if (r.kind === 'link') parent.append(externalLink(r.href, r.text, undefined, ''));
    else if (r.kind === 'strong') parent.append(put(el('strong'), r.runs));
    else parent.append(r.kind === 'code' ? el('code', '', r.text) : textNode(r.text));
  }
  return parent;
}

function tableOf({ head, rows }) {
  const table = el('table');
  const row = (tag, some) => {
    const tr = el('tr');
    for (const c of some) tr.append(put(el(tag), c));
    return tr;
  };
  const thead = el('thead');
  thead.append(row('th', head));
  const body = el('tbody');
  for (const r of rows) body.append(row('td', r));
  table.append(thead, body);
  return table;
}

let flowWatch;

/** The line's picture: boxes in lanes, and the arrows drawn from where the boxes land. */
function flowOf(flow) {
  const box = el('div', 'flow');
  box.style.setProperty('--steps', String(flow.steps));
  box.style.setProperty('--lanes', String(flow.lanes.length));
  flow.lanes.forEach((name, i) => {
    const lane = el('p', 'lane', name);
    lane.style.setProperty('--lane', String(i + 1));
    box.append(lane);
  });
  const svg = shape('svg', 'ways', { 'aria-hidden': 'true' });
  const list = el('ol', 'boxes');
  const at = new Map();
  for (const n of flow.nodes) {
    const li = el('li', 'box', n.label);
    li.style.setProperty('--lane', String(n.lane + 1));
    li.style.setProperty('--step', String(n.step + 1));
    at.set(n.id, li);
    list.append(li);
  }
  box.append(svg, list);
  flowWatch?.disconnect();
  flowWatch = new ResizeObserver(() => {
    const all = box.getBoundingClientRect();
    if (!all.width) return;
    const boxes = new Map();
    for (const [id, li] of at) {
      const r = li.getBoundingClientRect();
      boxes.set(id, { x: r.left - all.left, y: r.top - all.top, w: r.width, h: r.height });
    }
    // The style sheet turns the picture on its side where the page is wide.
    const across = getComputedStyle(box).getPropertyValue('--across').trim() === '1';
    svg.setAttribute('viewBox', `0 0 ${all.width} ${all.height}`);
    const parts = [];
    for (const way of routes(flow, boxes, across)) {
      const cls = way.back ? 'way back' : 'way';
      parts.push(shape('path', cls, { d: way.d }));
      const [ex, ey, turn] = way.tip;
      parts.push(
        shape('path', `${cls} tip`, {
          d: 'M-6 -4L0 0L-6 4',
          transform: `translate(${ex} ${ey}) rotate(${turn})`,
        }),
      );
      if (way.label) {
        const [x, y] = way.at;
        parts.push(
          across
            ? shape('text', 'way-label', { x, y: y - 7 }, way.label)
            : shape('text', 'way-label beside', { x: x + 8, y: y + 4 }, way.label),
        );
      }
    }
    svg.replaceChildren(...parts);
  });
  flowWatch.observe(box);
  return box;
}

function blockOf(b) {
  if (b.kind === 'flow') return flowOf(b.flow);
  if (b.kind === 'table') return tableOf(b);
  if (b.kind === 'list') {
    const ul = el('ul');
    for (const i of b.items) ul.append(put(el('li'), i));
    return ul;
  }
  if (b.kind === 'code') {
    const pre = el('pre');
    pre.append(el('code', '', b.text));
    return pre;
  }
  if (b.kind === 'topic') {
    const d = el('details', 'topic');
    const id = `guide-${slug(b.title)}`;
    d.setAttribute('id', id);
    d.setAttribute('data-key', id);
    d.append(el('summary', '', b.title), ...b.blocks.map(blockOf));
    return d;
  }
  return put(el('p'), b.runs);
}

let reading;

/** Marks in the contents the section being read. */
function follow(contents, body) {
  reading?.disconnect();
  if (!globalThis.IntersectionObserver) return;
  reading = new IntersectionObserver(
    (seen) => {
      const at = seen.find((s) => s.isIntersecting)?.target.id;
      if (!at) return;
      for (const a of contents.children) {
        if (a.getAttribute('href') === `#${at}`) a.setAttribute('aria-current', 'true');
        else a.removeAttribute('aria-current');
      }
    },
    { rootMargin: '-15% 0px -75% 0px' },
  );
  for (const s of body.children) reading.observe(s);
}

function guideSection(text) {
  const { sections } = parseGuide(text);
  if (!sections.length) return el('p', 'muted empty', 'The line has not published its guide yet.');
  const page = el('div', 'guide');
  const contents = el('nav', 'contents');
  contents.setAttribute('aria-label', 'In this guide');
  const body = el('div', 'guide-body');
  for (const s of sections) {
    const a = el('a', '', s.title);
    a.setAttribute('href', `#guide-${s.id}`);
    contents.append(a);
    const section = el('section');
    section.setAttribute('id', `guide-${s.id}`);
    section.append(el('h2', '', s.title), ...s.blocks.map(blockOf));
    body.append(section);
  }
  page.append(contents, body);
  follow(contents, body);
  return page;
}

function footer(loadedAt, offlineAt) {
  const foot = el('footer');
  const stamp = offlineAt ?? loadedAt;
  foot.append(el('p', 'foot-meta', stamp ? `Updated ${when(stamp)}` : ''));
  foot.append(actions(signOut()));
  return foot;
}

function appendSection(parent, heading, cards) {
  if (!cards.length) return;
  const sec = el('section', 'section');
  sec.append(el('h2', '', `${heading} · ${cards.length}`));
  const list = el('div', 'cards');
  for (const c of cards) list.append(workCard(c));
  sec.append(list);
  parent.append(sec);
}

function mergedStrip(merged) {
  const box = el('details', 'merged');
  box.setAttribute('data-key', 'merged');
  box.append(el('summary', '', `Recently Auto-Merged · ${merged.length}`));
  const list = el('ul');
  for (const m of merged) {
    const item = el('li');
    const label = `#${m.number} ${m.title}`;
    item.append(
      externalLink(m.url, label, `PR ${label}`, 'merged-link'),
      el('span', 'meta-item', [m.tier, m.by, ageText(m.mergedMinutes)].filter(Boolean).join(' · ')),
    );
    list.append(item);
  }
  box.append(list);
  return box;
}

function actions(...buttons) {
  const d = el('div', 'actions');
  d.append(...buttons);
  return d;
}

function signOut() {
  const out = el('button', 'quiet', 'Sign out');
  out.type = 'button';
  out.addEventListener('click', () => {
    keep('');
    drafts.clear();
    saveDrafts();
    signIn('');
  });
  return out;
}

function switchTone(sw) {
  if (sw === 'run') return 'proposed';
  if (sw === 'stop') return 'attention';
  return 'healing';
}

const SECTIONS = [
  ['attention', 'Needs attention'],
  ['proposed', 'Proposed'],
  ['active', 'Active'],
  ['queued', 'Queued'],
];
let only = 'all';
let counts = {};

/** The sections with their counts. Pressing one shows it alone; pressing it again shows them all. */
function picker(board) {
  const some = SECTIONS.filter(([key]) => board[key].length);
  if (some.length < 2 || !some.some(([key]) => key === only)) only = 'all';
  if (some.length < 2) return undefined;
  const bar = el('div', 'picker');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Show');
  for (const [key, label] of [['all', 'All'], ...some]) {
    const b = el('button', `pick pick-${key}`, label);
    b.type = 'button';
    b.setAttribute('data-key', `pick-${key}`);
    b.setAttribute('aria-pressed', String(only === key));
    if (key !== 'all') {
      const n = board[key].length;
      const count = el('span', 'count', String(n));
      b.append(count);
      if ((counts[key] ?? n) !== n && !still()) {
        const from = `translateY(${n > counts[key] ? 10 : -10}px)`;
        count.animate(
          [
            { transform: from, opacity: 0 },
            { transform: 'none', opacity: 1 },
          ],
          {
            duration: 360,
            easing: EASE,
          },
        );
      }
    }
    b.addEventListener('click', () => {
      only = only === key ? 'all' : key;
      draw(shown.board, shown.at, shown.offlineAt);
    });
    bar.append(b);
  }
  counts = Object.fromEntries(SECTIONS.map(([key]) => [key, board[key].length]));
  return bar;
}

let drawnAt;

function draw(board, loadedAt, offlineAt) {
  const before = places();
  const hubs = graph?.at();
  const closing = drawnAt === loadedAt ? '' : 'closing';
  drawnAt = loadedAt;
  // The page redraws by itself while someone reads it, so what they opened stays open.
  const opened = new Set(
    [...root.querySelectorAll('details[open]')].map((d) => d.getAttribute('data-key')),
  );
  const focused = root.contains(document.activeElement)
    ? document.activeElement.getAttribute('href') || document.activeElement.getAttribute('data-key')
    : null;
  const restore = () => {
    for (const d of root.querySelectorAll('details')) {
      if (opened.has(d.getAttribute('data-key'))) d.setAttribute('open', '');
    }
    if (focused) {
      const again =
        [...root.querySelectorAll('a')].find((a) => a.getAttribute('href') === focused) ??
        [...root.querySelectorAll('button')].find((b) => b.getAttribute('data-key') === focused);
      again?.focus();
    }
  };
  graph?.end();
  graph = undefined;
  if (shown?.board !== board) {
    askAt = Date.now() + nextAskMs(board.pulse, Date.now());
    const waits = board.attention.some((r) => replyWaits(r.reply));
    fullAt = waits ? Date.now() + LOOK_AGAIN_MS : loadedAt + FULL_MS;
  }
  boxes.clear();
  shown = { board, at: loadedAt, offlineAt };
  root.replaceChildren();

  const header = el('header', 'topbar');
  const titleGroup = el('div', 'title-group');
  titleGroup.append(tabs());
  const sw = board.control?.switch ?? 'paused';
  const swPill = el('span', `pill pill-${switchTone(sw)}`, `Switch · ${sw}`);
  titleGroup.append(swPill);
  if (board.stale) {
    const { minutes } = board.stale;
    const text = minutes === null ? 'No line update' : `Last line update ${ageText(minutes)}`;
    titleGroup.append(pill(text, 'healing'));
  }
  if (board.truncated) titleGroup.append(pill('List truncated', 'healing'));

  const controls = el('div', 'controls');
  const refresh = el('button', 'quiet', offlineAt ? 'Try again' : 'Refresh');
  refresh.type = 'button';
  refresh.setAttribute('data-key', 'refresh');
  refresh.addEventListener('click', () => {
    refresh.disabled = true;
    load();
  });
  controls.append(refresh);
  header.append(titleGroup, controls);
  root.append(brand(closing), header);

  if (offlineAt) {
    root.append(el('p', 'error', `Offline. This list is from ${when(offlineAt)}.`));
  }

  if (onGuide()) {
    root.append(guideSection(board.guide), footer(loadedAt, offlineAt));
    restore();
    clearTimeout(timer);
    return;
  }

  if (board.alerts.length) {
    const alerts = el('section', 'alerts');
    alerts.append(el('h2', '', `Alerts · ${board.alerts.length}`));
    const list = el('div', 'cards');
    for (const a of board.alerts) list.append(alertCard(a));
    alerts.append(list);
    root.append(alerts);
  }

  const pick = picker(board);
  if (pick) root.append(pick);
  const list = (key) => (only === 'all' || only === key ? board[key] : []);

  const flying = offlineAt ? [] : inFlight(board).filter((r) => list('active').includes(r));
  if (flying.length) root.append(flightSection(flying, board.pulse, hubs, Boolean(closing)));
  const active = list('active').filter((r) => !flying.includes(r));

  const total =
    board.proposed.length + board.active.length + board.attention.length + board.queued.length;

  if (!total && !board.alerts.length) {
    root.append(el('p', 'muted empty', 'Nothing on the line.'));
  } else if (total) {
    const cols = el('div', 'cols');
    const main = el('div', 'main');
    appendSection(main, 'Proposed PRs', list('proposed'));
    appendSection(main, flying.length ? 'Also active' : 'Active', active);
    if (main.children.length) cols.append(main);

    const side = el('div', 'side');
    appendSection(side, 'Needs attention', list('attention'));
    appendSection(side, 'Queued', list('queued'));
    if (side.children.length) cols.append(side);

    if (cols.children.length) root.append(cols);
  }

  if (board.merged.length && only === 'all') root.append(mergedStrip(board.merged));

  root.append(footer(loadedAt, offlineAt));

  restore();
  graph?.settle();
  travel(before);
  clearTimeout(timer);
  timer = setTimeout(beat, BEAT_MS);
}

// Keep the last valid snapshot on the device so a dead signal still shows something with its time.
function remember(board, at) {
  try {
    localStorage.setItem(LAST, JSON.stringify({ at, board }));
  } catch {
    /* storage full or blocked: the page just has no offline copy */
  }
}

function isCurrentBoard(b) {
  return (
    Boolean(b) &&
    Array.isArray(b.proposed) &&
    Array.isArray(b.active) &&
    Array.isArray(b.attention) &&
    Array.isArray(b.queued) &&
    Array.isArray(b.merged) &&
    Array.isArray(b.alerts)
  );
}

function recall() {
  try {
    const last = JSON.parse(localStorage.getItem(LAST) || 'null');
    return last && isCurrentBoard(last.board) && Number.isFinite(last.at) ? last : undefined;
  } catch {
    return undefined;
  }
}

/** `quiet`: the page asked, not a person, so a failure leaves what is on screen alone. */
async function load(quiet) {
  const token = read();
  if (!token) return signIn('');
  const wait = () => {
    clearTimeout(timer);
    timer = setTimeout(beat, BEAT_MS);
  };
  if (quiet === true && typing()) return wait();
  fullAt = Date.now() + 5 * 60_000;
  if (shown) busy(true);
  else root.replaceChildren(brand('busy'));
  try {
    const res = await call(token, queryRequest());
    const now = Date.now();
    const board = parseBoard(await readJson(res), now);
    if (quiet === true && typing()) {
      fullAt = 0;
      busy(false);
      return wait();
    }
    remember(board, now);
    draw(board, now);
  } catch (e) {
    if (!read()) return signIn(e.message);
    if (quiet === true && shown) {
      askAt = Date.now() + 2 * 60_000;
      busy(false);
      timer = setTimeout(beat, BEAT_MS);
      return;
    }
    shown = undefined;
    const last = recall();
    if (last && e.offline) return draw(last.board, last.at, last.at);
    root.replaceChildren(el('p', 'error', e.message));
    const retry = el('button', 'go', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => load());
    root.append(actions(retry, signOut()));
    retry.focus();
  }
}

load().then(() => {
  if (onGuide()) settle();
});
