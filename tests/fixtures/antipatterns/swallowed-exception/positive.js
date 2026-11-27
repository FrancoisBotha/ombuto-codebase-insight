// error-handling/swallowed-exception: every handler listed in expected.json fires.
// The spike's shown.js cases, with the callees imported so they are resolved.
import fs from 'node:fs';
import { db } from './db.js';
import queue from './queue.js';

export async function save(record) {
  try {
    await db.insert(record);
  } catch (err) {
  }
}

export function publish(event) {
  try {
    queue.send(JSON.stringify(event));
  } catch (e) {
  }
}

export function writeCache(file, data) {
  try {
    fs.writeFileSync(file, data);
  } catch (e) {}
}

export function mixed(raw) {
  try {
    const row = JSON.parse(raw);
    db.update(row);
  } catch (error) {
    ;
  }
}
