import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import { readFileSync } from 'node:fs';
import * as filePromises from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

const FS_SAFE_MODULE = /[\\/]@openclaw[\\/]fs-safe[\\/]dist[\\/]([\w-]+\.js)$/;
const RAW_PROMISES = 'virtual:raw-fs-promises';
const FS_SAFE_LOCATION = 'virtual:fs-safe-location';

const VIRTUAL_MODULES = new Map([
  [
    `\0${RAW_PROMISES}`,
    `import { promises } from 'original-fs';
export default promises;
export const { ${Object.keys(filePromises).filter((name) => name !== 'default').join(', ')} } = promises;`
  ],
  [
    `\0${FS_SAFE_LOCATION}`,
    `import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const manifest = createRequire(import.meta.url)
  .resolve('@openclaw/fs-safe/package.json')
  .replace(/app\\.asar(?=[\\\\/])/, 'app.asar.unpacked');
export const moduleUrl = (name) => new URL('./dist/' + name, pathToFileURL(manifest)).href;`
  ]
]);

function rawFileSystemForFsSafe(): Plugin {
  return {
    name: 'raw-file-system-for-fs-safe',
    enforce: 'pre',
    resolveId(source) {
      if (source === 'original-fs') return { id: source, external: true };
      return source === RAW_PROMISES || source === FS_SAFE_LOCATION ? `\0${source}` : null;
    },
    load: (id) => VIRTUAL_MODULES.get(id) ?? null,
    transform(code, id) {
      const name = FS_SAFE_MODULE.exec(id)?.[1];
      if (name === undefined) return null;
      const located = code
        .replaceAll('from "node:fs";', 'from "original-fs";')
        .replaceAll('from "node:fs/promises";', `from "${RAW_PROMISES}";`)
        .replaceAll('import.meta.url', `moduleUrl("${name}")`);
      return { code: `import { moduleUrl } from "${FS_SAFE_LOCATION}";\n${located}`, map: null };
    }
  };
}

function desktopHelper(): Plugin {
  const owner = resolve(__dirname, 'src/main/computer/helper.ts');
  const script = resolve(__dirname, 'src/main/computer/helper.ps1');
  return {
    name: 'desktop-helper',
    load(id) {
      if (resolve(id) !== owner) return null;
      this.addWatchFile(script);
      return `export const HELPER_SCRIPT = ${JSON.stringify(readFileSync(script, 'utf8'))};`;
    }
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@openclaw/fs-safe'] }), rawFileSystemForFsSafe(), desktopHelper()],
    build: {
      rollupOptions: { input: resolve(__dirname, 'src/main/index.ts') }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: { input: resolve(__dirname, 'src/preload/index.ts') }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') }
    }
  }
});
