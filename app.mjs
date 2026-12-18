// The page. It draws with createElement and textContent only, so nothing from an issue is markup.
import {
  commentRequest,
  parseBoard,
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
    // The browser's own text ("Load failed") says nothing a golfer can use.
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
  if (raw.errors) throw new Error('GitHub could not run the query for this token.');
  return raw;
}

function signIn(message) {
  root.replaceChildren();
  root.append(el('h1', '', 'Line board'));
  const input = el('input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Token');
  const go = el('button', 'go', 'Sign in');
  const err = el('p', 'error', message || '');
  go.addEventListener('click', async () => {
    const token = input.value.trim();
    if (!token) return;
    go.disabled = true;
    try {
      const kind = tokenKindProblem(token);
      if (kind) throw new Error(kind);
      const res = await call(token, queryRequest());
      // The expiry header is hidden from a page by CORS, so it is checked only when it is visible.
      const bad =
        tokenKindProblem(token, res.headers.get('x-oauth-scopes')) ||
        tokenProblem(res.headers.get('github-authentication-token-expiration'), Date.now());
      if (bad) throw new Error(bad);
      // A token without the repo gets HTTP 200 with errors or a null repository: check before keeping it.
      const board = parseBoard(await readJson(res), Date.now());
      keep(token);
      remember(board);
      draw(token, board);
    } catch (e) {
      err.textContent = e.message;
      go.disabled = false;
    }
  });
  root.append(input, go, err);
}

// A reply being written stays put across a redraw, so Send on one card never costs another card's draft.
const drafts = new Map();

function replyBox(token, card) {
  const box = el('textarea');
  box.setAttribute('aria-label', `Reply on #${card.number}`);
  box.placeholder = 'Write or dictate a reply';
  box.value = drafts.get(card.number) ?? '';
  box.addEventListener('input', () => drafts.set(card.number, box.value));
  const send = el('button', 'go', 'Send');
  send.setAttribute('aria-label', `Send reply: ${card.title}`);
  const err = el('p', 'error', '');
  send.addEventListener('click', async () => {
    send.disabled = true;
    err.textContent = '';
    try {
      await call(token, commentRequest(card.number, box.value));
      drafts.delete(card.number);
      load();
    } catch (e) {
      err.textContent = e.message;
      send.disabled = false;
    }
  });
  return { box, rest: [send, err] };
}

function waited(min) {
  if (min < 60) return `${min} min`;
  if (min < 2880) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} days`;
}

const cap = (w) => (w ? w[0].toUpperCase() + w.slice(1) : w);

function headOf(title, state) {
  const head = el('div', 'head');
  head.append(el('span', 'title', title));
  if (state) head.append(el('span', 'kind', state));
  return head;
}

function needsRow(token, card) {
  const row = el('section', 'row');
  const b = card.brief;
  row.append(headOf(`#${card.number} ${card.title}`, cap(b ? b.kind : 'decide')));
  if (b?.ask) row.append(el('p', '', b.ask));
  if (b?.yours) row.append(el('p', 'sub', `Yours · ${b.yours}`));
  const { box, rest } = replyBox(token, card);
  let reason = '';
  for (const o of b?.options ?? []) {
    const btn = el(
      'button',
      o.pick ? 'choice pick' : 'choice',
      `${o.key} · ${o.text}${o.pick ? ' (pick)' : ''}`,
    );
    btn.type = 'button';
    // A choice fills an empty box, or one holding only another choice's key, and never overwrites typed text.
    btn.addEventListener('click', () => {
      const cur = box.value.trim();
      if (!cur || (b.options ?? []).some((x) => x.key === cur)) {
        box.value = o.key;
        drafts.set(card.number, box.value);
      }
    });
    row.append(btn);
    if (o.pick && o.reason) reason = o.reason;
  }
  if (reason) row.append(el('p', 'sub', `Pick · ${reason}`));
  if (b?.waits) row.append(el('p', 'sub', `Waits · ${b.waits}`));
  row.append(el('p', 'sub', `Waiting ${waited(card.waitedMinutes)}`));
  if (b?.link) {
    const a = el('a', 'link', 'Link');
    a.setAttribute('href', b.link);
    a.setAttribute('rel', 'noreferrer noopener');
    row.append(a);
  }
  row.append(box, ...rest);
  return row;
}

function alertRow(a) {
  const row = el('section', 'row alert');
  row.append(headOf(a.text, 'Alert'));
  row.append(el('p', '', `Do: ${a.todo}`));
  return row;
}

function flightRow(card) {
  const row = el('section', 'row');
  row.append(
    headOf(`#${card.number} ${card.title}`, [card.state, card.detail].filter(Boolean).join(' · ')),
  );
  if (card.line) row.append(el('p', 'sub', card.line));
  return row;
}

function actions(...buttons) {
  const d = el('div', 'actions');
  d.append(...buttons);
  return d;
}

function signOut() {
  const out = el('button', 'quiet', 'Sign out');
  out.addEventListener('click', () => {
    keep('');
    drafts.clear();
    signIn('');
  });
  return out;
}

function when(at) {
  return new Date(at).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function draw(token, board, offlineAt) {
  root.replaceChildren();
  root.append(el('h1', '', 'Line board'));
  if (offlineAt) root.append(el('p', 'error', `Offline. This list is from ${when(offlineAt)}.`));
  const top = board.alerts.length + board.needsDan.length;
  // Two columns on a wide screen (board.css): Needs you is the main one, alerts first in it.
  const cols = el('div', 'cols');
  const needs = el('div', 'needs');
  needs.append(el('h2', '', `Needs you · ${top}`));
  for (const a of board.alerts) needs.append(alertRow(a));
  for (const c of board.needsDan) needs.append(needsRow(token, c));
  if (!top) needs.append(el('p', 'muted', 'Nothing needs you.'));
  cols.append(needs);
  const side = el('div', 'side');
  if (board.inFlight.length) {
    side.append(el('h2', '', `In flight · ${board.inFlight.length}`));
    for (const c of board.inFlight) side.append(flightRow(c));
  }
  if (board.parked.length) {
    side.append(el('h2', '', `Parked · ${board.parked.length}`));
    for (const c of board.parked) side.append(flightRow(c));
  }
  if (side.children.length) cols.append(side);
  root.append(cols);
  const foot = el('footer');
  const hosts = board.hosts.map((h) => `${h.host} ${h.silent ? 'silent' : 'awake'}`).join(' · ');
  foot.append(el('p', '', `The line: ${hosts || 'no heartbeat'} · switch ${board.control.switch}`));
  const refresh = el('button', 'quiet', offlineAt ? 'Try again' : 'Refresh');
  refresh.addEventListener('click', load);
  foot.append(actions(refresh, signOut()));
  root.append(foot);
}

// The last good list stays on the device, so a dead signal still shows something with its time.
function remember(board) {
  try {
    localStorage.setItem(LAST, JSON.stringify({ at: Date.now(), board }));
  } catch {
    /* storage full or blocked: the page just has no offline copy */
  }
}
function recall() {
  try {
    const last = JSON.parse(localStorage.getItem(LAST) || 'null');
    return last && last.board && Number.isFinite(last.at) ? last : undefined;
  } catch {
    return undefined;
  }
}

async function load() {
  const token = read();
  if (!token) return signIn('');
  try {
    const res = await call(token, queryRequest());
    const board = parseBoard(await readJson(res), Date.now());
    remember(board);
    draw(token, board);
  } catch (e) {
    if (!read()) return signIn(e.message);
    const last = recall();
    if (last && e.offline) return draw(token, last.board, last.at);
    root.replaceChildren(el('p', 'error', e.message));
    const retry = el('button', 'go', 'Try again');
    retry.addEventListener('click', load);
    root.append(actions(retry, signOut()));
  }
}

load();
