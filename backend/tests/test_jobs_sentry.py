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
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from sentry_sdk.envelope import Envelope

BACKEND = Path(__file__).resolve().parents[1]
JOBS = sorted(p.stem for p in (BACKEND / "app" / "jobs").glob("*.py") if '__name__ == "__main__"' in p.read_text())


def test_every_job_reports_its_crash(tmp_path) -> None:
    received: dict[str, list[dict]] = {job: [] for job in JOBS}

    class FakeSentry(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers["Content-Length"]))
            if self.headers.get("Content-Encoding") == "gzip":
                body = gzip.decompress(body)
            job = JOBS[int(self.path.split("/")[2]) - 1]  # /api/<project>/envelope/
            received[job] += [i.payload.json for i in Envelope.deserialize(body).items if i.type == "event"]
            self.send_response(200)
            self.end_headers()

        def log_message(self, *args) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), FakeSentry)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        runs = {}
        for project, job in enumerate(JOBS, start=1):
            (tmp_path / job).mkdir()
            runs[job] = subprocess.Popen(
                [sys.executable, "-m", f"app.jobs.{job}",
                 *(["--output-dir", str(tmp_path / job)] if job == "build_pmtiles" else [])],
                cwd=BACKEND, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                env={**os.environ, "SENTRY_DSN": f"http://key@127.0.0.1:{server.server_port}/{project}",
                     "DATABASE_URL": "postgresql://nobody@127.0.0.1:1/none", "HEATMAP_EXPORT_ISOLATED": "false"},
            )
        logs = {job: run.communicate(timeout=100)[0] for job, run in runs.items()}
    finally:
        server.shutdown()

    assert len(JOBS) >= 4
    for job in JOBS:
        crash = [e for e in received[job] if e.get("exception")]
        assert crash, f"{job} told Sentry nothing:\n{logs[job][-2000:]}"
        assert crash[0]["exception"]["values"][-1]["type"] == "OperationalError"
        frames = [f for value in crash[0]["exception"]["values"] for f in value["stacktrace"]["frames"]]
        assert not [f for f in frames if "vars" in f], f"{job} sends local variables"
