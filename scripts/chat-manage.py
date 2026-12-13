#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import subprocess
import sys
from uuid import uuid4


def request(kind, **fields):
    read = kind == "receipt"
    operation = fields["id"] if read else str(uuid4())
    args = ["receipt", operation] if read else ["operation"]
    result = subprocess.run(
        ["just", "chat-request", *args],
        cwd=Path(__file__).resolve().parents[1],
        input="" if read else json.dumps(dict(kind=kind, operation=operation, **fields)),
        text=True,
        stdout=subprocess.PIPE,
    )
    if result.returncode:
        raise SystemExit(f"Check operation {operation}. {result.stdout.strip()}")
    reply = json.loads(result.stdout)
    if reply["operation"] != operation:
        raise SystemExit(f"Unexpected receipt for operation {operation}")
    if not read:
        print(f"Operation {operation}", file=sys.stderr)
    if reply["state"] != "confirmed":
        target = reply.get("id", fields.get("id", kind))
        raise SystemExit(f"{target} {operation} {reply['state']}. {reply['reason']}")
    return reply


def project_id(project):
    if project.startswith("g-p-"):
        return project
    matches = [item["id"] for item in request("projects")["items"] if item["name"] == project]
    if len(matches) != 1:
        raise SystemExit(f"{len(matches)} projects are named {project!r}. Pass the project id.")
    return matches[0]


def main():
    parser = argparse.ArgumentParser(description="Manage ChatGPT conversations and projects.")
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("delete", "archive", "unarchive", "pin", "unpin", "remove-from-project"):
        sub.add_parser(name).add_argument("chats", nargs="+")
    rename = sub.add_parser("rename")
    rename.add_argument("chat")
    rename.add_argument("title")
    move = sub.add_parser("move")
    move.add_argument("project")
    move.add_argument("chats", nargs="+")
    sub.add_parser("projects")
    sub.add_parser("receipt").add_argument("id")
    new = sub.add_parser("project-new")
    new.add_argument("name")
    new.add_argument("--instructions", default="")
    gone = sub.add_parser("project-delete")
    gone.add_argument("project")
    gone.add_argument("--with-chats", action="store_true", help="Also delete all chats in the project.")
    args = parser.parse_args()
    if args.command == "receipt":
        print(json.dumps(request("receipt", id=args.id)))
    elif args.command == "projects":
        for item in sorted(request("projects")["items"], key=lambda row: row["name"].lower()):
            print(item["id"], item["name"], sep="  ")
    elif args.command == "project-new":
        print(request("projectNew", name=args.name, instructions=args.instructions)["id"])
    elif args.command == "project-delete":
        target = project_id(args.project)
        request("projectDelete", id=target, withChats=args.with_chats)
        print(f"Deleted project {target}")
    elif args.command == "rename":
        request("rename", id=args.chat, title=args.title)
        print(f"Renamed {args.chat} to {args.title!r}")
    else:
        kind = "unmove" if args.command == "remove-from-project" else args.command
        fields = {}
        if kind == "delete":
            fields["deleteFiles"] = True
        elif kind == "move":
            fields["project"] = project_id(args.project)
        for chat in args.chats:
            receipt = request(kind, id=chat, **fields)
            print(f"{kind} {chat} {receipt['state']}")


if __name__ == "__main__":
    sys.exit(main())
