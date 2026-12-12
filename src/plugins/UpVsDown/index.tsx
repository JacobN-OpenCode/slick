import {
  SlickPlugin,
  type Block,
  type ComponentType,
  type RtmEvent,
  type SendCheckContext,
  type SlackMessage,
} from '$slick';
import * as meta from './meta.ts';
import {
  NOT_A_NUMBER,
  VERDICT_LABELS,
  blocksToText,
  expectedNext,
  isReply,
  makeEntry,
  messageText,
  ms,
  parseNumber,
  replay,
  type Entry,
  type MessageLike,
  type Team,
  type Verdict,
} from './game.ts';

const ROW_COMPONENTS = ['MessageWrapper', 'ThreadRootGeneric', 'ThreadReplyGeneric'] as const;
const SKIP_SUBTYPES = new Set([
  'message_changed',
  'message_deleted',
  'tombstone',
  'thread_hidden',
  'channel_join',
  'channel_leave',
  'channel_name',
  'channel_topic',
  'channel_purpose',
]);

type RowProps = {
  msg?: SlackMessage;
  message?: SlackMessage;
  channelId?: string;
  className?: string;
};

export default class UpVsDown extends SlickPlugin<typeof meta.settings> {
  static readonly requiredAPIs = ['addSendCheck', 'messages', 'modal', 'react', 'redux', 'rtm'] as const;
  static readonly id = meta.id;
  static readonly pluginName = meta.pluginName;
  static readonly description = meta.description;
  static readonly category = meta.category;
  static readonly authors = '<@U0AEYDUCLKF>';
  static readonly defaultEnabled = meta.defaultEnabled;
  static readonly settings = meta.settings;
  static readonly liveSettings = ['outlineColor'];

  private readonly entries = new Map<string, Entry>();
  private verdicts = new Map<string, Verdict>();
  private current: number | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;

  private get channelId(): string {
    return typeof this.config.channelId === 'string' ? this.config.channelId.trim() : '';
  }

  private get verifier(): string {
    return typeof this.config.verifierUserId === 'string' ? this.config.verifierUserId.trim() : '';
  }

  private get team(): Team {
    return this.config.team === 'up' ? 'up' : 'down';
  }

  start() {
    this.api.signal.addEventListener('abort', () => this.stop(), { once: true });
    this.api.setStyle(this.css(), 'uvd');
    this.patchRows();
    this.api.rtm.on('message', (event) => this.onMessage(event));
    this.api.rtm.on('reaction_added', (event) => this.onReaction(event, true));
    this.api.rtm.on('reaction_removed', (event) => this.onReaction(event, false));
    this.api.rtm.on('message_changed', (event) => this.onEdit(event));
    this.api.addSendCheck((blocks, context) => this.check(blocks, context));
    void this.seed();
  }

  onSettingsChange() {
    this.api.setStyle(this.css(), 'uvd');
    this.changed();
  }

  stop() {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
  }

  private async seed() {
    const channel = this.channelId;
    if (!channel) return;
    try {
      const history = await this.api.userAPI<{ messages?: unknown[] }>(
        'conversations.history',
        { channel, limit: '200' },
        { signal: this.api.signal },
      );
      if (this.api.signal.aborted) return;
      const messages = Array.isArray(history.messages) ? history.messages : [];
      let added = 0;
      for (const message of messages) {
        if (!message || typeof message !== 'object') continue;
        const value = message as MessageLike;
        const ts = typeof value.ts === 'string' ? value.ts : '';
        if (!ts || isReply(value, ts)) continue;
        const key = `${channel}:${ts}`;
        if (this.entries.has(key)) continue;
        this.entries.set(key, makeEntry(key, ms(ts) ?? Date.now(), value, this.verifier));
        added++;
      }
      this.log(`tracking ${this.entries.size} messages (${added} from history)`);
      this.changed();
    } catch (error) {
      if (!this.api.signal.aborted) this.log('could not load history', error);
    }
  }

  private onMessage(event: RtmEvent) {
    const channel = typeof event.channel === 'string' ? event.channel : '';
    if (!channel || channel !== this.channelId || event.hidden) return;
    if (SKIP_SUBTYPES.has(typeof event.subtype === 'string' ? event.subtype : '')) return;
    const ts = typeof event.ts === 'string' ? event.ts : '';
    if (!ts || isReply(event, ts)) return;
    const key = `${channel}:${ts}`;
    if (this.entries.has(key)) return;
    this.entries.set(key, makeEntry(key, ms(ts) ?? Date.now(), event, this.verifier));
    this.changed();
  }

  private onReaction(event: RtmEvent, added: boolean) {
    const item = event.item as MessageLike | undefined;
    const channel = typeof item?.channel === 'string' ? item.channel : '';
    const ts = typeof item?.ts === 'string' ? item.ts : '';
    const name = typeof event.reaction === 'string' ? event.reaction : '';
    const user = typeof event.user === 'string' ? event.user : '';
    if (channel !== this.channelId || !ts || !user) return;
    if (name !== 'white_check_mark' && name !== 'bangbang') return;
    if (isReply(item!, ts)) return;

    const key = `${channel}:${ts}`;
    let entry = this.entries.get(key);
    if (!entry) {
      entry = this.loadRaw(channel, ts);
      if (!entry) return;
      this.entries.set(key, entry);
    }

    const target = name === 'white_check_mark' ? entry.checks : entry.bangs;
    if (added) target.add(user);
    else target.delete(user);

    const verifier = this.verifier;
    if (name === 'white_check_mark' && verifier !== '' && user === verifier) {
      const at = ms(typeof event.ts === 'string' ? event.ts : '');
      entry.tickAt = added ? (at ?? entry.at) : null;
      entry.tickApprox = added && at === null;
    }
    this.changed();
  }

  private onEdit(event: RtmEvent) {
    const next = event.message as MessageLike | undefined;
    if (!next || typeof next !== 'object') return;
    const channel =
      (typeof next.channel === 'string' && next.channel) || (typeof event.channel === 'string' ? event.channel : '');
    const ts = typeof next.ts === 'string' ? next.ts : '';
    if (channel !== this.channelId || !ts || isReply(next, ts)) return;

    const key = `${channel}:${ts}`;
    const previous = this.entries.get(key) ?? this.loadRaw(channel, ts);
    if (!previous) return;

    const text = messageText(next);
    const parsed = text === null ? NOT_A_NUMBER : parseNumber(text);
    const edited = next.edited;
    const editedTs = edited && typeof edited === 'object' ? (edited as MessageLike).ts : undefined;
    const editedAt = typeof editedTs === 'string' ? ms(editedTs) : ms(typeof event.ts === 'string' ? event.ts : '');

    this.entries.set(key, {
      ...previous,
      text,
      numeric: parsed.numeric,
      value: parsed.value,
      tampered: parsed.tampered,
      editedAt: text === previous.text ? previous.editedAt : (editedAt ?? previous.editedAt),
    });
    this.changed();
  }

  private loadRaw(channel: string, ts: string): Entry | undefined {
    const raw = this.api.messages.getRawMessage(channel, ts);
    if (!raw) return undefined;
    if (isReply(raw, ts)) return undefined;
    return makeEntry(`${channel}:${ts}`, ms(ts) ?? Date.now(), raw, this.verifier);
  }

  private changed() {
    const result = replay(this.entries.values(), Date.now(), this.flagOffSequence, this.verifier);
    this.verdicts = result.verdicts;
    this.current = result.current;
    this.scheduleRefresh(result.refreshAt);
    this.api.redux.refresh();
  }

  /** Off-sequence verdicts mature after the grace window, so they need one more pass. */
  private scheduleRefresh(at: number | null) {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (at === null) return;
    this.refreshTimer = setTimeout(
      () => {
        this.refreshTimer = null;
        this.changed();
      },
      Math.max(0, at - Date.now()) + 25,
    );
  }

  private get flagOffSequence(): boolean {
    return this.config.flagOffSequence !== false;
  }

  private css(): string {
    const color = /^#[0-9a-fA-F]{3,8}$/.test(String(this.config.outlineColor))
      ? String(this.config.outlineColor)
      : '#ff0000';
    return `
      .slick-uvd-fake { outline: 2px solid ${color} !important; outline-offset: -2px; border-radius: 6px; }
      .slick-uvd-badge {
        display: block; width: fit-content; margin: 2px 0 4px 54px; padding: 1px 7px;
        border: 1px solid ${color}; border-radius: 999px; background: rgba(255, 0, 0, .14);
        background: color-mix(in srgb, ${color} 16%, transparent);
        color: ${color}; font-size: 11px; font-weight: 700; line-height: 16px;
        letter-spacing: .04em; text-transform: uppercase;
      }
    `;
  }

  private patchRows() {
    for (const name of ROW_COMPONENTS) {
      this.api.patchComponent<RowProps>(name, (Original) => (props) => this.renderRow(Original, props));
    }
  }

  private renderRow(Original: ComponentType<RowProps>, props: RowProps) {
    const React = this.api.react;
    const version = this.api.redux.usePatchVersion();
    const msg = props.msg ?? props.message;
    const channel = (typeof msg?.channel === 'string' && msg.channel) || props.channelId || '';
    const ts = typeof msg?.ts === 'string' ? msg.ts : '';
    const verdict = React.useMemo(
      () => (channel && ts ? this.verdicts.get(`${channel}:${ts}`) : undefined),
      [channel, ts, version],
    );
    if (!verdict) return React.createElement(Original, props);

    return React.createElement(
      'div',
      { className: [props.className, 'slick-uvd-fake'].filter(Boolean).join(' ') },
      React.createElement(Original, props),
      React.createElement('span', { className: 'slick-uvd-badge' }, VERDICT_LABELS[verdict]),
    );
  }

  private async check(blocks: Block[], context: SendCheckContext): Promise<boolean> {
    try {
      if (!this.config.blockSends) return true;
      const channel = this.channelId;
      if (!channel || context.channelId !== channel || context.threadTs) return true;

      const text = blocksToText(blocks);
      if (text === null) return true;
      const parsed = parseNumber(text);
      if (!parsed.numeric) return true;

      const current = this.current;
      if (current === null) return true;
      const expected = expectedNext(current, this.team);
      if (parsed.value !== null && parsed.value === expected) return true;
      if (this.api.signal.aborted || this.api.isActive?.() === false) return true;

      const React = this.api.react;
      const team = this.team === 'up' ? 'UP' : 'DOWN';
      await this.api.modal.alert({
        title: 'WRONG NUMBER!!',
        body: React.createElement(
          'div',
          null,
          React.createElement(
            'p',
            null,
            `You typed ${parsed.value ?? text}. You're on team ${team}, so the next number should have been ${expected}.`,
          ),
          React.createElement('p', null, `The game is at ${current}.`),
        ),
      });
      return false;
    } catch (error) {
      this.log('could not check message', error);
      return true;
    }
  }
}
