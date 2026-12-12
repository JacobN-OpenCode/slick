import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitRect, sizeCanvas } from './mirror.ts';
import { panelPlacement } from './popout.ts';

test('fitRect: contain letterboxes a wide video in a tall box', () => {
  assert.deepEqual(fitRect(1600, 900, 480, 480, 'contain'), { x: 0, y: 105, width: 480, height: 270 });
});

test('fitRect: cover crops a wide video to fill a tall box', () => {
  const rect = fitRect(1600, 900, 480, 480, 'cover');
  assert.ok(rect);
  assert.equal(rect.height, 480);
  assert.ok(rect.width > 480);
  assert.ok(rect.x < 0);
});

test('fitRect: nothing to draw without a picture or a box', () => {
  assert.equal(fitRect(0, 0, 480, 270, 'contain'), null);
  assert.equal(fitRect(640, 360, 0, 0, 'contain'), null);
});

test('sizeCanvas: bottoms out at one pixel and never exceeds 4096', () => {
  const canvas = { width: 0, height: 0 } as HTMLCanvasElement;
  sizeCanvas(canvas, 0, 0);
  assert.deepEqual([canvas.width, canvas.height], [1, 1]);
  sizeCanvas(canvas, 480, 270, 2);
  assert.deepEqual([canvas.width, canvas.height], [960, 540]);
  sizeCanvas(canvas, 10000, 10000, 2);
  assert.deepEqual([canvas.width, canvas.height], [4096, 4096]);
});

test('panelPlacement: sits over the tile and stays on screen', () => {
  const inside = panelPlacement({ left: 200, top: 200, width: 320, height: 200 }, { width: 1400, height: 900 });
  assert.ok(inside.left >= 8 && inside.top >= 8);
  assert.ok(inside.left + inside.width <= 1400);
  assert.ok(inside.top + inside.height <= 900);

  const corner = panelPlacement({ left: 1300, top: 850, width: 320, height: 200 }, { width: 1400, height: 900 });
  assert.equal(corner.left, 1400 - corner.width - 8);
  assert.equal(corner.top, 900 - corner.height - 8);
});
