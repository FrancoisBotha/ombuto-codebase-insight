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
// when it finished with non-fatal problems. Two stages are `async` and
// `optional`, so their failure never fails the run: ai_enrichment (AIEXP-002),
// which awaits main's AI service, and embed_code (SEMRET-004), which awaits
// main's embedding service. embed_code is the last stage: epic 16 NFR-029
// says embedding runs after the report is ready and blocks neither the report
// (load_reporting) nor Ask (unlocked by ai_enrichment), and a first embedding
// can take about 15 minutes on CPU.
import { extractFilesStage } from './extractFiles.js';
import { extractHistoryStage } from './extractHistory.js';
import { extractBlameStage } from './extractBlame.js';
import { transformStage } from './transform.js';
import { embedCodeStage } from './embedCode.js';
import { depsSecretsStage } from './depsSecrets.js';
import { loadReportingStage } from './loadReporting.js';
import { aiEnrichmentStage } from './aiEnrichment.js';

export const STAGES = Object.freeze([
  extractFilesStage,
  extractHistoryStage,
  extractBlameStage,
  transformStage,
  depsSecretsStage,
  loadReportingStage,
  aiEnrichmentStage,
  embedCodeStage,
]);
