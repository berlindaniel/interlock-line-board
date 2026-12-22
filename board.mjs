// Dan's view-only board: what to read from GitHub and how to parse it. No DOM here, so tests run it directly.
// Every string that comes out of an issue or PR is data. The page draws it as text and nothing else.

export const BOARD = {
  owner: 'berlindaniel',
  repo: 'datagolf',
  /** The only account whose word counts as Dan's. */
  dan: 'berlindaniel',
  /** The App the line writes as. A comment or PR is the line's only when its author is this Bot. */
  line: 'interlock-line',
};

export const LABELS = ['proposed', 'running', 'healing', 'stuck', 'ready', 'needs-dan', 'landing'];
export const MAX_TOKEN_DAYS = 90;
const DAY_MS = 86_400_000;

export const API = 'https://api.github.com';

/** One read-only query: the control issue, open cards with line labels, and open PRs. */
export const QUERY = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pinnedIssues(first: 10) { nodes { issue { ...F } } }
    issues(first: 100, states: OPEN, labels: ["proposed","running","healing","stuck","ready","needs-dan","landing"], orderBy: {field: CREATED_AT, direction: ASC}) { nodes { ...F } }
    pullRequests(first: 50, states: OPEN, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number
        title
        isDraft
        headRefName
        updatedAt
        author { login __typename }
        closingIssuesReferences(first: 5) { nodes { number } }
      }
    }
  }
}
fragment F on Issue {
  number title body createdAt updatedAt
  author { login __typename }
  editor { login __typename }
  labels(first: 20) { nodes { name } }
  comments(last: 30) { nodes { databaseId body createdAt updatedAt author { login __typename } } }
}`;

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const isDan = (a) => a?.__typename === 'User' && same(a.login, BOARD.dan);
const isLine = (a) => a?.__typename === 'Bot' && same(a.login, BOARD.line);
const trusted = (x) => isDan(x?.author) || isLine(x?.author);

const nodes = (x) => (x?.nodes ?? []).filter(Boolean);

const PROPOSED_LABELS = ['proposed', 'landing'];
const ACTIVE_LABELS = ['running', 'healing'];
const ATTENTION_LABELS = ['stuck', 'needs-dan'];

/** Canonical GitHub issue link for this repo, strictly built from a positive integer. */
export function issueUrl(number) {
  if (!Number.isInteger(number) || number <= 0) return undefined;
  return `https://github.com/${BOARD.owner}/${BOARD.repo}/issues/${number}`;
}

/** Canonical GitHub PR link for this repo, strictly built from a positive integer. */
export function prUrl(number) {
  if (!Number.isInteger(number) || number <= 0) return undefined;
  return `https://github.com/${BOARD.owner}/${BOARD.repo}/pull/${number}`;
}

/**
 * Parses a trusted `<!-- line:status -->` v2 (or v1) comment into structured status fields.
 * Unknown or internal lines (e.g. `Feedback-Ack:`, `Feedback-At:`, `Watch:`) are ignored.
 */
export function parseStatus(body) {
  const lines = String(body ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  if ((lines[0] ?? '').trim() !== '<!-- line:status -->') return undefined;
  const [phase = '', ...rest] = (lines[1] ?? '').split(' · ');
  let branch;
  let prNumber;
  let prDraft;
  let status = '';
  let updatedAt;
  let round;
  let ask = '';
  for (const raw of lines.slice(2)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(?:Branch |PR #)/.test(line)) {
      const bm = /^Branch (\S+)/.exec(line);
      if (bm) branch = bm[1];
      const pm = /(?:^| · )PR #(\d+)(?: \((draft|ready)\))?/.exec(line);
      if (pm) {
        const n = Number(pm[1]);
        if (Number.isInteger(n) && n > 0) {
          prNumber = n;
          prDraft = pm[2] === 'draft' ? true : pm[2] === 'ready' ? false : undefined;
        }
      }
      continue;
    }
    if (line.startsWith('Status: ')) {
      status = line.slice('Status: '.length).trim();
    } else if (line.startsWith('Updated: ')) {
      const ts = line.slice('Updated: '.length).trim();
      if (Number.isFinite(Date.parse(ts))) updatedAt = ts;
    } else if (line.startsWith('Round: ')) {
      const rm = /^(\d+)$/.exec(line.slice('Round: '.length).trim());
      if (rm && Number(rm[1]) >= 1) round = Number(rm[1]);
    } else if (line.startsWith('Needs Dan: ')) {
      ask = line.slice('Needs Dan: '.length).trim();
    }
  }
  return {
    phase: phase.trim(),
    detail: rest.join(' · ').trim(),
    branch,
    prNumber,
    prDraft,
    status,
    updatedAt,
    round,
    ask,
  };
}

function statusOf(card) {
  const c = card.comments
    .filter((x) => trusted(x) && String(x.body ?? '').startsWith('<!-- line:status -->'))
    .pop();
  if (!c) return undefined;
  const parsed = parseStatus(c.body);
  if (!parsed) return undefined;
  return {
    ...parsed,
    commentUpdatedAt: c.updatedAt || c.createdAt || undefined,
  };
}

function golferLine(body) {
  const m = /A golfer can now\**:?\s*\n+\s*([^\n#]+)|A golfer can now\**:\s*([^\n]+)/i.exec(
    String(body ?? ''),
  );
  return (m?.[1] ?? m?.[2] ?? '').trim();
}

function readControl(issue) {
  if (!issue) return { number: 0, switch: 'paused', alerts: [] };
  const word = /^kill switch:\s*(run|paused|stop)\b/im.exec(String(issue.body ?? ''))?.[1];
  const good = isDan(issue.author) && (!issue.editor || isDan(issue.editor));
  const alerts = [];
  for (const c of nodes(issue.comments).filter(trusted)) {
    const al = /^<!-- line:alert key=([\w.-]+) -->\nAlert · \S+ · (.*) · since (\S+)$/m.exec(
      String(c.body ?? ''),
    );
    // Healthy preflight writes "ok"; only an actual warning or failure becomes an alert.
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
  return {
    number: issue.number,
    switch: good && word ? word.toLowerCase() : 'paused',
    alerts,
  };
}

function indexPullRequests(rawPulls) {
  const pulls = nodes(rawPulls)
    .filter((p) => Number.isInteger(p.number) && p.number > 0 && trusted(p))
    .map((p) => ({
      number: p.number,
      title: String(p.title ?? ''),
      draft: typeof p.isDraft === 'boolean' ? p.isDraft : undefined,
      headRefName: String(p.headRefName ?? ''),
      updatedAt: p.updatedAt ? Date.parse(p.updatedAt) : NaN,
      closingIssues: nodes(p.closingIssuesReferences)
        .map((i) => i.number)
        .filter((n) => Number.isInteger(n) && n > 0),
    }))
    .sort(
      (a, b) =>
        (Number.isFinite(b.updatedAt) ? b.updatedAt : 0) -
        (Number.isFinite(a.updatedAt) ? a.updatedAt : 0),
    );

  const byNumber = new Map();
  const byClosing = new Map();
  const byBranch = new Map();
  for (const pr of pulls) {
    byNumber.set(pr.number, pr);
    for (const issueNum of pr.closingIssues) {
      if (!byClosing.has(issueNum)) byClosing.set(issueNum, pr);
    }
    const bm = /-i(\d+)$/.exec(pr.headRefName);
    if (bm) {
      const issueNum = Number(bm[1]);
      if (issueNum > 0 && !byBranch.has(issueNum)) byBranch.set(issueNum, pr);
    }
  }
  return { byNumber, byClosing, byBranch };
}

/** Resolves a card's PR: closingIssuesReferences -> status comment PR #M -> branch suffix -i<N>. */
function resolvePr(issueNumber, status, pulls) {
  const fromClosing = pulls.byClosing.get(issueNumber);
  if (fromClosing) {
    return {
      number: fromClosing.number,
      url: prUrl(fromClosing.number),
      draft: fromClosing.draft,
      updatedAt: Number.isFinite(fromClosing.updatedAt) ? fromClosing.updatedAt : null,
      live: true,
    };
  }
  if (status?.prNumber) {
    const live = pulls.byNumber.get(status.prNumber);
    if (live) {
      return {
        number: live.number,
        url: prUrl(live.number),
        draft: live.draft,
        updatedAt: Number.isFinite(live.updatedAt) ? live.updatedAt : null,
        live: true,
      };
    }
    return {
      number: status.prNumber,
      url: prUrl(status.prNumber),
      draft: status.prDraft,
      updatedAt: null,
      live: false,
    };
  }
  const fromBranch = pulls.byBranch.get(issueNumber);
  if (fromBranch) {
    return {
      number: fromBranch.number,
      url: prUrl(fromBranch.number),
      draft: fromBranch.draft,
      updatedAt: Number.isFinite(fromBranch.updatedAt) ? fromBranch.updatedAt : null,
      live: true,
    };
  }
  return undefined;
}

function defaultPhase(section, labels) {
  if (section === 'proposed') return 'Proposed';
  if (section === 'active') return labels.includes('healing') ? 'Healing' : 'Running';
  if (section === 'attention') return labels.includes('stuck') ? 'Stuck' : 'Needs attention';
  return 'Ready';
}

function toneOf(section, phase) {
  if (section === 'proposed') return 'proposed';
  if (section === 'attention') return 'attention';
  if (section === 'queued') return 'queued';
  return /^healing|^waiting/i.test(phase) ? 'healing' : 'active';
}

function freshestMs(...candidates) {
  let best = -Infinity;
  for (const c of candidates) {
    const ms = typeof c === 'number' ? c : c ? Date.parse(c) : NaN;
    if (Number.isFinite(ms) && ms > best) best = ms;
  }
  return best > -Infinity ? best : null;
}

/** The whole view-only board from one GraphQL answer. `now` is epoch milliseconds. */
export function parseBoard(raw, now) {
  const repo = raw?.data?.repository;
  if (!repo) throw new Error('GitHub sent no repository');
  const control = readControl(
    nodes(repo.pinnedIssues)
      .map((n) => n.issue)
      .find((i) => /^line control/i.test(i?.title ?? '')),
  );
  const pulls = indexPullRequests(repo.pullRequests);
  const proposed = [];
  const active = [];
  const attention = [];
  const queued = [];

  for (const i of nodes(repo.issues)) {
    if (!Number.isInteger(i.number) || i.number <= 0) continue;
    const labels = nodes(i.labels).map((l) => l.name);
    let section;
    if (PROPOSED_LABELS.some((l) => labels.includes(l))) section = 'proposed';
    else if (ACTIVE_LABELS.some((l) => labels.includes(l))) section = 'active';
    else if (ATTENTION_LABELS.some((l) => labels.includes(l))) section = 'attention';
    else if (labels.includes('ready')) section = 'queued';
    else continue;

    const card = {
      number: i.number,
      title: String(i.title ?? ''),
      labels,
      comments: nodes(i.comments),
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
    };
    const st = statusOf(card);
    const pr = resolvePr(card.number, st, pulls);
    const summary = golferLine(i.body);
    const phase = st?.phase || defaultPhase(section, labels);
    const rawStatus =
      section === 'attention'
        ? st?.status || st?.detail || st?.ask || 'Stuck — open the GitHub issue for details.'
        : st?.status || st?.detail || st?.ask || summary;
    const statusText =
      section === 'attention'
        ? rawStatus.replace(/^(?:(?:stuck|blocked)\s*:\s*)+/i, '').trim()
        : rawStatus;
    const updatedAt = freshestMs(
      st?.updatedAt ?? st?.commentUpdatedAt,
      pr?.updatedAt,
      i.updatedAt ?? i.createdAt,
    );
    const updatedMinutes =
      updatedAt !== null && Number.isFinite(now)
        ? Math.max(0, Math.floor((now - updatedAt) / 60_000))
        : null;
    const createdMs = Date.parse(i.createdAt ?? '');

    const row = {
      number: card.number,
      title: card.title,
      url: issueUrl(card.number),
      section,
      phase,
      tone: toneOf(section, phase),
      status: statusText,
      round: st?.round,
      updatedAt,
      updatedMinutes,
      createdAt: Number.isFinite(createdMs) ? createdMs : null,
      pr: pr ? { number: pr.number, url: pr.url, draft: pr.draft } : undefined,
    };

    if (section === 'proposed') proposed.push(row);
    else if (section === 'active') active.push(row);
    else if (section === 'attention') attention.push(row);
    else queued.push(row);
  }

  const newestFirst = (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.number - b.number;
  proposed.sort(newestFirst);
  active.sort(
    (a, b) => Number(a.tone === 'healing') - Number(b.tone === 'healing') || newestFirst(a, b),
  );
  attention.sort(newestFirst);
  queued.sort(
    (a, b) => (a.createdAt ?? Infinity) - (b.createdAt ?? Infinity) || a.number - b.number,
  );

  return {
    proposed,
    active,
    attention,
    queued,
    alerts: control.alerts,
    control: { number: control.number, switch: control.switch },
  };
}

/** Single read-only GraphQL request. The board makes no writes to GitHub. */
export function queryRequest() {
  return {
    method: 'POST',
    url: `${API}/graphql`,
    body: JSON.stringify({ query: QUERY, variables: { owner: BOARD.owner, repo: BOARD.repo } }),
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
