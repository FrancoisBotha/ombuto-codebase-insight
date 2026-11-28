// async/blocking-call-in-async: regression (JS). A sync callback inside an
// async function is not "directly inside" it; a local `fs` shadows the import.
import fs from 'node:fs';

export async function readAll(paths) {
  return new Promise((resolve) => {
    resolve(paths.map((p) => fs.readFileSync(p)));
  });
}

export async function withMemFs(p) {
  const fs = createMemoryFs();
  return fs.readFileSync(p);
}
