"""Every job of ``app/jobs`` reports its crash to Sentry, through the same filter as
the web app. Each one really runs, as Cloud Run starts it, with a database that does
not answer and a local server in the place of Sentry.
"""
from __future__ import annotations

import gzip
import os
import subprocess
import sys
import threading
from collections import defaultdict
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from sentry_sdk.envelope import Envelope

from app.jobs.build_trace_network import try_build_network_file

BACKEND = Path(__file__).resolve().parents[1]
JOBS = sorted(p.stem for p in (BACKEND / "app" / "jobs").glob("*.py") if '__name__ == "__main__"' in p.read_text())


class FakeSentry:
    """Keeps the errors received, by Sentry project number."""

    def __init__(self) -> None:
        self.errors: dict[int, list[dict]] = defaultdict(list)
        errors = self.errors

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                body = self.rfile.read(int(self.headers["Content-Length"]))
                if self.headers.get("Content-Encoding") == "gzip":
                    body = gzip.decompress(body)
                project = int(self.path.split("/")[2])  # /api/<project>/envelope/
                errors[project] += [i.payload.json for i in Envelope.deserialize(body).items if i.type == "event"]
                self.send_response(200)
                self.end_headers()

            def log_message(self, *args) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)

    def dsn(self, project: int) -> str:
        return f"http://key@127.0.0.1:{self.server.server_port}/{project}"

    def crashes(self, project: int) -> list[str]:
        """The type of each exception received."""
        return [e["exception"]["values"][-1]["type"] for e in self.errors[project] if e.get("exception")]


@pytest.fixture
def sentry() -> Iterator[FakeSentry]:
    fake = FakeSentry()
    threading.Thread(target=fake.server.serve_forever, daemon=True).start()
    yield fake
    fake.server.shutdown()


def test_every_job_reports_its_crash(tmp_path, sentry: FakeSentry) -> None:
    runs = {}
    for project, job in enumerate(JOBS, start=1):
        (tmp_path / job).mkdir()
        runs[project] = subprocess.Popen(
            [sys.executable, "-m", f"app.jobs.{job}",
             *(["--output-dir", str(tmp_path / job)] if job == "build_pmtiles" else [])],
            cwd=BACKEND, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
            # The export in its own process, as in production: there, the parent only
            # knows that it stopped.
            env={**os.environ, "SENTRY_DSN": sentry.dsn(project), "HEATMAP_EXPORT_ISOLATED": "true",
                 "DATABASE_URL": "postgresql://nobody@127.0.0.1:1/none"},
        )
    logs = {project: run.communicate(timeout=100)[0] for project, run in runs.items()}

    assert len(JOBS) >= 4
    for project, job in enumerate(JOBS, start=1):
        assert "OperationalError" in sentry.crashes(project), (
            f"{job} did not tell Sentry why: {sentry.crashes(project)}\n{logs[project][-2000:]}")
        frames = [f for e in sentry.errors[project] if e.get("exception")
                  for value in e["exception"]["values"] for f in (value.get("stacktrace") or {}).get("frames", [])]
        assert frames and not [f for f in frames if "vars" in f], f"{job} sends local variables"


def test_the_trace_network_process_reports_its_crash(tmp_path, sentry: FakeSentry, monkeypatch) -> None:
    monkeypatch.setenv("SENTRY_DSN", sentry.dsn(1))
    runs_file = tmp_path / "x.runs"
    runs_file.write_bytes(b"not a runs file")
    assert try_build_network_file(str(runs_file), str(tmp_path / "out.bin"), isolated=True) is None
    assert len(sentry.crashes(1)) == 1
