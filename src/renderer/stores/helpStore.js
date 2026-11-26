// Help panel state (epic 21 HELP-006, FR-144): open, width, the active tab and
// the metric "More in help" asked for. Open and width are app settings kept in
// main (getHelpPanel / saveHelpPanel); the tab and focus are session-only.
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { getHelpPanel, saveHelpPanel } from '../data/insightData.js';
import { HELP_PANEL_DEFAULTS, clampHelpPanelWidth } from '../../shared/help/helpPanel.js';

export const HELP_TABS = Object.freeze(['about', 'ask']);

export const useHelpStore = defineStore('help', () => {
  const open = ref(HELP_PANEL_DEFAULTS.open);
  const width = ref(HELP_PANEL_DEFAULTS.width);
  const tab = ref('about');
  /**
   * { id, key }: the metric to scroll to, or { section, question, key }: the
   * section (and common question in it) to scroll to; `key` changes on every request.
   */
  const focus = ref(null);
  /** { id, key }: a help heading to scroll to (TOOLS-010, the Investigate section). */
  const sectionFocus = ref(null);
  let touched = false;
  let focusSeq = 0;

  /** Restores the saved state; ignored when the user already toggled or resized. */
  async function load() {
    const saved = await getHelpPanel();
    if (touched) return;
    open.value = saved.open;
    width.value = saved.width;
  }

  function setOpen(value) {
    touched = true;
    if (open.value === value) return;
    open.value = value;
    saveHelpPanel({ open: value });
  }

  const toggle = () => setOpen(!open.value);

  function setTab(value) {
    if (HELP_TABS.includes(value)) tab.value = value;
  }

  /** Live width while dragging (not saved). */
  function resize(px) {
    touched = true;
    width.value = clampHelpPanelWidth(px);
  }

  /** Saves the current width (drag released). */
  function commitWidth() {
    saveHelpPanel({ width: width.value });
  }

  /** MetricTip "More in help": open on About, scrolled to the metric. */
  function openAt(metricId) {
    setTab('about');
    sectionFocus.value = null;
    focus.value = typeof metricId === 'string' && metricId ? { id: metricId, key: ++focusSeq } : null;
    setOpen(true);
  }

  /**
   * Open About scrolled to a help heading. With one argument, `section` is a
   * heading in the current screen's help (TOOLS-010, sectionFocus). With a
   * `question`, it is a section and the common question in it (EGRS-009: the
   * External Service Calls "Why?" link, focus { section, question }).
   */
  function openSection(section, question = null) {
    setTab('about');
    const valid = typeof section === 'string' && section;
    if (typeof question === 'string' && question) {
      sectionFocus.value = null;
      focus.value = valid ? { section, question, key: ++focusSeq } : null;
    } else {
      focus.value = null;
      sectionFocus.value = valid ? { id: section, key: ++focusSeq } : null;
    }
    setOpen(true);
  }

  return { open, width, tab, focus, sectionFocus, load, setOpen, toggle, setTab, resize, commitWidth, openAt, openSection };
});
