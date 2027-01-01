import type { Locator } from '../types';

const SCORE_THRESHOLD = 0.5;

/**
 * Resolves a ranked set of locators to a live DOM element.
 * Returns null and a score below the threshold if no reliable match is found —
 * callers should mark the step stale rather than highlight the wrong element.
 *
 * inDialog: the control belongs to a dialog, so one with the same name outside doesn't count.
 * not: a control that can't be the one, like the button that opened the dialog it's in.
 */
export function resolveLocator(
  locators: Locator[],
  where: { inDialog?: boolean; not?: Element | null } = {},
): { el: Element | null; score: number } {
  const sorted = [...locators].sort((a, b) => b.score - a.score);
  const allowed: Usable = (el) => el !== where.not && usable(el);
  // A modal that leaves the page behind it unmarked still covers it, so its own control comes first.
  const modal = topModal();

  for (const loc of sorted) {
    const el = where.inDialog
      ? findByLocator(loc, (e) => inDialog(e) && allowed(e))
      : ((modal && shownOnly(findByLocator(loc, (e) => modal.contains(e) && allowed(e)))) ?? findByLocator(loc, allowed));
    if (el && isVisible(el)) {
      return { el, score: loc.score };
    }
  }

  return { el: null, score: 0 };
}

const shownOnly = (el: Element | null) => (el && isVisible(el) ? el : null);

/**
 * The step's control when it's in the page but not showing, like a sidebar link a phone layout
 * keeps behind a menu button. Only locators reliable enough to highlight count.
 */
export function findHidden(locators: Locator[]): Element | null {
  for (const loc of [...locators].sort((a, b) => b.score - a.score)) {
    if (!isFreshEnough(loc.score)) continue;
    const el = findByLocator(loc);
    if (el && !isVisible(el)) return el;
  }
  return null;
}

export function isFreshEnough(score: number): boolean {
  return score >= SCORE_THRESHOLD;
}

/**
 * Whether the user can reach it. With a modal open, the page behind it is marked aria-hidden or
 * inert, and may hold a button with the same name as the dialog's own, like a page's **Add
 * suggestion** behind the dialog's **Add suggestion**. Anything inert is out of reach too.
 */
type Usable = (el: Element) => boolean;

function usable(el: Element): boolean {
  if (el.closest('[inert]')) return false;
  return !modalOpen() || !el.closest('[aria-hidden="true"]');
}

// Not every library sets aria-modal (Base UI hides the page with aria-hidden but doesn't), so any
// open dialog that isn't itself hidden counts.
function modalOpen(): boolean {
  try {
    if (document.querySelector('dialog:modal')) return true;
  } catch {
    // :modal isn't supported everywhere.
  }
  return Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')).some(
    (d) => !d.closest('[aria-hidden="true"], [inert]') && isVisible(d),
  );
}

const DIALOG = '[role="dialog"], [role="alertdialog"], dialog';

/** The dialog open on top that says the page behind it is out of reach, if there is one. */
function topModal(): Element | null {
  const open = Array.from(document.querySelectorAll(DIALOG)).filter((d) => isModal(d) && !putAway(d) && showing(d));
  return open[open.length - 1] ?? null;
}

function isModal(d: Element): boolean {
  if (d.getAttribute('aria-modal') === 'true') return true;
  try {
    return d.matches('dialog:modal');
  } catch {
    return false;
  }
}

/**
 * Hidden from the user as a whole, like a closed dialog an app keeps on the page. A list or menu
 * opened from the dialog hides the rest of the page too, dialog included, without closing it.
 */
function putAway(d: Element): boolean {
  if (!d.closest('[aria-hidden="true"], [inert]')) return false;
  return !Array.from(document.querySelectorAll('[role="listbox"], [role="menu"]')).some(
    (l) => !l.closest('[aria-hidden="true"], [inert]') && isVisible(l),
  );
}

/** A dialog's outer element is often an empty wrapper with no size of its own; what's in it shows. */
function showing(d: Element): boolean {
  return isVisible(d) || Array.from(d.querySelectorAll('button, input, a[href], h1, h2, h3')).some(isVisible);
}

/** Whether a control is inside a dialog that's open. */
export function inDialog(el: Element): boolean {
  const d = el.closest(DIALOG);
  return !!d && !putAway(d);
}

/** Whether a control is part of a dialog, open or not. */
export function partOfDialog(el: Element): boolean {
  return !!el.closest(DIALOG);
}

/** Whether any dialog is open on the page. */
export function dialogOpen(): boolean {
  return Array.from(document.querySelectorAll(DIALOG)).some((d) => !putAway(d) && showing(d));
}

/** Still where it was, but behind a dialog that opened over it, like "Discard changes?". */
export function covered(el: Element): boolean {
  return el.isConnected && isVisible(el) && !usable(el) && modalOpen();
}

/** The first element for a selector that the user can reach. */
function first(selector: string, usable: Usable): Element | null {
  return Array.from(document.querySelectorAll(selector)).find(usable) ?? null;
}

// Each search below takes which controls count (usable), so a caller can narrow it to a dialog.
function findByLocator(loc: Locator, ok: Usable = usable): Element | null {
  try {
    switch (loc.type) {
      case 'aria': {
        // Format: "role::name"
        const [role, ...nameParts] = loc.value.split('::');
        const name = nameParts.join('::');
        return findByAriaRoleAndName(role, name, ok);
      }
      case 'testid':
        return (
          first(`[data-testid="${CSS.escape(loc.value)}"]`, ok) ??
          first(`[data-cy="${CSS.escape(loc.value)}"]`, ok) ??
          first(`[data-test="${CSS.escape(loc.value)}"]`, ok)
        );
      case 'text':
        return findByText(loc.value, ok);
      case 'attr': {
        // Format: "attr=value"
        const eqIdx = loc.value.indexOf('=');
        if (eqIdx < 0) return null;
        const attr = loc.value.slice(0, eqIdx);
        const val = loc.value.slice(eqIdx + 1);
        if (attr === 'href') return findByDestination(val, ok);
        return first(`[${CSS.escape(attr)}="${CSS.escape(val)}"]`, ok);
      }
      case 'css':
        return first(loc.value, ok);
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * A link to the page learning saw it go to, like /settings/billing or /invoices/:id, whatever its
 * label says here. One that's showing wins over one tucked in a closed menu.
 */
function findByDestination(pattern: string, usable: Usable): Element | null {
  const trim = (p: string) => p.replace(/\/+$/, '') || '/';
  const [path, hash = ''] = pattern.split('#');
  const re = (p: string) =>
    new RegExp('^' + trim(p).split(':id').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') + '$');
  let hidden: Element | null = null;
  for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    let to: URL;
    try {
      to = new URL(a.href);
    } catch {
      continue;
    }
    if (to.origin !== location.origin || !re(path).test(trim(to.pathname))) continue;
    if (hash && !re(`#${hash}`).test(trim(to.hash))) continue;
    if (!usable(a)) continue;
    if (isVisible(a)) return a;
    hidden ??= a;
  }
  return hidden;
}

function findByAriaRoleAndName(role: string, name: string, usable: Usable): Element | null {
  // aria-label match
  const byLabel = first(`[role="${role}"][aria-label="${CSS.escape(name)}"]`, usable);
  if (byLabel) return byLabel;

  // aria-labelledby match — look for elements whose referenced label contains the name
  const candidates = document.querySelectorAll(`[role="${role}"]`);
  for (const el of candidates) {
    if (!usable(el)) continue;
    const computed = computedAriaLabel(el);
    if (sameName(computed, name)) return el;
  }

  // Fallback: native elements with matching accessible name
  const nativeMap: Record<string, string> = {
    button: 'button',
    link: 'a',
    textbox: 'input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=hidden]),textarea',
    combobox: 'select',
    checkbox: 'input[type=checkbox]',
    radio: 'input[type=radio]',
  };
  const selector = nativeMap[role];
  if (selector) {
    const nativeCandidates = document.querySelectorAll(selector);
    for (const el of nativeCandidates) {
      if (!usable(el)) continue;
      const computed = computedAriaLabel(el);
      if (sameName(computed, name)) return el;
    }
  }

  const all = document.querySelectorAll(selector ? `[role="${role}"], ${selector}` : `[role="${role}"]`);
  // A tab or link showing a count after its name, like "Tickets 0".
  const counted = onlyCounted(all, name, computedAriaLabel, usable);
  if (counted) return counted;
  // A card, like a template picker's button holding a title, a description and a badge: its name
  // is all of that, so it's found by its title.
  return onlyCard(all, name, usable);
}

/**
 * The one card on screen with this title. Only a last resort, when no control has the name
 * exactly, and never a guess: with two cards titled Upgrade, it finds neither.
 */
function onlyCard(candidates: Iterable<Element>, name: string, usable: Usable): Element | null {
  const found = Array.from(candidates).filter((el) => usable(el) && isVisible(el) && titled(el, name));
  return found.length === 1 ? found[0] : null;
}

/**
 * Whether a card is the one called name, by the same rule learning names cards with (backend
 * crawler.ts cardTitle): a heading inside it, or its first line when a description follows.
 * Lines without a letter are icons drawn with a character, like ▣ before the title.
 */
function titled(el: Element, name: string): boolean {
  const n = name.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!n) return false;
  const text = ((el as HTMLElement).innerText ?? el.textContent ?? '').trim();
  const lines = text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter((l) => /[\p{L}\p{N}]/u.test(l));
  if (lines.length < 2) return false;
  const heading = el.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]')?.textContent?.replace(/\s+/g, ' ').trim().toLowerCase();
  return heading ? heading === n : text.length > 40 && lines[0] === n;
}

/**
 * What to call a control when describing the screen: its name as above, except a card goes by
 * its title, the way learning names it (backend crawler.ts cardName), unless another control on
 * the page has that title or name. Used for what the widget tells Skavelo about the screen.
 */
export function controlName(el: Element): string {
  const raw = computedAriaLabel(el);
  const name = raw.replace(/\s+/g, ' ').trim();
  const text = (el as HTMLElement).innerText?.trim() ?? '';
  const title = cardTitle(el);
  if (!title || raw !== text) return name;
  const same = (v: string | null | undefined) => !!v && v.replace(/\s+/g, ' ').trim().toLowerCase() === title.toLowerCase();
  const clash = Array.from(document.querySelectorAll(CARD_CONTROLS)).some(
    (o) => o !== el && (same(cardTitle(o)) || same(o.getAttribute('aria-label')) || same((o as HTMLElement).innerText)),
  );
  return clash ? name : title;
}

const CARD_CONTROLS = 'a[href], button, summary, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="link"]';

/** A card's title: a heading inside it, or its first line when a description follows. Null otherwise. */
function cardTitle(el: Element): string | null {
  if (el.matches('input, textarea, select')) return null;
  const text = ((el as HTMLElement).innerText ?? '').trim();
  const lines = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => /[\p{L}\p{N}]/u.test(l));
  if (lines.length < 2) return null;
  const heading = el.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]')?.textContent?.replace(/\s+/g, ' ').trim();
  const title = heading || (text.length > 40 ? lines[0] : '');
  return title && title.length >= 2 && /\p{L}/u.test(title) ? title : null;
}

/**
 * Names compare without case, extra spaces, a required field's star or trailing dots: "Email
 * address *" is Email address, and "Name your journey..." (as older maps recorded it) is Name your journey.
 */
const normName = (v: string) =>
  v.replace(/\s+/g, ' ').replace(/\s*\*$/, '').replace(/\s*(\.{3}|\u2026)$/, '').trim().toLowerCase();

function sameName(a: string, b: string): boolean {
  return normName(a) === normName(b);
}

/** A name without the count a tab or link shows after it: "Tickets 0", "Tickets0" and "Team (4)" lose it. */
function withoutCount(v: string): string {
  return normName(v).replace(/\s*\(?\d+\)?$/, '').trim();
}

/**
 * The one control whose name matches but for a count after it, like a step's **Tickets** and a
 * tab reading "Tickets 0", or a learned "Team 4" that's "Team 5" now. Counts change as data does.
 * Only when nothing has the name exactly, and never a guess: with two that fit, it finds neither.
 */
export function onlyCounted(candidates: Iterable<Element>, name: string, nameOf: (el: Element) => string, ok: Usable = usable): Element | null {
  const want = withoutCount(name);
  if (want.length < 3 || !/\p{L}/u.test(want)) return null;
  const found = Array.from(candidates).filter((el) => ok(el) && withoutCount(nameOf(el)) === want);
  return found.length === 1 ? found[0] : null;
}

function computedAriaLabel(el: Element): string {
  const ariaLabel = el.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel;

  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    return labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim())
      .filter(Boolean)
      .join(' ');
  }

  const id = el.id;
  if (id) {
    const label = document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(id)}"]`);
    if (label) return label.textContent?.trim() ?? '';
  }

  const wrap = el.closest('label');
  if (wrap?.textContent?.trim()) return wrap.textContent.trim();
  // A dropdown shows what's chosen (Inter in a font picker): its label and the text before it come
  // first, as learning names it (backend crawler.ts labelFor).
  const valueShown = el.matches(VALUE_SHOWN);
  // A text box's own text is what was typed or prefilled, never its name.
  const text = el.matches('textarea') ? '' : (el as HTMLElement).innerText?.trim();
  if (text && !valueShown) return text;
  if (el.matches(FIELDS)) {
    const near = nearbyLabel(el);
    if (near) return near;
  }
  if (valueShown && text) {
    const chosen = el instanceof HTMLSelectElement ? (el.selectedOptions[0]?.textContent?.trim() ?? '') : text.split('\n')[0].trim();
    if (chosen) return chosen;
  }
  return placeholderName(el);
}

/**
 * A field's last resort, the same as learning's (backend crawler.ts placeholderName): the
 * placeholder without trailing dots, unless it's an example of what to type, which gives way to a
 * tooltip or the name attribute read as words (company_name is Company name).
 */
function placeholderName(el: Element): string {
  const raw = (el.getAttribute('placeholder') ?? '').replace(/\s+/g, ' ').trim();
  const cleaned = raw.replace(/\s*(\.{3}|\u2026)$/, '').trim();
  const example = /^(e\.?g\.?|eg|ex|for example)\b/i.test(cleaned) || /@|^https?:|^www\.|^\d/i.test(cleaned);
  if (cleaned && !example) return cleaned;
  const title = el.getAttribute('title')?.trim();
  if (title) return title;
  const attr = el.getAttribute('name') ?? '';
  if (/^[A-Za-z][A-Za-z_-]{1,39}$/.test(attr)) {
    const words = attr.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  return cleaned || attr;
}

const VALUE_SHOWN = 'select, [role="combobox"], [aria-haspopup="listbox"]';
const FIELDS = 'input, textarea, select, [role="combobox"], [role="textbox"], [role="switch"], [role="checkbox"], [aria-haspopup="listbox"]';
const CONTROLS = 'input, textarea, select, button, [role="switch"], [role="checkbox"], [role="combobox"]';

/**
 * A field whose label isn't tied to it, like <label>Street address</label><input>: the short text
 * just before it. The same rule learning uses to name fields (backend crawler.ts labelFor), so a
 * field it recorded as "Street address" is found here by that name. Never climbs into a box holding
 * other fields, where the text before it belongs to the whole section.
 */
function nearbyLabel(el: Element): string {
  let node: Element | null = el;
  for (let depth = 0; node && depth < 3; depth++) {
    for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (prev.querySelector(CONTROLS) || prev.matches(CONTROLS)) return '';
      const t = (prev as HTMLElement).innerText?.trim() ?? '';
      if (!t) continue;
      const lead = prev.children.length > 1 ? ((prev.firstElementChild as HTMLElement).innerText?.trim() ?? '') : '';
      if (lead && lead.length <= 40 && !lead.includes('\n')) return lead;
      const first = t.split('\n')[0].trim();
      return first && first.length <= 40 ? first : '';
    }
    const parent: Element | null = node.parentElement;
    if (!parent || parent.querySelectorAll(CONTROLS).length > 1) return '';
    node = parent;
  }
  return '';
}

function findByText(text: string, usable: Usable): Element | null {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  const normalised = text.toLowerCase().trim();
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const el = node as HTMLElement;
    const elText = el.innerText?.trim().toLowerCase();
    if (elText === normalised && isInteractiveLike(el) && usable(el)) return el;
  }
  const controls = Array.from(document.querySelectorAll<HTMLElement>('button, a, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"]'));
  const counted = onlyCounted(controls, text, (el) => (el as HTMLElement).innerText ?? el.textContent ?? '', usable);
  if (counted) return counted;
  return onlyCard(document.querySelectorAll('button, a, [role="button"], [role="link"], [role="option"], [role="tab"], [role="menuitem"]'), text, usable);
}

function isInteractiveLike(el: HTMLElement): boolean {
  const tag = el.tagName;
  if (['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return true;
  const role = el.getAttribute('role')?.toLowerCase() ?? '';
  if (['button', 'link', 'menuitem', 'option', 'tab'].includes(role)) return true;
  return false;
}

export function isVisible(el: Element): boolean {
  const htmlEl = el as HTMLElement;
  const style = window.getComputedStyle(htmlEl);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const rect = htmlEl.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return false;
  // A phone layout's sidebar is often slid off the side of the screen rather than hidden, and only
  // its menu button brings it back. Off to the side counts as hidden, unless scrolling sideways
  // would reach it, like a tab strip or a wide table.
  const offSide = rect.right <= 0 || rect.left >= window.innerWidth;
  return !offSide || scrollsSideways(htmlEl);
}

function scrollsSideways(el: HTMLElement): boolean {
  if (document.documentElement.scrollWidth > window.innerWidth) return true;
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowX } = window.getComputedStyle(node);
    if (/auto|scroll|overlay/.test(overflowX) && node.scrollWidth > node.clientWidth) return true;
  }
  return false;
}
