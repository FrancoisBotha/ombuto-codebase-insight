// NPX-002 (epic 44 §3.2): main.js takes the single-instance lock, a second
// launch hands its path over through 'second-instance', and a launch path is
// opened through the same openRepo() as Open Folder. main.js imports Electron,
// so these are source checks of the wiring; the logic itself is tested in
// launchOpen.test.js.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const MAIN = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');

describe('main.js single-instance wiring', () => {
  it('declares the launch-open channels', () => {
    expect(IPC.APP_LAUNCH_OPEN).toBe('app:launch-open');
    expect(IPC.APP_LAUNCH_OPEN_EVENT).toBe('app:launch-open-event');
  });

  it('parses its own argv against its working directory', () => {
    expect(MAIN).toMatch(/parseLaunchPath\(process\.argv,\s*\{\s*cwd:\s*process\.cwd\(\)/);
  });

  it('takes the single-instance lock, passing the resolved path as additional data', () => {
    expect(MAIN).toMatch(/app\.requestSingleInstanceLock\(\{\s*repoPath:\s*launchPath\s*\}\)/);
  });

  it('a second launch quits at once and does not set the app up', () => {
    expect(MAIN).toMatch(/if \(!hasInstanceLock\) app\.quit\(\)/);
    expect(MAIN).toMatch(/app\.whenReady\(\)\.then\(async \(\) => \{\s*if \(!hasInstanceLock\) return;/);
  });

  it("handles 'second-instance': reveal the window, queue the path", () => {
    const at = MAIN.indexOf("app.on('second-instance'");
    expect(at).toBeGreaterThan(-1);
    const handler = MAIN.slice(at, at + 900);
    expect(handler).toMatch(/secondInstancePath\(/);
    expect(handler).toMatch(/revealWindow\(/);
    expect(handler).toMatch(/launchOpens\.request\(/);
  });

  it('the launch-open handler opens through openRepo, like Open Folder', () => {
    expect(MAIN).toMatch(/ipcMain\.handle\(IPC\.APP_LAUNCH_OPEN,[\s\S]{0,120}launchOpens\.take\(\)[\s\S]{0,120}openRepo\(/);
  });

  it('queues the first launch path and tells windows when a path is waiting', () => {
    expect(MAIN).toMatch(/if \(launchPath\) launchOpens\.request\(launchPath\)/);
    expect(MAIN).toMatch(/createLaunchOpenQueue\(\{\s*notify:\s*\(\)\s*=>\s*broadcast\(IPC\.APP_LAUNCH_OPEN_EVENT/);
  });
});
