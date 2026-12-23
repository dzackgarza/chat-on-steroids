import nodePath from 'node:path';

import {
  MAX_WALK_DEPTH,
  MAX_WALK_DIRECTORIES,
  MAX_WALK_ENTRIES,
  getMetadata,
  readDirectory,
  readFileStream,
  walk
} from './filesystem.js';
import type { Granted } from '../sandbox.js';
import {
  DEFAULT_READ_BYTES,
  FsOpError,
  MAX_READ_BYTES,
  clamp,
  formatBytes,
  isExcludedFolderName,
  sniffBinaryBytes,
  type DirEntry,
  type FileInfo
} from '../fsops.js';

const BINARY_SNIFF_BYTES = 8192;

const MAX_LINE_COUNT_BYTES = MAX_READ_BYTES * 8;
const MAX_DECODED_LINE_CHARS = 2 * 1024 * 1024;

interface TextFormat {
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be';
  bom: boolean;
}

export interface ReadTextResult {
  text: string;
  truncated: boolean;
  hasMore: boolean;
  firstLine: number;
  lastLine: number;
  totalLines: number | null;
  bytesReturned: number;
  fileBytes: number;
}

function detectTextFormat(head: Buffer): TextFormat {
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) return { encoding: 'utf-16le', bom: true };
  if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) return { encoding: 'utf-16be', bom: true };
  return {
    encoding: 'utf-8',
    bom: head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf
  };
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function scanFile(target: Granted, wantLines: boolean): Promise<{ binary: boolean; lines: number | null }> {
  let sniffed = false;
  let lines = 0;
  let sawAny = false;
  let endsWithNewline = true;

  for await (const chunk of readFileStream(target)) {
    if (chunk.length === 0) continue;
    if (!sniffed) {
      sniffed = true;
      if (sniffBinaryBytes(chunk.subarray(0, Math.min(BINARY_SNIFF_BYTES, chunk.length)))) {
        return { binary: true, lines: null };
      }
      if (!wantLines) return { binary: false, lines: null };
    }
    sawAny = true;
    for (const byte of chunk) if (byte === 10) lines++;
    endsWithNewline = chunk[chunk.length - 1] === 10;
  }

  if (!wantLines) return { binary: false, lines: null };
  if (!sawAny) return { binary: false, lines: 0 };
  return { binary: false, lines: endsWithNewline ? lines : lines + 1 };
}

export async function statInfo(
  target: Granted,
  virtualPath: string,
  options: { scanContent?: boolean } = {}
): Promise<FileInfo> {
  const metadata = await getMetadata(target);
  const type = metadata.isDirectory ? 'directory' : metadata.isFile ? 'file' : 'other';
  const info: FileInfo = {
    virtualPath,
    type,
    bytes: metadata.size,
    modified: new Date(metadata.modifiedAtMs).toISOString(),
    created: new Date(metadata.createdAtMs).toISOString(),
    readOnly: false,
    binary: null,
    lines: null,
    sha256: null
  };
  if (type !== 'file') return info;
  if (options.scanContent === false) return info;

  const scan = await scanFile(target, metadata.size <= MAX_LINE_COUNT_BYTES);
  info.binary = scan.binary;
  info.lines = scan.lines;
  return info;
}

export async function listDirectoryLevel(
  directory: Granted,
  virtualDir: string,
  maxEntries: number,
  includeFileSizes = true
): Promise<{ entries: DirEntry[]; truncated: boolean }> {
  const raw = await readDirectory(directory);
  raw.sort((left, right) => {
    const leftDir = left.isDirectory ? 0 : 1;
    const rightDir = right.isDirectory ? 0 : 1;
    return leftDir !== rightDir ? leftDir - rightDir : left.fileName.localeCompare(right.fileName);
  });

  const selected = raw.slice(0, Math.max(0, maxEntries));
  const truncated = raw.length > selected.length;
  const entries = selected.map((entry): DirEntry => ({
    name: entry.fileName,
    virtualPath: `${virtualDir}/${entry.fileName}`,
    type: entry.isDirectory ? 'directory' : entry.isFile ? 'file' : 'other',
    bytes: includeFileSizes && entry.isFile ? entry.size : null
  }));
  return { entries, truncated };
}

export class BinaryReadError extends FsOpError {}

export async function walkFiles(
  directory: Granted,
  virtualDir: string,
  options: { maxEntries: number; exclude: readonly string[] }
): Promise<{ files: string[]; truncated: boolean }> {
  const outcome = await walk(directory, {
    maxDepth: MAX_WALK_DEPTH,
    maxDirectories: MAX_WALK_DIRECTORIES,
    maxEntries: clamp(options.maxEntries, 1, MAX_WALK_ENTRIES),
    pruneDirectory: (entry) => isExcludedFolderName(entry.fileName, options.exclude)
  });

  const prefix = directory.real + nodePath.sep;
  const files: string[] = [];
  for (const entry of outcome.entries) {
    if (entry.kind !== 'file') continue;
    const relative = entry.path.slice(prefix.length).split(nodePath.sep).join('/');
    files.push(`${virtualDir}/${relative}`);
  }
  return { files, truncated: outcome.truncated };
}

export async function readTextFile(
  target: Granted,
  opts: { startLine?: number; endLine?: number; maxBytes?: number } = {}
): Promise<ReadTextResult> {
  const metadata = await getMetadata(target);
  if (!metadata.isFile) throw new FsOpError('Not a file');

  const maxBytes = clamp(opts.maxBytes ?? DEFAULT_READ_BYTES, 1, MAX_READ_BYTES);
  const startLine = opts.startLine === undefined ? 1 : Math.max(1, Math.floor(opts.startLine));
  const endLine = opts.endLine === undefined ? Infinity : Math.floor(opts.endLine);
  if (endLine < startLine) throw new FsOpError('endLine must be greater than or equal to startLine');

  let countToEnd = metadata.size <= MAX_LINE_COUNT_BYTES;

  const out: string[] = [];
  let bytesReturned = 0;
  let lineNo = 0;
  let firstLine = 0;
  let lastLine = 0;
  let carry = '';
  let truncated = false;
  let budgetExhausted = false;
  let sawAllLines = true;
  let decoder: TextDecoder | null = null;
  let bytesScanned = 0;
  let passedRange = false;

  const pushLine = (line: string): boolean => {
    lineNo++;
    if (lineNo < startLine) return true;
    if (lineNo > endLine) {
      passedRange = true;
      return countToEnd;
    }
    if (budgetExhausted) return countToEnd;
    const size = Buffer.byteLength(line, 'utf8') + 1;
    if (bytesReturned + size > maxBytes) {
      if (firstLine === 0) {
        throw new FsOpError(
          `Line ${lineNo} is larger than max_bytes=${maxBytes}. Increase max_bytes (up to ${MAX_READ_BYTES}) or use exec_command to transform it.`
        );
      }
      truncated = true;
      budgetExhausted = true;
      return countToEnd;
    }
    if (firstLine === 0) firstLine = lineNo;
    lastLine = lineNo;
    out.push(line);
    bytesReturned += size;
    return true;
  };

  for await (const chunk of readFileStream(target)) {
    bytesScanned += chunk.length;
    if (bytesScanned > MAX_LINE_COUNT_BYTES) countToEnd = false;
    if (decoder === null) {
      if (sniffBinaryBytes(chunk.subarray(0, Math.min(BINARY_SNIFF_BYTES, chunk.length)))) {
        throw new BinaryReadError(
          `This is a binary file (${formatBytes(metadata.size)}); text decoding is unavailable. Use exec_command if you need to inspect or convert it.`
        );
      }
      decoder = new TextDecoder(detectTextFormat(chunk).encoding);
    }
    carry += decoder.decode(chunk, { stream: true });
    let index = carry.indexOf('\n');
    while (index !== -1) {
      const line = carry.slice(0, index).replace(/\r$/, '');
      carry = carry.slice(index + 1);
      if (!pushLine(line)) {
        sawAllLines = false;
        carry = '';
        break;
      }
      index = carry.indexOf('\n');
    }
    if (carry.length > MAX_DECODED_LINE_CHARS) {
      throw new FsOpError(
        `A line exceeds the safe decoded-line limit (${formatBytes(MAX_DECODED_LINE_CHARS)}). Narrow or transform the file before reading it.`
      );
    }
    if (!sawAllLines) break;
  }

  if (sawAllLines && decoder !== null) {
    carry += decoder.decode();
    if (carry.length > 0) {
      if (!pushLine(carry.replace(/\r$/, ''))) sawAllLines = false;
    }
  }

  if (firstLine === 0) {
    firstLine = startLine;
    lastLine = startLine - 1;
  }

  return {
    text: stripBom(out.join('\n')),
    truncated,
    hasMore: passedRange || truncated,
    firstLine,
    lastLine,
    totalLines: sawAllLines ? lineNo : null,
    bytesReturned,
    fileBytes: metadata.size
  };
}
