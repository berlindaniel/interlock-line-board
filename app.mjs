// The view-only board page. It draws with createElement and textContent only, so nothing from an issue or PR is markup.
import {
  parseBoard,
  queryProblem,
  queryRequest,
  tokenKindProblem,
  tokenProblem,
} from './board.mjs';

const KEY = 'line-board-token';
const LAST = 'line-board-last';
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
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  return res;
}

async function readJson(res) {
  const raw = await res.json();
  const problem = queryProblem(raw);
  if (problem) throw new Error(problem);
  return raw;
}

function signIn(message) {
  root.replaceChildren();
  const h1 = el('h1', '', 'Line board');
  h1.setAttribute('tabindex', '-1');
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
  box.append(h1, input, go, err);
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

function stuckDetails(sections) {
  const box = el('details', 'why');
  box.append(el('summary', '', 'Details'));
  for (const s of sections) {
    if (s.heading) box.append(el('h3', '', s.heading));
    if (s.text) box.append(el('p', 'status prose', s.text));
  }
  return box;
}

function workCard(card) {
  const cls = card.section === 'attention' ? 'card card-attention' : 'card';
  const elCard = el('article', cls);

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
  if (card.details?.length) elCard.append(stuckDetails(card.details));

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
    signIn('');
  });
  return out;
}

function switchTone(sw) {
  if (sw === 'run') return 'proposed';
  if (sw === 'stop') return 'attention';
  return 'healing';
}

function draw(board, loadedAt, offlineAt) {
  root.replaceChildren();

  const header = el('header', 'topbar');
  const titleGroup = el('div', 'title-group');
  const h1 = el('h1', '', 'Line board');
  h1.setAttribute('tabindex', '-1');
  const sw = board.control?.switch ?? 'paused';
  const swPill = el('span', `pill pill-${switchTone(sw)}`, `Switch · ${sw}`);
  titleGroup.append(h1, swPill);
  if (board.stale) {
    const { minutes } = board.stale;
    const text = minutes === null ? 'No line update' : `Last line update ${ageText(minutes)}`;
    titleGroup.append(pill(text, 'healing'));
  }
  if (board.truncated) titleGroup.append(pill('List truncated', 'healing'));

  const controls = el('div', 'controls');
  const refresh = el('button', 'quiet', offlineAt ? 'Try again' : 'Refresh');
  refresh.type = 'button';
  refresh.addEventListener('click', () => {
    refresh.disabled = true;
    load();
  });
  controls.append(refresh);
  header.append(titleGroup, controls);
  root.append(header);

  if (offlineAt) {
    root.append(el('p', 'error', `Offline. This list is from ${when(offlineAt)}.`));
  }

  if (board.alerts.length) {
    const alerts = el('section', 'alerts');
    alerts.append(el('h2', '', `Alerts · ${board.alerts.length}`));
    const list = el('div', 'cards');
    for (const a of board.alerts) list.append(alertCard(a));
    alerts.append(list);
    root.append(alerts);
  }

  const total =
    board.proposed.length + board.active.length + board.attention.length + board.queued.length;

  if (!total && !board.alerts.length) {
    root.append(el('p', 'muted empty', 'Nothing on the line.'));
  } else if (total) {
    const cols = el('div', 'cols');
    const main = el('div', 'main');
    appendSection(main, 'Proposed PRs', board.proposed);
    appendSection(main, 'Active', board.active);
    if (main.children.length) cols.append(main);

    const side = el('div', 'side');
    appendSection(side, 'Needs attention', board.attention);
    appendSection(side, 'Queued', board.queued);
    if (side.children.length) cols.append(side);

    root.append(cols);
  }

  if (board.merged.length) root.append(mergedStrip(board.merged));

  const foot = el('footer');
  const stamp = offlineAt ?? loadedAt;
  foot.append(el('p', 'foot-meta', stamp ? `Updated ${when(stamp)}` : ''));
  foot.append(actions(signOut()));
  root.append(foot);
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

async function load() {
  const token = read();
  if (!token) return signIn('');
  try {
    const res = await call(token, queryRequest());
    const now = Date.now();
    const board = parseBoard(await readJson(res), now);
    remember(board, now);
    draw(board, now);
  } catch (e) {
    if (!read()) return signIn(e.message);
    const last = recall();
    if (last && e.offline) return draw(last.board, last.at, last.at);
    root.replaceChildren(el('p', 'error', e.message));
    const retry = el('button', 'go', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', load);
    root.append(actions(retry, signOut()));
    retry.focus();
  }
}

load();
