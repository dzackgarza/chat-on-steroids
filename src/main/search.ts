import { spawn } from 'node:child_process';
import path from 'node:path';
import { locateRipgrep } from './ripgrep.js';
import { isExcludedFolderName, sniffBinaryBytes, type TextEncoding } from './fsops.js';
import { childOf, getMetadata, readDirectory, readFileStream } from './codex/filesystem.js';
import { SandboxError, type Granted } from './sandbox.js';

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
const MAX_DIRECTORIES_SCANNED = 10_000;
const TIME_BUDGET_MS = 10_000;
const CONTENT_CONCURRENCY = 12;
const MAX_LINE_CHARS = 300;

export interface SearchHit {
  real: string;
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
  directory: Granted;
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

function textEncodingFromHead(head: Buffer): TextEncoding {
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) return 'utf-16le';
  if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}

async function* decodedLines(target: Granted, skipBinary: boolean): AsyncGenerator<string[], void, undefined> {
  let decoder: TextDecoder | null = null;
  let carry = '';
  for await (const chunk of readFileStream(target)) {
    if (decoder === null) {
      if (skipBinary && sniffBinaryBytes(chunk.subarray(0, Math.min(8192, chunk.length)))) return;
      decoder = new TextDecoder(textEncodingFromHead(chunk));
    }
    const lines = (carry + decoder.decode(chunk, { stream: true })).split('\n');
    carry = lines.pop()!;
    yield lines;
  }
  if (decoder !== null) carry += decoder.decode();
  if (carry.length > 0) yield [carry];
}

function shownLine(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > MAX_LINE_CHARS ? `${trimmed.slice(0, MAX_LINE_CHARS)}…` : trimmed;
}

type ContentHit = Required<SearchHit>;

type RipgrepText = { text: string } | { bytes: string };

type RipgrepEvent =
  | { type: 'summary'; data: { stats: { searches: number } } }
  | { type: 'match'; data: { path: RipgrepText; line_number: number; lines: RipgrepText } }
  | { type: 'begin' | 'context' | 'end' };

async function confirmHits(directory: Granted, hits: readonly ContentHit[]): Promise<SearchHit[]> {
  const byFile = new Map<string, ContentHit[]>();
  for (const hit of hits) byFile.set(hit.real, [...(byFile.get(hit.real) ?? []), hit]);
  const confirmed: SearchHit[] = [];
  for (const [real, expected] of byFile) {
    const byLine = new Map(expected.map((hit) => [hit.line, hit]));
    let first = 1;
    try {
      for await (const lines of decodedLines({ grant: directory.grant, real }, false)) {
        for (const [line, hit] of byLine) {
          if (line >= first + lines.length) continue;
          const text = shownLine(lines[line - first]!);
          if (text === hit.text) confirmed.push({ ...hit, text });
          byLine.delete(line);
        }
        if (byLine.size === 0) break;
        first += lines.length;
      }
    } catch (error) {
      if (!(error instanceof SandboxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return confirmed;
}

async function searchWithRipgrep(
  executable: string,
  req: SearchRequest,
  target: Granted,
  virtualTarget: string,
  targetIsFile = false
): Promise<SearchOutcome> {
  const started = Date.now();
  const deadline = Math.min(started + TIME_BUDGET_MS, req.deadline ?? Number.POSITIVE_INFINITY);
  if (deadline <= started) {
    return { hits: [], filesScanned: 0, truncated: true, stoppedBecause: 'time', elapsedMs: 0 };
  }
  const args = [
    '--json',
    '--line-number',
    '--color',
    'never',
    '--hidden',
    '--no-ignore',
    '--max-filesize',
    String(MAX_CONTENT_FILE_BYTES)
  ];
  if (!req.caseSensitive) args.push('--ignore-case');
  if (!req.regex) args.push('--fixed-strings');
  if (req.include) args.push(req.caseSensitive ? '--glob' : '--iglob', ripgrepIncludeGlob(req.include));
  for (const excluded of req.exclude) args.push('--iglob', ripgrepExcludeGlob(excluded));
  args.push('--', req.query, targetIsFile ? target.real : '.');

  const found = await new Promise<SearchOutcome & { hits: ContentHit[] }>((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: targetIsFile ? path.dirname(target.real) : target.real,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const hits: ContentHit[] = [];
    let filesScanned = 0;
    let stdout = '';
    let stderr = '';
    let stoppedBecause: SearchOutcome['stoppedBecause'] = null;
    let settled = false;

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

    const consider = (line: string): void => {
      if (!line || stoppedBecause !== null) return;
      const event = JSON.parse(line) as RipgrepEvent;
      if (event.type === 'summary') {
        filesScanned = event.data.stats.searches;
        return;
      }
      if (event.type !== 'match') return;
      const { path: found, line_number, lines } = event.data;
      if (!('text' in found)) return;
      const text = 'text' in lines ? lines.text : new TextDecoder().decode(Buffer.from(lines.bytes, 'base64'));
      const shown = path.normalize(found.text).split(path.sep).join('/');
      hits.push({
        real: targetIsFile ? target.real : path.join(target.real, found.text),
        path: targetIsFile ? virtualTarget : `${virtualTarget}/${shown}`,
        line: line_number,
        text: shownLine(text)
      });
      if (hits.length >= req.maxResults) {
        stoppedBecause = 'limit';
        child.kill();
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      let consumed = 0;
      for (;;) {
        const newline = stdout.indexOf('\n', consumed);
        if (newline === -1) break;
        consider(stdout.slice(consumed, newline).trim());
        consumed = newline + 1;
      }
      if (consumed > 0) stdout = stdout.slice(consumed);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-8000);
    });
    child.once('error', (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      finish(new Error(`ripgrep could not start${code ? ` (${code})` : ''}`));
    });
    child.once('close', (code) => {
      if (stoppedBecause !== null || code === 0 || code === 1) finish();
      else finish(new Error(`ripgrep search failed${code === null ? '' : ` (exit ${code})`}`));
    });
    const timer = setTimeout(() => {
      if (stoppedBecause === null) stoppedBecause = 'time';
      child.kill();
    }, Math.max(1, deadline - Date.now()));
  });
  return { ...found, hits: await confirmHits(target, found.hits) };
}

export async function search(req: SearchRequest): Promise<SearchOutcome> {
  if (req.mode === 'content') {
    const ripgrep = locateRipgrep();
    if (ripgrep) return searchWithRipgrep(ripgrep, req, req.directory, req.virtualDir);
    if (req.regex) throw new Error('Regex content search requires the bundled ripgrep runtime.');
  }
  const started = Date.now();
  const deadline = Math.min(started + TIME_BUDGET_MS, req.deadline ?? Number.POSITIVE_INFINITY);
  const hits: SearchHit[] = [];
  let filesScanned = 0;
  let directoriesScanned = 0;
  let stoppedBecause: SearchOutcome['stoppedBecause'] = null;

  const needle = req.caseSensitive ? req.query : req.query.toLowerCase();
  const includeMatcher = req.include ? compileIncludeMatcher(req.include, req.caseSensitive) : null;
  const candidates: Array<{ target: Granted; rel: string }> = [];

  const outOfBudget = (): boolean => {
    if (Date.now() > deadline) {
      stoppedBecause = 'time';
      return true;
    }
    if (filesScanned >= MAX_FILES_SCANNED) {
      stoppedBecause = 'files';
      return true;
    }
    return false;
  };

  const pendingDirectories: Array<{ dir: Granted; rel: string }> = [{ dir: req.directory, rel: '' }];
  let directoryHead = 0;
  while (directoryHead < pendingDirectories.length && !outOfBudget()) {
    if (directoriesScanned >= MAX_DIRECTORIES_SCANNED) {
      stoppedBecause = 'files';
      break;
    }
    const current = pendingDirectories[directoryHead++]!;
    directoriesScanned++;
    const entries = await readDirectory(current.dir).catch(() => []);
    for (const entry of entries) {
      if (outOfBudget()) break;
      const target = childOf(current.dir, entry.fileName);
      const childRel = current.rel ? `${current.rel}/${entry.fileName}` : entry.fileName;
      if (entry.isDirectory) {
        if (!isExcludedFolderName(entry.fileName, req.exclude)) pendingDirectories.push({ dir: target, rel: childRel });
        continue;
      }
      if (!entry.isFile) continue;
      filesScanned++;
      if (includeMatcher && !includeMatcher(childRel)) continue;
      if (req.mode === 'content') {
        candidates.push({ target, rel: childRel });
        continue;
      }
      const haystack = req.caseSensitive ? entry.fileName : entry.fileName.toLowerCase();
      if (needle !== '' && !haystack.includes(needle)) continue;
      hits.push({ real: target.real, path: `${req.virtualDir}/${childRel}` });
      if (hits.length >= req.maxResults) {
        stoppedBecause = 'limit';
        break;
      }
    }
    if (stoppedBecause === 'limit') break;
  }

  if (req.mode === 'content' && stoppedBecause !== 'limit') {
    await scanContents(req, candidates, hits, deadline, (reason) => {
      stoppedBecause = reason;
    });
  }

  return {
    hits,
    filesScanned,
    truncated: stoppedBecause !== null,
    stoppedBecause,
    elapsedMs: Date.now() - started
  };
}

async function scanContents(
  req: SearchRequest,
  candidates: Array<{ target: Granted; rel: string }>,
  hits: SearchHit[],
  deadline: number,
  stop: (reason: 'limit' | 'time') => void
): Promise<void> {
  let index = 0;
  let done = false;

  const worker = async (): Promise<void> => {
    for (;;) {
      if (done) return;
      if (Date.now() > deadline) {
        done = true;
        stop('time');
        return;
      }
      const item = candidates[index++];
      if (!item) return;
      if (hits.length >= req.maxResults) {
        done = true;
        stop('limit');
        return;
      }
      const found = await scanOneFile(item.target, req);
      for (const hit of found) {
        if (hits.length >= req.maxResults) {
          done = true;
          stop('limit');
          return;
        }
        hits.push({ real: item.target.real, path: `${req.virtualDir}/${item.rel}`, line: hit.line, text: hit.text });
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONTENT_CONCURRENCY, candidates.length || 1) }, worker)
  );
}

export async function searchOneFile(
  target: Granted,
  virtualPath: string,
  req: Pick<SearchRequest, 'query' | 'mode' | 'include' | 'caseSensitive' | 'regex' | 'maxResults' | 'deadline'>
): Promise<SearchOutcome> {
  const started = Date.now();
  const rel = path.basename(virtualPath);
  if (req.include && !compileIncludeMatcher(req.include, req.caseSensitive)(rel)) {
    return { hits: [], filesScanned: 1, truncated: false, stoppedBecause: null, elapsedMs: Date.now() - started };
  }
  if (req.mode === 'content') {
    if ((await getMetadata(target)).size > MAX_CONTENT_FILE_BYTES) {
      return {
        hits: [],
        filesScanned: 0,
        truncated: true,
        stoppedBecause: 'size',
        elapsedMs: Date.now() - started
      };
    }
    const ripgrep = locateRipgrep();
    if (ripgrep) {
      return searchWithRipgrep(
        ripgrep,
        { ...req, directory: target, virtualDir: path.dirname(virtualPath).replace(/\\/g, '/'), exclude: [] },
        target,
        virtualPath,
        true
      );
    }
    if (req.regex) throw new Error('Regex content search requires the bundled ripgrep runtime.');
  }
  if (req.mode === 'name') {
    const haystack = req.caseSensitive ? rel : rel.toLowerCase();
    const needle = req.caseSensitive ? req.query : req.query.toLowerCase();
    const hits = needle === '' || haystack.includes(needle) ? [{ real: target.real, path: virtualPath }] : [];
    return { hits, filesScanned: 1, truncated: false, stoppedBecause: null, elapsedMs: Date.now() - started };
  }
  const found = await scanOneFile(target, {
    directory: target,
    virtualDir: path.dirname(virtualPath).replace(/\\/g, '/'),
    query: req.query,
    mode: 'content',
    include: req.include,
    exclude: [],
    caseSensitive: req.caseSensitive,
    maxResults: req.maxResults
  });
  const limited = found.slice(0, req.maxResults);
  return {
    hits: limited.map((hit) => ({ real: target.real, path: virtualPath, line: hit.line, text: hit.text })),
    filesScanned: 1,
    truncated: found.length > limited.length,
    stoppedBecause: found.length > limited.length ? 'limit' : null,
    elapsedMs: Date.now() - started
  };
}

async function scanOneFile(
  target: Granted,
  req: SearchRequest
): Promise<Array<{ line: number; text: string }>> {
  const size = await getMetadata(target).then((metadata) => metadata.size, () => 0);
  if (size === 0 || size > MAX_CONTENT_FILE_BYTES) return [];
  const needle = req.caseSensitive ? req.query : req.query.toLowerCase();
  let regex: RegExp | null = null;
  if (req.regex) {
    try {
      regex = new RegExp(req.query, req.caseSensitive ? '' : 'i');
    } catch (error) {
      throw new Error(`Invalid search regex: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const results: Array<{ line: number; text: string }> = [];
  let lineNo = 0;
  try {
    for await (const lines of decodedLines(target, true)) {
      for (const line of lines) {
        lineNo++;
        const haystack = req.caseSensitive ? line : line.toLowerCase();
        if (regex ? regex.test(line) : haystack.includes(needle)) results.push({ line: lineNo, text: shownLine(line) });
      }
    }
  } catch {
    return results;
  }
  return results;
}
