// async/blocking-call-in-async: positive (TypeScript).
import * as fs from 'fs';

export async function saveUpload(name: string, body: Buffer): Promise<void> {
  fs.writeFileSync(`/srv/uploads/${name}`, body);
}

export const exists = async (name: string): Promise<boolean> => fs.existsSync(name);
