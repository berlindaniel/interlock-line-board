// Dan's board: what to read from GitHub and how to read it. No DOM here, so a test can run it.
// Every string that comes out of an issue is data. The page draws it as text and nothing else.

export const BOARD = {
  owner: 'berlindaniel',
  repo: 'datagolf',
  /** The only account whose word counts as Dan's. */
  dan: 'berlindaniel',
  /** The App the line writes as. A comment is the line's only when its author is this Bot. */
  line: 'interlock-line',
};

export const SILENT_MS = 30 * 60_000;
export const MAX_TOKEN_DAYS = 90;
const DAY_MS = 86_400_000;

export const API = 'https://api.github.com';

/** One query: the control issue, and every open card that holds a line label. */
export const QUERY = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pinnedIssues(first: 10) { nodes { issue { ...F } } }
    issues(first: 100, states: OPEN, labels: ["needs-dan","running","healing","landing","ready","stuck"], orderBy: {field: CREATED_AT, direction: ASC}) { nodes { ...F } }
  }
}
fragment F on Issue {
  number title body createdAt
  author { login __typename }
  editor { login __typename }
  labels(first: 20) { nodes { name } }
  comments(last: 30) { nodes { databaseId body createdAt updatedAt author { login __typename } } }
}`;

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const isDan = (a) => a?.__typename === 'User' && same(a.login, BOARD.dan);
const isLine = (a) => a?.__typename === 'Bot' && same(a.login, BOARD.line);
const trusted = (c) => isDan(c.author) || isLine(c.author);

const nodes = (x) => (x?.nodes ?? []).filter(Boolean);

const FLIGHT = ['running', 'healing', 'landing', 'ready'];

/** A brief's Link is drawn only when it points at GitHub. */
function safeLink(url) {
  return typeof url === 'string' && /^https:\/\/github\.com\/[^\s]+$/.test(url) ? url : undefined;
}

/** The brief a script wrote on a card. Anything not in the marked format is not a brief. */
export function parseBrief(body) {
  const lines = String(body).replace(/\r\n/g, '\n').split('\n');
  const m = /^<!-- line:brief kind=(decide|approve|alert) -->$/.exec(lines[0] ?? '');
  if (!m) return undefined;
  const field = (name) =>
    lines
      .slice(1)
      .find((l) => l.startsWith(`${name}: `))
      ?.slice(name.length + 2)
      .trim();
  const options = lines
    .slice(1)
    .map((l) => /^Option ([a-z]): (.+)$/.exec(l))
    .filter(Boolean)
    .map((o) => ({ key: o[1], text: o[2].trim(), pick: false, reason: '' }));
  const pick = /^([a-z])(?: · (.*))?$/.exec(field('Pick') ?? '');
  const picked = pick && options.find((o) => o.key === pick[1]);
  if (picked) {
    picked.pick = true;
    picked.reason = (pick[2] ?? '').trim();
  }
  options.sort((a, b) => Number(b.pick) - Number(a.pick));
  return {
    kind: m[1],
    ask: field('Ask') ?? '',
    yours: field('Yours') ?? '',
    options,
    waits: field('Waits') ?? '',
    link: safeLink(field('Link')),
  };
}

function statusOf(card) {
  const c = card.comments
    .filter((x) => trusted(x) && x.body.startsWith('<!-- line:status -->'))
    .pop();
  if (!c) return {};
  const lines = c.body.split('\n');
  const [state, ...rest] = (lines[1] ?? '').split(' · ');
  return {
    state,
    detail: rest.join(' · '),
    ask: lines.find((l) => l.startsWith('Needs Dan: '))?.slice('Needs Dan: '.length),
  };
}

function golferLine(body) {
  const m = /A golfer can now\**:?\s*\n+\s*([^\n#]+)|A golfer can now\**:\s*([^\n]+)/i.exec(
    String(body),
  );
  return (m?.[1] ?? m?.[2] ?? '').trim();
}

const SAFE_HOST = /^[\w.-]+$/;

function readControl(issue, now) {
  if (!issue) return { number: 0, switch: 'paused', hosts: [], alerts: [] };
  const word = /^kill switch:\s*(run|paused|stop)\b/im.exec(String(issue.body ?? ''))?.[1];
  const good = isDan(issue.author) && (!issue.editor || isDan(issue.editor));
  const hosts = new Map();
  const alerts = [];
  for (const c of nodes(issue.comments).filter(trusted)) {
    const hb = /^<!-- line:heartbeat host=([\w.-]+) -->\nHeartbeat · \S+ · (.*)$/.exec(c.body);
    if (hb && SAFE_HOST.test(hb[1])) {
      const at = Date.parse(hb[2]);
      hosts.set(hb[1], Number.isFinite(at) ? at : NaN);
      continue;
    }
    const al = /^<!-- line:alert key=([\w.-]+) -->\nAlert · \S+ · (.*) · since (\S+)$/m.exec(
      c.body,
    );
    // The line writes "ok" every healthy tick (scripts/line/preflight.mts); only a problem is an alert.
    if (al && al[2].trim() !== 'ok') {
      const [text, todo] = al[2].split(/ Do: (.*)$/);
      alerts.push({
        key: al[1],
        text: text.trim(),
        todo: (todo ?? '').trim() || 'Read the runbook, "The line has stopped" (docs/runbooks/45).',
        since: al[3],
      });
    }
  }
  const list = [...hosts].map(([host, at]) => {
    const age = Number.isFinite(at) ? now - at : Infinity;
    return {
      host,
      at: Number.isFinite(at) ? at : null,
      silent: !(age <= SILENT_MS),
      minutes: Number.isFinite(age) ? Math.floor(age / 60_000) : null,
    };
  });
  for (const h of list.filter((x) => x.silent)) {
    alerts.push({
      key: `silent-${h.host}`,
      text:
        h.minutes === null
          ? `${h.host} has no readable heartbeat.`
          : `${h.host} has been silent for ${h.minutes} minutes.`,
      todo: 'On that Mac run scripts/line/install.sh status; if it is not loaded, scripts/line/install.sh --apply.',
      since: h.at ? new Date(h.at).toISOString() : '',
    });
  }
  return {
    number: issue.number,
    switch: good && word ? word.toLowerCase() : 'paused',
    hosts: list,
    alerts,
  };
}

/** The whole board from one GraphQL answer. `now` is epoch milliseconds. */
export function parseBoard(raw, now) {
  const repo = raw?.data?.repository;
  if (!repo) throw new Error('GitHub sent no repository');
  const control = readControl(
    nodes(repo.pinnedIssues)
      .map((n) => n.issue)
      .find((i) => /^line control/i.test(i?.title ?? '')),
    now,
  );
  const cards = nodes(repo.issues).map((i) => ({
    number: i.number,
    title: String(i.title ?? ''),
    labels: nodes(i.labels).map((l) => l.name),
    comments: nodes(i.comments),
    line: golferLine(i.body),
    createdAt: i.createdAt,
  }));
  const needsDan = [];
  const inFlight = [];
  const parked = [];
  for (const c of cards) {
    const status = statusOf(c);
    const row = {
      number: c.number,
      title: c.title,
      line: c.line,
      state: status.state ?? '',
      detail: status.detail ?? '',
    };
    if (c.labels.includes('needs-dan')) {
      const mark = c.comments
        .filter((x) => trusted(x) && x.body.startsWith('<!-- line:brief'))
        .pop();
      let brief = mark ? parseBrief(mark.body) : undefined;
      if (!brief && status.ask)
        brief = {
          kind: 'decide',
          ask: status.ask,
          yours: '',
          options: [],
          waits: '',
          link: undefined,
        };
      // Dan's reply lands before the supervisor moves the label, so the card leaves "Needs you" now.
      // Same rule as danAnswered in scripts/line/state.mts.
      const marks = c.comments.filter(
        (x) => trusted(x) && /^<!-- line:(brief|status)\b/.test(x.body),
      );
      const markedAt = Math.max(
        -Infinity,
        ...marks.map((x) => Date.parse(x.updatedAt ?? x.createdAt)),
      );
      const answered = c.comments.some(
        (x) =>
          isDan(x.author) &&
          !x.body.startsWith('<!-- line:') &&
          (!marks.length || Date.parse(x.createdAt) > markedAt),
      );
      if (answered) {
        inFlight.push(row);
        continue;
      }
      const since = Date.parse(mark?.createdAt ?? c.createdAt);
      needsDan.push({
        ...row,
        brief,
        waitedMinutes: Math.max(0, Math.floor((now - since) / 60_000)),
      });
    } else if (c.labels.includes('stuck')) parked.push(row);
    else if (FLIGHT.some((l) => c.labels.includes(l))) inFlight.push(row);
  }
  // Longest wait first: the design's order is "most cards waiting, then oldest", and only the wait is on the wire.
  needsDan.sort((a, b) => b.waitedMinutes - a.waitedMinutes);
  return {
    needsDan,
    inFlight,
    parked,
    alerts: control.alerts,
    hosts: control.hosts,
    control: { number: control.number, switch: control.switch },
  };
}

export function queryRequest() {
  return {
    method: 'POST',
    url: `${API}/graphql`,
    body: JSON.stringify({ query: QUERY, variables: { owner: BOARD.owner, repo: BOARD.repo } }),
  };
}

/** Dan's reply: one plain-text comment on the card's issue, from his own account. */
export function commentRequest(issue, text) {
  if (!Number.isInteger(issue) || issue <= 0) throw new Error('not an issue number');
  const body = String(text).trim();
  if (!body) throw new Error('the reply is empty');
  return {
    method: 'POST',
    url: `${API}/repos/${BOARD.owner}/${BOARD.repo}/issues/${issue}/comments`,
    body: JSON.stringify({ body }),
  };
}

/** GitHub sends "YYYY-MM-DD HH:MM:SS UTC" or "... -0800", which Safari's Date.parse reads as NaN. Make it ISO first. */
export function expiryMs(expiry) {
  const t = String(expiry).trim();
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) (?:(UTC)|([+-]\d{2})(\d{2}))$/.exec(t);
  if (!m) return Date.parse(t);
  return Date.parse(`${m[1]}T${m[2]}${m[3] ? 'Z' : `${m[4]}:${m[5]}`}`);
}

/**
 * A browser on another origin cannot read GitHub's expiry header (CORS hides it), so a missing one is
 * not a refusal. When it is visible, longer than 90 days, expired or unreadable is refused.
 */
export function tokenProblem(expiry, now) {
  if (!expiry) return undefined;
  const at = expiryMs(expiry);
  if (!Number.isFinite(at))
    return 'GitHub sent a token expiry this page cannot read. Make a new token.';
  if (at < now) return 'This token has expired. Make a new one.';
  if (at - now > MAX_TOKEN_DAYS * DAY_MS)
    return `This token lasts more than ${MAX_TOKEN_DAYS} days. Make one that expires in ${MAX_TOKEN_DAYS} days or less.`;
  return undefined;
}

/** Only a fine-grained token (github_pat_) is accepted, and one that reports classic scopes is not. */
export function tokenKindProblem(token, scopes) {
  if (!String(token).startsWith('github_pat_'))
    return 'Use a fine-grained token (it starts with github_pat_), with an expiry of 90 days or less.';
  if (scopes && String(scopes).trim())
    return 'This token has account-wide scopes. Make a fine-grained token for this repo only.';
  return undefined;
}
