import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HUDDLE_MARKER, hasLiveStream, isHuddleSurface, isPopoutCandidate, startSize, videoAtPoint, videoInTile, videoLabel } from './targets.ts';

type FakeDocument = { body?: unknown; defaultView?: { name?: string } | null };

function fakeVideo(options: {
  huddle?: boolean;
  stream?: boolean;
  width?: number;
  height?: number;
  ended?: boolean;
  document?: FakeDocument;
  label?: string;
}) {
  return {
    ended: options.ended ?? false,
    videoWidth: options.width ?? 0,
    videoHeight: options.height ?? 0,
    srcObject: options.stream ? { getVideoTracks: () => [] } : null,
    ownerDocument: options.document,
    closest: (selector: string) => (options.huddle && selector === HUDDLE_MARKER ? {} : null),
    getAttribute: (name: string) => (name === 'aria-label' ? (options.label ?? null) : null),
  } as unknown as HTMLVideoElement;
}

const huddleBody = { closest: (selector: string) => (selector === HUDDLE_MARKER ? {} : null) };
const plainBody = { closest: () => null };

test('isPopoutCandidate: a huddle tile is a candidate', () => {
  const video = fakeVideo({ huddle: true, width: 320 });
  assert.equal(isPopoutCandidate(video, { inMainDocument: true, everyVideo: false }), true);
});

test('isPopoutCandidate: message videos in Slack itself are left alone', () => {
  const video = fakeVideo({ width: 640, height: 360, document: { body: huddleBody } });
  assert.equal(isPopoutCandidate(video, { inMainDocument: true, everyVideo: false }), false);
});

test('isPopoutCandidate: every video when the setting asks for it', () => {
  const video = fakeVideo({ width: 640, document: { body: plainBody } });
  assert.equal(isPopoutCandidate(video, { inMainDocument: true, everyVideo: true }), true);
});

test('isPopoutCandidate: a pop-out whose whole body is the huddle', () => {
  const video = fakeVideo({ width: 320, document: { body: huddleBody } });
  assert.equal(isPopoutCandidate(video, { inMainDocument: false, everyVideo: false }), true);
});

test('isPopoutCandidate: a pop-out window named after its huddle', () => {
  const video = fakeVideo({ width: 320, document: { body: plainBody, defaultView: { name: 'huddle_C123' } } });
  assert.equal(isPopoutCandidate(video, { inMainDocument: false, everyVideo: false }), true);
});

test('isPopoutCandidate: nothing to show yet, or already finished', () => {
  assert.equal(isPopoutCandidate(fakeVideo({ huddle: true }), { inMainDocument: true, everyVideo: false }), false);
  assert.equal(
    isPopoutCandidate(fakeVideo({ huddle: true, width: 320, ended: true }), {
      inMainDocument: true,
      everyVideo: false,
    }),
    false,
  );
});

test('isPopoutCandidate: a live stream counts without a known size', () => {
  const video = fakeVideo({ huddle: true, stream: true });
  assert.equal(isPopoutCandidate(video, { inMainDocument: true, everyVideo: false }), true);
});

test('hasLiveStream: only media streams, not file playback', () => {
  assert.equal(hasLiveStream(fakeVideo({ stream: true })), true);
  assert.equal(hasLiveStream(fakeVideo({})), false);
  assert.equal(
    hasLiveStream({ srcObject: { src: 'https://example.invalid/a.mp4' } } as unknown as HTMLVideoElement),
    false,
  );
});

test('videoLabel: trimmed, short accessible names only', () => {
  assert.equal(videoLabel(fakeVideo({ label: '  Ada Lovelace  ' }), 'Huddle video'), 'Ada Lovelace');
  assert.equal(videoLabel(fakeVideo({ label: 'x'.repeat(80) }), 'Huddle video'), 'Huddle video');
  assert.equal(videoLabel(fakeVideo({}), 'Huddle video'), 'Huddle video');
});

test('startSize: landscape, portrait and unknown sizes', () => {
  assert.deepEqual(startSize(fakeVideo({ width: 1280, height: 720 })), { width: 480, height: 270 });
  assert.deepEqual(startSize(fakeVideo({ width: 480, height: 640 })), { width: 360, height: 480 });
  assert.deepEqual(startSize(fakeVideo({})), { width: 480, height: 270 });
});

function rect(left: number, top: number, width: number, height: number) {
  return { left, top, width, height, right: left + width, bottom: top + height } as DOMRect;
}

test('videoAtPoint: the smallest video under the pointer wins', () => {
  const big = fakeVideo({ width: 640 });
  const small = fakeVideo({ width: 320 });
  const boxes = [
    { video: big, rect: rect(0, 0, 400, 300) },
    { video: small, rect: rect(10, 10, 100, 80) },
  ];
  assert.equal(videoAtPoint(boxes, 50, 50), small);
  assert.equal(videoAtPoint(boxes, 300, 200), big);
  assert.equal(videoAtPoint(boxes, 500, 500), null);
});

test('videoInTile: a control layer inside a one-video tile still finds the video', () => {
  const video = fakeVideo({ width: 320 });
  const tile = { querySelectorAll: () => [video], closest: () => null, parentElement: null };
  const overlay = { querySelectorAll: () => [], closest: () => null, parentElement: tile };
  assert.equal(videoInTile(overlay as unknown as EventTarget, () => true), video);
  assert.equal(videoInTile(overlay as unknown as EventTarget, () => false), null);
});

test('videoInTile: a stage of many videos is not treated as one tile', () => {
  const stage = { querySelectorAll: () => [fakeVideo({}), fakeVideo({})], closest: () => null, parentElement: null };
  assert.equal(videoInTile(stage as unknown as EventTarget, () => true), null);
});

test('isHuddleSurface: named windows, huddle panels and their videos', () => {
  const surface = (name: string, bodyMarker = false, video = false) =>
    ({
      defaultView: { name },
      body: { closest: () => (bodyMarker ? {} : null) },
      querySelector: () => (video ? {} : null),
    }) as unknown as Document;
  assert.equal(isHuddleSurface(surface('huddle_C123')), true);
  assert.equal(isHuddleSurface(surface('', true)), true);
  assert.equal(isHuddleSurface(surface('', false, true)), true);
  assert.equal(isHuddleSurface(surface('', false, false)), false);
  assert.equal(isHuddleSurface(null), false);
});
