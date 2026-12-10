// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Widget, firstName, type AppliedTheme } from './widget';

const make = (theme?: AppliedTheme) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  const noop = () => {};
  const events = { onAsk: noop, onStop: noop, onOpen: noop, onClose: noop, onStepNext: noop, onStepBack: noop, onFeedback: noop };
  const widget = new Widget(root, theme, events);
  const input = root.querySelector('.sk-composer input') as HTMLInputElement;
  return { widget, input };
};

describe('greeting by first name', () => {
  it('greets a signed-in visitor by first name, and keeps the field label', () => {
    const { widget, input } = make();
    widget.setVisitorName('Ada Lovelace');
    expect(input.placeholder).toBe('Hi Ada, how can I help?');
    expect(input.getAttribute('aria-label')).toBe('Ask a question');
  });

  it('asks plainly for anonymous visitors and after the name goes away', () => {
    const { widget, input } = make();
    expect(input.placeholder).toBe('Ask a question');
    widget.setVisitorName('Ada');
    widget.setVisitorName(undefined);
    expect(input.placeholder).toBe('Ask a question');
  });

  it('can be switched off, and back on, from the theme', () => {
    const { widget, input } = make();
    widget.setVisitorName('Ada');
    widget.applyTheme({ greetByName: false });
    expect(input.placeholder).toBe('Ask a question');
    widget.applyTheme({});
    expect(input.placeholder).toBe('Hi Ada, how can I help?');
  });
});

describe('firstName', () => {
  it('takes the first word of a name', () => {
    expect(firstName('  Ada   Lovelace ')).toBe('Ada');
    expect(firstName('Zoë')).toBe('Zoë');
    expect(firstName('Jean-Luc Picard')).toBe('Jean-Luc');
  });

  it('greets nobody rather than greeting them wrongly', () => {
    for (const bad of ['', '   ', 'ada@example.com', 'user123', 'Lovelace, Ada', 'x'.repeat(25), 42, null, undefined, {}]) {
      expect(firstName(bad)).toBeNull();
    }
  });
});
