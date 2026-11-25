#!/usr/bin/env python3
import ast
import io
import pathlib
import re
import sys
import tokenize

if len(sys.argv) < 4:
    sys.exit("Use: python3 scripts/remove-comments.py <repository root> <notes directory> <file>...")
root, notes_dir, *files = sys.argv[1:]
DIRECTIVE = re.compile(r"#\s*(type:|noqa|pragma|pylint:|fmt:|mypy:|ruff:|isort:)")


def code_tokens(text):
    skip = {tokenize.COMMENT, tokenize.NL, tokenize.NEWLINE, tokenize.INDENT, tokenize.DEDENT, tokenize.ENCODING}
    return [(tok.type, tok.string) for tok in tokenize.generate_tokens(io.StringIO(text).readline) if tok.type not in skip]


for name in files:
    path = pathlib.Path(root) / name
    text = path.read_text()
    lines = text.split("\n")
    tree = ast.parse(text)
    spans = sorted(
        ((node.lineno, node.end_lineno, node.name) for node in ast.walk(tree)
         if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))),
        key=lambda span: span[1] - span[0])
    found = [tok for tok in tokenize.generate_tokens(io.StringIO(text).readline)
             if tok.type == tokenize.COMMENT and not DIRECTIVE.match(tok.string)
             and not (tok.start[0] == 1 and tok.string.startswith("#!"))]
    sections = []
    drop = set()
    for tok in found:
        row, col = tok.start
        owner = next((span[2] for span in spans if span[0] <= row <= span[1]), None)
        if owner is None:
            trailing = lines[row - 1][:col].strip() != ""
            following = lines[row - 1] if trailing else next(
                (line for line in lines[row:] if line.strip() and not line.strip().startswith("#")), "")
            target = re.match(r"(?:def |class |async def )?([A-Za-z_][A-Za-z0-9_]*)\s*[:=(]", following)
            owner = target.group(1) if target else "(file)"
        note = tok.string.lstrip("#").strip()
        if note:
            if sections and sections[-1][0] == owner:
                sections[-1][1].append(note)
            else:
                sections.append((owner, [note]))
        before = lines[row - 1][:col]
        if before.strip() == "":
            drop.add(row - 1)
        else:
            lines[row - 1] = before.rstrip()
    kept = [line for index, line in enumerate(lines) if index not in drop]
    stripped = "\n".join(kept)
    assert code_tokens(text) == code_tokens(stripped), f"{name}: the code changed"
    left = [tok for tok in tokenize.generate_tokens(io.StringIO(stripped).readline)
            if tok.type == tokenize.COMMENT and not DIRECTIVE.match(tok.string)
            and not (tok.start[0] == 1 and tok.string.startswith("#!"))]
    assert not left, f"{name}: {len(left)} comments are left"
    out = pathlib.Path(root) / notes_dir / f"{name}.md"
    out.parent.mkdir(parents=True, exist_ok=True)
    body = [""] if out.exists() else [
        f"# Design notes: `{name}`", "",
        "These notes were comments in the source file. Each heading names the code that the notes are about.",
        "The notes are in the sequence of the code.", ""]
    for owner, notes in sections:
        body += [f"## `{owner}`", "", " ".join(notes), ""]
    if sections:
        with out.open("a") as notes_file:
            notes_file.write("\n".join(body).rstrip() + "\n")
    path.write_text(stripped)
    print(name, len(found), "comments", len(lines), "->", len(kept), "lines")
