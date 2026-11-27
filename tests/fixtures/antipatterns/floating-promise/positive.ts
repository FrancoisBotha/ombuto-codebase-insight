import { readFile } from 'fs/promises';

export async function load(path: string): Promise<string> {
  readFile(path); // finding
  return (await readFile(path, 'utf8')) as string;
}
