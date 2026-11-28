/**
 * Creates and manages the Shadow DOM host for the Skavelo widget.
 * All widget HTML/CSS lives inside the shadow root so host styles cannot
 * interfere and our styles cannot leak out.
 */
/** Events that page libraries use to dismiss modals and menus ("click outside", Escape, focus leaving). */
const ISOLATED_EVENTS = [
  'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'touchstart', 'touchend',
  'keydown', 'keyup', 'keypress', 'focusin', 'focusout',
] as const;
const stop = (e: Event) => e.stopPropagation();

/** Whether a <dialog> was opened with showModal(), so it sits in the top layer over everything else. */
function isModal(d: Element): boolean {
  try {
    return d.matches(':modal');
  } catch {
    // :modal isn't supported everywhere; those browsers lack the top layer's inert page too.
    return false;
  }
}

export class ShadowHost {
  private host: HTMLElement;
  private shadow: ShadowRoot;
  /** Open modal dialogs, oldest first: the last one is on top. */
  private modals: HTMLDialogElement[] = [];
  private observer: MutationObserver | null = null;

  constructor() {
    this.host = document.createElement('div');
    this.host.id = 'skavelo-root';
    this.host.style.cssText = [
      'position: fixed',
      'z-index: 2147483647',
      'pointer-events: none',
      'inset: 0',
      'width: 0',
      'height: 0',
    ].join(';');

    this.shadow = this.host.attachShadow({ mode: 'closed' });
    // Clicks, keys and focus inside the widget stay inside it. Otherwise the host page sees them
    // as happening outside its own modal or menu (the widget isn't inside it), and closes it:
    // a click on the widget's close button, or Escape pressed in the widget.
    for (const type of ISOLATED_EVENTS) this.host.addEventListener(type, stop);
    document.documentElement.appendChild(this.host);
    this.followModals();
  }

  /**
   * A dialog opened with showModal() is drawn in the top layer, above any z-index, and makes the
   * rest of the page inert, the widget included: a walkthrough's step would sit behind it and
   * couldn't be clicked. So while one is open, the widget lives inside the top one, and goes back
   * when it closes.
   */
  private followModals() {
    if (typeof MutationObserver === 'undefined') return;
    for (const d of Array.from(document.querySelectorAll('dialog'))) if (isModal(d)) this.modals.push(d);
    this.observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes' && r.target instanceof HTMLDialogElement && isModal(r.target)) {
          this.modals = this.modals.filter((d) => d !== r.target);
          this.modals.push(r.target);
        }
      }
      this.place();
    });
    this.observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    this.place();
  }

  private place() {
    this.modals = this.modals.filter((d) => d.isConnected && isModal(d));
    const parent = this.modals[this.modals.length - 1] ?? document.documentElement;
    if (this.host.parentNode !== parent) parent.appendChild(this.host);
  }

  getRoot(): ShadowRoot {
    return this.shadow;
  }

  injectStyles(css: string) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    this.shadow.adoptedStyleSheets = [sheet];
  }

  destroy() {
    this.observer?.disconnect();
    this.host.remove();
  }
}
