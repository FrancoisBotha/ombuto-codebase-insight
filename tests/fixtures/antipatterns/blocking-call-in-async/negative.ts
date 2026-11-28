// async/blocking-call-in-async: negative (TypeScript).
import { promises as fsp, readFileSync } from 'fs';

export async function readIt(p: string): Promise<string> {
  return fsp.readFile(p, 'utf8');
}

export function readNow(p: string): string {
  return readFileSync(p, 'utf8');
}
