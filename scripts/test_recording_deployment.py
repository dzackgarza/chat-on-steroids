import json
import os
import secrets
import socket
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROLES = "operator", "sink", "producer"


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Deployment(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.address = f"127.0.0.1:{free_port()}"
        self.keys = {role: secrets.token_hex(16) for role in ROLES}
        postgres = self.home / "pg"
        self.run_ok("initdb", "-D", str(postgres), "--auth=peer", "--encoding=UTF8", "--no-locale")
        self.spawn("postgres", "-D", str(postgres), "-h", "", "-k", str(self.home))
        self.wait(lambda: self.run_in("pg_isready", "-h", str(self.home)).returncode == 0)
        self.run_ok("createdb", "-h", str(self.home), "recording")
        self.environment = os.environ | {
            "PGHOST": str(self.home),
            "COS_BROKER_LISTEN": self.address,
            "COS_BROKER_STORE": str(self.home / "js"),
        } | {f"COS_{role.upper()}_PASSWORD": key for role, key in self.keys.items()}
        self.spawn("nats-server", "-c", str(ROOT / "service/recording/deploy/broker.conf"))
        self.wait(lambda: self.nats("operator", "account", "info").returncode == 0)
        self.environment["NATS_URL"] = self.url("operator")
        self.run_ok("just", "--justfile", str(ROOT / "justfile"), "_deploy-recording-store")
        del self.environment["NATS_URL"]

    def run_in(self, *command: str, text: str | None = None) -> subprocess.CompletedProcess[str]:
        environment = getattr(self, "environment", os.environ)
        return subprocess.run(command, input=text, capture_output=True, text=True, env=environment, timeout=20)

    def run_ok(self, *command: str) -> str:
        done = self.run_in(*command)
        self.assertEqual(done.returncode, 0, done.stderr + done.stdout)
        return done.stdout

    def spawn(self, *command: str, **extra: str) -> None:
        environment = getattr(self, "environment", dict(os.environ)) | extra
        process = subprocess.Popen(command, env=environment, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(process.wait)
        self.addCleanup(process.terminate)

    def wait(self, reached) -> None:
        deadline = time.monotonic() + 10
        while not reached():
            self.assertLess(time.monotonic(), deadline, "not reached in 10 seconds")
            time.sleep(0.1)

    def url(self, role: str) -> str:
        return f"nats://{role}:{self.keys[role]}@{self.address}"

    def nats(self, role: str, *command: str) -> subprocess.CompletedProcess[str]:
        return self.run_in("nats", "--no-context", "--server", self.url(role), "--timeout", "1s", *command)

    def database(self, role: str) -> str:
        return f"host={self.home} dbname=recording options='-c role=recording_{role}'"

    def query(self, role: str, statement: str) -> subprocess.CompletedProcess[str]:
        return self.run_in("psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-d", self.database(role), "-c", statement)

    def pending(self) -> int:
        info = self.nats("operator", "stream", "info", "COS_RECORDING", "-j")
        return json.loads(info.stdout)["state"]["messages"]

    def test_each_role_has_only_its_own_rights(self) -> None:
        event = {
            "namespace": "test", "id": secrets.token_hex(16), "occurred_us": time.time_ns() // 1000,
            "source": "mcp", "tool": "exec_command", "workstream": "deployment", "status": "ok",
            "duration_ms": 1, "final": True, "evidence": [], "assets": [],
            "args": {"cmd": "echo marker"}, "result": {"content": [{"type": "text", "text": "marker"}]},
        }
        accepted = self.nats("producer", "request", "cos.recording", json.dumps(event), "--raw")
        self.assertEqual(json.loads(accepted.stdout)["stream"], "COS_RECORDING", accepted.stderr)
        self.assertEqual(self.pending(), 1)
        consumer = "$JS.API.CONSUMER.INFO.COS_RECORDING.sink"
        state = json.loads(self.nats("producer", "request", consumer, "", "--raw").stdout)
        self.assertEqual(state["num_pending"], 1)

        taken = "$JS.API.CONSUMER.MSG.NEXT.COS_RECORDING.sink"
        purge = "$JS.API.STREAM.PURGE.COS_RECORDING"
        remove = "$JS.API.STREAM.DELETE.COS_RECORDING"
        for role, subjects in (("producer", (taken, purge, remove)), ("sink", ("cos.recording", purge, remove))):
            for subject in subjects:
                with self.subTest(role=role, subject=subject):
                    refused = self.nats(role, "request", subject, "", "--raw")
                    self.assertIn("Permissions Violation", refused.stderr + refused.stdout)
            with self.subTest(role=role, subscribe=True):
                refused = self.nats(role, "subscribe", "cos.recording", "--count", "1")
                self.assertIn("Permissions Violation", refused.stderr + refused.stdout)
        self.assertEqual(self.pending(), 1)

        self.spawn(
            "bento", "-c", str(ROOT / "service/recording/sink.yaml"),
            COS_NATS_URL=self.url("sink"), COS_DATABASE_URL=self.database("sink"),
        )
        self.wait(lambda: self.pending() == 0)
        read = "SELECT workstream, events FROM recording_summaries"
        self.assertEqual(self.query("reader", read).stdout, "deployment|1\n")
        search = "SELECT recording_text(recording_clean(args), recording_clean(result)) LIKE '%marker%' FROM recording_events"
        self.assertEqual(self.query("reader", search).stdout, "t\n")

        refused = {
            "sink": (read, "DELETE FROM recording_events", "SELECT recording_remove('test', '{}', '{}')"),
            "reader": (
                "INSERT INTO recording_deliveries SELECT * FROM recording_deliveries",
                "UPDATE recording_events SET tool = 'other'",
                "SELECT recording_apply('{}', '{}', '{}', '[]')",
            ),
        }
        for role, statements in refused.items():
            for statement in statements:
                with self.subTest(role=role, statement=statement):
                    self.assertIn("permission denied", self.query(role, statement).stderr)
        remove = """SELECT recording_remove('test', array_agg(session_id), '{}') FROM recording_sessions"""
        self.assertEqual(self.query("reader", remove).stdout, "1\n")
        self.assertEqual(self.query("reader", read).stdout, "")


if __name__ == "__main__":
    unittest.main()
