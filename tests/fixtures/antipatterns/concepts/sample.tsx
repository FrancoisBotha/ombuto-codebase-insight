// XLAP-002 concept-adapter fixture (TSX). Same constructs as sample.ts, plus a
// component whose JSX maps over a list; tests look records up by name.
import { readFile } from 'node:fs/promises';
import * as db from './db.js';
const helpers = require('./helpers');

interface Row {
  name: string;
}

export class Store {
  async load(id: string, ...rest: string[]): Promise<Row> {
    const row = (await db.find(id)) as Row;
    db.touch(id);
    return row;
  }

  set size(value: number) {
    this.size = value;
  }
}

export async function sync(items: Row[], handlers: Record<string, any>, name: string): Promise<unknown> {
  for (const item of items) {
    await readFile(item);
  }
  items.forEach((entry: Row) => {
    helpers.save(entry, 's3cr3t-literal');
  });
  const names = items.map(function (it: Row): string {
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
  let total: any = 0;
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
  } catch (err: unknown) {
    log(err);
  }
  try {
    helpers.save(name);
  } catch ({ message }) {
    log(message);
  }
  return [1, 2].map((n: number) => n * 2);
}

function shadow(readFile: (p: string) => void): void {
  readFile('x');
}

export const run = (opts: { items: Row[]; handlers: any; name: string }) => sync(opts.items, opts.handlers, opts.name);

setTimeout(() => {
  shadow(run);
}, 10);

export function RowList({ rows }: { rows: Row[] }) {
  return (
    <ul onClick={() => db.touch('list')}>
      {rows.map((row) => (
        <li key={row.name}>{row.name}</li>
      ))}
    </ul>
  );
}
