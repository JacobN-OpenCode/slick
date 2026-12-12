// Which <video> elements are worth popping out. Slack renders huddle tiles with
// "huddle" in their class names, but the tile markup moves around, so a live
// camera/screen share (srcObject stream) is accepted as well.

/** Class, data-qa or data-testid on a huddle panel or tile. */
export const HUDDLE_MARKER = '[class*="huddle"],[data-qa*="huddle"],[data-testid*="huddle"]';

type StreamLike = { getVideoTracks: () => unknown[] };

export type CandidateOptions = {
  /** True for Slack's own document, false for a pop-out whose body holds the huddle. */
  inMainDocument: boolean;
  everyVideo: boolean;
};

export type VideoBox = { video: HTMLVideoElement; rect: DOMRect };

/** A media element showing a WebRTC stream: a camera or a screen share. */
export function hasLiveStream(video: HTMLVideoElement): boolean {
  const source = (video as unknown as { srcObject?: unknown }).srcObject;
  return !!source && typeof (source as StreamLike).getVideoTracks === 'function';
}

/** Duck typed, because a pop-out window has its own Element and Node classes. */
export function hasHuddleMarker(element: Element | null | undefined): boolean {
  if (!element || typeof element.closest !== 'function') return false;
  return element.closest(HUDDLE_MARKER) !== null;
}

/** A video inside a huddle panel, in one selector instead of a walk over every match. */
const HUDDLE_VIDEO = HUDDLE_MARKER.split(',')
  .map((selector) => `${selector} video`)
  .join(',');

/** A window Slack built for a huddle: named huddle_<channel>, or full of huddle panels. */
export function isHuddleSurface(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (/huddle/i.test(doc.defaultView?.name ?? '')) return true;
  if (hasHuddleMarker(doc.body)) return true;
  return doc.querySelector(HUDDLE_VIDEO) !== null;
}

export function isPopoutCandidate(video: HTMLVideoElement, options: CandidateOptions): boolean {
  if (!video || video.ended === true) return false;
  if (!hasLiveStream(video) && !(video.videoWidth > 0)) return false;
  if (options.everyVideo) return true;
  if (hasHuddleMarker(video)) return true;
  if (!options.inMainDocument) {
    const document = video.ownerDocument;
    return hasHuddleMarker(document?.body) || /huddle/i.test(document?.defaultView?.name ?? '');
  }
  return false;
}

/** On screen and big enough to be worth a button. */
export function isVisible(video: HTMLVideoElement): boolean {
  const box = video.getBoundingClientRect();
  if (box.width < 32 || box.height < 24) return false;
  const view = video.ownerDocument.defaultView;
  if (!view) return true;
  return box.bottom > 0 && box.right > 0 && box.top < view.innerHeight && box.left < view.innerWidth;
}

export function videoFromEvent(target: EventTarget | null | undefined): HTMLVideoElement | null {
  const element = target as Element | null | undefined;
  if (!element || typeof element.closest !== 'function') return null;
  return element.closest('video') as HTMLVideoElement | null;
}

/**
 * A video the pointer is over, found by geometry so tiles that paint a control
 * layer on top of their <video> still work, plus the nearest tile ancestor for
 * clicks on a tile's own buttons.
 */
export function videoAtPoint(boxes: VideoBox[], x: number, y: number): HTMLVideoElement | null {
  let best: VideoBox | null = null;
  for (const box of boxes) {
    const rect = box.rect;
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
    if (!best || rect.width * rect.height < best.rect.width * best.rect.height) best = box;
  }
  return best ? best.video : null;
}

/** The one video inside the clicked element's own tile, if the tile holds exactly one. */
export function videoInTile(target: EventTarget | null | undefined, qualifies: (video: HTMLVideoElement) => boolean) {
  const direct = videoFromEvent(target);
  if (direct) return qualifies(direct) ? direct : null;
  let element = target as Element | null | undefined;
  for (let depth = 0; element && depth < 6; depth++, element = element.parentElement) {
    if (typeof element.querySelectorAll !== 'function') return null;
    const videos = element.querySelectorAll('video');
    if (videos.length > 1) return null;
    if (videos.length === 1) return qualifies(videos[0]) ? videos[0] : null;
  }
  return null;
}

/** The tile's own accessible name, when Slack gives it one. */
export function videoLabel(video: HTMLVideoElement, fallback: string): string {
  const raw = video.getAttribute?.('aria-label') ?? video.getAttribute?.('title') ?? '';
  const label = raw.replace(/\s+/g, ' ').trim();
  return label && label.length <= 60 ? label : fallback;
}

/** A window size that matches the tile: sideways for landscapes, tall for portraits. */
export function startSize(video: HTMLVideoElement): { width: number; height: number } {
  const width = video.videoWidth;
  const height = video.videoHeight;
  const ratio = width > 0 && height > 0 ? width / height : 16 / 9;
  const boxWidth = ratio >= 1 ? 480 : 360;
  return { width: boxWidth, height: Math.round(Math.min(720, Math.max(160, boxWidth / ratio))) };
}
