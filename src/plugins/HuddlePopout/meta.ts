import type { PluginCategory, SettingsSchema } from '../../shared/settings.ts';

export const id = 'HuddlePopout';
export const pluginName = 'Huddle Pop Out';
export const description =
  'Hover or click a video in a huddle for a Pop out button, then watch that person in a window of their own that resizes freely';
export const category: PluginCategory = 'sounds';
export const defaultEnabled = false;

export const settings = {
  mode: {
    type: 'select',
    label: 'Pop out into',
    description:
      'Picture-in-picture is an always-on-top window from the browser. A pop-up window is used if that is unavailable, then a floating panel inside Slack.',
    default: 'auto',
    options: [
      { value: 'auto', label: 'A window of its own' },
      { value: 'floating', label: 'A floating panel inside Slack' },
    ],
  },
  fit: {
    type: 'select',
    label: 'Scaling',
    description: 'Switch it any time from the Fit/Fill button in the pop-out.',
    default: 'contain',
    options: [
      { value: 'contain', label: 'Fit the whole video' },
      { value: 'cover', label: 'Fill and crop the edges' },
    ],
  },
  everyVideo: {
    type: 'boolean',
    label: 'Offer it on every video',
    description: 'Also pop out videos that are not part of a huddle, such as a clip in a pop-out window.',
    default: false,
  },
} as const satisfies SettingsSchema;
