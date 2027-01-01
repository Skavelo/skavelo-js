import type { ShowPayload, ShowStep, SkavelEvent } from '../types';
import {
  covered, dialogOpen, findHidden, inDialog, isFreshEnough, isVisible, partOfDialog, resolveLocator,
} from '../core/locator';
import { menuButton, revealerOf, revealInstruction } from '../core/reveal';
import { currentDevice } from '../core/targeting';
import { isIdSegment } from '../core/ids';
import type { SessionStore, StepPlace } from '../core/session';

export interface StepView {
  instruction: string;
  /** The step's own heading and explanation, when it has them. A link to another page has none. */
  heading?: string;
  details?: string;
  stepIndex: number;
  total: number;
  /** Null when no locator matched well enough; the step is still shown, just not highlighted. */
  el: Element | null;
  /**
   * The step is on another page and el is a link there, like the Settings icon for a step in
   * Settings. Following it doesn't finish the step: the step shows again on the page it opens.
   */
  bridge?: boolean;
  /**
   * The step's control isn't on screen, but an earlier step's is, like **Add Domain** for a field
   * inside the window it opens. el is that earlier control; doing it leads back to this step.
   */
  lead?: boolean;
  /** They left the step before finishing it. Nothing is pointed at until they continue or come back. */
  paused?: boolean;
  /** The control is behind a dialog that opened over it: nothing to point at, and nothing is wrong. */
  waiting?: boolean;
}

/**
 * How long a step's control may be missing before an earlier step's control is offered instead.
 * Right after a step is reached its control is often still on its way in (a window opening), and
 * pointing back at the button just clicked would be wrong.
 */
export const LEAD_AFTER_MS = 1000;

/**
 * How long after following a step's link the next step waits for its page before pointing back
 * at that link with "Open X first". The click finished the step before the app had changed page.
 */
export const NAV_SETTLE_MS = 2500;

/**
 * How long a control that was on screen may be gone before its step counts as left. Apps redraw
 * parts of the page and show brief loaders, which isn't the visitor closing anything.
 */
export const LEFT_AFTER_MS = 1500;

/**
 * How long a field's step stays open after its change. A field changes as it loses focus, also
 * when that's because Cancel was pressed, and only what happens to the field next tells which.
 */
export const FIELD_HOLD_MS = 1000;

/** Where a saved walkthrough was, when it's picked up on another page. */
export interface StartAt {
  startAt?: number;
  messageId?: string;
  place?: StepPlace;
  inDialog?: boolean;
  byHand?: boolean;
}

/**
 * Manages an active Show walkthrough. State lives in SessionStore so a walkthrough
 * that triggers a full page load picks up on the next page.
 */
export class ShowMode {
  readonly payload: ShowPayload;
  private stepIndex: number;
  private session: SessionStore;
  private emit: (e: SkavelEvent) => void;
  /** When the visitor reached the current step. */
  private stepSince = Date.now();
  /** When the visitor last moved forward a step, so its page may still be loading. */
  private advancedAt = 0;
  /** Set while the current step waits for the page its link opens. */
  private waitingForPage = false;
  /** The step during which the visitor opened the page's menu because a step pointed at it. */
  private menuOpenedAt = -1;
  /** Whether the current step's own control has been on screen, and what came of it. */
  private place: StepPlace | undefined;
  /** The step's control was in a dialog, so one with the same name outside isn't it. */
  private inDialog = false;
  /** The step's control as last seen. */
  private seen: Element | null = null;
  /** When that control was first found gone; 0 while it's there. */
  private goneAt = 0;
  /** Picked up after a page load, so the page may still be putting itself together. */
  private restored: boolean;
  /** The button that opened the dialog this step is in: never the step's own control. */
  private opener: Element | null = null;
  /** The last step was in a dialog or opened one, so this step's control is looked for there first. */
  private fromDialog = false;
  /** A dialog has been open during this step, before its control was seen. */
  private sawDialog = false;
  /** A field's step that was just changed, until it's clear the visitor didn't cancel instead. */
  private held: { step: number; el: Element; since: number; goneAt: number; inDialog: boolean } | null = null;
  /** They left a step once: from then on nothing is pressed or filled in for them. */
  byHand: boolean;

  readonly messageId: string | undefined;

  constructor(
    payload: ShowPayload,
    session: SessionStore,
    emit: (e: SkavelEvent) => void,
    opts: StartAt = {},
  ) {
    this.payload = payload;
    this.messageId = opts.messageId;
    this.session = session;
    this.emit = emit;
    // A fresh walkthrough skips opening steps that only lead to the page the user is already on.
    const start = opts.startAt ?? alreadyHere(payload.steps);
    this.stepIndex = Math.min(Math.max(start, 0), payload.steps.length - 1);
    this.place = opts.place;
    this.inDialog = !!opts.inDialog;
    this.byHand = !!opts.byHand;
    this.restored = !!opts.place;
    this.persist();
  }

  /** The step the visitor is on, counting from 0. A field's step until its change has held. */
  get stepIndexNow(): number {
    return this.held?.step ?? this.stepIndex;
  }

  get title(): string {
    return this.payload.name ?? 'Walkthrough';
  }

  currentStep(): ShowStep | null {
    return this.payload.steps[this.stepIndex] ?? null;
  }

  resolve(): StepView | null {
    const current = this.currentStep();
    if (!current) return null;
    // Steps are written on a computer; a phone has no sidebar on screen and is tapped.
    const step = { ...current, instruction: forScreen(current.instruction) };

    // A field was just changed and is gone; until it's clear why, there's nowhere to point.
    if (this.held?.goneAt) return this.plainView(step);

    const el = this.control(this.stepIndex, this.inDialog);
    const found = !!el;
    const gone = el ? this.reach(el) : this.missing(step);
    if (gone) return gone;

    // The control is a sidebar or top bar link that a phone layout keeps behind its menu: open the
    // menu, rather than going to the page the step was recorded on. Those links work from any page.
    const navHidden = found ? null : findHidden(locatorsOf(step));
    const inNav = !!navHidden?.closest('nav, aside, header, [role="navigation"], [role="banner"]');
    const navReveal = inNav ? revealerOf(navHidden!) : null;
    // Hidden in a phone's navigation with nothing found to open it: if they give up here, the team
    // hears about it in Needs attention.
    if (inNav && !navReveal && currentDevice() === 'mobile') this.menuMissingAt = this.stepIndex;
    else if (this.menuMissingAt === this.stepIndex) this.menuMissingAt = -1;
    if (navReveal) return this.revealView(step, navReveal);

    // The step belongs on another page: point at a link that goes there first.
    const way = !found && step.pageUrlPattern && !onPage(step.pageUrlPattern) ? wayTo(step.pageUrlPattern) : null;
    // They just followed that very link and the page hasn't changed yet: wait for it, rather than
    // asking them to open what they're already opening.
    this.waitingForPage = !!way && this.justFollowed(way.el);
    if (this.waitingForPage) {
      return {
        instruction: step.instruction,
        ...(step.title ? { heading: step.title } : {}),
        stepIndex: this.stepIndex,
        total: this.payload.steps.length,
        el: null,
      };
    }
    if (way) {
      this.emit({ type: 'step', stepIndex: this.stepIndex, stepInstruction: step.instruction, elementFound: true });
      return {
        instruction: `Open **${way.label}** first.`,
        stepIndex: this.stepIndex,
        total: this.payload.steps.length,
        el: way.el,
        bridge: true,
      };
    }

    // The control, or a link to its page, is on the page but hidden, like a sidebar a phone
    // layout keeps behind a menu button: point at the button that shows it.
    // Waits like a lead: right after a step is reached, its control may still be on its way in.
    const tucked = found || this.msUntilLead() > 0 ? null : this.hiddenTarget(step);
    // In a dialog the app keeps on the page while it's closed, the step that opens it comes first.
    const inClosed = !!tucked && this.stepIndex > 0 && partOfDialog(tucked);
    const reveal = tucked && !inClosed ? revealerOf(tucked) : null;
    if (reveal) return this.revealView(step, reveal);

    // On the right page, but the control is behind something an earlier step opens.
    const lead = !found && this.msUntilLead() === 0 ? this.wayIn() : null;
    // What the earlier step opened was closed before this step's control was seen, and there's no
    // button on screen to open it again.
    if (!found && !lead && this.closedEarly() && this.msUntilClosed() === 0) return this.pause();
    if (lead) {
      this.emit({ type: 'step', stepIndex: this.stepIndex, stepInstruction: step.instruction, elementFound: true });
      return {
        instruction: `First, ${lowerFirst(lead.instruction)}`,
        ...(step.title ? { heading: step.title } : {}),
        details: `Then ${lowerFirst(step.instruction)}`,
        stepIndex: this.stepIndex,
        total: this.payload.steps.length,
        el: lead.el,
        bridge: true,
        lead: true,
      };
    }

    // On a phone, a control that isn't anywhere yet is most often in a menu that adds its links
    // only when it opens.
    // Once they've opened it for this step, it isn't offered again: pressing it a second time would close it.
    const menu = !found && this.msUntilLead() === 0 && this.menuOpenedAt !== this.stepIndex && currentDevice() === 'mobile'
      ? menuButton()
      : null;
    if (menu) {
      const at = this.stepIndex;
      menu.el.addEventListener('click', () => { this.menuOpenedAt = at; }, { once: true });
      this.emit({ type: 'step', stepIndex: this.stepIndex, stepInstruction: step.instruction, elementFound: true });
      return {
        instruction: revealInstruction(menu.label),
        ...(step.title ? { heading: step.title } : {}),
        details: `Then ${lowerFirst(step.instruction)}`,
        stepIndex: this.stepIndex,
        total: this.payload.steps.length,
        el: menu.el,
        bridge: true,
      };
    }

    this.emit({
      type: 'step',
      stepIndex: this.stepIndex,
      stepInstruction: step.instruction,
      elementFound: found,
    });

    return {
      instruction: step.instruction,
      ...(step.title ? { heading: step.title } : {}),
      ...(step.details ? { details: step.details } : {}),
      stepIndex: this.stepIndex,
      total: this.payload.steps.length,
      el: found ? el : null,
    };
  }

  /** The control for a step, if it's on screen and the one meant. */
  private control(index: number, mustBeInDialog: boolean): Element | null {
    const step = this.payload.steps[index];
    const now = index === this.stepIndex;
    const find = (inside: boolean) => resolveLocator(locatorsOf(step), { inDialog: inside, not: now ? this.opener : null });
    const first = find(mustBeInDialog || (now && this.fromDialog));
    const { el, score } = first.el || mustBeInDialog ? first : find(false);
    return el && isFreshEnough(score) && !lookAlike(step, el) ? el : null;
  }

  /** The step's control is on screen. */
  private reach(el: Element): null {
    const inside = inDialog(el);
    const changed = this.place !== 'reached' || this.inDialog !== inside;
    this.place = 'reached';
    this.inDialog = inside;
    this.seen = el;
    this.goneAt = 0;
    this.restored = false;
    if (changed) this.persist();
    return null;
  }

  /**
   * The step's control isn't on screen. When it was before, they closed what it's in or went
   * somewhere else: after a moment the walkthrough pauses, rather than sending them anywhere.
   * Null when the control was never there, or they asked to be led back to it.
   */
  private missing(step: ShowStep): StepView | null {
    if (this.place === 'paused') return this.pausedView();
    if (this.place !== 'reached') {
      this.sawDialog ||= dialogOpen();
      return null;
    }
    if (this.seen && covered(this.seen)) {
      this.goneAt = 0;
      return { ...this.plainView(step), waiting: true };
    }
    this.goneAt ||= Date.now();
    // Gone as the last step's click took effect, like a menu closing behind the link they chose:
    // it was on its way out, and they never got to this step.
    if (!this.inDialog && this.advancedAt && this.goneAt - this.advancedAt < LEAD_AFTER_MS) {
      this.place = undefined;
      this.goneAt = 0;
      this.persist();
      return null;
    }
    return this.msUntilLeft() > 0 ? this.plainView(step) : this.pause();
  }

  private pause(): StepView {
    this.place = 'paused';
    this.byHand = true;
    this.goneAt = 0;
    this.persist();
    return this.pausedView();
  }

  private pausedView(): StepView {
    return {
      instruction: `Looks like you left step ${this.stepIndex + 1} of ${this.payload.steps.length}. Do you want to continue from there?`,
      stepIndex: this.stepIndex,
      total: this.payload.steps.length,
      el: null,
      paused: true,
    };
  }

  /** The step's words with nothing pointed at. */
  private plainView(step: ShowStep): StepView {
    return {
      instruction: step.instruction,
      ...(step.title ? { heading: step.title } : {}),
      stepIndex: this.stepIndex,
      total: this.payload.steps.length,
      el: null,
    };
  }

  /** They chose to go on after a pause: lead them back to the step they left. */
  resume(): void {
    if (this.place !== 'paused') return;
    this.place = 'returning';
    // Nothing is on its way in, so an earlier step's control can be offered straight away.
    this.stepSince = 0;
    this.menuOpenedAt = -1;
    this.persist();
  }

  /**
   * Something an earlier step opened was there, or should have been, and isn't now. Without that,
   * a control that can't be found is just that, and the step says so.
   */
  private closedEarly(): boolean {
    if (this.place === 'returning' || dialogOpen()) return false;
    return this.sawDialog || !!this.opener || !!this.openerStep()?.opens;
  }

  /** The nearest earlier step that isn't a field: fields sit beside a control, buttons open what it's in. */
  private openerStep(): ShowStep | undefined {
    return this.payload.steps.slice(0, this.stepIndex).reverse().find((s) => !isField(s));
  }

  private msUntilClosed(now = Date.now()): number {
    return Math.max(0, this.stepSince + NAV_SETTLE_MS - now);
  }

  private msUntilLeft(now = Date.now()): number {
    return this.goneAt ? Math.max(0, this.goneAt + (this.restored ? NAV_SETTLE_MS : LEFT_AFTER_MS) - now) : 0;
  }

  /** Points at the button that shows a hidden control, then tells them the step itself. */
  private revealView(step: ShowStep, reveal: { el: Element; label: string }): StepView {
    this.emit({ type: 'step', stepIndex: this.stepIndex, stepInstruction: step.instruction, elementFound: true });
    return {
      instruction: revealInstruction(reveal.label),
      ...(step.title ? { heading: step.title } : {}),
      details: `Then ${lowerFirst(step.instruction)}`,
      stepIndex: this.stepIndex,
      total: this.payload.steps.length,
      el: reveal.el,
      bridge: true,
    };
  }

  /** The step's control hidden on this page, or, for a step on another page, a hidden link there. */
  private hiddenTarget(step: ShowStep): Element | null {
    if (step.pageUrlPattern && !onPage(step.pageUrlPattern)) return wayTo(step.pageUrlPattern, true)?.el ?? null;
    return findHidden(locatorsOf(step));
  }

  /** The link was the previous step's control, followed moments ago. */
  private justFollowed(link: Element): boolean {
    if (this.stepIndex === 0 || Date.now() - this.advancedAt >= NAV_SETTLE_MS) return false;
    const { el } = resolveLocator(locatorsOf(this.payload.steps[this.stepIndex - 1]));
    if (!el) return false;
    if (el === link || el.contains(link) || link.contains(el)) return true;
    const href = (e: Element) => (e instanceof HTMLAnchorElement ? e.href : e.closest('a')?.href) ?? '';
    return !!href(el) && href(el) === href(link);
  }

  /**
   * Milliseconds before the current step should be looked at again with nothing found: the wait
   * for a lead, for the page a followed link opens, for a control that was there to come back, or
   * for a changed field to hold. 0 when there's nothing to wait for.
   */
  msUntilRecheck(now = Date.now()): number {
    const page = this.waitingForPage ? Math.max(0, this.advancedAt + NAV_SETTLE_MS - now) : 0;
    if (this.held || this.goneAt) return Math.max(this.msUntilHeld(now), this.msUntilLeft(now));
    if (this.place === 'paused') return 0;
    const closed = this.place !== 'reached' && this.closedEarly() ? this.msUntilClosed(now) : 0;
    return Math.max(this.msUntilLead(now), page, closed);
  }

  /** Milliseconds before a changed field has to be looked at again; 0 when none was just changed. */
  msUntilHeld(now = Date.now()): number {
    if (!this.held) return 0;
    const { since, goneAt } = this.held;
    return Math.max(1, (goneAt ? goneAt + LEFT_AFTER_MS : since + FIELD_HOLD_MS) - now);
  }

  /** Milliseconds before a missing control may be led to through an earlier step; 0 once it may. */
  msUntilLead(now = Date.now()): number {
    return Math.max(0, this.stepSince + LEAD_AFTER_MS - now);
  }

  /**
   * The step that opens what this one is in, when its control is on screen here, and its
   * instruction. No step before that one unless they asked to be led back: an older step, like the
   * sidebar link it all started from, would send them the wrong way.
   */
  private wayIn(): { el: Element; instruction: string } | null {
    for (let i = this.stepIndex - 1; i >= 0; i--) {
      const earlier = this.payload.steps[i];
      const el = this.control(i, false);
      if (el && !leadsHere(el)) return { el, instruction: forScreen(earlier.instruction) };
      if (this.place !== 'returning' && !isField(earlier)) return null;
    }
    return null;
  }

  /** The step at which a phone's hidden navigation couldn't be opened, or -1. */
  menuMissingAt = -1;

  /**
   * Returns false when the walkthrough just finished. by: the control they used, when it was that
   * and not Next in the widget.
   */
  advance(by?: Element): boolean {
    this.settle();
    this.emit({ type: 'step_complete', stepIndex: this.stepIndex });
    if (this.stepIndex + 1 >= this.payload.steps.length) {
      this.session.setWalkthrough(undefined);
      this.emit({ type: 'walkthrough_complete', workflowId: this.payload.workflowId });
      return false;
    }
    const opens = this.payload.steps[this.stepIndex].opens === 'dialog' || by?.getAttribute('aria-haspopup') === 'dialog';
    this.moveTo(this.stepIndex + 1);
    if (opens) {
      this.fromDialog = true;
      this.opener = by ?? null;
    }
    this.advancedAt = this.stepSince;
    this.persist();
    return true;
  }

  /**
   * A field's change, which also fires when it loses focus to Cancel. The next step shows at once,
   * since its button may be what they're pressing, but the field's step isn't counted as done
   * until checkField sees that the field stayed, or they did the next step.
   */
  fieldDone(el: Element): void {
    this.settle();
    const held = { step: this.stepIndex, el, since: Date.now(), goneAt: 0, inDialog: this.inDialog };
    if (this.stepIndex + 1 < this.payload.steps.length) {
      this.moveTo(this.stepIndex + 1);
      this.advancedAt = this.stepSince;
    }
    this.held = held;
    this.persist();
  }

  /**
   * Looks again at a field that was just changed. Still there after a moment: its step is done.
   * Gone with nothing of the next step to show for it: they cancelled, and its step is where they
   * left. Returns true when that finished the walkthrough.
   */
  checkField(): boolean {
    const held = this.held;
    if (!held) return false;
    const now = Date.now();
    const last = held.step === this.stepIndex;
    // Behind a "Discard changes?": wait for their answer.
    if (covered(held.el)) {
      held.since = now;
      held.goneAt = 0;
      return false;
    }
    if (this.control(held.step, held.inDialog)) {
      held.goneAt = 0;
      if (now - held.since < FIELD_HOLD_MS) return false;
      if (last) return this.finishField();
      this.settle();
      this.persist();
      return false;
    }
    if (last) {
      // The step is still the field's own, so it's left like any other.
      this.held = null;
      return false;
    }
    if (this.control(this.stepIndex, held.inDialog)) {
      this.settle();
      this.persist();
      return false;
    }
    held.goneAt ||= now;
    if (now - held.goneAt < LEFT_AFTER_MS) return false;
    this.held = null;
    this.moveTo(held.step);
    this.inDialog = held.inDialog;
    this.pause();
    return false;
  }

  /** The form holding a just changed field was sent: the field is done, wherever it goes now. */
  formSent(form: Element): boolean {
    if (!this.held || !form.contains(this.held.el)) return false;
    if (this.held.step === this.stepIndex) return this.finishField();
    this.settle();
    this.persist();
    return false;
  }

  private finishField(): boolean {
    this.held = null;
    return !this.advance();
  }

  /** Counts a just changed field's step as done. */
  private settle() {
    const held = this.held;
    this.held = null;
    if (held && held.step !== this.stepIndex) this.emit({ type: 'step_complete', stepIndex: held.step });
  }

  private moveTo(index: number) {
    this.fromDialog = index > this.stepIndex && this.inDialog;
    this.stepIndex = index;
    this.stepSince = Date.now();
    this.place = undefined;
    this.inDialog = false;
    this.seen = null;
    this.goneAt = 0;
    this.restored = false;
    this.opener = null;
    this.sawDialog = false;
  }

  back(): void {
    if (this.stepIndex === 0) return;
    this.held = null;
    this.moveTo(this.stepIndex - 1);
    this.persist();
  }

  abandon() {
    this.emit({
      type: 'walkthrough_abandon',
      workflowId: this.payload.workflowId,
      atStep: this.stepIndexNow,
    });
    this.session.setWalkthrough(undefined);
  }

  private persist() {
    // A page load while a field's change is unsettled picks up at the field.
    const held = this.held;
    const place = held ? 'reached' : this.place;
    this.session.setWalkthrough({
      payload: this.payload,
      stepIndex: this.stepIndexNow,
      messageId: this.messageId,
      ...(place ? { place } : {}),
      ...((held ? held.inDialog : this.inDialog) ? { inDialog: true } : {}),
      ...(this.byHand ? { byHand: true } : {}),
    });
  }
}

/**
 * A step from another page must not light up a look-alike here, like a contact's "Open menu" for
 * an automation's. Links and the top bar or sidebar look the same on every page.
 */
function lookAlike(step: ShowStep, el: Element): boolean {
  return !!step.pageUrlPattern && !onPage(step.pageUrlPattern)
    && !el.closest('a[href], nav, header, aside, [role="navigation"], [role="banner"]');
}

/** A link to the page they're on, which gets them nowhere. One like href="#" is really a button. */
function leadsHere(el: Element): boolean {
  const a = el.closest<HTMLAnchorElement>('a[href]');
  return !!a && !a.getAttribute('href')!.startsWith('#') && samePage(a.href, location.href);
}

/**
 * A visible link on this page to the page a step is on: one that goes there exactly, or else the
 * closest one above it, like /settings for a step on /settings/compliance. Null when there's none.
 * With hidden, the same among links that are on the page but not showing.
 */
export function wayTo(pattern: string, hidden = false): { el: HTMLAnchorElement; label: string } | null {
  const target = pattern.split('#')[0].replace(/\/+$/, '') || '/';
  let best: { el: HTMLAnchorElement; label: string; rank: number } | null = null;
  for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    let path: string;
    try {
      const u = new URL(a.href);
      if (u.origin !== location.origin) continue;
      path = u.pathname.replace(/\/+$/, '') || '/';
    } catch {
      continue;
    }
    // :id stands for a record, so a step on /events/:id isn't reached through /events/new.
    const exact = onPage(target, path) && idsFit(target, path);
    const above = !exact && path !== '/' && leadsTowards(target, path);
    if (!exact && !above) continue;
    // A link to the page they're on gets them nowhere, like the logo while on the home page.
    if (samePage(a.href, location.href)) continue;
    // Includes a sidebar slid off the side of the screen on a phone.
    const showing = isVisible(a);
    // hidden: only links that aren't showing, like the sidebar's on a phone, to find what opens them.
    if (showing === hidden) continue;
    const label = linkLabel(a);
    if (!label) continue;
    const rank = exact ? 10_000 : path.length;
    if (!best || rank > best.rank) best = { el: a, label, rank };
  }
  return best && { el: best.el, label: best.label };
}

/**
 * Whether a link's page sits above a step's page: /settings above /settings/compliance, and the
 * agent at /agents/2355… above /agents/:id/targeting, where :id stands for any one segment.
 */
function leadsTowards(target: string, path: string): boolean {
  const want = target.split('/');
  const have = path.split('/');
  return have.length < want.length && have.every((seg, i) => seg === want[i] || (want[i] === ':id' && isIdSegment(seg)));
}

/**
 * What a link is called, as a person would say it: its label, else its heading when it's a card
 * that wraps a whole block (a card's text runs its badge, title, date and place together), else
 * its text, or the start of it when there's no heading to go by.
 */
function linkLabel(a: HTMLAnchorElement): string {
  const tidy = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim();
  const aria = tidy(a.getAttribute('aria-label'));
  if (aria) return aria;
  const heading = tidy(a.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"]')?.textContent);
  if (heading) return heading;
  const text = tidy(a.textContent);
  if (text.length <= 60) return text || tidy(a.title);
  return tidy(a.title) || `${text.slice(0, 60).replace(/\s+\S*$/, '')}…`;
}

/** Whether every segment of a path that stands where a pattern says :id is a record's ID. */
function idsFit(pattern: string, path: string): boolean {
  const want = pattern.split('/');
  return path.split('/').every((seg, i) => want[i] !== ':id' || isIdSegment(seg));
}

/**
 * A step's words for a phone: "Click **Billing** in the sidebar." becomes "Tap **Billing**.", since
 * the sidebar and top bar the step was written for are folded into a menu there. Unchanged elsewhere.
 */
export function forScreen(text: string, phone = currentDevice() === 'mobile'): string {
  if (!phone) return text;
  return text
    .replace(/\s+(?:in|from|on|at) the (?:left |right |top )?(?:sidebar|side bar|side menu|top bar|navigation bar|nav bar)\b/gi, '')
    .replace(/\b(c)lick(s|ing)?\b/gi, (_, c: string, end = '') => `${c === 'C' ? 'T' : 't'}ap${end === 'ing' ? 'ping' : end}`);
}

/** "Click **Add Domain**." becomes "click **Add Domain**.", leaving names like "API" alone. */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/**
 * Where a fresh walkthrough starts: past the opening steps that only lead to the page the user is
 * on, like "Click **Automations**" while on Automations, or "Click **Create an account**" on the
 * sign-in page when they're already signing up.
 */
export function alreadyHere(steps: ShowStep[]): number {
  return shortcut(steps, startHere(steps));
}

/**
 * From where it would start, skips steps whose next step is a link already showing in the
 * page's navigation, like "Click **All agents**." when the sidebar already links to the agent.
 */
function shortcut(steps: ShowStep[], from: number): number {
  let i = from;
  while (i < steps.length - 1) {
    const { el, score } = resolveLocator(locatorsOf(steps[i + 1]));
    const direct =
      el instanceof HTMLAnchorElement && isFreshEnough(score) && isVisible(el) &&
      !!el.closest('nav, aside, header, [role="navigation"], [role="banner"]') &&
      !samePage(el.href, location.href);
    if (!direct) break;
    i += 1;
  }
  return i;
}

function startHere(steps: ShowStep[]): number {
  let i = 0;
  while (i < steps.length - 1) {
    const { el } = resolveLocator(locatorsOf(steps[i]));
    const href = el instanceof HTMLAnchorElement ? el.href : null;
    if (!href || !samePage(href, location.href)) break;
    i += 1;
  }
  if (i > 0) return i;
  // The first step happens on another page, and a later one on this page: everything before
  // that only gets them here.
  const here = steps.findIndex((s) => !!s.pageUrlPattern && onPage(s.pageUrlPattern));
  const before = steps.slice(0, Math.max(here, 0));
  return here > 0 && before.every((s) => !!s.pageUrlPattern && !onPage(s.pageUrlPattern)) ? here : 0;
}

const FIELD_WORDS = /^(field|fields|box|input)\b/i;

const FIELD_LOCATOR = /^(textbox|searchbox|combobox|spinbutton|checkbox|radio|switch)::/;

/** Whether a step is filling something in rather than pressing something. */
function isField(step: ShowStep): boolean {
  return step.value !== undefined
    || locatorsOf(step).some((l) => l.type === 'aria' && FIELD_LOCATOR.test(l.value))
    || FIELD_WORDS.test(step.instruction.match(/\*\*.+?\*\*\s*(\w+)?/)?.[1] ?? '');
}

/**
 * How to find a step's control. Learned steps carry locators from the product map; a step the
 * team wrote, or one drafted from an answer, may have none, and is found by the name it shows in
 * bold: "Enter your email in the **Work email** field." looks for a field labelled Work email.
 */
export function locatorsOf(step: ShowStep): ShowStep['locators'] {
  if (step.locators?.length) return step.locators;
  const m = step.instruction.match(/\*\*(.+?)\*\*\s*(\w+)?/);
  if (!m) return [];
  const name = m[1].trim();
  const word = m[2] ?? '';
  const roles = FIELD_WORDS.test(word)
    ? ['textbox', 'combobox', 'checkbox']
    : /^(tab)$/i.test(word)
      ? ['tab']
      : /^(link)$/i.test(word)
        ? ['link']
        : ['button', 'link', 'tab', 'menuitem', 'option'];
  return [
    ...roles.map((role) => ({ type: 'aria' as const, value: `${role}::${name}`, score: 0.6 })),
    { type: 'text' as const, value: name, score: 0.55 },
  ];
}

function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const path = (u: URL) => u.pathname.replace(/\/+$/, '') || '/';
    return x.origin === y.origin && path(x) === path(y) && x.hash === y.hash;
  } catch {
    return false;
  }
}

/** Whether the current address fits a step's page pattern, where :id stands for any one segment. */
export function onPage(pattern: string, here: string = location.pathname + location.hash): boolean {
  const trim = (p: string) => p.replace(/\/+$/, '') || '/';
  const [path, hash = ''] = pattern.split('#');
  const [herePath, hereHash = ''] = here.split('#');
  const re = (p: string) => new RegExp('^' + trim(p).split(':id').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+') + '$');
  return re(path).test(trim(herePath)) && (!hash || re(hash).test(trim(hereHash)));
}
