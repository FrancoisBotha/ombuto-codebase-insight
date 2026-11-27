// Fixture (XLAP-012): every async call below is handled, so no finding.
import { writeFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';

async function save(record) {
  await writeFile('out.json', JSON.stringify(record));
}

function sync(record) {
  return record;
}

function onMessage(message) {
  save(message); // an event handler: registered below
}

export async function handle(record, emitter, button) {
  void save(record);
  const pending = save(record);
  await save(record);
  save(record).catch(console.error);
  save(record).then(() => {}, () => {});
  sync(record);
  emitter.on('data', async (d) => { await save(d); });
  emitter.on('message', onMessage);
  button.addEventListener('click', () => save(record));
  button.addEventListener('dblclick', () => {
    save(record);
  });
  await Promise.all([save(record), pending]);
  return save(record);
}

// Top-level module code is start-up code, left alone.
save({ boot: true });
export const bus = new EventEmitter();
