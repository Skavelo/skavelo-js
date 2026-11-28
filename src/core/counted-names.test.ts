// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { resolveLocator } from './locator';

afterEach(() => {
  document.body.innerHTML = '';
});

function sized() {
  for (const el of Array.from(document.querySelectorAll('*'))) {
    (el as HTMLElement).getBoundingClientRect = () => ({ width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 }) as DOMRect;
  }
}

// The demo's event page: each tab shows how many there are after its name.
const tabs = `
  <div role="tablist">
    <button role="tab" id="overview">Overview</button>
    <button role="tab" id="tickets">Tickets<span>0</span></button>
    <button role="tab" id="attendees">Attendees <span>12</span></button>
  </div>`;

describe('names with a count after them', () => {
  it('finds a tab by its name when it shows a count, as a step written by hand names it', () => {
    document.body.innerHTML = tabs;
    sized();
    expect(resolveLocator([{ type: 'aria', score: 0.6, value: 'tab::Tickets' }]).el?.id).toBe('tickets');
    expect(resolveLocator([{ type: 'text', score: 0.55, value: 'Attendees' }]).el?.id).toBe('attendees');
  });

  it('finds a tab learned with one count after the count has changed', () => {
    document.body.innerHTML = `<button role="tab" id="team">Team <span>5</span></button>`;
    sized();
    expect(resolveLocator([{ type: 'aria', score: 0.8, value: 'tab::Team 4' }]).el?.id).toBe('team');
  });

  it('prefers the exact name, and never guesses between two that fit', () => {
    document.body.innerHTML = `<button role="tab" id="s1">Step 1</button><button role="tab" id="s2">Step 2</button>`;
    sized();
    expect(resolveLocator([{ type: 'aria', score: 0.6, value: 'tab::Step 2' }]).el?.id).toBe('s2');
    expect(resolveLocator([{ type: 'aria', score: 0.6, value: 'tab::Step' }]).el).toBeNull();
  });

  it('leaves short names and bare numbers alone', () => {
    document.body.innerHTML = `<button id="q">Q4</button><button id="n">12</button>`;
    sized();
    expect(resolveLocator([{ type: 'aria', score: 0.6, value: 'button::Q' }]).el).toBeNull();
    expect(resolveLocator([{ type: 'aria', score: 0.6, value: 'button::7' }]).el).toBeNull();
  });
});
