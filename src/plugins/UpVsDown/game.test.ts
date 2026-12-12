import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EDIT_ORDER_SLACK_MS,
  blocksToText,
  expectedNext,
  isReply,
  makeEntry,
  messageText,
  ms,
  parseNumber,
  parsePenalty,
  replay,
  resolveMrkdwn,
  type Entry,
  type MessageLike,
} from './game.ts';

const VERIFIER = 'U06S3FC26F6';
const HUMAN = 'U0000000001';
const TS0 = 1_760_000_000;

const at = (seconds: number) => (TS0 + seconds) * 1000;

function entry(seconds: number, text: string, extra: MessageLike = {}): Entry {
  const ts = `${TS0 + seconds}`;
  return makeEntry(`C09G5EA0EJY:${ts}`, ms(ts)!, { ts, text, user: HUMAN, ...extra }, VERIFIER);
}

const check = (users: string[]) => [{ name: 'white_check_mark', users }];
const bang = (users: string[]) => [{ name: 'bangbang', users }];

test('parseNumber reads plain and rule-approved formatted numbers', () => {
  for (const text of ['34', '*34*', '_34_', '~~34~~', '`34`', '***34***', '-7']) {
    const parsed = parseNumber(text);
    assert.equal(parsed.numeric, true, text);
    assert.equal(parsed.value, text === '-7' ? -7 : 34, text);
    assert.equal(parsed.tampered, false, text);
  }
});

test('parseNumber ignores chat', () => {
  for (const text of ['', '-', 'nope', '34!!', '34 and 5', '3 4', '1 2 3']) {
    assert.equal(parseNumber(text).numeric, false, JSON.stringify(text));
  }
});

test('parseNumber flags invisible characters and lookalike digits', () => {
  const disguised: [string, number][] = [
    ['‎34', 34],
    ['34​', 34],
    ['３４', 34],
    ['٣٤', 34],
    ['3́4', 34],
  ];
  for (const [text, value] of disguised) {
    const parsed = parseNumber(text);
    assert.equal(parsed.numeric, true, JSON.stringify(text));
    assert.equal(parsed.value, value, JSON.stringify(text));
    assert.equal(parsed.tampered, true, JSON.stringify(text));
  }
});

test('parseNumber keeps absurd lengths out of the safe range', () => {
  const parsed = parseNumber('12345678901234567890');
  assert.equal(parsed.numeric, true);
  assert.equal(parsed.value, null);
  assert.equal(parsed.tampered, false);
});

test('blocksToText reads Block Kit and refuses what it does not understand', () => {
  const bold = [
    {
      type: 'rich_text',
      elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: '34', style: { bold: true } }] }],
    },
  ];
  assert.equal(blocksToText(bold), '34');
  assert.equal(
    blocksToText([{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'mystery' }] }] }]),
    null,
  );
});

test('messageText prefers Block Kit and resolves mrkdwn otherwise', () => {
  assert.equal(messageText({ text: '*34*' }), '*34*');
  assert.equal(messageText(null), null);
  assert.equal(resolveMrkdwn('<@U1>34'), '@34');
  assert.equal(resolveMrkdwn('<#C1>34'), '#34');
  assert.equal(resolveMrkdwn('<https://example.com|34>'), '34');
});

test('parsePenalty reads the count a penalty resets to', () => {
  assert.equal(
    parsePenalty("That's not the right number! Counting resumes from 34, meaning the next number is 33 or 35."),
    34,
  );
  assert.equal(parsePenalty('stupid timings'), null);
});

test('expectedNext follows the team', () => {
  assert.equal(expectedNext(34, 'up'), 35);
  assert.equal(expectedNext(34, 'down'), 33);
  assert.equal(expectedNext(-5, 'down'), -6);
});

test('isReply tells a thread reply from a channel message', () => {
  assert.equal(isReply({ thread_ts: '1.1' }, '1.1'), false);
  assert.equal(isReply({ thread_ts: '1.1' }, '1.2'), true);
  assert.equal(isReply({}, '1.2'), false);
});

test('makeEntry reads reactions, ticks and penalties', () => {
  const ticked = entry(0, '34', { reactions: check([VERIFIER]) });
  assert.equal(ticked.tickAt, at(0));
  assert.equal(ticked.tickApprox, true);
  assert.equal(ticked.numeric, true);

  const faked = entry(0, '34', { reactions: check([HUMAN]) });
  assert.equal(faked.checks.has(VERIFIER), false);
  assert.equal(faked.tickAt, null);

  const penalty = entry(0, 'Counting resumes from 40, meaning the next number is 39 or 41.', { bot_id: 'B1' });
  assert.equal(penalty.penalty, 40);
  assert.equal(penalty.numeric, false);
  assert.equal(entry(0, 'Counting resumes from 40').penalty, null);

  assert.equal(entry(0, '34', { reactions: bang([VERIFIER]) }).bangs.has(VERIFIER), true);
  assert.equal(entry(0, '34', { reactions: bang([HUMAN]) }).bangs.has(VERIFIER), false);
});

test('replay: a checkmark the verifier never gave is a fake tick', () => {
  const faked = entry(0, '34', { reactions: check([HUMAN]) });
  const result = replay([faked], at(30), true, VERIFIER);
  assert.equal(result.verdicts.get(faked.key), 'fake-tick');
  assert.equal(result.current, null);
});

test('replay: a bangbang from the verifier rejects the number', () => {
  const wrong = entry(0, '99', { reactions: bang([VERIFIER]) });
  assert.equal(replay([wrong], at(30), true, VERIFIER).verdicts.get(wrong.key), 'bot-rejected');
});

test('replay: hidden characters outrank every other verdict', () => {
  const disguised = entry(0, '‎99', { reactions: check([HUMAN]), bot_id: 'B1' });
  disguised.bangs.add(VERIFIER);
  assert.equal(replay([disguised], at(30), true, VERIFIER).verdicts.get(disguised.key), 'hidden-chars');
});

test('replay: off-sequence waits out the grace window', () => {
  const base = entry(0, '34', { reactions: check([VERIFIER]) });
  const odd = entry(20, '99');

  const early = replay([base, odd], at(25), true, VERIFIER);
  assert.equal(early.verdicts.has(odd.key), false);
  assert.equal(early.refreshAt, at(30));

  const late = replay([base, odd], at(30), true, VERIFIER);
  assert.equal(late.verdicts.get(odd.key), 'off-sequence');
  assert.equal(late.refreshAt, null);
  assert.equal(late.current, 34);
});

test('replay: a racing post stays legal against the count it was posted for', () => {
  const before = entry(-10, '34', { reactions: check([VERIFIER]) });
  const landed = entry(0, '33', { reactions: check([VERIFIER]) });
  const racing = entry(1, '35');
  const result = replay([before, landed, racing], at(30), true, VERIFIER);
  assert.equal(result.verdicts.has(racing.key), false);
  assert.equal(result.current, 33);
});

test('replay: the next legal number and plain chat are left alone', () => {
  const base = entry(0, '34', { reactions: check([VERIFIER]) });
  const next = entry(20, '33');
  const chat = entry(21, 'stupid timings');
  const result = replay([base, next, chat], at(30), true, VERIFIER);
  assert.equal(result.verdicts.size, 0);
  assert.equal(result.current, 34);
});

test('replay: a penalty message moves the count', () => {
  const penalty = entry(0, 'Counting resumes from 40, meaning the next number is 39 or 41.', { bot_id: 'B1' });
  const result = replay([penalty], at(30), true, VERIFIER);
  assert.equal(result.current, 40);
  assert.equal(result.verdicts.size, 0);
});

test('replay: off-sequence can be turned off', () => {
  const base = entry(0, '34', { reactions: check([VERIFIER]) });
  const odd = entry(20, '99');
  const result = replay([base, odd], at(30), false, VERIFIER);
  assert.equal(result.verdicts.size, 0);
  assert.equal(result.refreshAt, null);
});

test('replay: a blank verifier id never calls a check fake', () => {
  const faked = entry(0, '34', { reactions: check([HUMAN]) });
  assert.equal(replay([faked], at(30), true, '').verdicts.size, 0);
});

test('replay: an edit after a live tick is a verdict', () => {
  const ticked = entry(0, '34', { reactions: check([VERIFIER]) });
  ticked.tickApprox = false;
  ticked.editedAt = at(5);
  assert.equal(replay([ticked], at(30), true, VERIFIER).verdicts.get(ticked.key), 'edited-after-tick');
});

test('replay: a history edit too close to the post is left alone', () => {
  const close = entry(0, '34', { reactions: check([VERIFIER]) });
  close.editedAt = at(0) + 5_000;
  assert.equal(replay([close], at(30), true, VERIFIER).verdicts.has(close.key), false);

  const late = entry(0, '34', { reactions: check([VERIFIER]) });
  late.editedAt = at(0) + EDIT_ORDER_SLACK_MS + 1_000;
  assert.equal(replay([late], at(30), true, VERIFIER).verdicts.get(late.key), 'edited-after-tick');
});
