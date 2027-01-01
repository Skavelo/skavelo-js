// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkavelInstance } from './skavelo';
import type { RemoteConfig, ShowPayload, ShowStep } from './types';

/**
 * The widget class end to end, in a small single page app: settings come prefetched, a saved
 * walkthrough comes from a stubbed API, and the page reacts to clicks the way a real app does,
 * a moment late. Covers what only shows up with everything wired together, like a press landing
 * on the old page before the new one arrives.
 */

const API = 'https://api.test/api';
const SETTINGS: RemoteConfig = { id: 'a', name: 'Help', appearance: { cursor: false }, branding: false, stuckHelp: false };

const step = (role: string, name: string, page: string, extra: Partial<ShowStep> = {}): ShowStep => ({
  id: name, order: 0, instruction: `Click **${name}**.`, pageUrlPattern: page, locators: [{ type: 'aria', value: `${role}::${name}`, score: 0.8 }], ...extra,
});

/** Team opens its page late, like an app loading the page's code; Invite opens a dialog. */
function mountApp(navDelay = 700) {
  const clicks: Record<string, number> = {};
  const count = (id: string) => { clicks[id] = (clicks[id] ?? 0) + 1; };
  history.replaceState(null, '', '/');
  document.body.innerHTML = `<nav><a href="/team" id="team">Team</a></nav><main id="main"><h1>Home</h1></main>`;
  document.getElementById('team')!.addEventListener('click', (e) => {
    e.preventDefault();
    count('team');
    setTimeout(() => {
      history.pushState(null, '', '/team');
      document.getElementById('main')!.innerHTML = `<h1>Team</h1><button id="invite" type="button" aria-haspopup="dialog">Invite teammate</button>`;
      document.getElementById('invite')!.addEventListener('click', () => {
        count('invite');
        document.body.insertAdjacentHTML('beforeend', `<div role="dialog" aria-label="Invite"><label for="email">Email</label><input id="email" type="email"><button id="send" type="button">Send invite</button></div>`);
        document.getElementById('send')!.addEventListener('click', () => count('send'));
      });
    }, navDelay);
  });
  return clicks;
}

function serve(payload: ShowPayload) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url.replace(API, '')}`);
    const body = url.includes('/walkthroughs/') ? payload : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  return calls;
}

let sk: SkavelInstance | null = null;
const start = () => {
  sk = new SkavelInstance({ agentId: 'a', apiUrl: API, diagnostics: { network: false } }, SETTINGS);
  return sk;
};

beforeEach(() => {
  // happy-dom has no layout; give every element a visible box.
  Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30, toJSON: () => ({}) }) as DOMRect;
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  sk?.destroy();
  sk = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('Do it for me', () => {
  const invite: ShowPayload = {
    workflowId: 'w-invite',
    fill: true,
    steps: [
      step('link', 'Team', '/'),
      // No learned "opens" mark, as on agents learned before those existed: the button says it itself.
      step('button', 'Invite teammate', '/team'),
      step('textbox', 'Email', '/team', { instruction: 'Enter their email.', value: 'sam@example.com' }),
      step('button', 'Send invite', '/team'),
    ],
  };

  it('opens the page, the dialog and fills the email, pressing each control once, and leaves Send to the visitor', async () => {
    const clicks = mountApp();
    serve(invite);
    start().startWorkflow('w-invite', { intro: false });

    await vi.waitFor(() => expect((document.getElementById('email') as HTMLInputElement | null)?.value).toBe('sam@example.com'), { timeout: 8000, interval: 50 });
    // Long enough for a stray second press or a press on Send to have happened.
    await new Promise((r) => setTimeout(r, 1500));
    // The page was slow to arrive after Team, so Team was still showing when the walkthrough moved
    // on; it wasn't pressed again for the next step.
    expect(clicks).toEqual({ team: 1, invite: 1 });
  }, 15000);

  it('presses nothing more once the widget is removed partway (React unmounting it, say)', async () => {
    const clicks = mountApp(100);
    serve(invite);
    const events: string[] = [];
    start().on('walkthrough_start', () => events.push('start'));
    sk!.startWorkflow('w-invite', { intro: false });
    await vi.waitFor(() => expect(events).toEqual(['start']));
    await vi.waitFor(() => expect(clicks.team).toBe(1), { timeout: 4000, interval: 50 });
    sk!.destroy();
    sk = null;
    await new Promise((r) => setTimeout(r, 1500));
    expect(clicks.invite).toBeUndefined();
  }, 10000);
});

describe('guided walkthrough', () => {
  it('waits for the visitor: nothing is pressed for them, and their click moves it on', async () => {
    const clicks = mountApp(50);
    serve({ workflowId: 'w-guided', steps: [step('link', 'Team', '/'), step('button', 'Invite teammate', '/team'), step('button', 'Send invite', '/team')] });
    const done: string[] = [];
    start().on('walkthrough_start', (e) => done.push(e.workflowId));
    sk!.startWorkflow('w-guided', { intro: false });
    await vi.waitFor(() => expect(done).toEqual(['w-guided']));
    await new Promise((r) => setTimeout(r, 1200));
    expect(clicks).toEqual({});

    document.getElementById('team')!.click();
    await vi.waitFor(() => expect(document.getElementById('invite')).not.toBeNull(), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 1200));
    expect(clicks).toEqual({ team: 1 });
  }, 10000);
});

/**
 * Creating a survey: Surveys in the sidebar, New opens a menu, its Survey item opens a window, and
 * Create survey in the window finishes. With twin, the page has its own Create survey button too.
 */
describe('leaving a step partway', () => {
  const surveys = (last: ShowStep[] = [step('button', 'Create survey', '/surveys')], extra: Partial<ShowPayload> = {}): ShowPayload => ({
    workflowId: 'w-survey',
    steps: [step('link', 'Surveys', '/'), step('button', 'New', '/surveys'), step('menuitem', 'Survey', '/surveys', { opens: 'dialog' }), ...last],
    ...extra,
  });

  function mountSurveys({ twin = false } = {}) {
    const clicks: Record<string, number> = {};
    const count = (id: string) => { clicks[id] = (clicks[id] ?? 0) + 1; };
    const on = (id: string, fn: () => void) => document.getElementById(id)!.addEventListener('click', () => { count(id); fn(); });
    history.replaceState(null, '', '/');
    document.body.innerHTML = `<nav><a href="/surveys" id="surveys">Surveys</a></nav><main id="main"><h1>Home</h1></main>`;
    const openWindow = () => {
      document.getElementById('menu')?.remove();
      document.body.insertAdjacentHTML('beforeend', `<div role="dialog" aria-modal="true" id="window"><label for="name">Survey name</label><input id="name"><button id="cancel" type="button">Cancel</button><button id="create" type="button">Create survey</button></div>`);
      on('cancel', () => document.getElementById('window')!.remove());
      on('create', () => document.getElementById('window')!.remove());
    };
    document.getElementById('surveys')!.addEventListener('click', (e) => {
      e.preventDefault();
      count('surveys');
      history.pushState(null, '', '/surveys');
      document.getElementById('main')!.innerHTML = `<button id="new" type="button">New</button>${twin ? '<button id="twin" type="button">Create survey</button>' : ''}`;
      if (twin) on('twin', () => {});
      on('new', () => {
        document.body.insertAdjacentHTML('beforeend', '<div role="menu" id="menu"><div role="menuitem" id="item">Survey</div></div>');
        on('item', openWindow);
      });
    });
    return { clicks, openWindow };
  }

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const click = (id: string) => document.getElementById(id)!.click();
  const inside = () => sk as unknown as {
    showMode: { stepIndexNow: number } | null;
    watched: { el: Element } | null;
    widget: { dock: HTMLElement };
  };
  const shown = () => inside().widget.dock.querySelector('.sk-step') as HTMLElement;
  const pauseCard = () => shown().querySelector('.sk-step-pause') as HTMLElement | null;
  const paused = () => !shown().hidden && !!pauseCard() && !pauseCard()!.hidden;
  const at = (i: number, id: string) =>
    vi.waitFor(() => {
      expect(inside().showMode?.stepIndexNow).toBe(i);
      expect(inside().watched?.el.id).toBe(id);
    }, { timeout: 4000, interval: 20 });

  async function toWindow(payload: ShowPayload, opts = {}) {
    const app = mountSurveys(opts);
    serve(payload);
    start().startWorkflow(payload.workflowId, { intro: false });
    await at(0, 'surveys');
    click('surveys');
    await at(1, 'new');
    click('new');
    await at(2, 'item');
    click('item');
    await at(3, payload.steps[3].locators[0].value.startsWith('textbox') ? 'name' : 'create');
    // Long enough on the step that leaving it isn't the page still settling.
    await wait(1100);
    return app;
  }

  for (const twin of [false, true]) {
    it(`pauses when the window is closed on the last step${twin ? ', though the page has a button with the same name' : ''}`, async () => {
      const { clicks } = await toWindow(surveys(), { twin });
      click('cancel');
      await wait(1900);
      // Not led to New, Surveys or the page's own Create survey.
      expect(shown().querySelector('.sk-step-text')!.textContent).not.toContain('First,');
      expect(inside().watched).toBeNull();
      expect(paused()).toBe(true);
      expect(inside().showMode?.stepIndexNow).toBe(3);
      expect(clicks).toEqual({ surveys: 1, new: 1, item: 1, cancel: 1 });
    }, 15000);
  }

  it('leads back to the step on Continue, and picks up when the window opens again', async () => {
    await toWindow(surveys());
    click('cancel');
    await vi.waitFor(() => expect(paused()).toBe(true), { timeout: 4000 });
    (shown().querySelector('.sk-pause-go') as HTMLElement).click();
    // The Survey item is in a closed menu, so New, which opens that, comes first.
    expect(paused()).toBe(false);
    expect(shown().querySelector('.sk-step-text')!.textContent).toBe('First, click New.');
    click('new');
    await wait(100);
    click('item');
    await at(3, 'create');
  }, 15000);

  it('picks up by itself when they open the window again', async () => {
    const { openWindow } = await toWindow(surveys());
    click('cancel');
    await vi.waitFor(() => expect(paused()).toBe(true), { timeout: 4000 });
    openWindow();
    await at(3, 'create');
    expect(paused()).toBe(false);
  }, 15000);

  it('Stop ends it, at the step they left', async () => {
    await toWindow(surveys());
    const ended: number[] = [];
    sk!.on('walkthrough_abandon', (e) => ended.push(e.atStep));
    click('cancel');
    await vi.waitFor(() => expect(paused()).toBe(true), { timeout: 4000 });
    (shown().querySelector('.sk-pause-stop') as HTMLElement).click();
    expect(ended).toEqual([3]);
    expect(inside().showMode).toBeNull();
    expect(sessionStorage.getItem('_sk_session')).not.toContain('w-survey');
  }, 15000);

  it('finishes when the last button closes the window itself', async () => {
    await toWindow(surveys());
    const ended: string[] = [];
    sk!.on('walkthrough_complete', () => ended.push('complete'));
    sk!.on('walkthrough_abandon', () => ended.push('abandon'));
    click('create');
    await wait(1900);
    expect(ended).toEqual(['complete']);
  }, 15000);

  it('pauses on going to another page', async () => {
    await toWindow(surveys());
    history.pushState(null, '', '/billing');
    document.getElementById('window')!.remove();
    document.getElementById('main')!.innerHTML = '<h1>Billing</h1>';
    await vi.waitFor(() => expect(paused()).toBe(true), { timeout: 4000 });
  }, 15000);

  describe('a field in the window', () => {
    const named = () => surveys([step('textbox', 'Survey name', '/surveys'), step('button', 'Create survey', '/surveys')]);
    const type = () => {
      const name = document.getElementById('name') as HTMLInputElement;
      name.value = 'Q1 feedback';
      name.dispatchEvent(new Event('change', { bubbles: true }));
    };

    it("isn't done when they type and then cancel, though the page has a button like the next step's", async () => {
      await toWindow(named(), { twin: true });
      const done: number[] = [];
      sk!.on('step_complete', (e) => done.push(e.stepIndex));
      type();
      click('cancel');
      await wait(1900);
      expect(paused()).toBe(true);
      expect(inside().showMode?.stepIndexNow).toBe(3);
      expect(done).toEqual([]);
    }, 15000);

    it("counts a press on the next step's button that took focus from the field", async () => {
      await toWindow(named());
      const events: unknown[] = [];
      sk!.on('step_complete', (e) => events.push(e.stepIndex));
      sk!.on('walkthrough_complete', () => events.push('complete'));
      type();
      click('create');
      expect(events).toEqual([3, 4, 'complete']);
    }, 15000);
  });

  it('with Do it for me, presses nothing once they close the window', async () => {
    const { clicks, openWindow } = mountSurveys();
    serve(surveys([step('button', 'Create survey', '/surveys')], { fill: true }));
    start().startWorkflow('w-survey', { intro: false });
    // It won't press New, which learning didn't see open anything; the rest it does itself.
    await at(1, 'new');
    await wait(1000);
    if (!clicks.new) click('new');
    await vi.waitFor(() => expect(document.getElementById('create')).not.toBeNull(), { timeout: 4000 });
    await at(3, 'create');
    await wait(1100);
    click('cancel');
    await vi.waitFor(() => expect(paused()).toBe(true), { timeout: 4000 });
    const before = { ...clicks };
    (shown().querySelector('.sk-pause-go') as HTMLElement).click();
    await wait(1500);
    openWindow();
    await wait(1500);
    expect(clicks).toEqual(before);
  }, 20000);

  it("with Do it for me, doesn't reopen a window closed before its control was seen", async () => {
    const opened = vi.fn();
    history.replaceState(null, '', '/surveys');
    document.body.innerHTML = '<button id="add" type="button" aria-haspopup="dialog">Add survey</button>';
    document.getElementById('add')!.addEventListener('click', opened);
    serve({ workflowId: 'w-add', fill: true, steps: [step('button', 'Add survey', '/surveys', { opens: 'dialog' }), step('button', 'Weekly', '/surveys'), step('button', 'Create survey', '/surveys')] });
    start().startWorkflow('w-add', { intro: false });
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1), { timeout: 4000 });
    await wait(3200);
    expect(opened).toHaveBeenCalledTimes(1);
  }, 10000);
});

describe('settings', () => {
  it("stays out of sight when the agent doesn't exist", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"message":"Unknown agent"}', { status: 401 })));
    sk = new SkavelInstance({ agentId: 'gone', apiUrl: API, diagnostics: { network: false } });
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('No agent with ID gone')));
    warn.mockRestore();
  });
});
