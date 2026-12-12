import type { PluginCategory, SettingsSchema } from '../../shared/settings.ts';

export const id = 'UpVsDown';
export const pluginName = 'Up vs Down';
export const description =
  'Outline fake ticks and fake numbers in #up-vs-down, and pause you with a popup before you send the wrong number';
export const category: PluginCategory = 'hackclub';
export const defaultEnabled = false;

export const settings = {
  team: {
    type: 'select',
    label: 'Your team',
    description: "Which side you count on. The send guard only lets your side's next number through.",
    default: 'down',
    options: [
      { value: 'up', label: 'UP (counts up)' },
      { value: 'down', label: 'DOWN (counts down)' },
    ],
  },
  channelId: {
    type: 'text',
    label: 'Channel',
    description: 'Channel ID to watch. Blank disables the plugin.',
    default: 'C09G5EA0EJY',
    maxLength: 32,
  },
  verifierUserId: {
    type: 'text',
    label: 'Verifier user ID',
    description: 'The only user whose checkmark is real. Blank disables tick checks.',
    default: 'U06S3FC26F6',
    maxLength: 32,
  },
  outlineColor: {
    type: 'color',
    label: 'Outline colour',
    default: '#ff0000',
  },
  blockSends: {
    type: 'boolean',
    label: 'Block wrong numbers',
    description: "Pause you with a popup when the number you typed is not your team's next move.",
    default: true,
  },
  flagOffSequence: {
    type: 'boolean',
    label: 'Flag off-sequence numbers',
    description: 'Outline numbers that are not next to the count. Racing posts are given a grace window.',
    default: true,
  },
} as const satisfies SettingsSchema;
