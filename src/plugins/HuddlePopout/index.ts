import { SlickPlugin } from '$slick';
import * as meta from './meta.ts';
import { clamp, openPopout, type PopoutSession } from './popout.ts';
import {
  isHuddleSurface,
  isPopoutCandidate,
  isVisible,
  videoAtPoint,
  videoInTile,
  videoLabel,
  type VideoBox,
} from './targets.ts';

type DocState = {
  layer: HTMLDivElement;
  chips: Map<HTMLVideoElement, HTMLButtonElement>;
  videos: HTMLVideoElement[];
  videosAt: number;
  surface: boolean;
  surfaceAt: number;
};

const FONT = 'Slack-Lato, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const Z_INDEX = '2147482000';
const TICK_MS = 250;
const MENU_POLL_MS = 50;
const MENU_POLLS = 32;

function style(element: HTMLElement, declarations: Partial<CSSStyleDeclaration>) {
  Object.assign(element.style, declarations);
}

function popOutIcon(doc: Document, size = 13): SVGSVGElement {
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  style(svg as unknown as HTMLElement, { width: `${size}px`, height: `${size}px`, display: 'block', flex: '0 0 auto' });
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M6.5 2.5h-4v4M2.5 2.5l4.5 4.5M9.5 13.5h4v-4M13.5 13.5L9 9');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

export default class HuddlePopout extends SlickPlugin<typeof meta.settings> {
  static readonly id = meta.id;
  static readonly pluginName = meta.pluginName;
  static readonly description = meta.description;
  static readonly category = meta.category;
  static readonly defaultEnabled = meta.defaultEnabled;
  static readonly settings = meta.settings;
  static readonly requiredAPIs = [] as const;
  static readonly liveSettings = ['mode', 'fit', 'everyVideo'];

  private readonly docs = new Map<Document, DocState>();
  private readonly watched = new WeakSet<Document>();
  private readonly sessions = new Set<PopoutSession>();
  private hovered: HTMLVideoElement | null = null;
  private armed: { video: HTMLVideoElement; at: number } | null = null;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private menuTimer: ReturnType<typeof setTimeout> | undefined;
  private restoreOpen: (() => void) | undefined;
  private opening = false;
  private disposed = false;

  start() {
    this.watch(document);
    this.api.onDocument((doc) => this.watch(doc));
    this.catchOpenedWindows();
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    this.api.signal.addEventListener('abort', () => this.dispose(), { once: true });
  }

  stop() {
    this.dispose();
  }

  /** Every document a video can live in: Slack's own, and the window a huddle pops into. */
  private watch(doc: Document) {
    if (this.disposed || !doc || this.watched.has(doc) || !doc.defaultView) return;
    this.watched.add(doc);
    const signal = this.api.signal;
    if (doc.body || doc.documentElement) this.state(doc);
    doc.addEventListener('pointerover', (event) => this.onPointer(doc, event), {
      capture: true,
      passive: true,
      signal,
    });
    doc.addEventListener('pointermove', (event) => this.onPointer(doc, event), {
      capture: true,
      passive: true,
      signal,
    });
    doc.addEventListener('pointerdown', (event) => this.onPointerDown(doc, event), { capture: true, signal });
    doc.documentElement?.addEventListener('pointerleave', () => this.onLeave(doc), { passive: true, signal });
    doc.addEventListener('pagehide', () => this.forget(doc), { signal });
  }

  /**
   * Slack's huddle window is an about:blank pop-out that Slick only learns
   * about when its stylesheet copy is patched. Watching window.open as well
   * means the huddle is covered even when that patch misses it.
   */
  private catchOpenedWindows() {
    const view = window;
    const original = view.open.bind(view);
    const wrapper = (...args: Parameters<typeof window.open>) => {
      const child = original(...args);
      if (child) this.adopt(child);
      return child;
    };
    view.open = wrapper as typeof window.open;
    this.restoreOpen = () => {
      if (view.open === (wrapper as typeof window.open)) view.open = original;
    };
  }

  private adopt(win: Window) {
    let attempts = 0;
    const timer = setInterval(() => {
      attempts++;
      if (this.disposed || win.closed) {
        clearInterval(timer);
        return;
      }
      let doc: Document | null = null;
      try {
        doc = win.document;
      } catch {
        doc = null;
      }
      if (doc?.body) {
        clearInterval(timer);
        this.watch(doc);
        return;
      }
      if (attempts > 100) clearInterval(timer);
    }, 100);
  }

  private state(doc: Document): DocState {
    const existing = this.docs.get(doc);
    if (existing) return existing;
    const layer = doc.createElement('div');
    layer.dataset.slickHuddlePopoutLayer = 'true';
    style(layer, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: Z_INDEX });
    (doc.body ?? doc.documentElement).append(layer);
    const state: DocState = { layer, chips: new Map(), videos: [], videosAt: 0, surface: false, surfaceAt: 0 };
    this.docs.set(doc, state);
    return state;
  }

  private qualifies(video: HTMLVideoElement): boolean {
    return isPopoutCandidate(video, {
      inMainDocument: video.ownerDocument === document,
      everyVideo: this.config.everyVideo === true,
    });
  }

  private surface(doc: Document): boolean {
    const state = this.state(doc);
    const now = performance.now();
    if (now - state.surfaceAt < 2000) return state.surface;
    state.surface = isHuddleSurface(doc);
    state.surfaceAt = now;
    return state.surface;
  }

  /** The qualifying videos in a document, refreshed often enough for layouts that settle. */
  private videos(doc: Document): HTMLVideoElement[] {
    const state = this.state(doc);
    const now = performance.now();
    if (now - state.videosAt < 400) return state.videos;
    const videos: HTMLVideoElement[] = [];
    for (const video of doc.querySelectorAll('video')) {
      if (this.qualifies(video) && isVisible(video)) videos.push(video);
    }
    state.videos = videos;
    state.videosAt = now;
    return videos;
  }

  private boxes(doc: Document): VideoBox[] {
    return this.videos(doc).map((video) => ({ video, rect: video.getBoundingClientRect() }));
  }

  private tick() {
    if (this.disposed || this.api.signal.aborted) return;
    for (const doc of Array.from(this.docs.keys())) {
      if (!doc.defaultView || doc.defaultView.closed) {
        this.forget(doc);
        continue;
      }
      this.render(doc);
    }
  }

  private render(doc: Document) {
    const state = this.state(doc);
    if (!state.layer.isConnected) (doc.body ?? doc.documentElement).append(state.layer);
    const surface = this.surface(doc);
    const keep = new Set<HTMLVideoElement>();
    for (const video of this.videos(doc)) {
      const focused = this.hovered === video;
      if (!surface && !focused) continue;
      keep.add(video);
      const chip = this.chip(state, video);
      this.place(chip, video);
      chip.style.opacity = focused ? '1' : '0.72';
      chip.style.pointerEvents = 'auto';
    }
    for (const [video, chip] of Array.from(state.chips)) {
      if (keep.has(video)) continue;
      chip.remove();
      state.chips.delete(video);
    }
  }

  private chip(state: DocState, video: HTMLVideoElement): HTMLButtonElement {
    const existing = state.chips.get(video);
    if (existing) return existing;
    const doc = video.ownerDocument;
    const chip = doc.createElement('button');
    chip.type = 'button';
    chip.dataset.slickHuddlePopout = 'true';
    const label = videoLabel(video, '');
    chip.title = label ? `Pop ${label} out into a window of its own` : 'Pop this video out into a window of its own';
    chip.setAttribute('aria-label', label ? `Pop out ${label}` : 'Pop this video out');
    style(chip, {
      position: 'fixed',
      left: '0',
      top: '0',
      display: 'flex',
      alignItems: 'center',
      gap: '4px',
      margin: '0',
      padding: '3px 7px 3px 6px',
      border: '1px solid rgba(255,255,255,0.22)',
      borderRadius: '6px',
      background: 'rgba(20,20,24,0.86)',
      color: '#fff',
      font: `600 11px/1.3 ${FONT}`,
      whiteSpace: 'nowrap',
      boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
      cursor: 'pointer',
      opacity: '0.72',
      pointerEvents: 'none',
      userSelect: 'none',
      appearance: 'none',
    });
    const text = doc.createElement('span');
    text.textContent = 'Pop out';
    chip.append(popOutIcon(doc), text);
    chip.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    chip.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void this.open(video);
    });
    state.layer.append(chip);
    state.chips.set(video, chip);
    return chip;
  }

  private place(chip: HTMLButtonElement, video: HTMLVideoElement) {
    const box = video.getBoundingClientRect();
    const view = video.ownerDocument.defaultView;
    if (!view) return;
    const text = chip.lastElementChild as HTMLElement | null;
    if (text) text.style.display = box.width < 190 ? 'none' : '';
    const width = chip.offsetWidth || 84;
    const height = chip.offsetHeight || 22;
    chip.style.left = `${clamp(box.left + 6, 4, Math.max(4, view.innerWidth - width - 4))}px`;
    chip.style.top = `${clamp(box.top + 6, 4, Math.max(4, view.innerHeight - height - 4))}px`;
  }

  private onPointer(doc: Document, event: Event) {
    if (this.disposed) return;
    const point = event as PointerEvent;
    if (typeof point.clientX !== 'number' || typeof point.clientY !== 'number') return;
    const target = event.target as Element | null;
    if (target?.closest?.('[data-slick-huddle-popout]')) return;
    const current = this.hovered;
    if (current && current.ownerDocument === doc) {
      const rect = current.getBoundingClientRect();
      const inside =
        point.clientX >= rect.left &&
        point.clientX <= rect.right &&
        point.clientY >= rect.top &&
        point.clientY <= rect.bottom;
      if (inside) return;
    }
    this.hover(videoAtPoint(this.boxes(doc), point.clientX, point.clientY));
  }

  private hover(video: HTMLVideoElement | null) {
    if (this.hovered === video) return;
    this.hovered = video;
    if (video) this.render(video.ownerDocument);
  }

  private onLeave(doc: Document) {
    if (this.hovered?.ownerDocument === doc) this.hover(null);
  }

  private onPointerDown(doc: Document, event: Event) {
    if (this.disposed) return;
    const target = event.target as Element | null;
    if (target?.closest?.('[data-slick-huddle-popout]')) return;
    const point = event as PointerEvent;
    const video =
      videoAtPoint(this.boxes(doc), point.clientX, point.clientY) ??
      videoInTile(target, (video) => this.qualifies(video));
    if (!video) return;
    this.armed = { video, at: Date.now() };
    this.watchForMenu(doc);
  }

  /** Slack's participant menu is its own popup, so the row is added once it opens. */
  private watchForMenu(doc: Document) {
    if (this.menuTimer !== undefined) clearTimeout(this.menuTimer);
    const armed = this.armed;
    if (!armed) return;
    let attempts = 0;
    const poll = () => {
      if (this.disposed || this.api.signal.aborted || this.armed !== armed) return;
      if (Date.now() - armed.at > 1800) return;
      const menu = this.menuIn(doc);
      if (menu && this.addMenuRow(menu, armed.video)) return;
      if (++attempts < MENU_POLLS) this.menuTimer = setTimeout(poll, MENU_POLL_MS);
    };
    poll();
  }

  private menuIn(doc: Document): HTMLElement | null {
    const menus = doc.querySelectorAll('[role="menu"]');
    for (let index = menus.length - 1; index >= 0; index--) {
      const menu = menus[index] as HTMLElement;
      if (menu.querySelector('[data-slick-huddle-popout-menu]')) continue;
      if (!menu.querySelector('[role^="menuitem"]')) continue;
      const rect = menu.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 20) continue;
      return menu;
    }
    return null;
  }

  private addMenuRow(menu: HTMLElement, video: HTMLVideoElement): boolean {
    const template = menu.querySelector('[role^="menuitem"]') as HTMLElement | null;
    if (!template) return false;
    const doc = menu.ownerDocument;
    const row = template.cloneNode(true) as HTMLElement;
    row.dataset.slickHuddlePopoutMenu = 'true';
    row.setAttribute('role', 'menuitem');
    row.setAttribute('aria-label', 'Pop out video');
    for (const attribute of ['aria-checked', 'aria-selected', 'aria-expanded', 'aria-haspopup', 'data-qa']) {
      row.removeAttribute(attribute);
    }
    const labels = Array.from(row.querySelectorAll('*')).filter(
      (element) => element.children.length === 0 && (element.textContent ?? '').trim(),
    );
    const slot = labels[labels.length - 1];
    for (const other of labels) if (other !== slot) other.textContent = '';
    if (slot) slot.textContent = 'Pop out video';
    else row.append(doc.createTextNode('Pop out video'));
    Array.from(row.querySelectorAll('svg')).forEach((svg, index) => {
      if (index === 0) svg.replaceWith(popOutIcon(doc, 18));
      else svg.remove();
    });
    row.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    row.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.closeMenu(menu);
      void this.open(video);
    });
    const parent = template.parentElement ?? menu;
    parent.insertBefore(row, template.nextSibling);
    return true;
  }

  private closeMenu(menu: HTMLElement) {
    const doc = menu.ownerDocument;
    const escape = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true });
    (doc.activeElement ?? menu).dispatchEvent(escape);
    menu.dispatchEvent(escape);
  }

  private async open(video: HTMLVideoElement) {
    if (this.opening || this.disposed) return;
    if (!video.isConnected) {
      this.log('that video is gone');
      return;
    }
    this.opening = true;
    let session: PopoutSession | null = null;
    try {
      session = await openPopout({
        video,
        mode: this.config.mode === 'floating' ? 'floating' : 'auto',
        fit: this.config.fit === 'cover' ? 'cover' : 'contain',
        label: videoLabel(video, 'Huddle video'),
        onClose: () => {
          if (session) this.sessions.delete(session);
        },
      });
      if (!session) {
        this.log('could not open a pop-out for this video');
        return;
      }
      this.sessions.add(session);
    } catch (error) {
      this.log('popping the video out failed', error);
    } finally {
      this.opening = false;
    }
  }

  private forget(doc: Document) {
    const state = this.docs.get(doc);
    if (state) {
      state.layer.remove();
      this.docs.delete(doc);
    }
    if (this.hovered?.ownerDocument === doc) this.hovered = null;
    if (this.armed?.video.ownerDocument === doc) this.armed = null;
  }

  private dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.ticker !== undefined) clearInterval(this.ticker);
    this.ticker = undefined;
    if (this.menuTimer !== undefined) clearTimeout(this.menuTimer);
    this.menuTimer = undefined;
    this.restoreOpen?.();
    this.restoreOpen = undefined;
    this.hovered = null;
    this.armed = null;
    for (const session of Array.from(this.sessions)) {
      try {
        session.close();
      } catch (error) {
        this.log('closing a pop-out failed', error);
      }
    }
    this.sessions.clear();
    for (const doc of Array.from(this.docs.keys())) this.forget(doc);
  }
}
