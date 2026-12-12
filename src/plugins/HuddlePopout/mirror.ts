// The pop-out shows a copy of the tile, drawn from the original <video> onto a
// canvas. Copying beats moving the element: Slack keeps its own tile, playback
// never restarts, and a pop-out window can be closed without disturbing it.

export type Fit = 'contain' | 'cover';

export type Rect = { x: number; y: number; width: number; height: number };

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/** Where the video lands inside a box, letterboxed for `contain` and cropped for `cover`. */
export function fitRect(
  videoWidth: number,
  videoHeight: number,
  boxWidth: number,
  boxHeight: number,
  fit: Fit,
): Rect | null {
  if (!(videoWidth > 0) || !(videoHeight > 0) || !(boxWidth > 0) || !(boxHeight > 0)) return null;
  const scale =
    fit === 'cover'
      ? Math.max(boxWidth / videoWidth, boxHeight / videoHeight)
      : Math.min(boxWidth / videoWidth, boxHeight / videoHeight);
  const width = videoWidth * scale;
  const height = videoHeight * scale;
  return { x: (boxWidth - width) / 2, y: (boxHeight - height) / 2, width, height };
}

/** Sizes the backing store to the box in device pixels, so the mirror stays sharp when resized. */
export function sizeCanvas(canvas: HTMLCanvasElement, cssWidth: number, cssHeight: number, ratio = 1) {
  const pixels = (value: number) => Math.max(1, Math.min(4096, Math.round(value)));
  const width = pixels(cssWidth * Math.min(2, Math.max(1, ratio)));
  const height = pixels(cssHeight * Math.min(2, Math.max(1, ratio)));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

export class VideoMirror {
  private readonly video: HTMLVideoElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly fit: () => Fit;
  private context: CanvasRenderingContext2D | null;
  private stopped = false;
  private handle = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private frameCallback = false;

  constructor(video: HTMLVideoElement, canvas: HTMLCanvasElement, fit: () => Fit) {
    this.video = video;
    this.canvas = canvas;
    this.fit = fit;
    this.context = canvas.getContext('2d');
  }

  start() {
    if (this.stopped || this.handle || this.timer) return;
    const video = this.video as FrameVideo;
    if (typeof video.requestVideoFrameCallback === 'function') {
      this.frameCallback = true;
      this.schedule();
      return;
    }
    this.draw();
    this.timer = setInterval(() => this.draw(), 1000 / 30);
  }

  stop() {
    this.stopped = true;
    const video = this.video as FrameVideo;
    if (this.frameCallback && typeof video.cancelVideoFrameCallback === 'function' && this.handle) {
      video.cancelVideoFrameCallback(this.handle);
    }
    this.handle = 0;
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private schedule() {
    const video = this.video as FrameVideo;
    if (this.stopped) return;
    this.handle = video.requestVideoFrameCallback!(() => {
      this.draw();
      this.schedule();
    });
  }

  private draw() {
    const context = this.context;
    if (!context || this.stopped) return;
    const { width, height } = this.canvas;
    context.fillStyle = '#000';
    context.fillRect(0, 0, width, height);
    const rect = fitRect(this.video.videoWidth, this.video.videoHeight, width, height, this.fit());
    if (!rect) {
      context.fillStyle = 'rgba(255,255,255,0.6)';
      context.font = `${Math.max(11, Math.round(Math.min(width, height) / 12))}px Slack-Lato, -apple-system, sans-serif`;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText('Waiting for video', width / 2, height / 2);
      return;
    }
    try {
      context.drawImage(this.video, rect.x, rect.y, rect.width, rect.height);
    } catch {
      // A frame that is not ready yet (or a tile that just ended) throws; the next tick retries.
    }
  }
}
