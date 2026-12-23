// Dan's board: what to read from GitHub, how to parse it, and the one thing it writes, an answer to a
// stuck card. No DOM here, so tests run it directly.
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
/**
 * How long active cards may go without a line write before the header says so. The line renews its
 * pulse at least every 10 minutes while cards run (scripts/line/pulse.mts), so past this it has stopped.
 */
export const STALE_MINUTES = 15;
const MERGED_SHOWN = 10;
const SURFACES = ['ios', 'web', 'api', 'engine', 'infra', 'mixed'];
const PRIORITY_LABELS = ['main-red', 'priority:high'];

export const API = 'https://api.github.com';

/**
 * One read-only query: the control issue, open cards with line labels, open and merged PRs, and the
 * numbers of open and closed issues so a blocker's state can be told.
 */
export const QUERY = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pinnedIssues(first: 10) { nodes { issue { ...F } } }
    issues(first: 100, states: OPEN, labels: ["proposed","running","healing","stuck","ready","needs-dan","landing"], orderBy: {field: CREATED_AT, direction: ASC}) { pageInfo { hasNextPage } nodes { ...F } }
    openIssues: issues(first: 100, states: OPEN, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { number } }
    closedIssues: issues(first: 100, states: CLOSED, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { number } }
    pullRequests(first: 50, states: OPEN, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage }
      nodes {
        number
        title
        isDraft
        headRefName
        updatedAt
        author { login __typename }
        closingIssuesReferences(first: 5) { nodes { number } }
        mergeable
        additions
        deletions
        changedFiles
        body
      }
    }
    heads: pullRequests(first: 50, states: OPEN, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes { number commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 20) { pageInfo { hasNextPage } nodes { ... on StatusContext { context state } } } } } } } }
    }
    mergedPrs: pullRequests(first: 100, states: MERGED, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes { number title body mergedAt author { login __typename } mergedBy { login __typename } }
    }
  }
}
fragment F on Issue {
  number title body createdAt updatedAt
  author { login __typename }
  editor { login __typename }
  labels(first: 20) { nodes { name } }
  comments(last: 50) { pageInfo { hasPreviousPage } nodes { databaseId body createdAt updatedAt author { login __typename } } }
}`;

/** What the agents are doing, and nothing else: 1 point of GitHub's 5,000 an hour, where QUERY is 4. */
export const PULSE_QUERY = `query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pinnedIssues(first: 10) { nodes { issue {
      title comments(last: 50) { nodes { body author { login __typename } } }
    } } }
  }
}`;

/**
 * Commit statuses are asked for under their own alias, so a token that may not read them loses the
 * check pills and nothing else: a refusal can null everything up to the list entry it sits in.
 */
const onChecksOnly = (e) => Array.isArray(e?.path) && e.path[1] === 'heads';

/** Why a GraphQL answer cannot be drawn, or nothing when it can. */
export function queryProblem(raw) {
  const errors = Array.isArray(raw?.errors) ? raw.errors : [];
  const fatal = errors.filter((e) => !onChecksOnly(e) || !raw?.data?.repository);
  if (!fatal.length) return undefined;
  const forbidden = fatal.some(
    (e) => e?.type === 'FORBIDDEN' || /not accessible/i.test(String(e?.message ?? '')),
  );
  return forbidden
    ? 'This token needs Issues (read and write) and Pull requests (read-only) on this repo.'
    : 'GitHub could not run the query for this token.';
}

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

/** The text under a `##` or `###` heading, up to the next heading. */
function sectionOf(markdown, name) {
  const lines = String(markdown ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const at = lines.findIndex(
    (l) => /^#{2,3}\s/.test(l) && l.replace(/^#+/, '').trim().toLowerCase() === name.toLowerCase(),
  );
  if (at < 0) return '';
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^#{1,3}\s/.test(l));
  return rest
    .slice(0, end < 0 ? rest.length : end)
    .join('\n')
    .trim();
}

/** A stuck status's markdown as headed blocks of plain text, nothing cut. Code fence marks are dropped. */
export function detailSections(markdown) {
  const out = [];
  let heading = '';
  let lines = [];
  let fenced = false;
  const flush = () => {
    const text = lines.join('\n').trim();
    if (heading || text) out.push({ heading, text });
  };
  for (const line of String(markdown ?? '').split('\n')) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    const h = fenced ? null : /^#{1,6}\s+(.*)$/.exec(line.trim());
    if (h) {
      flush();
      heading = h[1].trim();
      lines = [];
    } else {
      lines.push(line);
    }
  }
  flush();
  return out;
}

const ASKS = /^(?:what to answer|question)\b/i;
/** The line's own closing words, which tell him to go to GitHub and answer there. */
const GO_REPLY =
  /\s*Reply (?:on PR #\d+ or this issue|on this issue) with `@line <your answer>` to resume\.\s*$/;

/** A stuck card's sections as what to answer, and what explains it. */
export function splitAsk(sections) {
  const from = sections.findIndex((s) => ASKS.test(s.heading));
  if (from < 0) return { question: [], why: sections };
  const next = sections.findIndex((s, i) => i > from && /^why\b/i.test(s.heading));
  const to = next < 0 ? sections.length : next;
  const question = sections
    .slice(from, to)
    .map(({ heading, text }) => ({
      heading: ASKS.test(heading) ? '' : heading,
      text: text.replace(GO_REPLY, ''),
    }))
    .filter((s) => s.heading || s.text);
  return { question, why: [...sections.slice(0, from), ...sections.slice(to)] };
}

const CODE_OR_QUOTE = /(```|~~~)[\s\S]*?(?:\1|$)|`[^`]*`|^\s*>.*$/gm;
/** As MENTION_RE in scripts/line/pr-feedback.mts, which is what the line goes by. */
const MENTION = /(?:^|[\s(])@(?:interlock-line(?:\[bot\])?|line)(?=$|[\s:,;.!?)])/i;
const OWN_MENTION = /^@(?:interlock-line(?:\[bot\])?|line)(?=$|[\s:,;.!?])[\s:,;]*/i;

/** Dan's answer that the line has not taken up yet: its status is always newer than one it has. */
function waitingReply(comments, status) {
  const since = Date.parse(status?.commentUpdatedAt ?? '');
  const c = comments
    .filter(
      (x) =>
        isDan(x.author) &&
        !(Date.parse(x.createdAt) <= since) &&
        MENTION.test(String(x.body ?? '').replace(CODE_OR_QUOTE, ' ')),
    )
    .pop();
  if (!c) return undefined;
  return { text: c.body.trim().replace(OWN_MENTION, ''), at: Date.parse(c.createdAt) };
}

/** The board's only write: a comment on the stuck issue, worded so the line takes it as an answer. */
export function replyRequest(number, text) {
  if (!issueUrl(number)) throw new Error('No such issue.');
  let said = String(text).trim().replace(OWN_MENTION, '');
  if (!said) throw new Error('Nothing to send.');
  // The line skips quotes, so a line he starts with > is sent as the character.
  said = said
    .split(/(```[\s\S]*?(?:```|$))/)
    .map((part, i) => (i % 2 ? part : part.replace(/^(\s*)>/gm, '$1\\>')))
    .join('');
  const block = /^(?:```|~~~|#{1,6}\s|[-*+]\s|\d+[.)]\s|\|)/.test(said);
  return {
    url: `${API}/repos/${BOARD.owner}/${BOARD.repo}/issues/${number}/comments`,
    method: 'POST',
    body: JSON.stringify({ body: `@line${block ? '\n\n' : ' '}${said}` }),
  };
}

const NO_DECISION =
  /^(?:none|n\/a|nil|nothing|no\s+high-leverage\s+decisions?(?:\s+made)?|none\s+beyond\s+the\s+card)\.?$/i;

/** The bullets under `## High-Leverage Decisions`, or on a `High-Leverage Decisions:` line. */
export function highLeverage(body) {
  const items = [];
  for (const raw of sectionOf(body, 'High-Leverage Decisions').split('\n')) {
    const line = raw.trim();
    // The blockquote is the line's own hold note, not a decision.
    if (!line || line.startsWith('>') || /^`?Guardrail:/.test(line)) continue;
    const bullet = /^(?:[-*•]|\d+\.)\s+/.exec(line);
    if (!bullet && /^\s/.test(raw) && items.length) items[items.length - 1] += ` ${line}`;
    else items.push(line.slice(bullet?.[0].length ?? 0));
  }
  for (const m of String(body ?? '').matchAll(
    /^\s*(?:[-*]\s+)?(?:\*\*)?High-Leverage Decisions(?:\*\*)?:[ \t]*(.+?)\s*$/gim,
  )) {
    items.push(m[1]);
  }
  const plain = items.map((d) => d.replaceAll('**', ''));
  return [...new Set(plain.filter((d) => !NO_DECISION.test(d)))];
}

/** Pictures and clips a PR body shows, or says it attached in a comment. */
export function visualCount(body) {
  const text = String(body ?? '');
  const images = text.match(/!\[[^\]]*\]\([^)]+\)|<img\b/gi)?.length ?? 0;
  const clips = text.match(/(?<!!)\[[^\]]*\]\([^)\s]+\.mp4(?:\?raw=true)?\)/gi)?.length ?? 0;
  const attached = /Visual proof \((\d+) artifacts?\) attached/.exec(text);
  return images + clips + Number(attached?.[1] ?? 0);
}

/** The tier the line wrote on its proposal, which the diff may have raised above the card's. */
function proposalTier(body) {
  return [...String(body ?? '').matchAll(/^- Tier: `(tier-[012])`/gm)].pop()?.[1];
}

const tierOf = (labels, body) =>
  labels.find((l) => /^tier-[012]$/.test(l)) ?? /^tier-[012]\b/.exec(sectionOf(body, 'Tier'))?.[0];

function surfaceOf(body) {
  const word = /^[A-Za-z]+/.exec(sectionOf(body, 'Surface'))?.[0].toLowerCase();
  return SURFACES.includes(word) ? word : undefined;
}

/** The same reading of `### Blocked by` as scripts/line/card.mts. */
function blockersOf(body) {
  const text = sectionOf(body, 'Blocked by');
  if (/^nothing\b/i.test(text)) return [];
  return [...new Set([...text.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))].filter((n) => n > 0);
}

/** `gate` or `review/check` on the head commit: pass, fail, pending, none, or unknown when unreadable. */
function checkState(rollup, context, refused) {
  const all = rollup?.contexts?.nodes ?? [];
  const state = all.find((c) => c?.context === context)?.state;
  if (state === 'SUCCESS') return 'pass';
  if (state === 'FAILURE' || state === 'ERROR') return 'fail';
  if (state === 'PENDING' || state === 'EXPECTED') return 'pending';
  return refused || !all.length || rollup.contexts.pageInfo?.hasNextPage ? 'unknown' : 'none';
}

const count = (n) => (Number.isInteger(n) && n >= 0 ? n : undefined);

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
  // As scripts/line/state.mts writes it: labeled lines, then a blank line, then a markdown body.
  const cut = lines.findIndex((l, i) => i >= 2 && (!l.trim() || /^#{1,6}\s/.test(l.trim())));
  const header = cut < 0 ? lines : lines.slice(0, cut);
  const details = cut < 0 ? '' : lines.slice(cut).join('\n').trim();
  let branch;
  let prNumber;
  let prDraft;
  let status = '';
  let updatedAt;
  let round;
  let ask = '';
  for (const raw of header.slice(2)) {
    const line = raw.trim();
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
    details,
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

const isControl = (i) => /^line control/i.test(i?.title ?? '');
const short = (v, max = 120) => (typeof v === 'string' ? v.slice(0, max) : '');
const minutes = (v) => (Number.isFinite(v) && v >= 0 ? v : undefined);
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max).filter(Boolean) : []);

function readAgent(a) {
  const { done, total } = a.plan ?? {};
  return {
    step: short(a.step, 20),
    by: a.by === 'claude' || a.by === 'agy' ? a.by : undefined,
    model: short(a.model, 40),
    since: Date.parse(a.since),
    doing: short(a.doing),
    plan:
      Number.isInteger(done) && Number.isInteger(total) && done >= 0 && done <= total && total > 0
        ? { done, total }
        : undefined,
    subs: list(a.subs, 6).map((s) => ({ name: short(s.name, 40), doing: short(s.doing) })),
  };
}

/** The line's own `<!-- line:pulse -->` comment (scripts/line/pulse.mts), or null when it has none. */
export function readPulse(issue) {
  const body = nodes(issue?.comments)
    .filter((c) => isLine(c.author) && String(c.body ?? '').startsWith('<!-- line:pulse -->'))
    .pop()?.body;
  if (!body) return null;
  let p;
  try {
    p = JSON.parse(body.replace(/\r/g, '').split('\n')[2]);
  } catch {
    return null;
  }
  const at = Date.parse(p?.at);
  if (p?.v !== 1 || !Number.isFinite(at)) return null;
  const every = Number.isFinite(p.everySeconds) ? p.everySeconds : 120;
  return {
    at,
    everyMs: Math.min(3600, Math.max(60, every)) * 1000,
    cards: list(p.cards, 12)
      .filter((c) => issueUrl(c.issue))
      .map((c) => {
        const [p50, p80] = [minutes(c.eta?.p50), minutes(c.eta?.p80)];
        const until = Date.parse(c.wait?.until);
        return {
          issue: c.issue,
          round: Number.isInteger(c.round) && c.round > 0 ? c.round : 1,
          agents: list(c.agents, 6).map(readAgent),
          over: c.over === true,
          eta:
            p50 === undefined || p80 === undefined
              ? undefined
              : { p50, p80, checksAt: minutes(c.eta.checksAt) },
          wait: Number.isFinite(until) ? { until, reason: short(c.wait.reason) } : undefined,
        };
      }),
  };
}

/** The developer guide's text, as the line last wrote it (scripts/line/guide.mts). */
function readGuide(issue) {
  const body = nodes(issue?.comments)
    .filter((c) => isLine(c.author) && String(c.body ?? '').startsWith('<!-- line:guide -->'))
    .pop()?.body;
  return body ? body.replace(/\r/g, '').split('\n').slice(1).join('\n').trim() : '';
}

/** The same from the answer to PULSE_QUERY. */
export const parsePulse = (raw) =>
  readPulse(
    nodes(raw?.data?.repository?.pinnedIssues)
      .map((n) => n.issue)
      .find(isControl),
  );

function triageOf(p, rollup, refused) {
  return {
    tier: proposalTier(p.body),
    gate: checkState(rollup, 'gate', refused),
    review: checkState(rollup, 'review/check', refused),
    conflicting: p.mergeable === 'CONFLICTING',
    additions: count(p.additions),
    deletions: count(p.deletions),
    files: count(p.changedFiles),
    visuals: typeof p.body === 'string' ? visualCount(p.body) : undefined,
    decisions: highLeverage(p.body),
  };
}

/** When the line itself last wrote a status or an alert, in epoch milliseconds. */
function lastLineWrite(issues) {
  const marked = issues
    .flatMap((i) => nodes(i.comments))
    .filter(
      (c) => isLine(c.author) && /^<!-- line:(?:status|alert|pulse)\b/.test(String(c.body ?? '')),
    );
  return freshestMs(...marked.map((c) => c.updatedAt || c.createdAt));
}

/** The line's own merged PRs: written by its App and carrying its proposal marker. */
function mergedByLine(rawPulls, now) {
  return nodes(rawPulls)
    .filter((p) => isLine(p.author) && /^\s*<!-- line:proposal /.test(String(p.body ?? '')))
    .map((p) => ({ pr: p, at: Date.parse(p.mergedAt ?? '') }))
    .filter(({ pr, at }) => prUrl(pr.number) && Number.isFinite(at))
    .sort((a, b) => b.at - a.at)
    .slice(0, MERGED_SHOWN)
    .map(({ pr, at }) => ({
      number: pr.number,
      url: prUrl(pr.number),
      title: String(pr.title ?? ''),
      tier: proposalTier(pr.body),
      by: isLine(pr.mergedBy) ? 'auto' : isDan(pr.mergedBy) ? 'by Dan' : '',
      mergedMinutes: Math.max(0, Math.floor((now - at) / 60_000)),
    }));
}

function indexPullRequests(rawPulls, heads, refused) {
  const rollups = new Map(
    nodes(heads).map((h) => [h.number, nodes(h.commits)[0]?.commit?.statusCheckRollup]),
  );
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
      triage: triageOf(p, rollups.get(p.number), refused),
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
      triage: fromClosing.triage,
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
        triage: live.triage,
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
      triage: fromBranch.triage,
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

/** The whole board from one GraphQL answer. `now` is epoch milliseconds. */
export function parseBoard(raw, now) {
  const repo = raw?.data?.repository;
  if (!repo) throw new Error('GitHub sent no repository');
  const controlIssue = nodes(repo.pinnedIssues)
    .map((n) => n.issue)
    .find(isControl);
  const control = readControl(controlIssue);
  const pulls = indexPullRequests(
    repo.pullRequests,
    repo.heads,
    (raw.errors ?? []).some(onChecksOnly),
  );
  const open = new Set([...nodes(repo.openIssues), ...nodes(repo.issues)].map((i) => i.number));
  const closed = new Set(nodes(repo.closedIssues).map((i) => i.number));
  let truncated = Boolean(
    repo.issues?.pageInfo?.hasNextPage || repo.pullRequests?.pageInfo?.hasNextPage,
  );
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
    // The status is the line's first comment on a card, so an old one can fall outside the page.
    if (!st && section !== 'queued' && i.comments?.pageInfo?.hasPreviousPage) truncated = true;
    const pr = resolvePr(card.number, st, pulls);
    const summary = golferLine(i.body);
    const phase = st?.phase || defaultPhase(section, labels);
    const rawStatus =
      section === 'attention'
        ? st?.status || st?.detail || st?.ask || 'Stuck — open the GitHub issue for details.'
        : st?.status || st?.detail || st?.ask || summary;
    const statusText =
      section === 'attention'
        ? rawStatus
            .replace(/^(?:(?:stuck|blocked)\s*:\s*)+/i, '')
            .replace(/ · Comment @line .*$/, '')
            .trim()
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
    if (section === 'proposed' && pr?.triage) {
      row.triage = {
        ...pr.triage,
        tier: pr.triage.tier ?? tierOf(labels, i.body),
        surface: surfaceOf(i.body),
      };
    }
    if (section === 'attention') {
      const { question, why } = splitAsk(detailSections(st?.details));
      row.question = question;
      row.details = why;
      const start = statusText.replace(/…$/, '');
      if (question.some((q) => q.heading.startsWith(start) || q.text.startsWith(start))) {
        row.status = '';
      }
      // The line answers to `stuck` alone.
      if (labels.includes('stuck')) {
        row.asks = `${rawStatus}\n${st?.details ?? ''}`;
        row.reply = waitingReply(card.comments, st);
      }
    }
    if (section === 'queued') {
      row.priority = PRIORITY_LABELS.filter((l) => labels.includes(l));
      row.tier = tierOf(labels, i.body);
      row.surface = surfaceOf(i.body);
      row.blockedBy = blockersOf(i.body).map((number) => ({
        number,
        state: open.has(number) ? 'open' : closed.has(number) ? 'closed' : 'unknown',
      }));
    }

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

  const lastWrite = lastLineWrite([...nodes(repo.issues), ...(controlIssue ? [controlIssue] : [])]);
  const quietMinutes = lastWrite === null ? null : Math.floor((now - lastWrite) / 60_000);

  return {
    proposed,
    active,
    attention,
    queued,
    merged: mergedByLine(repo.mergedPrs, now),
    stale:
      active.length && (quietMinutes === null || quietMinutes > STALE_MINUTES)
        ? { minutes: quietMinutes }
        : null,
    truncated,
    alerts: control.alerts,
    guide: readGuide(controlIssue),
    pulse: readPulse(controlIssue),
    control: { number: control.number, switch: control.switch },
  };
}

/** One read-only GraphQL request. The board makes no writes to GitHub. */
export function queryRequest(query = QUERY) {
  return {
    method: 'POST',
    url: `${API}/graphql`,
    body: JSON.stringify({ query, variables: { owner: BOARD.owner, repo: BOARD.repo } }),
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
