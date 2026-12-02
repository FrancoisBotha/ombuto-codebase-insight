// CXPERF-004: run the worktree's main process against an isolated userData.
import { app } from 'electron';
app.setPath('userData', 'C:/tmp/cxperf004/ud');
await import('file:///C:/dev/build/ombuto-codebase-insight-worktrees/CXPERF-004/src/main/main.js');
