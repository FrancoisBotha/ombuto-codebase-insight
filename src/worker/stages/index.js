// Pipeline stage registry, in run order (Architecture §3). Stage ids match
// the pipeline_stage.stage values in docs/Data Model/Schema.ddl.
//
// Each entry is `{ id, label, run }`. `run(ctx)` is a synchronous function
// that writes inside the transaction the runner opens for it and returns the
// number of rows written; see src/worker/stageRunner.js for the ctx shape.
// `run: null` means the stage is not implemented yet and the runner records
// it as `skipped`. The ticket that implements a stage replaces its `null`.
// A stage may also set `ownsTransactions: true` (it commits its own batches)
// and return `{ skipped: reason }` at run time, or `{ rowsWritten, warning }`
// when it finished with non-fatal problems.
import { extractFilesStage } from './extractFiles.js';
import { extractHistoryStage } from './extractHistory.js';
import { extractBlameStage } from './extractBlame.js';
import { transformStage } from './transform.js';
import { depsSecretsStage } from './depsSecrets.js';
import { loadReportingStage } from './loadReporting.js';

export const STAGES = Object.freeze([
  extractFilesStage,
  extractHistoryStage,
  extractBlameStage,
  transformStage,
  depsSecretsStage,
  loadReportingStage,
  { id: 'ai_enrichment', label: 'AI enrichment', run: null },
]);
