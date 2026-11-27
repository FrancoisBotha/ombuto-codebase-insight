import { placeTooltip } from './tooltipPosition.js';

const EXCLUDED = '.om-tooltip-root, .om-tooltip, .om-metric-tip, [data-native-title]';
let nextId = 0;

/** Delegate native titles without changing their Vue/JS call sites. Returns cleanup. */
export function installTitleTooltips(doc = document) {
  const win = doc.defaultView;
  let active = null;
  let tip = null;
  let timer = null;
  const listeners = [];
  const observer = new win.MutationObserver(refresh);

  function watch() {
    observer.observe(doc.documentElement, {
      subtree: true, attributes: true, attributeFilter: ['title'],
      childList: true, characterData: true,
    });
  }

  function find(target) {
    if (!target?.closest || target.closest(EXCLUDED)) return null;
    for (let el = target; el; el = el.parentElement) {
      if (el.hasAttribute('title')) {
        // Empty titles intentionally stop inherited titles.
        return el.getAttribute('title') ? { el, svg: null, text: el.getAttribute('title') } : null;
      }
      if (el.namespaceURI === 'http://www.w3.org/2000/svg') {
        const svg = Array.from(el.children).find(child => child.localName === 'title');
        if (svg?.textContent) return { el, svg, text: svg.textContent };
      }
    }
    return null;
  }

  function position() {
    if (!tip || !active) return;
    tip.style.maxHeight = '';
    tip.style.setProperty('--om-tooltip-room', `${Math.max(0, win.innerWidth - 16)}px`);
    const p = placeTooltip(active.el.getBoundingClientRect(), tip.getBoundingClientRect(), {
      width: win.innerWidth, height: win.innerHeight,
    });
    tip.className = `om-tooltip om-tooltip--${p.side}`;
    tip.style.left = `${p.left}px`;
    tip.style.top = `${p.top}px`;
    tip.style.setProperty('--om-tooltip-room', `${p.maxWidth}px`);
    if (p.maxHeight !== undefined) tip.style.maxHeight = `${p.maxHeight}px`;
  }

  // Disconnect for our own mutations, so emptying the native title never
  // overwrites the saved application value. Keep SVG nodes in place for Vue.
  function suppress() {
    if (active.svg) active.svg.textContent = '';
    else active.el.setAttribute('title', '');
  }

  function capture(records) {
    if (!active) return;
    if (active.svg) {
      if (records.some(r => r.target === active.svg || active.svg.contains(r.target))) {
        active.text = active.svg.textContent;
      }
    } else if (records.some(r => r.type === 'attributes' && r.target === active.el)) {
      active.text = active.el.getAttribute('title');
    }
  }

  function refresh(records) {
    if (!active) return;
    capture(records);
    observer.disconnect();
    if (!active.el.isConnected || (active.svg && !active.el.contains(active.svg)) || !active.text) {
      hide();
      return;
    }
    suppress();
    if (tip) {
      tip.textContent = active.text;
      position();
    }
    watch();
  }

  function hide() {
    clearTimeout(timer);
    timer = null;
    capture(observer.takeRecords());
    observer.disconnect();
    if (active) {
      if (active.svg) active.svg.textContent = active.text ?? '';
      else if (active.text === null) active.el.removeAttribute('title');
      else active.el.setAttribute('title', active.text);
      if (tip) {
        const ids = (active.el.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tip.id);
        if (ids.length) active.el.setAttribute('aria-describedby', ids.join(' '));
        else active.el.removeAttribute('aria-describedby');
      }
    }
    tip?.remove();
    tip = null;
    active = null;
  }

  function show() {
    timer = null;
    if (!active) return;
    refresh(observer.takeRecords());
    if (!active || tip) return;
    observer.disconnect();
    tip = doc.createElement('span');
    tip.className = 'om-tooltip';
    tip.id = `om-title-tooltip-${++nextId}`;
    tip.setAttribute('role', 'tooltip');
    Object.assign(tip.style, {
      position: 'fixed', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
      pointerEvents: 'none', overflowY: 'auto',
    });
    tip.textContent = active.text;
    doc.body.append(tip);
    const describedBy = active.el.getAttribute('aria-describedby');
    active.el.setAttribute('aria-describedby', [describedBy, tip.id].filter(Boolean).join(' '));
    position();
    watch();
  }

  function enter(event) {
    if (event.target?.closest?.(EXCLUDED)) { hide(); return; }
    const immediate = event.type === 'focusin';
    if (active?.el.contains(event.target)) {
      // Descendant transitions must still discover a more specific title.
      const candidate = find(event.target);
      if (!candidate || candidate.el === active.el) {
        if (immediate) { clearTimeout(timer); show(); }
        return;
      }
    }
    hide();
    active = find(event.target);
    if (!active) return;
    suppress();
    watch();
    if (immediate) show();
    else timer = setTimeout(show, 250);
  }

  function leave(event) {
    if (!active || !active.el.contains(event.target)) return;
    if (event.relatedTarget && active.el.contains(event.relatedTarget)) return;
    hide();
  }

  function listen(target, type, handler) {
    target.addEventListener(type, handler, true);
    listeners.push(() => target.removeEventListener(type, handler, true));
  }
  listen(doc, 'mouseover', enter);
  listen(doc, 'focusin', enter);
  for (const type of ['mouseout', 'mouseleave', 'focusout', 'blur']) listen(doc, type, leave);
  listen(doc, 'keydown', event => { if (event.key === 'Escape' || event.key === 'Esc') hide(); });
  listen(doc, 'mousedown', hide);
  listen(win, 'scroll', hide);
  listen(win, 'blur', hide);
  listen(win, 'resize', position);
  return () => { hide(); listeners.forEach(remove => remove()); };
}
