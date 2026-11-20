<script>
// Ids are unique across all OmTooltip instances.
let nextId = 0;
</script>

<script setup>
// Ombuto Code Design System tooltip (epic 21 HELP-003, FR-148, NFR-043).
// Replaces the native `title` attribute on metric labels, headers and scores.
//
// - Hover: shows after `delay` ms (capped at MAX_DELAY = 300 ms).
// - Keyboard focus: shows at once. The anchor is focusable (tabindex 0) and
//   carries aria-describedby pointing at the role="tooltip" element.
// - Hides on mouse leave (after a short grace period so the pointer can move
//   onto the tooltip and use a link in it), on blur (unless focus moved into
//   the tooltip) and on Esc.
// - Placed with position: fixed above or below the anchor, flipped and
//   clamped so it stays inside the window and never covers the anchor
//   (lib/tooltipPosition.js).
//
// The tooltip is rendered inside the component (not teleported) so its
// content follows the anchor in the tab order and stays keyboard reachable.
// Content: the `content` slot, or the `text` prop.
import { ref, computed, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { placeTooltip } from '../../lib/tooltipPosition.js';

const MAX_DELAY = 300;

const props = defineProps({
  text: { type: String, default: '' },
  /** Hover delay in ms; capped at 300 ms (NFR-043). */
  delay: { type: Number, default: 250 },
  /** Grace period after the pointer leaves, ms. */
  hideDelay: { type: Number, default: 100 },
  placement: { type: String, default: 'top' },
  /** Render only the anchor, with no tooltip. */
  disabled: { type: Boolean, default: false },
});

const id = `om-tooltip-${++nextId}`;
const open = ref(false);
const root = ref(null);
const target = ref(null);
const tip = ref(null);
const pos = ref(null);
let showTimer = null;
let hideTimer = null;

const showDelay = computed(() => Math.min(Math.max(0, Number(props.delay) || 0), MAX_DELAY));

const tipStyle = computed(() => {
  const p = pos.value;
  const style = { position: 'fixed' };
  if (p) {
    style.left = `${p.left}px`;
    style.top = `${p.top}px`;
    // The room left in the window; the stylesheet caps it (.om-tooltip
    // max-width: min(320px, room)). An inline max-width would override that cap
    // and let a tooltip placed at 320 px grow past the window edge (HELP-004).
    style['--om-tooltip-room'] = `${p.maxWidth}px`;
    if (p.maxHeight !== undefined) {
      style.maxHeight = `${p.maxHeight}px`;
      style.overflowY = 'auto';
    }
  } else {
    style.left = '0px';
    style.top = '0px';
    style.visibility = 'hidden';
  }
  return style;
});

function clearTimers() {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  showTimer = null;
  hideTimer = null;
}

function position() {
  if (!open.value || !target.value || !tip.value) return;
  const anchor = target.value.getBoundingClientRect();
  const box = tip.value.getBoundingClientRect();
  pos.value = placeTooltip(
    anchor,
    { width: box.width, height: box.height },
    { width: window.innerWidth, height: window.innerHeight },
    { placement: props.placement },
  );
}

function onViewportChange() {
  position();
}

async function show() {
  if (props.disabled) return;
  clearTimers();
  if (!open.value) {
    pos.value = null;
    open.value = true;
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
  }
  await nextTick();
  position();
}

function hide() {
  clearTimers();
  if (!open.value) return;
  open.value = false;
  window.removeEventListener('resize', onViewportChange);
  window.removeEventListener('scroll', onViewportChange, true);
}

function onMouseEnter() {
  if (props.disabled) return;
  clearTimeout(hideTimer);
  hideTimer = null;
  if (open.value || showTimer) return;
  showTimer = setTimeout(() => {
    showTimer = null;
    show();
  }, showDelay.value);
}

function onMouseLeave() {
  clearTimeout(showTimer);
  showTimer = null;
  if (!open.value) return;
  // Keep a focused tooltip open; blur closes it.
  if (root.value && root.value.contains(document.activeElement)) return;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(hide, Math.max(0, Number(props.hideDelay) || 0));
}

function onFocusIn() {
  show();
}

function onFocusOut(event) {
  const next = event.relatedTarget;
  if (next && root.value && root.value.contains(next)) return;
  hide();
}

function onKeydown(event) {
  if (event.key !== 'Escape' && event.key !== 'Esc') return;
  if (!open.value && !showTimer) return;
  hide();
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
  hide();
  clearTimers();
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <span
    ref="root"
    class="om-tooltip-root"
    @mouseenter="onMouseEnter"
    @mouseleave="onMouseLeave"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
  >
    <template v-if="disabled"><slot /></template>
    <template v-else>
      <span ref="target" class="om-tooltip-anchor" tabindex="0" :aria-describedby="id"><slot /></span>
      <span
        v-show="open"
        :id="id"
        ref="tip"
        role="tooltip"
        :class="['om-tooltip', pos ? 'om-tooltip--' + pos.side : '']"
        :style="tipStyle"
      ><slot name="content">{{ text }}</slot></span>
    </template>
  </span>
</template>
