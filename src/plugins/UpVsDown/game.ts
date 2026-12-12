// #up-vs-down rules. No Slack imports: everything here is decided from a
// message's text, its reactions and the count timeline, so it can be tested
// without a client.

export type Team = 'up' | 'down';

export type Verdict = 'hidden-chars' | 'bot-rejected' | 'fake-tick' | 'edited-after-tick' | 'off-sequence';

/** Off-sequence waits this long before outlining, so in-flight ticks can land. */
export const GRACE_MS = 10_000;
/** Counts stay legal for this long before a message, covering a tick that was in flight. */
export const SEQUENCE_WINDOW_MS = 3_000;
/** History cannot order a reaction against an edit, so a much later edit is the only safe read. */
export const EDIT_ORDER_SLACK_MS = 15_000;

export const VERDICT_LABELS: Record<Verdict, string> = {
  'hidden-chars': 'hidden chars',
  'bot-rejected': 'bot says no',
  'fake-tick': 'fake tick',
  'edited-after-tick': 'edited after tick',
  'off-sequence': 'off sequence',
};

export type Parsed = { numeric: boolean; value: number | null; tampered: boolean };

export const NOT_A_NUMBER: Parsed = { numeric: false, value: null, tampered: false };

export type Entry = {
  key: string;
  /** Message time in ms. */
  at: number;
  text: string | null;
  numeric: boolean;
  value: number | null;
  tampered: boolean;
  /** Count a penalty message resets the game to, else null. */
  penalty: number | null;
  checks: Set<string>;
  bangs: Set<string>;
  editedAt: number | null;
  tickAt: number | null;
  /** True when the tick time is only the message time, because history carries no reaction times. */
  tickApprox: boolean;
};

export type TimelinePoint = { at: number; n: number };

export type Replay = {
  verdicts: Map<string, Verdict>;
  current: number | null;
  /** When the next off-sequence verdict matures, so a refresh can be scheduled. */
  refreshAt: number | null;
};

/** Formatting the rules explicitly allow; parseNumber strips them before reading the digits. */
const MARKERS = /[*_~`]/g;
const INVISIBLE = /[\p{Cf}\p{M}]+/gu;
const ND = /\p{Nd}/u;
const INTEGER = /^-?\d{1,15}$/;
const ANY_INTEGER = /^-?\d+$/;
const PENALTY = /counting resumes from\s+(-?\d+)/i;

/** Decimal blocks whose zero is the first code point. NFKC already covers the rest. */
const DIGIT_BLOCKS: readonly (readonly [number, number])[] = [
  [0x0030, 0x0039],
  [0x0660, 0x0669],
  [0x06f0, 0x06f9],
  [0x0966, 0x096f],
  [0x09e6, 0x09ef],
  [0x0a66, 0x0a6f],
  [0x0be6, 0x0bef],
  [0x0c66, 0x0c6f],
  [0x0ce6, 0x0cef],
  [0x0d66, 0x0d6f],
  [0x0de6, 0x0def],
  [0x0e50, 0x0e59],
  [0x0ed0, 0x0ed9],
  [0x0f20, 0x0f29],
  [0x1040, 0x1049],
  [0x17e0, 0x17e9],
  [0x1810, 0x1819],
  [0x1946, 0x194f],
  [0x1b50, 0x1b59],
  [0x1bb0, 0x1bb9],
  [0xa620, 0xa629],
  [0xa8d0, 0xa8d9],
  [0xa900, 0xa909],
  [0xa9d0, 0xa9d9],
  [0xa9f0, 0xa9f9],
  [0xaa50, 0xaa59],
  [0xabf0, 0xabf9],
  [0xff10, 0xff19],
  [0x104a0, 0x104a9],
  [0x10d30, 0x10d39],
  [0x1fbf0, 0x1fbf9],
];

function digitValue(codePoint: number): number | null {
  for (const [start, end] of DIGIT_BLOCKS) {
    if (codePoint >= start && codePoint <= end) {
      const value = codePoint - start;
      return value <= 9 ? value : null;
    }
  }
  return null;
}

function foldDigits(text: string): string {
  let out = '';
  for (const char of text) {
    const value = ND.test(char) ? digitValue(char.codePointAt(0)!) : null;
    out += value === null ? char : String(value);
  }
  return out;
}

/**
 * Reads a message as the count's next number. `tampered` means the visible digits
 * only lined up after dropping invisible characters or folding lookalike digits.
 */
export function parseNumber(raw: string): Parsed {
  const base = raw.replace(MARKERS, '').trim();
  const folded = foldDigits(base.normalize('NFKC')).replace(INVISIBLE, '').trim();
  if (!ANY_INTEGER.test(folded)) return NOT_A_NUMBER;
  return { numeric: true, value: INTEGER.test(folded) ? Number(folded) : null, tampered: folded !== base };
}

function nodeText(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  const value = node as Record<string, unknown>;
  const elements = Array.isArray(value.elements) ? value.elements : null;
  switch (value.type) {
    case 'rich_text':
    case 'expanded_rich_text':
    case 'rich_text_section':
    case 'rich_text_preformatted':
      return elements ? join(elements, '') : null;
    case 'rich_text_list':
      return elements ? join(elements, '\n') : null;
    case 'rich_text_quote': {
      if (!elements) return null;
      const quoted = join(elements, '\n');
      return quoted === null
        ? null
        : quoted
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n');
    }
    case 'text':
    case 'plain_text':
    case 'mrkdwn':
      return typeof value.text === 'string' ? value.text : null;
    case 'link':
      return typeof value.text === 'string' ? value.text : typeof value.url === 'string' ? value.url : '';
    case 'emoji':
      return typeof value.name === 'string' ? `:${value.name}:` : null;
    case 'user':
    case 'usergroup':
    case 'broadcast':
      return '@';
    case 'channel':
      return '#';
    case 'date':
      return typeof value.fallback === 'string' ? value.fallback : null;
    default:
      // An unknown leaf makes the whole message unreadable rather than half a number.
      return elements ? join(elements, '') : null;
  }
}

function join(elements: unknown[], separator: string): string | null {
  const parts: string[] = [];
  for (const element of elements) {
    const text = nodeText(element);
    if (text === null) return null;
    parts.push(text);
  }
  return parts.join(separator);
}

/** Block Kit to text, or null when a node type is not understood. */
export function blocksToText(blocks: unknown[]): string | null {
  const parts: string[] = [];
  for (const block of blocks) {
    const text = nodeText(block);
    if (text === null) return null;
    parts.push(text);
  }
  return parts.join('\n');
}

/** Resolves the mrkdwn Slack falls back to when a message carries no blocks. */
export function resolveMrkdwn(text: string): string {
  return text
    .replace(/<([^>|]+)\|([^>]+)>/g, '$2')
    .replace(/<([^>]+)>/g, (_match, inner: string) =>
      inner.startsWith('#') ? '#' : inner.startsWith('@') || inner.startsWith('!') ? '@' : inner,
    );
}

export type MessageLike = Record<string, unknown>;

/** Threads are discussion; only a channel's own messages are count moves. */
export function isReply(message: MessageLike, ts: string): boolean {
  const threadTs = typeof message.thread_ts === 'string' ? message.thread_ts : '';
  return threadTs !== '' && threadTs !== ts;
}

/** The text a human sees, preferring Block Kit over the mrkdwn fallback. */
export function messageText(message: MessageLike | null | undefined): string | null {
  if (!message) return null;
  if (Array.isArray(message.blocks)) return blocksToText(message.blocks);
  return typeof message.text === 'string' ? resolveMrkdwn(message.text) : null;
}

export function parsePenalty(text: string | null): number | null {
  if (!text) return null;
  const match = PENALTY.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

export function expectedNext(current: number, team: Team): number {
  return current + (team === 'up' ? 1 : -1);
}

export function makeEntry(key: string, at: number, message: MessageLike, verifier: string): Entry {
  const text = messageText(message);
  const parsed = text === null ? NOT_A_NUMBER : parseNumber(text);
  const checks = new Set<string>();
  const bangs = new Set<string>();
  const reactions = Array.isArray(message.reactions) ? message.reactions : [];
  for (const reaction of reactions) {
    if (!reaction || typeof reaction !== 'object') continue;
    const value = reaction as MessageLike;
    const target = value.name === 'white_check_mark' ? checks : value.name === 'bangbang' ? bangs : null;
    if (!target || !Array.isArray(value.users)) continue;
    for (const user of value.users) if (typeof user === 'string') target.add(user);
  }
  const edited = message.edited;
  const editedTs = edited && typeof edited === 'object' ? (edited as MessageLike).ts : undefined;
  const editedAt = typeof editedTs === 'string' ? ms(editedTs) : null;
  const ticked = verifier !== '' && checks.has(verifier);
  return {
    key,
    at,
    text,
    numeric: parsed.numeric,
    value: parsed.value,
    tampered: parsed.tampered,
    penalty: penaltyOf(message, text, verifier),
    checks,
    bangs,
    editedAt,
    tickAt: ticked ? at : null,
    tickApprox: ticked,
  };
}

function penaltyOf(message: MessageLike, text: string | null, verifier: string): number | null {
  if (!text) return null;
  const fromVerifier = verifier !== '' && message.user === verifier;
  if (!fromVerifier && !message.bot_id && !message.app_id && !message.bot_profile) return null;
  return parsePenalty(text);
}

export function ms(timestamp: string): number | null {
  const value = Number(timestamp) * 1000;
  return Number.isFinite(value) ? value : null;
}

/** Counts that were in effect from just before `at` up to it, oldest last. */
function candidatesAt(timeline: readonly TimelinePoint[], at: number): number[] {
  if (!timeline.length || timeline[0]!.at > at) return [];
  let low = 0;
  let high = timeline.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (timeline[middle]!.at <= at) low = middle + 1;
    else high = middle;
  }
  const cutoff = at - SEQUENCE_WINDOW_MS;
  const out: number[] = [];
  for (let index = low - 1; index >= 0; index--) {
    out.push(timeline[index]!.n);
    if (index > 0 && timeline[index]!.at <= cutoff) break;
  }
  return out;
}

function adjacent(value: number | null, candidates: readonly number[]): boolean {
  if (value === null) return false;
  return candidates.some((count) => Math.abs(value - count) === 1);
}

export function judge(
  entry: Entry,
  now: number,
  flagOffSequence: boolean,
  verifier: string,
  candidates: readonly number[],
): Verdict | null {
  if (entry.numeric && entry.tampered) return 'hidden-chars';
  // Without the verifier's id nothing below can be told apart from a human's reaction.
  if (verifier === '') return null;
  if (entry.bangs.has(verifier)) return 'bot-rejected';
  if (entry.numeric && entry.checks.size > 0 && !entry.checks.has(verifier)) return 'fake-tick';
  if (entry.tickAt !== null && entry.editedAt !== null && entry.editedAt > entry.tickAt + slackFor(entry)) {
    return 'edited-after-tick';
  }
  if (
    entry.numeric &&
    flagOffSequence &&
    candidates.length > 0 &&
    now - entry.at >= GRACE_MS &&
    !adjacent(entry.value, candidates)
  ) {
    return 'off-sequence';
  }
  return null;
}

function slackFor(entry: Entry): number {
  return entry.tickApprox ? EDIT_ORDER_SLACK_MS : 0;
}

/** Replays every message against the count as it stood, then returns the verdicts and the live count. */
export function replay(entries: Iterable<Entry>, now: number, flagOffSequence: boolean, verifier: string): Replay {
  const events: { at: number; rank: number; entry: Entry }[] = [];
  for (const entry of entries) {
    events.push({ at: entry.at, rank: 0, entry });
    if (entry.penalty !== null) events.push({ at: entry.at, rank: 1, entry });
    if (entry.tickAt !== null && entry.value !== null) events.push({ at: entry.tickAt, rank: 2, entry });
  }
  events.sort((a, b) => a.at - b.at || a.rank - b.rank);

  const timeline: TimelinePoint[] = [];
  const verdicts = new Map<string, Verdict>();
  let current: number | null = null;
  let refreshAt: number | null = null;

  const apply = (at: number, count: number) => {
    if (timeline.length && timeline[timeline.length - 1]!.n === count) return;
    timeline.push({ at, n: count });
  };

  for (const event of events) {
    const entry = event.entry;
    if (event.rank === 0) {
      const candidates = candidatesAt(timeline, entry.at);
      const verdict = judge(entry, now, flagOffSequence, verifier, candidates);
      if (verdict) verdicts.set(entry.key, verdict);
      else if (flagOffSequence && entry.numeric && candidates.length && now - entry.at < GRACE_MS) {
        const matures = entry.at + GRACE_MS;
        refreshAt = refreshAt === null ? matures : Math.min(refreshAt, matures);
      }
      continue;
    }
    const count = event.rank === 1 ? entry.penalty : entry.value;
    if (count === null) continue;
    apply(event.at, count);
    current = count;
  }

  return { verdicts, current, refreshAt };
}
