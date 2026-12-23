import { updateConfig } from './config.js';
import { uniqueRootName, validateNewRoot } from './sandbox.js';

export async function approveFolder(folderPath: string): Promise<string> {
  let name = '';
  await updateConfig(async (config) => {
    const real = await validateNewRoot(folderPath, config.roots);
    name = uniqueRootName(real, config.roots);
    return { ...config, roots: [...config.roots, { name, path: real }] };
  });
  return name;
}
