import * as nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const rawFs: typeof nodeFs = (() => {
  if (!process.versions.electron) return nodeFs;
  const runtimeRequire = createRequire(path.join(process.cwd(), '__clf_runtime__.cjs'));
  return runtimeRequire('original-fs') as typeof nodeFs;
})();

export const rawPromises = rawFs.promises;
export const rawCreateReadStream = rawFs.createReadStream;

export function rawRealpathNative(target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    rawFs.realpath.native(target, (error, resolved) => {
      if (error) reject(error);
      else resolve(resolved);
    });
  });
}
