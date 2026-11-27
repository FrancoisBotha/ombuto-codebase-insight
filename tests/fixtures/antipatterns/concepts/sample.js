// XLAP-002 concept-adapter fixture (JavaScript). sample.ts and sample.tsx hold
// the same constructs; tests look records up by name, not by line.
import { readFile } from 'node:fs/promises';
import * as db from './db.js';
const helpers = require('./helpers');

export class Store {
  async load(id, ...rest) {
    const row = await db.find(id);
    db.touch(id);
    return row;
  }

  set size(value) {
    this.size = value;
  }
}

export async function sync(items, handlers, name) {
  for (const item of items) {
    await readFile(item);
  }
  items.forEach((entry) => {
    helpers.save(entry, 's3cr3t-literal');
  });
  const names = items.map(function (it) {
    return it.name;
  });
  items.forEach(handlers.visit);
  handlers[name](items);
  while (items.length > 0) items.pop();
  if (items.length === 0) {
    return null;
  } else if (items.length === 1) {
    return items[0];
  } else if (items.length   ===   0) {
    return names;
  }
  switch (name) {
    case 'a':
      break;
    case 'b':
      break;
    default:
      break;
  }
  if (next() === next()) {
    return names;
  }
  let total = 0;
  total = total;
  [total, name] = [name, total];
  total += items.length;
  try {
    JSON.parse(name);
  } catch {
    // s3cr3t-comment: optional binding means the error is deliberately ignored
  }
  try {
    helpers.save(name);
  } catch (err) {
    log(err);
  }
  try {
    helpers.save(name);
  } catch ({ message }) {
    log(message);
  }
  return [1, 2].map((n) => n * 2);
}

function shadow(readFile) {
  readFile('x');
}

export const run = (opts) => sync(opts.items, opts.handlers, opts.name);

setTimeout(() => {
  shadow(run);
}, 10);
