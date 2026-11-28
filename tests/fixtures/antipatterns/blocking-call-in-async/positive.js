// async/blocking-call-in-async: positive (JS).
import fs from 'node:fs';
import { execSync } from 'child_process';
const cp = require('child_process');

export async function getReport(req, res) {
  const raw = fs.readFileSync(req.query.path, 'utf8');
  res.send(raw);
}

export const listFiles = async (req, res) => {
  res.json(fs.readdirSync('/srv/uploads'));
};

class Deployer {
  async deploy(job) {
    execSync(`git pull ${job.branch}`);
    cp.spawnSync('npm', ['ci']);
  }
}
