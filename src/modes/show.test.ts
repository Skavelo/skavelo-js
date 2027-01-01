// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alreadyHere, FIELD_HOLD_MS, forScreen, LEFT_AFTER_MS, locatorsOf, onPage, ShowMode, wayTo } from './show';
import type { SavedWalkthrough, SessionStore } from '../core/session';
import type { ShowStep } from '../types';

// happy-dom has no layout; give every element a visible box.
beforeEach(() => {
  Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30, toJSON: () => ({}) }) as DOMRect;
  document.body.innerHTML = `<nav><a href="/">Home</a><a href="/automations/">Automations</a></nav><button aria-label="Journey actions">⋯</button>`;
});

const step = (role: string, name: string): ShowStep => ({
  id: name, order: 0, instruction: `Click **${name}**.`, pageUrlPattern: '/', locators: [{ type: 'aria', value: `${role}::${name}`, score: 0.8 }],
});
const pause = [step('link', 'Automations'), step('button', 'Journey actions'), step('menuitem', 'Pause journey')];

describe('alreadyHere', () => {
  it('skips the step that only leads to the page the user is on', () => {
    history.replaceState(null, '', '/automations');
    expect(alreadyHere(pause)).toBe(1);
  });

  it('keeps it when the user is somewhere else', () => {
    history.replaceState(null, '', '/broadcasts');
    expect(alreadyHere(pause)).toBe(0);
  });

  it('never skips the last step', () => {
    history.replaceState(null, '', '/automations');
    expect(alreadyHere([step('link', 'Automations')])).toBe(0);
  });
});

describe('onPage', () => {
  it('matches the path, with :id standing for one segment', () => {
    expect(onPage('/automation', '/automation/')).toBe(true);
    expect(onPage('/automation/:id', '/automation/42')).toBe(true);
    expect(onPage('/automation', '/audience')).toBe(false);
    expect(onPage('/automation/:id', '/automation/42/edit')).toBe(false);
    expect(onPage('/', '/')).toBe(true);
  });
});

describe('ShowMode.resolve', () => {
  const session = { setWalkthrough: () => {} } as unknown as SessionStore;
  const onAutomations = (s: ShowStep): ShowStep => ({ ...s, pageUrlPattern: '/automations' });

  it("doesn't highlight a look-alike button on another page; it points the way there instead", () => {
    history.replaceState(null, '', '/audience');
    const view = new ShowMode({ workflowId: 'w', steps: [onAutomations(step('button', 'Journey actions'))] }, session, () => {}).resolve();
    expect(view?.el?.getAttribute('aria-label')).not.toBe('Journey actions');
    expect(view?.bridge).toBe(true);
    expect(view?.el?.getAttribute('href')).toMatch(/^\/automations/);
    expect(view?.instruction).toBe('Open **Automations** first.');
  });

  it('highlights it on its own page', () => {
    history.replaceState(null, '', '/automations');
    const view = new ShowMode({ workflowId: 'w', steps: [onAutomations(step('button', 'Journey actions'))] }, session, () => {}).resolve();
    expect(view?.el?.getAttribute('aria-label')).toBe('Journey actions');
  });

  it('still highlights navigation from any page', () => {
    history.replaceState(null, '', '/audience');
    const view = new ShowMode({ workflowId: 'w', steps: [onAutomations(step('link', 'Automations'))] }, session, () => {}).resolve();
    expect(view?.el?.textContent).toBe('Automations');
  });

  describe('right after following a step’s link', () => {
    // Click Automations, then a button on the Automations page.
    const steps = () => [{ ...step('link', 'Automations'), pageUrlPattern: '/audience' }, onAutomations(step('button', 'Journey actions'))];
    beforeEach(() => {
      vi.useFakeTimers();
      history.replaceState(null, '', '/audience');
      // The button is only on the Automations page.
      document.querySelector('[aria-label="Journey actions"]')?.remove();
    });
    afterEach(() => vi.useRealTimers());

    it('waits for the page instead of saying to open the link they just followed', () => {
      const mode = new ShowMode({ workflowId: 'w', steps: steps() }, session, () => {});
      mode.advance();
      const view = mode.resolve();
      expect(view?.instruction).toBe('Click **Journey actions**.');
      expect(view?.el).toBeNull();
      expect(view?.bridge).toBeUndefined();
      expect(mode.msUntilRecheck()).toBeGreaterThan(1000);
    });

    it('points back at the link once the page has had time to change and still hasn’t', () => {
      const mode = new ShowMode({ workflowId: 'w', steps: steps() }, session, () => {});
      mode.advance();
      mode.resolve();
      vi.advanceTimersByTime(2600);
      const view = mode.resolve();
      expect(view?.instruction).toBe('Open **Automations** first.');
      expect(mode.msUntilRecheck()).toBe(0);
    });

    it('says to open it straight away when they arrived at the step another way', () => {
      // Started on this step, not by following its link just now.
      const mode = new ShowMode({ workflowId: 'w', steps: steps() }, session, () => {}, { startAt: 1 });
      vi.advanceTimersByTime(1100);
      expect(mode.resolve()?.instruction).toBe('Open **Automations** first.');
    });
  });
});

describe('ShowMode.resolve: a control behind an earlier step', () => {
  const session = { setWalkthrough: () => {} } as unknown as SessionStore;
  // Step 2 opens a window; step 3's field is inside it. The window isn't open.
  const domain: ShowStep[] = [
    { ...step('button', 'Journey actions'), pageUrlPattern: '/settings' },
    { id: 'add', order: 1, instruction: 'Click **Add Domain**.', pageUrlPattern: '/settings', locators: [{ type: 'testid', value: 'add-domain', score: 0.9 }] },
    { id: 'field', order: 2, title: 'Enter your domain', instruction: 'Enter your domain in the **Domain** field.', pageUrlPattern: '/settings', locators: [{ type: 'testid', value: 'domain-field', score: 0.9 }] },
  ];
  beforeEach(() => {
    history.replaceState(null, '', '/settings');
    document.body.insertAdjacentHTML('beforeend', '<button data-testid="add-domain">Add Domain</button>');
  });

  it('points at the nearest earlier control that leads there, once the step has had a moment', () => {
    vi.useFakeTimers();
    try {
      const mode = new ShowMode({ workflowId: 'w', steps: domain }, session, () => {}, { startAt: 2 });
      // Straight after reaching the step the window may still be opening: no pointing back yet.
      expect(mode.resolve()?.el).toBeNull();
      expect(mode.msUntilLead()).toBeGreaterThan(0);
      vi.advanceTimersByTime(1100);
      const view = mode.resolve();
      expect(view?.el?.getAttribute('data-testid')).toBe('add-domain');
      expect(view?.lead).toBe(true);
      expect(view?.bridge).toBe(true);
      expect(view?.stepIndex).toBe(2);
      expect(view?.heading).toBe('Enter your domain');
      expect(view?.instruction).toBe('First, click **Add Domain**.');
      expect(view?.details).toBe('Then enter your domain in the **Domain** field.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves to the control itself once it appears', () => {
    vi.useFakeTimers();
    try {
      const mode = new ShowMode({ workflowId: 'w', steps: domain }, session, () => {}, { startAt: 2 });
      vi.advanceTimersByTime(1100);
      document.body.insertAdjacentHTML('beforeend', '<input data-testid="domain-field">');
      const view = mode.resolve();
      expect(view?.el?.getAttribute('data-testid')).toBe('domain-field');
      expect(view?.lead).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows nothing to point at when no earlier control is on screen either', () => {
    vi.useFakeTimers();
    try {
      document.querySelector('[data-testid="add-domain"]')?.remove();
      const mode = new ShowMode({ workflowId: 'w', steps: domain.slice(1) }, session, () => {}, { startAt: 1 });
      vi.advanceTimersByTime(1100);
      expect(mode.resolve()?.el).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ShowMode.resolve on a phone', () => {
  const session = { setWalkthrough: () => {} } as unknown as SessionStore;
  const billing: ShowStep = { ...step('link', 'Billing'), pageUrlPattern: '/billing' };
  const phone = (on: boolean) => {
    window.matchMedia = ((q: string) => ({ matches: on, media: q })) as unknown as typeof window.matchMedia;
  };
  // Started long enough ago that a missing control isn't still on its way in.
  const settled = (steps: ShowStep[]) => {
    const mode = new ShowMode({ workflowId: 'w', steps }, session, () => {});
    vi.spyOn(mode, 'msUntilLead').mockReturnValue(0);
    return mode;
  };

  beforeEach(() => {
    history.replaceState(null, '', '/');
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const size = this.closest('[hidden]') ? 0 : 30;
      return { x: 0, y: 0, left: 0, top: 0, right: size, bottom: size, width: size, height: size, toJSON: () => ({}) } as DOMRect;
    };
  });

  it('points at the menu button when the link is hidden in the sidebar', () => {
    phone(true);
    document.body.innerHTML = `<button aria-controls="side" aria-label="Open menu">☰</button><nav id="side" hidden><a href="/billing">Billing</a></nav>`;
    const view = settled([billing]).resolve();
    expect(view?.el?.getAttribute('aria-label')).toBe('Open menu');
    expect(view?.instruction).toBe('Open the menu first.');
    expect(view?.details).toBe('Then tap **Billing**.');
    expect(view?.bridge).toBe(true);
  });

  it('points at the menu button when the sidebar is slid off the side of the screen', () => {
    phone(true);
    document.body.innerHTML = `<header><button aria-label="Open menu">☰</button></header><aside class="drawer"><a href="/billing">Billing</a></aside>`;
    // The drawer is still laid out, just moved left of the screen with a transform.
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const left = this.closest('.drawer') ? -208 : 0;
      return { x: left, y: 0, left, top: 0, right: left + 195, bottom: 30, width: 195, height: 30, toJSON: () => ({}) } as DOMRect;
    };
    const view = settled([billing]).resolve();
    expect(view?.el?.getAttribute('aria-label')).toBe('Open menu');
    expect(view?.instruction).toBe('Open the menu first.');
  });

  it("opens the menu for a sidebar link, instead of going to the page the step was recorded on", () => {
    phone(true);
    history.replaceState(null, '', '/agents/42/learning');
    // Learning recorded Team on the API keys page; this page also links there, from a report.
    document.body.innerHTML = `<header><button aria-label="Open menu">☰</button></header><aside class="drawer"><a href="/settings/team">Team</a></aside><main><a href="/settings/api-keys">API keys · Skavelo</a></main>`;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const left = this.closest('.drawer') ? -208 : 0;
      return { x: left, y: 0, left, top: 0, right: left + 195, bottom: 30, width: 195, height: 30, toJSON: () => ({}) } as DOMRect;
    };
    const team: ShowStep = { ...step('link', 'Team'), pageUrlPattern: '/settings/api-keys' };
    const view = settled([team]).resolve();
    expect(view?.el?.getAttribute('aria-label')).toBe('Open menu');
    expect(view?.instruction).toBe('Open the menu first.');
  });

  it("opens the menu, not a dropdown in the page, for a link in the hidden sidebar", () => {
    phone(true);
    history.replaceState(null, '', '/agents/42/learning');
    // Like the dashboard: the drawer and the page content share a parent, and the content has a
    // closed dropdown of its own.
    document.body.innerHTML = `<div class="app"><header><button aria-label="Open menu" aria-expanded="false">☰</button></header><div class="shell"><aside class="drawer"><a href="/settings/team">Team</a></aside><main><button aria-expanded="false" aria-haspopup="menu">Try it</button><a href="/settings/api-keys">API keys</a></main></div></div>`;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const left = this.closest('.drawer') ? -208 : 0;
      return { x: left, y: 0, left, top: 0, right: left + 195, bottom: 30, width: 195, height: 30, toJSON: () => ({}) } as DOMRect;
    };
    const team: ShowStep = { ...step('link', 'Team'), pageUrlPattern: '/settings/api-keys' };
    const view = settled([team]).resolve();
    expect(view?.el?.getAttribute('aria-label')).toBe('Open menu');
  });

  it("notes a phone step stuck behind a menu nothing could open, and only on a phone", () => {
    document.body.innerHTML = `<aside class="drawer"><a href="/settings/team">Team</a></aside><main><h1>Agents</h1></main>`;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const left = this.closest('.drawer') ? -208 : 0;
      return { x: left, y: 0, left, top: 0, right: left + 195, bottom: 30, width: 195, height: 30, toJSON: () => ({}) } as DOMRect;
    };
    const team: ShowStep = { ...step('link', 'Team'), pageUrlPattern: '/' };
    phone(true);
    const mode = settled([team]);
    mode.resolve();
    expect(mode.menuMissingAt).toBe(0);
    phone(false);
    const desk = settled([team]);
    desk.resolve();
    expect(desk.menuMissingAt).toBe(-1);
  });

  it("still points at a control past the edge of a strip that scrolls sideways, like a phone's tab bar", () => {
    phone(true);
    document.body.innerHTML = `<header><button aria-label="Open menu">☰</button></header><div class="tabs" style="overflow-x: auto"><a href="/billing">Billing</a></div>`;
    const tabs = document.querySelector('.tabs') as HTMLElement;
    Object.defineProperty(tabs, 'scrollWidth', { value: 900 });
    Object.defineProperty(tabs, 'clientWidth', { value: 390 });
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const left = this.closest('.tabs') && this.tagName === 'A' ? window.innerWidth + 40 : 0;
      return { x: left, y: 0, left, top: 0, right: left + 80, bottom: 30, width: 80, height: 30, toJSON: () => ({}) } as DOMRect;
    };
    const view = settled([billing]).resolve();
    expect(view?.el?.getAttribute('href')).toBe('/billing');
    expect(view?.bridge).toBeFalsy();
  });

  it("points at the menu button when the menu's links aren't on the page yet, and only until it's opened", () => {
    phone(true);
    document.body.innerHTML = `<header><button class="menu-toggle"></button></header><main></main>`;
    const mode = settled([billing]);
    const view = mode.resolve();
    expect(view?.el?.className).toBe('menu-toggle');
    (view!.el as HTMLElement).click();
    expect(mode.resolve()?.el).toBeNull();
  });

  it('finds a link by where it goes when its label is different here', () => {
    phone(true);
    document.body.innerHTML = `<nav><a href="/settings/billing" aria-label="Payments">💳</a></nav>`;
    const step: ShowStep = {
      ...billing,
      pageUrlPattern: '/settings/billing',
      locators: [
        { type: 'aria', value: 'link::Billing', score: 0.8 },
        { type: 'attr', value: 'href=/settings/billing', score: 0.7 },
      ],
    };
    expect(settled([step]).resolve()?.el?.getAttribute('aria-label')).toBe('Payments');
  });

  it("doesn't guess at a menu on a computer", () => {
    phone(false);
    document.body.innerHTML = `<header><button class="menu-toggle"></button></header><main></main>`;
    expect(settled([billing]).resolve()?.el).toBeNull();
  });
});

describe('forScreen', () => {
  it('drops the sidebar and top bar and says tap on a phone', () => {
    expect(forScreen('Click **Billing** in the sidebar.', true)).toBe('Tap **Billing**.');
    expect(forScreen('Click **Profile** in the top bar, then click **Sign out**.', true)).toBe('Tap **Profile**, then tap **Sign out**.');
    expect(forScreen('Keep clicking **Next**.', true)).toBe('Keep tapping **Next**.');
  });

  it('leaves the words alone on a computer', () => {
    expect(forScreen('Click **Billing** in the sidebar.', false)).toBe('Click **Billing** in the sidebar.');
  });
});


describe('a walkthrough the team wrote', () => {
  const session = { setWalkthrough: () => {} } as unknown as SessionStore;
  // Steps written by hand: no locators, only the instruction and the page.
  const signup: ShowStep[] = [
    { id: 'a', order: 1, instruction: 'Click **Create an account**.', pageUrlPattern: '/login', locators: [] },
    { id: 'b', order: 2, instruction: 'Enter your email address in the **Work email** field.', pageUrlPattern: '/signup', locators: [] },
    { id: 'c', order: 3, instruction: 'Click **Continue**.', pageUrlPattern: '/signup', locators: [] },
  ];

  beforeEach(() => {
    Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 30, width: 200, height: 30, toJSON: () => ({}) }) as DOMRect;
    document.body.innerHTML = `<a href="/login">Sign in</a><label for="email">Work email</label><input id="email" type="email"><button>Continue</button>`;
  });

  it('starts on this page when the first step only leads here from another', () => {
    history.replaceState(null, '', '/signup');
    expect(alreadyHere(signup)).toBe(1);
    history.replaceState(null, '', '/login');
    expect(alreadyHere(signup)).toBe(0);
  });

  it('finds the field and button by the names in bold', () => {
    history.replaceState(null, '', '/signup');
    const mode = new ShowMode({ workflowId: 'w', steps: signup }, session, () => {});
    expect(mode.resolve()?.el?.id).toBe('email');
    mode.advance();
    expect(mode.resolve()?.el?.textContent).toBe('Continue');
  });

  it('only guesses from the instruction when the step has no locators', () => {
    expect(locatorsOf({ ...signup[1], locators: [{ type: 'testid', value: 'x', score: 0.9 }] })).toEqual([{ type: 'testid', value: 'x', score: 0.9 }]);
    expect(locatorsOf(signup[1])[0]).toEqual({ type: 'aria', value: 'textbox::Work email', score: 0.6 });
  });
});

describe('pointing at the right control', () => {
  const session = { setWalkthrough: () => {} } as unknown as SessionStore;
  beforeEach(() => {
    Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 30, width: 200, height: 30, toJSON: () => ({}) }) as DOMRect;
  });

  it("takes the open dialog's button over the same-named one behind it", () => {
    history.replaceState(null, '', '/agents/abc/suggestions');
    document.body.innerHTML = `
      <main aria-hidden="true"><button id="page">Add suggestion</button></main>
      <div role="dialog" aria-modal="true"><button id="dialog">Add suggestion</button></div>`;
    const step: ShowStep = { id: 's', order: 1, instruction: 'Click **Add suggestion**.', pageUrlPattern: '/agents/:id/suggestions', locators: [{ type: 'aria', value: 'button::Add suggestion', score: 0.8 }] };
    expect(new ShowMode({ workflowId: 'w', steps: [step] }, session, () => {}).resolve()?.el?.id).toBe('dialog');
  });

  it("does the same when the dialog has no aria-modal", () => {
    history.replaceState(null, '', '/agents/abc/suggestions');
    document.body.innerHTML = `
      <main aria-hidden="true"><button id="page">Add suggestion</button></main>
      <div role="dialog"><button id="dialog">Add suggestion</button></div>`;
    const step: ShowStep = { id: 's', order: 1, instruction: 'Click **Add suggestion**.', pageUrlPattern: '/agents/:id/suggestions', locators: [{ type: 'aria', value: 'button::Add suggestion', score: 0.8 }] };
    expect(new ShowMode({ workflowId: 'w', steps: [step] }, session, () => {}).resolve()?.el?.id).toBe('dialog');
  });

  it("leads to an agent's page through that agent's link, not a link to the page they're on", () => {
    history.replaceState(null, '', '/agents');
    document.body.innerHTML = `
      <a href="/agents" aria-label="Skavelo home">logo</a>
      <nav><a href="/agents">All agents</a><a href="/agents/2355b1cf-4d2e-4b8a-9c1f-7e6a5d4c3b2a">Skavelo</a></nav>`;
    expect(wayTo('/agents/:id/targeting')?.label).toBe('Skavelo');
  });
});

describe('alreadyHere shortcuts', () => {
  it('skips a step when the next one is a link already showing in the navigation', () => {
    history.replaceState(null, '', '/settings/team');
    document.body.innerHTML = `<aside><a href="/agents">All agents</a><a href="/agents/42">Acme</a></aside>`;
    const steps: ShowStep[] = [
      { ...step('link', 'All agents'), pageUrlPattern: '/settings/team' },
      { ...step('link', 'Acme'), pageUrlPattern: '/agents' },
      { ...step('link', 'Appearance'), pageUrlPattern: '/agents/:id' },
    ];
    expect(alreadyHere(steps)).toBe(1);
  });

  it("keeps a step whose next link isn't showing yet, like one inside a menu it opens", () => {
    history.replaceState(null, '', '/settings/team');
    document.body.innerHTML = `<aside><a href="/agents">All agents</a></aside><main><a href="/agents/42" style="display:none">Acme</a></main>`;
    const steps: ShowStep[] = [
      { ...step('link', 'All agents'), pageUrlPattern: '/settings/team' },
      { ...step('link', 'Acme'), pageUrlPattern: '/agents' },
    ];
    expect(alreadyHere(steps)).toBe(0);
  });
});

describe('leaving a step partway', () => {
  let saved: SavedWalkthrough | undefined;
  let events: string[];
  const session = { setWalkthrough: (w?: SavedWalkthrough) => { saved = w && structuredClone(w); } } as unknown as SessionStore;
  const on = (s: ShowStep, extra: Partial<ShowStep> = {}): ShowStep => ({ ...s, pageUrlPattern: '/surveys', ...extra });
  const steps = [on(step('link', 'Surveys')), on(step('button', 'New survey'), { opens: 'dialog' }), on(step('textbox', 'Name')), on(step('button', 'Create survey'))];
  const nav = '<nav><a href="/surveys">Surveys</a></nav>';
  const win = '<div role="dialog" id="w"><input aria-label="Name" id="name"><button id="create">Create survey</button></div>';
  const begin = (startAt: number, list = steps, more = {}) =>
    new ShowMode({ workflowId: 'w', steps: list }, session, (e) => events.push('stepIndex' in e && e.type === 'step_complete' ? `done ${e.stepIndex}` : e.type), { startAt, ...more });
  /** What renderStep does: looks at a changed field, then at the step. */
  const look = (mode: ShowMode) => (mode.checkField() ? null : mode.resolve());
  const close = () => document.getElementById('w')!.remove();
  const reopen = () => document.body.insertAdjacentHTML('beforeend', win);

  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    history.replaceState(null, '', '/surveys');
    window.matchMedia = ((q: string) => ({ matches: false, media: q })) as unknown as typeof window.matchMedia;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const size = this.closest('[hidden]') ? 0 : 30;
      return { x: 0, y: 0, left: 0, top: 0, right: size, bottom: size, width: size, height: size, toJSON: () => ({}) } as DOMRect;
    };
    document.body.innerHTML = `${nav}<button id="new">New survey</button>${win}`;
  });
  afterEach(() => vi.useRealTimers());

  it('waits out a redraw, then pauses, and picks up when the control is back', () => {
    const mode = begin(3);
    expect(look(mode)?.el?.id).toBe('create');
    vi.advanceTimersByTime(5000);
    close();
    expect(look(mode)).toMatchObject({ el: null, instruction: 'Click **Create survey**.' });
    // There's something to wait for, so the widget looks again even if the page stays still.
    expect(mode.msUntilRecheck()).toBe(LEFT_AFTER_MS);
    vi.advanceTimersByTime(LEFT_AFTER_MS - 100);
    expect(look(mode)?.paused).toBeUndefined();
    reopen();
    expect(look(mode)?.el?.id).toBe('create');
    close();
    look(mode);
    vi.advanceTimersByTime(LEFT_AFTER_MS);
    expect(look(mode)).toMatchObject({ el: null, paused: true, stepIndex: 3 });
    expect(mode.msUntilRecheck()).toBe(0);
    reopen();
    expect(look(mode)?.el?.id).toBe('create');
    expect(mode.byHand).toBe(true);
  });

  it.each([
    ['a menu', 'menuitem', '<div role="menu" id="w"><div role="menuitem">Rename</div></div>'],
    ['a tab', 'button', '<div role="tabpanel" id="w"><button>Rename</button></div>'],
    ['a drawer with no role', 'button', '<div id="w"><button>Rename</button></div>'],
  ])('pauses when %s is hidden', (_, role, html) => {
    document.body.innerHTML = nav + html;
    const mode = begin(1, [steps[0], on(step(role, 'Rename'))]);
    expect(look(mode)?.el?.textContent).toBe('Rename');
    document.getElementById('w')!.hidden = true;
    look(mode);
    vi.advanceTimersByTime(LEFT_AFTER_MS);
    expect(look(mode)?.paused).toBe(true);
  });

  it('remembers across a page load that the step was reached, and where', () => {
    look(begin(3));
    expect(saved).toMatchObject({ stepIndex: 3, place: 'reached', inDialog: true });
    // The page has its own button with that name, and the window is closed after the load.
    document.body.innerHTML = `${nav}<button id="twin">Create survey</button>`;
    const mode = begin(3, steps, saved);
    expect(look(mode)?.el).toBeNull();
    vi.advanceTimersByTime(mode.msUntilRecheck());
    expect(look(mode)?.paused).toBe(true);
    expect(look(begin(3, steps, saved))?.paused).toBe(true);
    mode.resume();
    // Led back across page loads too, not paused again.
    expect(look(begin(3, steps, saved))?.paused).toBeUndefined();
    expect(saved).toMatchObject({ place: 'returning', byHand: true });
  });

  it("doesn't point at a same-named button while a dialog that leaves the page unmarked is open", () => {
    document.body.innerHTML = `<button id="twin">Create survey</button>${win.replace('id="w"', 'id="w" aria-modal="true"')}`;
    expect(look(begin(3))?.el?.id).toBe('create');
  });

  it('waits behind a dialog that opens over the control, without pausing', () => {
    const mode = begin(3);
    look(mode);
    document.getElementById('w')!.setAttribute('aria-hidden', 'true');
    document.body.insertAdjacentHTML('beforeend', '<div role="alertdialog" id="ask"><button>Keep editing</button></div>');
    look(mode);
    vi.advanceTimersByTime(10_000);
    expect(look(mode)).toMatchObject({ el: null, waiting: true });
    document.getElementById('ask')!.remove();
    document.getElementById('w')!.removeAttribute('aria-hidden');
    expect(look(mode)?.el?.id).toBe('create');
  });

  it('keeps pointing while a list opened from the dialog hides the rest of the page', () => {
    const mode = begin(3);
    look(mode);
    document.getElementById('w')!.setAttribute('aria-hidden', 'true');
    document.body.insertAdjacentHTML('beforeend', '<div role="listbox"><div role="option">Weekly</div></div>');
    vi.advanceTimersByTime(10_000);
    expect(look(mode)?.el?.id).toBe('create');
  });

  it("doesn't take a menu closing behind the link they chose for leaving the next step", () => {
    document.body.innerHTML = '<div id="w"><button id="a">Settings</button><button id="b">Billing</button></div>';
    const mode = begin(0, [on(step('button', 'Settings')), on(step('button', 'Billing'))]);
    look(mode);
    mode.advance(document.getElementById('a')!);
    expect(look(mode)?.el?.id).toBe('b');
    vi.advanceTimersByTime(200);
    document.getElementById('w')!.hidden = true;
    look(mode);
    vi.advanceTimersByTime(5000);
    expect(look(mode)?.paused).toBeUndefined();
  });

  describe('closed before its control was seen', () => {
    it('leads back to the button that opened it', () => {
      close();
      const mode = begin(1);
      mode.advance(document.getElementById('new')!);
      expect(look(mode)?.el).toBeNull();
      vi.advanceTimersByTime(1100);
      expect(look(mode)).toMatchObject({ lead: true, instruction: 'First, click **New survey**.' });
    });

    it("pauses when that button isn't on screen, and only goes further back on Continue", () => {
      document.body.innerHTML = '<nav><button id="old">Surveys menu</button></nav><div id="m"><button id="new">New survey</button></div>';
      const mode = begin(1, [on(step('button', 'Surveys menu')), ...steps.slice(1)]);
      mode.advance(document.getElementById('new')!);
      document.getElementById('m')!.remove();
      look(mode);
      vi.advanceTimersByTime(1100);
      expect(look(mode)?.el).toBeNull();
      vi.advanceTimersByTime(mode.msUntilRecheck());
      expect(look(mode)?.paused).toBe(true);
      mode.resume();
      expect(look(mode)).toMatchObject({ lead: true, stepIndex: 2 });
      expect(look(mode)?.el?.id).toBe('old');
    });

    it("isn't matched to the button that opened it, when both have the same name", () => {
      close();
      const same = [on(step('button', 'New survey'), { opens: 'dialog' }), on(step('button', 'New survey'))];
      const mode = begin(0, same);
      mode.advance(document.getElementById('new')!);
      expect(look(mode)?.el).toBeNull();
      vi.advanceTimersByTime(1100);
      expect(look(mode)?.lead).toBe(true);
    });
  });

  it('never leads to a link for the page they are on', () => {
    document.body.innerHTML = nav;
    const mode = begin(1, [steps[0], on(step('button', 'Export'))]);
    vi.advanceTimersByTime(5000);
    // Nothing was closed: the control just can't be found, and the step says so.
    expect(look(mode)).toMatchObject({ el: null, instruction: 'Click **Export**.' });
    expect(look(mode)?.paused).toBeUndefined();
  });

  describe('a changed field', () => {
    const field = () => document.getElementById('name')!;

    it('is done once it has stayed a moment', () => {
      const mode = begin(2);
      look(mode);
      mode.fieldDone(field());
      expect(look(mode)?.el?.id).toBe('create');
      expect(events).not.toContain('done 2');
      // A page load now goes back to the field.
      expect(saved?.stepIndex).toBe(2);
      vi.advanceTimersByTime(FIELD_HOLD_MS);
      look(mode);
      expect(events).toContain('done 2');
      expect(saved?.stepIndex).toBe(3);
    });

    it("isn't done when it goes away with the window", () => {
      const mode = begin(2);
      look(mode);
      mode.fieldDone(field());
      look(mode);
      close();
      look(mode);
      vi.advanceTimersByTime(mode.msUntilRecheck());
      expect(look(mode)).toMatchObject({ paused: true, stepIndex: 2 });
      expect(events).not.toContain('done 2');
      mode.abandon();
      expect(events).toContain('walkthrough_abandon');
    });

    it('is done when it gives way to the next step, like a form that moves on by itself', () => {
      const mode = begin(2);
      look(mode);
      mode.fieldDone(field());
      field().remove();
      expect(look(mode)?.el?.id).toBe('create');
      expect(events).toContain('done 2');
    });

    it('on the last step, finishes only if it stayed or its form was sent', () => {
      const last = steps.slice(0, 3);
      const stayed = begin(2, last);
      look(stayed);
      stayed.fieldDone(field());
      expect(stayed.checkField()).toBe(false);
      vi.advanceTimersByTime(FIELD_HOLD_MS);
      expect(stayed.checkField()).toBe(true);

      const sent = begin(2, last);
      look(sent);
      sent.fieldDone(field());
      expect(sent.formSent(document.getElementById('w')!)).toBe(true);

      events = [];
      const cancelled = begin(2, last);
      look(cancelled);
      cancelled.fieldDone(field());
      close();
      look(cancelled);
      vi.advanceTimersByTime(LEFT_AFTER_MS);
      expect(look(cancelled)?.paused).toBe(true);
      expect(events).not.toContain('walkthrough_complete');
    });
  });
});
