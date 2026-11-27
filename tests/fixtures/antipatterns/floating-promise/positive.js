// Fixture (XLAP-012): async/floating-promise fires on each call marked "finding".
import { writeFile } from 'node:fs/promises';
import fsp from 'fs/promises';
import axios from 'axios';

async function save(record) {
  await writeFile('out.json', JSON.stringify(record));
}

const flush = async () => {
  await fsp.rm('tmp', { recursive: true });
};

export function handle(record) {
  save(record); // finding: a rejection is never seen
  flush(); // finding
  writeFile('log.txt', 'x'); // finding: modelled fs/promises API
  fetch('/ping'); // finding: the global fetch
  axios.post('/audit', record); // finding: modelled axios API
  return true;
}

export class Store {
  async persist() {
    await save(this);
  }

  update() {
    this.persist(); // finding: an async method of the same class
  }
}

export async function batch(items) {
  Promise.all(items.map(save)); // finding: the combined promise is dropped
  await save(items[0]);
}
