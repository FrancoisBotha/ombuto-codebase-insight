// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import OmTooltip from '../../../src/renderer/components/ds/OmTooltip.vue';

// HELP-003 / NFR-043: hover delay <= 300 ms, immediate on focus, hides on
// mouse leave, blur and Esc, aria-describedby, stays inside the window.

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} });

function mountTip(props = {}) {
  return mount(OmTooltip, {
    props: { text: 'Tooltip body', ...props },
    slots: { default: '<span class="anchor-text">Health</span>' },
    attachTo: document.body,
  });
}

const tipEl = (w) => w.find('[role="tooltip"]');
const isShown = (w) => tipEl(w).exists() && tipEl(w).element.style.display !== 'none';

describe('OmTooltip.vue', () => {
  let wrapper;
  beforeEach(() => {
    vi.useFakeTimers();
    window.innerWidth = 800;
    window.innerHeight = 600;
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    vi.useRealTimers();
  });

  it('renders the anchor and a hidden tooltip with role tooltip', () => {
    wrapper = mountTip();
    expect(wrapper.find('.anchor-text').exists()).toBe(true);
    expect(tipEl(wrapper).exists()).toBe(true);
    expect(tipEl(wrapper).text()).toBe('Tooltip body');
    expect(isShown(wrapper)).toBe(false);
  });

  it('links the anchor to the tooltip with aria-describedby', () => {
    wrapper = mountTip();
    const id = tipEl(wrapper).attributes('id');
    expect(id).toBeTruthy();
    const target = wrapper.find('[aria-describedby]');
    expect(target.exists()).toBe(true);
    expect(target.attributes('aria-describedby')).toBe(id);
    expect(target.find('.anchor-text').exists()).toBe(true);
  });

  it('gives each instance its own tooltip id', () => {
    wrapper = mountTip();
    const other = mountTip();
    expect(tipEl(wrapper).attributes('id')).not.toBe(tipEl(other).attributes('id'));
    other.unmount();
  });

  it('makes the anchor keyboard focusable', () => {
    wrapper = mountTip();
    expect(wrapper.find('[aria-describedby]').attributes('tabindex')).toBe('0');
  });

  it('shows on hover only after a delay, and within 300 ms', async () => {
    wrapper = mountTip();
    await wrapper.trigger('mouseenter');
    await vi.advanceTimersByTimeAsync(50);
    expect(isShown(wrapper)).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    expect(isShown(wrapper)).toBe(true);
  });

  it('does not show when the pointer leaves before the delay ends', async () => {
    wrapper = mountTip();
    await wrapper.trigger('mouseenter');
    await vi.advanceTimersByTimeAsync(100);
    await wrapper.trigger('mouseleave');
    await vi.advanceTimersByTimeAsync(500);
    expect(isShown(wrapper)).toBe(false);
  });

  it('caps a longer delay prop at 300 ms', async () => {
    wrapper = mountTip({ delay: 2000 });
    await wrapper.trigger('mouseenter');
    await vi.advanceTimersByTimeAsync(300);
    expect(isShown(wrapper)).toBe(true);
  });

  it('hides on mouse leave', async () => {
    wrapper = mountTip();
    await wrapper.trigger('mouseenter');
    await vi.advanceTimersByTimeAsync(300);
    expect(isShown(wrapper)).toBe(true);
    await wrapper.trigger('mouseleave');
    await vi.advanceTimersByTimeAsync(150);
    expect(isShown(wrapper)).toBe(false);
  });

  it('stays open when the pointer moves from the anchor onto the tooltip', async () => {
    wrapper = mountTip();
    await wrapper.trigger('mouseenter');
    await vi.advanceTimersByTimeAsync(300);
    await wrapper.trigger('mouseleave');
    await vi.advanceTimersByTimeAsync(20);
    await wrapper.trigger('mouseenter');
    await vi.advanceTimersByTimeAsync(500);
    expect(isShown(wrapper)).toBe(true);
  });

  it('shows immediately on keyboard focus', async () => {
    wrapper = mountTip();
    await wrapper.find('[aria-describedby]').trigger('focusin');
    await flushPromises();
    expect(isShown(wrapper)).toBe(true);
  });

  it('hides on blur', async () => {
    wrapper = mountTip();
    const target = wrapper.find('[aria-describedby]');
    await target.trigger('focusin');
    expect(isShown(wrapper)).toBe(true);
    await target.trigger('focusout', { relatedTarget: null });
    await flushPromises();
    expect(isShown(wrapper)).toBe(false);
  });

  it('stays open while focus moves into the tooltip (keyboard reachable)', async () => {
    wrapper = mount(OmTooltip, {
      slots: { default: 'Health', content: '<button class="inner">More</button>' },
      attachTo: document.body,
    });
    const target = wrapper.find('[aria-describedby]');
    await target.trigger('focusin');
    await target.trigger('focusout', { relatedTarget: wrapper.find('.inner').element });
    await flushPromises();
    expect(isShown(wrapper)).toBe(true);
  });

  it('hides on Esc', async () => {
    wrapper = mountTip();
    await wrapper.find('[aria-describedby]').trigger('focusin');
    expect(isShown(wrapper)).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(isShown(wrapper)).toBe(false);
  });

  it('cancels a pending hover show on Esc', async () => {
    wrapper = mountTip();
    await wrapper.trigger('mouseenter');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.advanceTimersByTimeAsync(500);
    expect(isShown(wrapper)).toBe(false);
  });

  it('renders nothing extra when disabled', async () => {
    wrapper = mountTip({ disabled: true });
    expect(tipEl(wrapper).exists()).toBe(false);
    expect(wrapper.find('[aria-describedby]').exists()).toBe(false);
    await wrapper.trigger('mouseenter');
    await vi.advanceTimersByTimeAsync(500);
    expect(tipEl(wrapper).exists()).toBe(false);
  });

  it('clamps its position inside the window and does not cover the anchor', async () => {
    wrapper = mountTip();
    const target = wrapper.find('[aria-describedby]').element;
    const tip = tipEl(wrapper).element;
    // Anchor in the top-right corner: no room above, tooltip wider than the room to the right.
    const anchor = rect(770, 10, 24, 18);
    target.getBoundingClientRect = () => anchor;
    tip.getBoundingClientRect = () => rect(0, 0, 260, 90);
    await wrapper.find('[aria-describedby]').trigger('focusin');
    await flushPromises();
    const left = parseFloat(tip.style.left);
    const top = parseFloat(tip.style.top);
    expect(tip.style.position).toBe('fixed');
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + 260).toBeLessThanOrEqual(800);
    expect(top).toBeGreaterThanOrEqual(anchor.bottom);
    expect(top + 90).toBeLessThanOrEqual(600);
  });

  // HELP-004 (found in the running app): an inline max-width of the whole
  // window overrode the stylesheet's 320 px cap, so a tooltip measured and
  // placed at 320 px then grew to one long line and ran off the window. The
  // room left in the window is passed as a CSS variable the stylesheet caps.
  it('keeps the stylesheet width cap once placed (window room goes in --om-tooltip-room)', async () => {
    wrapper = mountTip();
    const target = wrapper.find('[aria-describedby]').element;
    const tip = tipEl(wrapper).element;
    target.getBoundingClientRect = () => rect(400, 300, 24, 18);
    tip.getBoundingClientRect = () => rect(0, 0, 260, 90);
    await wrapper.find('[aria-describedby]').trigger('focusin');
    await flushPromises();
    expect(tip.style.maxWidth).toBe('');
    expect(tip.style.getPropertyValue('--om-tooltip-room')).toBe(`${window.innerWidth - 16}px`);
  });
});
