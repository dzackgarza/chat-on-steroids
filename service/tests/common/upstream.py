import json
import re
import ssl
import sys
import threading
import time
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

answers = Path(sys.argv[1])
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(sys.argv[2], sys.argv[3])
gate = threading.Lock()
served: Counter[str] = Counter()
messages: dict[str, str] = {}
composer = b"""<!doctype html><div contenteditable="true"></div><script>
document.querySelector("div").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  fetch("/backend-api/f/conversation", {
    method: "POST",
    headers: { Authorization: "Bearer page" },
    body: JSON.stringify({
      action: "next",
      model: "auto",
      history_and_training_disabled: location.search === "?temporary-chat=true",
      parent_message_id: "client-created-root",
      history_and_training_disabled: location.search.includes("temporary-chat=true"),
      messages: [{ id: "page", author: { role: "user" }, content: { content_type: "text", parts: ["ok"] } }],
    }),
  });
});
</script>"""


class Upstream(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_CONNECT(self) -> None:
        self.send_response(200)
        self.end_headers()
        self.connection = context.wrap_socket(self.connection, server_side=True)
        self.rfile = self.connection.makefile("rb")
        self.wfile = self.connection.makefile("wb", 0)

    def whole(self, status: int, kind: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def chunk(self, data: bytes) -> None:
        self.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")

    def stream(self, events: list[str | dict[str, str]], conduit: str | None) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        if conduit:
            self.send_header("x-conduit-token", conduit)
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        for event in events:
            match event:
                case {"wait": name}:
                    while not (answers / name).exists():
                        time.sleep(0.01)
                case {"hex": data}:
                    self.chunk(b"data: " + bytes.fromhex(data) + b"\n\n")
                case {"cut": _}:
                    self.close_connection = True
                    self.connection.shutdown(2)
                    return
                case _:
                    self.chunk(f"data: {event}\n\n".encode())
        self.wfile.write(b"0\r\n\r\n")

    def answer(self, sent: dict) -> None:
        path = self.path.split("?")[0].removeprefix("/backend-api/")
        name = path.removeprefix("conversation/").replace("/", "-")
        with gate:
            served[name] += 1
            numbered = answers / f"{name}.{served[name]}"
            chosen = numbered if numbered.exists() else answers / name
            answer = json.loads(chosen.read_text()) if chosen.exists() else {"status": 404, "body": {"detail": "absent"}}
            chat = sent.get("conversation_id") or answer.get("chat") or path.split("/")[1:2]
            chat = chat[0] if isinstance(chat, list) and chat else str(chat)
            if path == "f/conversation" and sent["messages"]:
                messages[chat] = sent["messages"][0]["id"]
            entry = {
                "path": path,
                "query": self.path.partition("?")[2],
                "body": sent,
                "authorized": "authorization" in self.headers,
                "conduit": self.headers.get("x-conduit-token"),
                "preparing": any(answers.parent.glob("tmp/cos-*")),
            }
            with (answers / "requests").open("a") as log:
                log.write(json.dumps(entry) + "\n")
        text = json.dumps(answer).replace("OUTGOING", messages.get(chat, "OUTGOING"))
        if self.command == "GET" and "Mozilla" not in self.headers.get("user-agent", ""):
            text = re.sub(r"## (\d+)\.", r"## \1\\\\.", text)
        answer = json.loads(text)
        if "lines" in answer:
            self.whole(200, "text/event-stream", "".join(json.dumps(line) + "\n" for line in answer["lines"]).encode())
        elif "hex" in answer:
            self.whole(200, "application/octet-stream", bytes.fromhex(answer["hex"]))
        elif "events" in answer:
            self.stream(answer["events"], answer.get("conduit"))
        else:
            self.whole(answer["status"], "application/json", json.dumps(answer["body"]).encode())

    def do_GET(self) -> None:
        if self.path.startswith("/backend-api/"):
            self.answer({})
        else:
            unsigned = (answers / "unsigned").exists()
            page = composer.replace(b'Authorization: "Bearer page"', b"") if unsigned else composer
            self.whole(200, "text/html", page)

    def do_DELETE(self) -> None:
        self.answer({})

    def do_PUT(self) -> None:
        sent = self.rfile.read(int(self.headers["Content-Length"])).decode()
        names = ["content-type", "x-ms-blob-type", "x-ms-blob-content-type", "authorization", "cookie"]
        entry = {"path": self.path, "body": sent, "headers": {name: self.headers.get(name) for name in names}}
        with (answers / "requests").open("a") as log:
            log.write(json.dumps(entry) + "\n")
        refused = answers / "store"
        self.whole(json.loads(refused.read_text())["status"] if refused.exists() else 201, "text/plain", b"")

    def do_POST(self) -> None:
        sent = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.answer(sent)


server = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
server.daemon_threads = True
threading.Thread(target=server.serve_forever, daemon=True).start()
print(server.server_port, flush=True)
sys.stdin.read()
