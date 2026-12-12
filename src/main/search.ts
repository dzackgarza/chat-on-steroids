import { rawPromises as fs } from './rawfs.js';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { locateRipgrep } from './ripgrep.js';

export const DEFAULT_EXCLUDES: readonly string[] = [
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  'build',
  'out',
  'target',
  '.next',
  '.nuxt',
  '.gradle',
  '.gradle-user',
  '.idea',
  '.vs',
  '.vscode',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
  '.cache',
  '.turbo',
  '.go-build-cache',
  '.go-module-cache',
  '.go-tools',
  '.gopath',
  '.tmp',
  '.tmp-go-cache',
  '.tmp-go-path',
  '.android',
  '.bun',
  '.claude',
  '.claude-*',
  '.codex',
  '.cursor',
  '.gemini',
  '.npm',
  '.pnpm-store',
  '.yarn',
  'release',
  'release-*',
  'appdata'
];

export const MAX_CONTENT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FILES_SCANNED = 40_000;
const TIME_BUDGET_MS = 10_000;
const MAX_LINE_CHARS = 300;

export interface SearchHit {
  path: string;
  line?: number;
  text?: string;
}

export interface SearchOutcome {
  hits: SearchHit[];
  filesScanned: number;
  truncated: boolean;
  stoppedBecause: 'limit' | 'time' | 'files' | 'size' | null;
  elapsedMs: number;
}

export interface SearchRequest {
  realDir: string;
  virtualDir: string;
  query: string;
  mode: 'name' | 'content';
  include?: string | undefined;
  exclude: readonly string[];
  caseSensitive: boolean;
  regex?: boolean;
  maxResults: number;
  deadline?: number;
}

export function globToRegExp(pattern: string, caseSensitive: boolean): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else {
      out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`, caseSensitive ? '' : 'i');
}

function compileIncludeMatcher(pattern: string, caseSensitive: boolean): (relPath: string) => boolean {
  const re = globToRegExp(pattern, caseSensitive);
  const matchBaseName = !pattern.includes('/');
  return (relPath: string): boolean => {
    if (re.test(relPath)) return true;
    return matchBaseName && re.test(path.basename(relPath));
  };
}

function ripgrepIncludeGlob(pattern: string): string {
  let out = '';
  for (const char of pattern) {
    if (char === '*' || char === '?' || char === '/') {
      out += char;
      continue;
    }
    if (char === '\\' || char === '[' || char === ']' || char === '{' || char === '}' || char === '!') {
      out += `\\${char}`;
      continue;
    }
    out += char;
  }
  return out;
}

function ripgrepExcludeGlob(raw: string): string {
  const prefix = raw.endsWith('*');
  const literal = prefix ? raw.slice(0, -1) : raw;
  const escaped = literal.replace(/[\\*?\[\]{}]/g, '\\$&');
  return `!**/${escaped}${prefix ? '*' : ''}/**`;
}

function requireRipgrep(): string {
  const executable = locateRipgrep();
  if (!executable) throw new Error('File search requires ripgrep. Install the bundled runtime or make rg available on PATH.');
  return executable;
}

function relativeOutputPath(raw: string): string {
  if (path.isAbsolute(raw)) throw new Error('ripgrep returned a non-relative search path');
  const rel = (process.platform === 'win32' ? raw.replace(/\\/g, '/') : raw).replace(/^\.\//, '');
  if (!rel || rel.split('/').includes('..')) throw new Error('ripgrep returned an invalid search path');
  return rel;
}

async function searchWithRipgrep(
  executable: string,
  req: SearchRequest,
  realTarget: string,
  virtualTarget: string,
  targetIsFile = false
): Promise<SearchOutcome> {
  const started = Date.now();
  const deadline = Math.min(started + TIME_BUDGET_MS, req.deadline ?? Number.POSITIVE_INFINITY);
  if (deadline <= started) {
    return { hits: [], filesScanned: 0, truncated: true, stoppedBecause: 'time', elapsedMs: 0 };
  }

  const args = ['--no-config', '--hidden', '--no-ignore', '--no-follow', '--sort', 'path'];
  if (req.mode === 'name') {
    args.push('--files', '--null');
  } else {
    args.push('--json', '--line-number', '--color', 'never', '--max-filesize', String(MAX_CONTENT_FILE_BYTES));
    if (!req.caseSensitive) args.push('--ignore-case');
    if (!req.regex) args.push('--fixed-strings');
    if (req.include) args.push(req.caseSensitive ? '--glob' : '--iglob', ripgrepIncludeGlob(req.include));
  }
  for (const excluded of req.exclude) args.push('--iglob', ripgrepExcludeGlob(excluded));
  args.push('--');
  if (req.mode === 'content') args.push(req.query);
  args.push(targetIsFile ? realTarget : '.');

  const needle = req.caseSensitive ? req.query : req.query.toLowerCase();
  const includeMatcher = req.mode === 'name' && req.include
    ? compileIncludeMatcher(req.include, req.caseSensitive) : null;
  const delimiter = req.mode === 'name' ? '\0' : '\n';

  return new Promise<SearchOutcome>((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: targetIsFile ? path.dirname(realTarget) : realTarget,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const hits: SearchHit[] = [];
    let filesScanned = 0;
    let stdout = '';
    let stoppedBecause: SearchOutcome['stoppedBecause'] = null;
    let settled = false;
    let responseError: Error | undefined;

    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
        return;
      }
      resolve({
        hits,
        filesScanned,
        truncated: stoppedBecause !== null,
        stoppedBecause,
        elapsedMs: Date.now() - started
      });
    };

    const stop = (reason: NonNullable<SearchOutcome['stoppedBecause']>): void => {
      if (stoppedBecause !== null) return;
      stoppedBecause = reason;
      child.kill();
    };

    const addHit = (hit: SearchHit): void => {
      hits.push(hit);
      if (hits.length >= req.maxResults) stop('limit');
    };

    const virtualPath = (rel: string): string => `${virtualTarget}/${rel}`.replace(/\/+/g, '/');

    const consider = (record: string): void => {
      if (!record || responseError) return;
      try {
        if (req.mode === 'name') {
          if (stoppedBecause !== null) return;
          if (filesScanned >= MAX_FILES_SCANNED) {
            stop('files');
            return;
          }
          filesScanned++;
          const rel = relativeOutputPath(record);
          if (includeMatcher && !includeMatcher(rel)) return;
          const name = path.basename(rel);
          const haystack = req.caseSensitive ? name : name.toLowerCase();
          if (haystack.includes(needle)) addHit({ path: virtualPath(rel) });
          return;
        }

        const event = JSON.parse(record);
        if (event?.type === 'summary') {
          const searches = Number(event?.data?.stats?.searches);
          if (Number.isSafeInteger(searches)) filesScanned = searches;
          return;
        }
        if (event?.type !== 'match' || stoppedBecause !== null) return;
        const data = event.data;
        const lineNo = Number(data?.line_number);
        const hitPath = targetIsFile ? virtualTarget : virtualPath(relativeOutputPath(String(data?.path?.text ?? '')));
        const rawText = String(data?.lines?.text ?? '').replace(/\r?\n$/, '');
        const trimmed = rawText.trim();
        addHit({
          path: hitPath,
          line: Number.isSafeInteger(lineNo) ? lineNo : undefined,
          text: trimmed.length > MAX_LINE_CHARS ? `${trimmed.slice(0, MAX_LINE_CHARS)}…` : trimmed
        });
      } catch {
        responseError = new Error('ripgrep returned an invalid search response');
        child.kill();
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (responseError) return;
      stdout += chunk;
      let consumed = 0;
      for (;;) {
        const end = stdout.indexOf(delimiter, consumed);
        if (end === -1) break;
        consider(stdout.slice(consumed, end));
        consumed = end + 1;
      }
      if (consumed > 0) stdout = stdout.slice(consumed);
    });
    child.once('error', (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      finish(new Error(`ripgrep could not start${code ? ` (${code})` : ''}`));
    });
    child.once('close', (code) => {
      if (stdout && stoppedBecause === null && !responseError) {
        responseError = new Error('ripgrep returned an incomplete search response');
      }
      if (responseError) finish(responseError);
      else if (stoppedBecause !== null || code === 0 || code === 1) finish();
      else finish(new Error(`ripgrep search failed${code === null ? '' : ` (exit ${code})`}`));
    });
    const timer = setTimeout(() => stop('time'), Math.max(1, deadline - Date.now()));
  });
}

export async function search(req: SearchRequest): Promise<SearchOutcome> {
  return searchWithRipgrep(requireRipgrep(), req, req.realDir, req.virtualDir);
}

export async function searchOneFile(
  realPath: string,
  virtualPath: string,
  req: Pick<SearchRequest, 'query' | 'mode' | 'include' | 'caseSensitive' | 'regex' | 'maxResults' | 'deadline'>
): Promise<SearchOutcome> {
  const started = Date.now();
  const executable = requireRipgrep();
  if (req.deadline !== undefined && req.deadline <= started) {
    return { hits: [], filesScanned: 0, truncated: true, stoppedBecause: 'time', elapsedMs: 0 };
  }
  const rel = path.basename(virtualPath);
  if (req.include && !compileIncludeMatcher(req.include, req.caseSensitive)(rel)) {
    return { hits: [], filesScanned: 1, truncated: false, stoppedBecause: null, elapsedMs: Date.now() - started };
  }
  if (req.mode === 'name') {
    const haystack = req.caseSensitive ? rel : rel.toLowerCase();
    const needle = req.caseSensitive ? req.query : req.query.toLowerCase();
    const hits = haystack.includes(needle) ? [{ path: virtualPath }] : [];
    return { hits, filesScanned: 1, truncated: false, stoppedBecause: null, elapsedMs: Date.now() - started };
  }

  const stat = await fs.stat(realPath).catch(() => null);
  if (stat && stat.size > MAX_CONTENT_FILE_BYTES) {
    return { hits: [], filesScanned: 0, truncated: true, stoppedBecause: 'size', elapsedMs: Date.now() - started };
  }
  return searchWithRipgrep(
    executable,
    { ...req, realDir: path.dirname(realPath), virtualDir: path.dirname(virtualPath).replace(/\\/g, '/'), exclude: [] },
    realPath,
    virtualPath,
    true
  );
}
