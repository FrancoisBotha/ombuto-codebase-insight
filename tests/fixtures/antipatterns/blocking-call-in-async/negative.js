// async/blocking-call-in-async: negative (JS). Async APIs, or blocking
// calls outside async functions.
import fs from 'node:fs';
import { exec } from 'child_process';

export async function getReport(req, res) {
  const raw = await fs.promises.readFile(req.query.path, 'utf8');
  res.send(raw);
}

export function loadConfigSync() {
  return JSON.parse(fs.readFileSync('config.json', 'utf8'));
}

const banner = fs.readFileSync('banner.txt', 'utf8');

export async function run(cmd) {
  return new Promise((resolve) => exec(cmd, resolve));
}
