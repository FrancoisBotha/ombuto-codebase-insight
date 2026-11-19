// Screen-local sample data for the "settings" screen (inline arrays from the prototype's renderVals/more).
// Export names must be prefixed with the screen id in caps, e.g. SETTINGS_ROWS, to avoid collisions.

// The prototype's Analysis toggles (SETTINGS_TOGGLES) and sample languages (SETTINGS_LANGS) are gone:
// every Settings → Analysis row is real since TREND-007 (epic 14).

/** [id, label, bin, version, path] */
export const SETTINGS_CLIS = [['claude','Claude Code','claude','2.0.14','~/.local/bin/claude'],['codex','Codex CLI','codex','0.46.0','/opt/homebrew/bin/codex'],['gemini','Gemini CLI','gemini','','']];

/** [id, title, description, icon]. Only the Local CLI tab is still sample data (epic 13); the local,
 * OpenRouter and Direct API tabs are real and defined in SettingsView.vue. */
export const SETTINGS_PROVIDERS = [['cli','Local CLI','Reuse a coding CLI already signed in here — Claude Code, Codex or Gemini CLI.','console']];

export const SETTINGS_ACTIVE_NAMES = { cli: 'Local CLI' };

export const SETTINGS_SENT_LOCAL = ['Your question','Retrieved snippets (≤ 40 lines each)','File paths and computed metrics'];
export const SETTINGS_SENT_REMOTE = ['Your question','Up to 12 retrieved snippets, ≤ 40 lines each','File paths and computed metrics','Commit messages, when you ask about history'];
export const SETTINGS_NEVER = ['The full repository or any file not cited','Files matching ignored paths','Detected secrets — redacted as ••••','.env files and author email addresses'];


/** [id, label, icon] */
export const SETTINGS_THEMES = [['light','Light','white-balance-sunny'],['dark','Dark','weather-night']];

export const SETTINGS_SWATCHES = ['#d32f2f','#c2185b','#7b1fa2','#303f9f','#1976d2','#0097a7','#00796b','#388e3c','#e64a19','#5d4037','#880e4f','#512da8','#1a237e','#0288d1','#1b5e20','#827717','#f57c00','#455a64','#263238','#616161'];

export const SETTINGS_KEYS = [['Command palette','⌘K'],['Go to section','⌘1 – ⌘9'],['Ask the codebase','⌘J'],['Re-analyse','⌘R'],['Toggle drawer','⌘B'],['Open repository','⌘O'],['Settings','⌘,']];
