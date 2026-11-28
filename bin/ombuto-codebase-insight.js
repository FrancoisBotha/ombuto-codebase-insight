#!/usr/bin/env node
// `npx ombuto-codebase-insight [args]` (NPX-001, epic 44 §3.1): start the app
// with Electron and exit with Electron's exit code.
import { launch } from './launcher.js';

process.exit(await launch());
