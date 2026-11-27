// The Type Safety and Tests rules of epic 40 (TSAFE-006), worded once for the
// Code Quality screen (src/renderer/lib/qualityModel.js) and the help
// chatbot's screen context (src/main/help/screenContext.js). quality.md and
// metrics.json say the same in prose (tests/unit/shared/help/typeSafetyTestsHelp.test.js).
// The counting rule itself is healthScore.js SMELL_COUNTING_RULE (TSAFE-005).
import { SMELL_COUNTING_RULE } from '../report/healthScore.js';

/** Smell rules skip test code (TSAFE-003). */
export const SMELL_TEST_CODE_RULE = 'Test files and Rust #[cfg(test)] modules are not checked.';

/** The Type Safety section note: what is not checked, then how the score counts. */
export const SMELL_SECTION_NOTE = `${SMELL_TEST_CODE_RULE} ${SMELL_COUNTING_RULE}`;

/** The tag on a source file tested by its own inline test module (TSAFE-004). */
export const INLINE_TESTS_TAG = 'inline tests';

/** Inline tests count as tests (TSAFE-004). */
export const INLINE_TESTS_RULE = 'A Rust source file with its own #[cfg(test)] module counts as tested (inline tests).';
