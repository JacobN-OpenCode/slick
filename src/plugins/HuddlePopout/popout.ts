// Pop-out windows. A window of its own comes first: the Document
// picture-in-picture API when the browser has it, else window.open. Both are
// real OS windows the user can drag and resize anywhere. If neither is allowed
// (pop-ups blocked, Firefox), a floating panel inside Slack does the same job.

import { VideoMirror, sizeCanvas, type Fit } from './mirror.ts';
import { startSize } from './targets.ts';

export type PopoutSession = { close: () => void };

export type PopoutOptions = {
  video: HTMLVideoElement;
  mode: 'auto' | 'floating';
  fit: Fit;
  label: string;
  onClose?: () => void;
};

type ElementStyle = Partial<CSSStyleDeclaration>;

const WINDOW_BACKGROUND = '#0b0d0f';
const PANEL_BACKGROUND = '#1a1d21';
const FONT = 'Slack-Lato, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const Z_INDEX = '2147482000';

type DocumentPip = {
  requestWindow: (options?: { width?: number; height?: number; disallowReturnToOpener?: boolean }) => Promise<Window>;
};

function style(element: HTMLElement, declarations: ElementStyle) {
  Object.assign(element.style, declarations);
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function iconButton(doc: Document, label: string, title: string, onPress: () => void): HTMLButtonElement {
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.title = title;
  button.setAttribute('aria-label', title);
  style(button, {
    minWidth: '26px',
    height: '20px',
    padding: '0 5px',
    border: '0',
    borderRadius: '4px',
    background: 'rgba(255,255,255,0.12)',
    color: 'inherit',
    font: `600 11px/18px ${FONT}`,
    cursor: 'pointer',
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onPress();
  });
  return button;
}

/** Lays the panel over the tile without leaving the viewport. */
export function panelPlacement(
  rect: { left: number; top: number; width: number; height: number },
  viewport: { width: number; height: number },
) {
  const width = Math.round(clamp(rect.width * 1.7, 260, 480)) || 320;
  const height = Math.round(clamp(width * 0.62, 150, 400));
  return {
    width,
    height,
    left: Math.round(clamp(rect.left, 8, viewport.width - width - 8)),
    top: Math.round(clamp(rect.top + 24, 8, viewport.height - height - 8)),
  };
}

function pipOf(doc: Document): DocumentPip | undefined {
  const view = doc.defaultView as (Window & { documentPictureInPicture?: DocumentPip }) | null;
  return view?.documentPictureInPicture;
}

async function openPictureInPicture(doc: Document, size: { width: number; height: number }): Promise<Window | null> {
  const pip = pipOf(doc);
  if (!pip || typeof pip.requestWindow !== 'function') return null;
  try {
    return await pip.requestWindow({ width: size.width, height: size.height, disallowReturnToOpener: false });
  } catch {
    // No user activation on this frame, or the platform refuses picture-in-picture.
    return null;
  }
}

function openPopupWindow(doc: Document, size: { width: number; height: number }): Window | null {
  const view = doc.defaultView;
  if (!view) return null;
  try {
    const name = `slick-huddle-popout-${Date.now().toString(36)}`;
    const features = `popup=yes,width=${size.width},height=${size.height},resizable=yes,scrollbars=no`;
    const opened = view.open('', name, features);
    return opened && opened.document ? opened : null;
  } catch {
    return null;
  }
}

/** A window of its own, either picture-in-picture or a plain pop-up. */
function windowSession(win: Window, options: PopoutOptions): PopoutSession | null {
  let doc: Document;
  try {
    doc = win.document;
    if (!doc.body) {
      doc.write('<!doctype html><html><head></head><body></body></html>');
      doc.close();
    }
  } catch {
    return null;
  }
  if (!doc.body) return null;

  let fit: Fit = options.fit;
  let disposed = false;
  doc.title = `Pop out: ${options.label}`;
  style(doc.documentElement, { background: WINDOW_BACKGROUND, height: '100%', margin: '0' });
  style(doc.body, { background: WINDOW_BACKGROUND, height: '100%', margin: '0', overflow: 'hidden' });

  const root = doc.createElement('div');
  style(root, { position: 'fixed', inset: '0', background: WINDOW_BACKGROUND });
  const canvas = doc.createElement('canvas');
  style(canvas, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block' });
  const bar = doc.createElement('div');
  style(bar, {
    position: 'absolute',
    left: '0',
    right: '0',
    top: '0',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    padding: '4px 6px',
    background: 'linear-gradient(rgba(0,0,0,0.55), rgba(0,0,0,0))',
    color: '#fff',
    font: `600 12px/18px ${FONT}`,
    opacity: '0.35',
    transition: 'opacity 140ms ease',
  });
  const name = doc.createElement('span');
  name.textContent = options.label;
  style(name, { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
  const fitButton = iconButton(
    doc,
    fit === 'cover' ? 'Fill' : 'Fit',
    'Switch between fitting and filling the window',
    () => {
      fit = fit === 'cover' ? 'contain' : 'cover';
      fitButton.textContent = fit === 'cover' ? 'Fill' : 'Fit';
    },
  );
  const closeButton = iconButton(doc, '×', 'Close this window', () => session.close());
  bar.append(name, fitButton, closeButton);
  root.append(canvas, bar);
  doc.body.append(root);
  root.addEventListener('pointerenter', () => (bar.style.opacity = '1'));
  root.addEventListener('pointerleave', () => (bar.style.opacity = '0.35'));

  const mirror = new VideoMirror(options.video, canvas, () => fit);
  const windowSize = () => ({
    width: win.innerWidth || doc.documentElement.clientWidth || 480,
    height: win.innerHeight || doc.documentElement.clientHeight || 270,
  });
  const resize = () => {
    const size = windowSize();
    sizeCanvas(canvas, size.width, size.height, win.devicePixelRatio);
  };
  resize();
  mirror.start();
  win.addEventListener('resize', resize);

  const forget = () => {
    if (disposed) return;
    disposed = true;
    mirror.stop();
    win.removeEventListener('resize', resize);
    options.onClose?.();
  };
  const session: PopoutSession = {
    close: () => {
      forget();
      try {
        win.close();
      } catch {
        // Already gone.
      }
    },
  };
  win.addEventListener('pagehide', forget);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape') session.close();
  };
  doc.addEventListener('keydown', onKey);
  return session;
}

/** A panel inside the same window as the tile: the only option when pop-ups are blocked. */
function floatingSession(options: PopoutOptions): PopoutSession | null {
  const video = options.video;
  const doc = video.ownerDocument;
  const view = doc.defaultView;
  const parent = doc.body;
  if (!view || !parent) return null;

  let fit: Fit = options.fit;
  const panel = doc.createElement('div');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', `Pop out: ${options.label}`);
  const placement = panelPlacement(video.getBoundingClientRect(), {
    width: view.innerWidth,
    height: view.innerHeight,
  });
  style(panel, {
    position: 'fixed',
    left: `${placement.left}px`,
    top: `${placement.top}px`,
    width: `${placement.width}px`,
    height: `${placement.height}px`,
    minWidth: '180px',
    minHeight: '120px',
    display: 'flex',
    flexDirection: 'column',
    zIndex: Z_INDEX,
    borderRadius: '10px',
    border: '1px solid rgba(255,255,255,0.14)',
    background: PANEL_BACKGROUND,
    boxShadow: '0 12px 32px rgba(0,0,0,0.5)',
    overflow: 'hidden',
    resize: 'both',
    color: '#d1d2d3',
  });

  const bar = doc.createElement('div');
  style(bar, {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    height: '26px',
    padding: '0 4px 0 8px',
    flex: '0 0 auto',
    background: 'rgba(255,255,255,0.06)',
    font: `600 11px/26px ${FONT}`,
    cursor: 'move',
    userSelect: 'none',
  });
  const name = doc.createElement('span');
  name.textContent = options.label;
  style(name, { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });
  const fitButton = iconButton(
    doc,
    fit === 'cover' ? 'Fill' : 'Fit',
    'Switch between fitting and filling the panel',
    () => {
      fit = fit === 'cover' ? 'contain' : 'cover';
      fitButton.textContent = fit === 'cover' ? 'Fill' : 'Fit';
    },
  );
  const closeButton = iconButton(doc, '×', 'Close this panel', () => session.close());
  bar.append(name, fitButton, closeButton);

  const body = doc.createElement('div');
  style(body, { position: 'relative', flex: '1 1 auto', minHeight: '0', background: '#000' });
  const canvas = doc.createElement('canvas');
  style(canvas, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'block' });
  body.append(canvas);
  panel.append(bar, body);
  parent.append(panel);

  const mirror = new VideoMirror(video, canvas, () => fit);
  const resize = () => sizeCanvas(canvas, panel.clientWidth, body.clientHeight, view.devicePixelRatio);
  resize();
  mirror.start();
  const observer = new ResizeObserver(resize);
  observer.observe(panel);

  const drag = { active: false, x: 0, y: 0 };
  const onPointerDown = (event: PointerEvent) => {
    if ((event.target as Element | null)?.closest?.('button')) return;
    const box = panel.getBoundingClientRect();
    drag.active = true;
    drag.x = event.clientX - box.left;
    drag.y = event.clientY - box.top;
    bar.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!drag.active) return;
    panel.style.left = `${clamp(event.clientX - drag.x, 0, view.innerWidth - panel.offsetWidth)}px`;
    panel.style.top = `${clamp(event.clientY - drag.y, 0, view.innerHeight - panel.offsetHeight)}px`;
  };
  const onPointerUp = (event: PointerEvent) => {
    drag.active = false;
    if (bar.hasPointerCapture?.(event.pointerId)) bar.releasePointerCapture(event.pointerId);
  };
  bar.addEventListener('pointerdown', onPointerDown);
  bar.addEventListener('pointermove', onPointerMove);
  bar.addEventListener('pointerup', onPointerUp);
  bar.addEventListener('pointercancel', onPointerUp);

  let closed = false;
  const session: PopoutSession = {
    close: () => {
      if (closed) return;
      closed = true;
      mirror.stop();
      observer.disconnect();
      panel.remove();
      options.onClose?.();
    },
  };
  // A closed huddle window takes the panel with it.
  view.addEventListener('pagehide', () => session.close(), { once: true });
  return session;
}

export async function openPopout(options: PopoutOptions): Promise<PopoutSession | null> {
  const video = options.video;
  if (!video.isConnected) return null;
  if (options.mode !== 'floating') {
    const size = startSize(video);
    // Synchronous up to here, so the click's activation still counts.
    const pip = await openPictureInPicture(video.ownerDocument, size);
    const win = pip ?? openPopupWindow(video.ownerDocument, size);
    if (win) {
      const session = windowSession(win, options);
      if (session) return session;
      try {
        win.close();
      } catch {
        // Already gone.
      }
    }
  }
  return floatingSession(options);
}
