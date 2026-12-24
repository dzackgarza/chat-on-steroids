import json, os, subprocess, tempfile, time
log = os.path.join(tempfile.mkdtemp(), "log")
env = dict(os.environ, SPECIMEN_LOG=log)
specimen = subprocess.Popen(["powershell.exe", "-NoProfile", "-STA", "-File", ".github/probe/specimen.ps1"], stdin=subprocess.DEVNULL, env=env)
helper = subprocess.Popen(["powershell.exe", "-NoProfile", "-NonInteractive", "-File", "src/main/computer/helper.ps1"],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", creationflags=0x08000000)
def ask(**request):
    helper.stdin.write(json.dumps(request) + "\n"); helper.stdin.flush()
    reply = json.loads(helper.stdout.readline())
    print(request.get("op"), json.dumps(reply)[:500], flush=True)
    return reply
window = None
for _ in range(60):
    found = [w for w in ask(op="windows").get("windows", []) if w["title"] == "Specimen probe"]
    if found: window = found[0]["id"]; break
    time.sleep(0.5)
for _ in range(1):
    ui = ask(op="find_ui", id=window, query="", role="")
    if any(e["role"] == "Edit" for e in ui["elements"]): break
    time.sleep(0.25)
edits = [e for e in ui["elements"] if e["role"] == "Edit"]
click = {"type": "click_ui", "window": window, "snapshotId": ui["snapshotId"], "runtimeKey": edits[0]["runtimeKey"]} if edits else {"type": "click", "x": 420, "y": 161, "button": "left"}
press = lambda *k: {"type": "keypress", "keys": list(k)}
ask(op="act", actions=[click, {"type": "type", "text": "typed text"}])
time.sleep(0.5)
def copy(name, *before):
    print("==", name, flush=True)
    for request in before: ask(**request)
    ask(op="act", actions=[click, press("home"), press("shift", "end"), press("ctrl", "c")])
    for pause in (0.3, 1.5):
        time.sleep(pause)
        started = time.time()
        ask(op="read_clipboard")
        print(f"read after {time.time() - started:.2f} s", flush=True)
copy("no write before")
copy("again")
copy("after a write", dict(op="write_clipboard", text="before"))
copy("after the write once more")
print("== log"); print(open(log, encoding="utf-8").read())
specimen.kill(); helper.kill()
# clipboard
