#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const [compiler, root, notesDir, ...files] = process.argv.slice(2);
if (!compiler || !root || !notesDir || files.length === 0) {
  console.error('Use: node scripts/remove-comments.mjs <directory of the typescript 5 package> <repository root> <notes directory> <file>...');
  console.error('The typescript package of this repository is version 7 and has no JavaScript interface. Install typescript@5 in a scratch directory and give that package directory.');
  process.exit(2);
}
const ts = (await import(path.join(path.resolve(compiler), 'lib', 'typescript.js'))).default;
const DIRECTIVE = /^(\/\/\s*@ts-|\/\/\/\s*<|\/[/*]\s*eslint-|\/\/\s*prettier-ignore|\/\*\s*(istanbul|c8)\s|\/\*\s*[@#]__PURE__|\/\/[#@]\s*source(Mapping)?URL|\/\*!|\/\*\s*globals?\s)/;
const NAMED = new Set([
  ts.SyntaxKind.FunctionDeclaration, ts.SyntaxKind.MethodDeclaration, ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.InterfaceDeclaration, ts.SyntaxKind.TypeAliasDeclaration, ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.VariableDeclaration, ts.SyntaxKind.PropertyAssignment, ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.PropertySignature, ts.SyntaxKind.MethodSignature, ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor, ts.SyntaxKind.ModuleDeclaration, ts.SyntaxKind.EnumMember,
]);

function parse(text, name) {
  const kind = name.endsWith('.tsx') ? ts.ScriptKind.TSX : name.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, kind);
}

function leaves(source) {
  const found = [];
  const visit = (node) => {
    if (ts.isJSDoc(node)) return;
    const children = node.getChildren(source);
    if (children.length === 0) { found.push(node); return; }
    children.forEach(visit);
  };
  visit(source);
  return found;
}

const signature = (source) => leaves(source)
  .filter((node) => node.kind !== ts.SyntaxKind.EndOfFileToken)
  .map((node) => `${node.kind}:${node.getText(source)}`);

function owner(node, source) {
  const names = [];
  for (let at = node; at && at.kind !== ts.SyntaxKind.SourceFile; at = at.parent) {
    const named = at.kind === ts.SyntaxKind.VariableStatement ? at.declarationList.declarations[0] : at;
    if (!NAMED.has(named.kind) || !named.name) continue;
    const text = named.name.getText(source).replace(/\s+/g, ' ').slice(0, 80);
    if (names[0] !== text) names.unshift(text);
  }
  return names.slice(0, 1).concat(names.length > 1 ? names.slice(-1) : []).join(' > ') || '(file)';
}

function comments(text, source) {
  const found = new Map();
  const all = leaves(source);
  all.forEach((node, index) => {
    if (node.kind === ts.SyntaxKind.JsxText) return;
    ts.forEachLeadingCommentRange(text, node.getFullStart(), (pos, end) => {
      if (!found.has(pos)) found.set(pos, { pos, end, node });
    });
    ts.forEachTrailingCommentRange(text, node.getEnd(), (pos, end) => {
      if (!found.has(pos)) found.set(pos, { pos, end, node: all[index] });
    });
  });
  return [...found.values()].sort((a, b) => a.pos - b.pos);
}

function clean(raw) {
  if (raw.startsWith('//')) return raw.replace(/^\/\/+\s?/, '');
  return raw.replace(/^\/\*+\s?/, '').replace(/\s*\*+\/$/, '').split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, '')).join('\n').trim();
}

function strip(text, ranges) {
  let out = text;
  for (const { pos, end } of [...ranges].reverse()) {
    const lineStart = out.lastIndexOf('\n', pos - 1) + 1;
    let lineEnd = out.indexOf('\n', end);
    if (lineEnd < 0) lineEnd = out.length;
    const before = out.slice(lineStart, pos);
    const after = out.slice(end, lineEnd);
    if (before.trim() === '' && after.trim() === '') {
      out = out.slice(0, lineStart) + out.slice(Math.min(lineEnd + 1, out.length));
      const next = out.indexOf('\n', lineStart);
      const nextLine = out.slice(lineStart, next < 0 ? out.length : next);
      const prevStart = out.lastIndexOf('\n', lineStart - 2) + 1;
      const prevLine = lineStart === 0 ? null : out.slice(prevStart, lineStart - 1);
      const opens = prevLine === null || prevLine.trim() === '' || /[{[(]$/.test(prevLine.trim());
      if (nextLine.trim() === '' && next >= 0 && opens) out = out.slice(0, lineStart) + out.slice(next + 1);
      else if (prevLine !== null && prevLine.trim() === '' && (/^[}\])]/.test(nextLine.trim()) || lineStart >= out.length))
        out = out.slice(0, prevStart) + out.slice(lineStart);
    } else if (after.trim() === '') {
      out = out.slice(0, lineStart) + before.replace(/\s+$/, '') + out.slice(lineEnd);
    } else {
      const spaced = out[pos - 1] === ' ' && out[end] === ' ';
      out = out.slice(0, pos) + out.slice(spaced ? end + 1 : end);
    }
  }
  return out;
}

const totals = [];
for (const file of files) {
  const full = path.join(root, file);
  const text = fs.readFileSync(full, 'utf8');
  const source = parse(text, file);
  const ranges = comments(text, source).filter(({ pos, end }) => !DIRECTIVE.test(text.slice(pos, end)));
  if (ranges.length === 0) { totals.push({ file, comments: 0 }); continue; }
  const stripped = strip(text, ranges);
  const after = parse(stripped, file);
  const left = comments(stripped, after).filter(({ pos, end }) => !DIRECTIVE.test(stripped.slice(pos, end)));
  const a = signature(source);
  const b = signature(after);
  if (left.length > 0 || a.length !== b.length || a.some((token, index) => token !== b[index]))
    throw new Error(`${file}: the code changed or a comment is left (${left.length} left, ${a.length} and ${b.length} tokens)`);
  const sections = [];
  for (const { pos, end, node } of ranges) {
    const name = owner(node, source);
    const note = clean(text.slice(pos, end));
    if (!note) continue;
    const last = sections.at(-1);
    if (last && last.name === name) last.notes.push(note);
    else sections.push({ name, notes: [note] });
  }
  const notesFile = path.join(root, notesDir, `${file}.md`);
  fs.mkdirSync(path.dirname(notesFile), { recursive: true });
  const exists = fs.existsSync(notesFile);
  const body = exists ? [''] : [`# Design notes: \`${file}\``, '',
    'These notes were comments in the source file. Each heading names the code that the notes are about.',
    'The notes are in the sequence of the code.', ''];
  for (const section of sections) body.push(`## \`${section.name}\``, '', section.notes.join('\n\n'), '');
  const notesText = `${body.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
  if (exists) fs.appendFileSync(notesFile, notesText);
  else fs.writeFileSync(notesFile, notesText);
  fs.writeFileSync(full, stripped);
  totals.push({ file, comments: ranges.length, linesBefore: text.split('\n').length, linesAfter: stripped.split('\n').length });
}
console.log(JSON.stringify(totals, null, 1));
