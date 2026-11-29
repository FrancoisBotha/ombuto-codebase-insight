// The words for the test mapping figure (epic 51 FR-251, QFP-003). A source
// file "has a mapped test" when a test file maps to it by naming or import
// convention (src/worker/transform/testMapping.js). That is not line
// coverage, so the figure is never called "tested" or "coverage". Shared by
// the reports, the Code Quality and Overview tiles and the help and AI
// contexts.

/** The share of source files with a mapped test. */
export const MAPPED_TEST_LABEL = 'Files with a mapped test';

/** The source files no test maps to. */
export const UNMAPPED_TEST_LABEL = 'Source files without a mapped test';

/** The note beside the figure. */
export const MAPPED_TEST_NOTE = 'By naming or import convention, not line coverage';

/** Test files divided by source files. */
export const TEST_RATIO_LABEL = 'Test to source file ratio';
