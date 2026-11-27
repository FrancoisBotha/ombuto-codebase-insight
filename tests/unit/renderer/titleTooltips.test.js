// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import { installTitleTooltips } from '../../../src/renderer/lib/titleTooltips.js';

describe('native title tooltips', () => {
  let dispose;
  let wrapper;
  const tip = () => document.querySelector('.om-tooltip');
  const event = (el, type, options = {}) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...options }));
  const button = (title = 'Details') => {
    const el = document.createElement('button');
    el.title = title;
    document.body.append(el);
    return el;
  };
  beforeEach(() => { vi.useFakeTimers(); dispose = installTitleTooltips(); });
  afterEach(() => { dispose?.(); wrapper?.unmount(); wrapper = null; document.body.replaceChildren(); vi.restoreAllMocks(); vi.useRealTimers(); });

  it('handles dynamically inserted JS titles with a delayed styled tooltip and suppresses native titles immediately', async () => {
    const el = button();
    event(el, 'mouseover');
    expect(el.getAttribute('title')).toBe('');
    expect(tip()).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(tip()).toBeNull();
    await vi.advanceTimersByTimeAsync(250);
    expect(tip().textContent).toBe('Details');
    expect(tip().getAttribute('role')).toBe('tooltip');
  });

  it('handles SVG titles through descendants and restores the same title node', async () => {
    document.body.innerHTML = '<svg><g><title>Diagram\nnode</title><path /></g></svg>';
    const title = document.querySelector('title');
    const path = document.querySelector('path');
    event(path, 'mouseover');
    expect(title.textContent).toBe('');
    await vi.advanceTimersByTimeAsync(300);
    expect(tip().textContent).toBe('Diagram\nnode');
    event(path, 'mouseout');
    expect(tip()).toBeNull();
    expect(document.querySelector('title')).toBe(title);
    expect(title.textContent).toBe('Diagram\nnode');
  });

  it.each(['mouseleave', 'blur', 'mousedown', 'scroll', 'Escape'])('shows immediately on focus and hides/restores on %s', (type) => {
    const el = button();
    el.focus();
    expect(tip()?.textContent).toBe('Details');
    if (type === 'Escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: type }));
    else event(el, type);
    expect(tip()).toBeNull();
    expect(el.title).toBe('Details');
  });

  it('updates and restores Vue-bound titles, including a change immediately before hiding', async () => {
    const title = ref('First');
    wrapper = mount({ setup: () => ({ title }), template: '<button :title="title">Label</button>' }, { attachTo: document.body });
    wrapper.element.focus();
    expect(tip().textContent).toBe('First');
    title.value = 'Updated';
    await nextTick();
    await vi.advanceTimersByTimeAsync(1);
    expect(tip().textContent).toBe('Updated');
    expect(wrapper.element.title).toBe('');
    wrapper.element.title = 'Latest';
    event(wrapper.element, 'mousedown');
    expect(wrapper.element.title).toBe('Latest');
  });

  it('preserves multiline text, wraps long titles and clamps placement inside the window', () => {
    const text = 'First line\n' + 'long text '.repeat(100);
    const el = button(text);
    el.getBoundingClientRect = () => ({ left: window.innerWidth - 30, top: 10, width: 20, height: 20, bottom: 30 });
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      return this.classList.contains('om-tooltip') ? { width: 320, height: 100 } : original.call(this);
    });
    el.focus();
    expect(tip().textContent).toBe(text);
    expect(tip().style.whiteSpace).toBe('pre-wrap');
    expect(tip().style.overflowWrap).toBe('anywhere');
    expect(tip().style.maxWidth).toBe('');
    expect(tip().style.getPropertyValue('--om-tooltip-room')).toBe(`${window.innerWidth - 16}px`);
    expect(parseFloat(tip().style.left) + 320).toBeLessThanOrEqual(window.innerWidth);
    expect(parseFloat(tip().style.top)).toBeGreaterThanOrEqual(30);
  });

  it.each(['om-tooltip-root', 'om-metric-tip', 'om-tooltip', 'native'])('leaves %s titles alone', async (kind) => {
    const parent = document.createElement('div');
    if (kind === 'native') parent.dataset.nativeTitle = '';
    else parent.className = kind;
    document.body.append(parent);
    const el = button();
    parent.append(el);
    event(el, 'mouseover');
    el.focus();
    await vi.advanceTimersByTimeAsync(300);
    expect(el.title).toBe('Details');
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  it('cancels pending hover and cleans up listeners and titles on disposal', async () => {
    const el = button();
    event(el, 'mouseover');
    dispose();
    expect(el.title).toBe('Details');
    await vi.advanceTimersByTimeAsync(300);
    el.focus();
    expect(tip()).toBeNull();
  });

  it('updates SVG text and restores it after hiding', async () => {
    document.body.innerHTML = '<svg><g><title>First</title><path /></g></svg>';
    const title = document.querySelector('title');
    const path = document.querySelector('path');
    event(path, 'mouseover');
    await vi.advanceTimersByTimeAsync(300);
    title.textContent = 'Updated SVG';
    await vi.advanceTimersByTimeAsync(1);
    expect(tip().textContent).toBe('Updated SVG');
    expect(title.textContent).toBe('');
    event(path, 'mouseout');
    expect(title.textContent).toBe('Updated SVG');
  });

  it('does not resurrect a removed title and closes when its anchor is detached', async () => {
    const el = button();
    el.focus();
    el.removeAttribute('title');
    await vi.advanceTimersByTimeAsync(1);
    expect(tip()).toBeNull();
    expect(el.hasAttribute('title')).toBe(false);
    el.title = 'Again';
    event(el, 'mouseover');
    await vi.advanceTimersByTimeAsync(300);
    expect(tip().textContent).toBe('Again');
    el.remove();
    await vi.advanceTimersByTimeAsync(1);
    expect(tip()).toBeNull();
    expect(el.title).toBe('Again');
  });

  it('cancels a hover that ends early and keeps inherited titles across child transitions', async () => {
    const el = button();
    el.innerHTML = '<span>One</span><span>Two</span>';
    const [one, two] = el.children;
    event(one, 'mouseover');
    event(one, 'mouseout');
    await vi.advanceTimersByTimeAsync(300);
    expect(tip()).toBeNull();
    expect(el.title).toBe('Details');
    event(one, 'mouseover');
    event(one, 'mouseout', { relatedTarget: two });
    event(two, 'mouseover', { relatedTarget: one });
    await vi.advanceTimersByTimeAsync(300);
    expect(tip().textContent).toBe('Details');
  });

  it('stops an inherited tooltip when entering an opted-out descendant', async () => {
    const el = button();
    el.innerHTML = '<span data-native-title title="Native">Child</span>';
    event(el, 'mouseover');
    await vi.advanceTimersByTimeAsync(300);
    expect(tip().textContent).toBe('Details');
    event(el.firstElementChild, 'mouseover');
    expect(tip()).toBeNull();
    expect(el.title).toBe('Details');
    expect(el.firstElementChild.title).toBe('Native');
  });
});
