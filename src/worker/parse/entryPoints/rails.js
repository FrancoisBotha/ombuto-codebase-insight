// Rails initializers (RAILS-007, epic 31 FR-186), for Ruby: kind main, rule
// rails_initializer. Rails runs every config/initializers/*.rb file at boot,
// so the top level of a file directly in a `config/initializers` folder (at
// any depth: an app root may sit below the repo root) is an entry point.
// Nested folders (config/initializers/x/y.rb) are not matched. Label
// `initializer <file name>`, line 1.
//
// Extract files has no repo context, so this rule fires on the path alone;
// Transform keeps the row only when the file is the initializer of a
// detected Rails app root (src/worker/transform/railsFramework.js
// isRailsInitializerPath). The class-based Rails rules (active_job, sidekiq,
// action_mailer, action_cable) need the repo's superclass chains and are
// derived in Transform from raw_symbol and raw_type_ref.
//
// TOP-LEVEL CODE CHOICE: a synthetic module-level caller named `__main__`
// spanning the whole file, as ruby_bin does (ruby.js), so the calls the
// initializer makes have a caller in the call graph.
import { mainEntry } from './common.js';
import { RUBY_MAIN_SYMBOL } from './ruby.js';

/** A Ruby file directly in a config/initializers folder; captures its name. */
const INITIALIZER = /(?:^|\/)config\/initializers\/([^/]+\.rb)$/;

/** @param {{ root: object, paths?: string[] }} args */
export function detectRailsInitializer({ root, paths }) {
  const m = (paths ?? []).map((p) => INITIALIZER.exec(p)).find(Boolean);
  if (!m) return [];
  return [
    mainEntry({
      rule: 'rails_initializer',
      label: `initializer ${m[1]}`,
      handlerText: RUBY_MAIN_SYMBOL,
      line: 1,
      syntheticCaller: { name: RUBY_MAIN_SYMBOL, node: root },
    }),
  ];
}
