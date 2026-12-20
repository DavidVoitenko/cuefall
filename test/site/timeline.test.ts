import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTimeline } from '../../site/timeline';

type Listener = (event: unknown) => void;

class FakeElement {
  readonly tagName: string;
  className = '';
  type = '';
  textContent = '';
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  children: FakeElement[] = [];
  focused = false;
  private readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Listener[]>();

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  readonly classList = {
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classes.has(name);
      if (next) this.classes.add(name);
      else this.classes.delete(name);
      return next;
    },
    contains: (name: string) => this.classes.has(name),
  };

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [...nodes];
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string, event: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }

  focus(): void {
    this.focused = true;
  }

  getBoundingClientRect() {
    return { left: 0, width: 600 };
  }

  setPointerCapture(): void {}
  hasPointerCapture(): boolean {
    return false;
  }
  releasePointerCapture(): void {}
}

const originalDocument = globalThis.document;
afterEach(() => {
  globalThis.document = originalDocument;
});

describe('site timeline cue slider accessibility', () => {
  it('exposes slider role, ARIA values, and arrow/Home/End keyboard controls', () => {
    globalThis.document = {
      createElement: (tag: string) => new FakeElement(tag),
    } as unknown as Document;

    const host = new FakeElement('div');
    const onSeek = vi.fn();
    const onCueChange = vi.fn();
    const timeline = createTimeline(host as unknown as HTMLElement, { onSeek, onCueChange });
    timeline.configure(120, { hit: 48 }, { hit: 48 }, []);

    const flag = host.children[0].children[0];
    expect(flag.getAttribute('role')).toBe('slider');
    expect(flag.getAttribute('aria-orientation')).toBe('horizontal');
    expect(flag.getAttribute('aria-label')).toBe('Cue hit');
    expect(flag.getAttribute('aria-valuemin')).toBe('2');
    expect(flag.getAttribute('aria-valuemax')).toBe('118');
    expect(flag.getAttribute('aria-valuenow')).toBe('48');
    expect(flag.getAttribute('aria-valuetext')).toBe('frame 48 of 120');

    const key = (k: string, shiftKey = false) => {
      const preventDefault = vi.fn();
      const stopPropagation = vi.fn();
      flag.dispatch('keydown', { key: k, shiftKey, preventDefault, stopPropagation });
      return { preventDefault, stopPropagation };
    };

    const right = key('ArrowRight');
    expect(right.preventDefault).toHaveBeenCalledTimes(1);
    expect(right.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCueChange).toHaveBeenLastCalledWith('hit', 49);
    expect(flag.getAttribute('aria-valuenow')).toBe('49');

    key('ArrowLeft', true);
    expect(onCueChange).toHaveBeenLastCalledWith('hit', 44);
    expect(flag.getAttribute('aria-valuenow')).toBe('44');

    key('Home');
    expect(onCueChange).toHaveBeenLastCalledWith('hit', 2);
    expect(flag.getAttribute('aria-valuenow')).toBe('2');

    key('End');
    expect(onCueChange).toHaveBeenLastCalledWith('hit', 118);
    expect(flag.getAttribute('aria-valuenow')).toBe('118');

    timeline.updateSolved({ hit: 71 }, { hit: 71 }, []);
    expect(flag.getAttribute('aria-valuenow')).toBe('71');
    expect(flag.getAttribute('aria-valuetext')).toBe('frame 71 of 120');
  });
});
