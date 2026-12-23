import { readFile, writeFile } from 'node:fs/promises';

export async function preserveBytes<T>(file: string, action: () => Promise<T>): Promise<T> {
  let original: Buffer;
  try {
    original = await readFile(file);
  } catch (error) {
    throw new Error(`Cannot guard ${file}: ${error instanceof Error ? error.message : error}`);
  }
  try {
    return await action();
  } finally {
    const current = await readFile(file).catch(() => null);
    if (current === null || !current.equals(original)) await writeFile(file, original);
  }
}
