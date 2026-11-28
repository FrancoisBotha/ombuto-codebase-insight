#!/usr/bin/env node
// `npx ombuto-codebase-insight [path | mcp --repo <path> | --help | --version]`
// (NPX-001, NPX-003, epic 44 §3.1-3.2): dispatch through runLauncher and exit
// with its exit code.
import { runLauncher } from './launcher.js';

// exitCode rather than exit(): lets --help/--version output drain to a pipe.
process.exitCode = await runLauncher();
