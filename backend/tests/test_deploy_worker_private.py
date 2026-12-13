"""The worker Cloud Run service is PRIVATE (deploy-prod.sh + CD healthcheck).

The worker only runs Cloud Tasks handlers (/internal/*), but it used to be
deployed --allow-unauthenticated: the whole API was reachable on its public
run.app URL, and the /internal routes were guarded by the app-layer OIDC check
alone. Now Cloud Run's own IAM refuses any caller without roles/run.invoker:
the tasks-invoker SA (Cloud Tasks) and the deployer (CD healthcheck).

Like test_deploy_schedulers_contract.py, these tests EXECUTE the real script
with a recording ``gcloud`` stub on PATH. The stub keeps state: the worker's
IAM policy contains ``allUsers`` until the script removes it (prod today).
"""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
from pathlib import Path

import pytest

_SEP = "@@CALL@@"
_WORKER = "common-trails-worker-prod"
_WEB = "common-trails-api-prod"
_WORKER_URL = "https://common-trails-worker-prod-301616827398.europe-west1.run.app"
_HANDLERS = (
    f"{_WORKER_URL}/internal/artefacts/rebuild",
    f"{_WORKER_URL}/internal/my-heatmap/rebuild",
)
_TASKS_INVOKER = "serviceAccount:common-trails-tasks-invoker@common-trails.iam.gserviceaccount.com"


def _find(rel: str) -> Path | None:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / rel
        if candidate.is_file():
            return candidate
    return None


_DEPLOY_SH = _find("scripts/deploy-prod.sh")

pytestmark = pytest.mark.skipif(
    _DEPLOY_SH is None or shutil.which("bash") is None,
    reason="scripts/deploy-prod.sh (or bash) not reachable here (mount ./scripts to run)",
)


def _run_deploy(tmp: Path, *, removal_works: bool) -> tuple[subprocess.CompletedProcess, list[list[str]]]:
    log = tmp / "gcloud.log"
    removed = tmp / "allusers-removed"
    stub = tmp / "gcloud"
    remove_line = f'touch "{removed}"' if removal_works else ":"
    stub.write_text(
        "#!/usr/bin/env bash\n"
        f'{{ echo "{_SEP}"; for a in "$@"; do printf "%s\\n" "$a"; done; }} >> "{log}"\n'
        'case "$*" in *public_access_prevention*) echo enforced ;; esac\n'
        # The worker's live policy: public until the script removes allUsers.
        f'case "$*" in *"services get-iam-policy {_WORKER}"*)\n'
        f'  if [ -e "{removed}" ]; then echo \'{{"bindings": []}}\';\n'
        '  else echo \'{"bindings": [{"role": "roles/run.invoker", "members": ["allUsers"]}]}\'; fi ;;\n'
        "esac\n"
        f'case "$*" in *"services remove-iam-policy-binding {_WORKER}"*) {remove_line} ;; esac\n'
        "exit 0\n",
        encoding="utf-8",
    )
    stub.chmod(stub.stat().st_mode | stat.S_IEXEC)
    env = {
        **os.environ,
        "PATH": f"{tmp}{os.pathsep}{os.environ.get('PATH', '')}",
        "DEPLOY_YES": "1",
        "MY_HEATMAP_FILES_ENABLED": "true",
    }
    proc = subprocess.run(
        ["bash", str(_DEPLOY_SH), "test-tag"], env=env, capture_output=True, text=True, timeout=60,
    )
    calls = [chunk.rstrip("\n").split("\n") for chunk in log.read_text(encoding="utf-8").split(f"{_SEP}\n")[1:]]
    return proc, calls


@pytest.fixture(scope="module")
def deploy(tmp_path_factory):
    proc, calls = _run_deploy(tmp_path_factory.mktemp("deploy-ok"), removal_works=True)
    assert proc.returncode == 0, f"deploy-prod.sh failed:\n{proc.stdout}\n{proc.stderr}"
    return calls


def _flag(call: list[str], name: str) -> str | None:
    for arg in call:
        if arg.startswith(f"--{name}="):
            return arg.split("=", 1)[1]
    return None


def _index(calls, prefix: list[str]) -> int:
    for i, c in enumerate(calls):
        if c[: len(prefix)] == prefix:
            return i
    raise AssertionError(f"no call starting with {prefix}")


def test_worker_is_deployed_private_with_the_handler_audiences(deploy):
    worker = deploy[_index(deploy, ["run", "deploy", _WORKER])]
    assert "--no-allow-unauthenticated" in worker
    assert "--allow-unauthenticated" not in worker
    # Cloud Tasks signs for the FULL handler URL: declared as custom audiences.
    assert set((_flag(worker, "set-custom-audiences") or "").split(",")) == set(_HANDLERS)


def test_web_stays_public(deploy):
    web = deploy[_index(deploy, ["run", "deploy", _WEB])]
    assert "--allow-unauthenticated" in web
    assert "--no-allow-unauthenticated" not in web
    assert _flag(web, "set-custom-audiences") is None


def test_audiences_are_the_urls_the_tasks_are_signed_for(deploy):
    """The custom audiences and INTERNAL_*_HANDLER_URL (the token audience the
    app enqueues with and verifies) come from the same variables."""
    sh = _DEPLOY_SH.read_text(encoding="utf-8")
    assert 'INTERNAL_ARTEFACT_HANDLER_URL: "${INTERNAL_ARTEFACT_HANDLER_URL}"' in sh
    assert 'INTERNAL_MY_HEATMAP_HANDLER_URL: "${INTERNAL_MY_HEATMAP_HANDLER_URL}"' in sh
    job_env = [c for c in deploy if c[:3] == ["run", "jobs", "update"] and "INTERNAL_MY_HEATMAP_HANDLER_URL=" in (_flag(c, "update-env-vars") or "")]
    assert job_env, "the ingesting jobs enqueue my-heatmap tasks too"
    for c in job_env:
        assert f"INTERNAL_MY_HEATMAP_HANDLER_URL={_HANDLERS[1]}" in _flag(c, "update-env-vars")


def test_tasks_invoker_is_granted_before_the_worker_goes_private(deploy):
    grant = _index(deploy, ["run", "services", "add-iam-policy-binding", _WORKER])
    call = deploy[grant]
    assert _flag(call, "member") == _TASKS_INVOKER
    assert _flag(call, "role") == "roles/run.invoker"
    assert grant < _index(deploy, ["run", "deploy", _WORKER]), "no window where tasks are refused"


def test_a_leftover_public_invoker_is_removed(deploy):
    remove = _index(deploy, ["run", "services", "remove-iam-policy-binding", _WORKER])
    assert _flag(deploy[remove], "member") == "allUsers"
    assert _flag(deploy[remove], "role") == "roles/run.invoker"
    assert remove > _index(deploy, ["run", "deploy", _WORKER])


def test_deploy_fails_if_the_worker_stays_public(tmp_path):
    proc, _calls = _run_deploy(tmp_path, removal_works=False)
    assert proc.returncode != 0
    assert "still publicly invokable" in proc.stderr


_WORKFLOW = _find(".github/workflows/deploy-gcp.yml")


@pytest.mark.skipif(_WORKFLOW is None, reason=".github not mounted here")
def test_cd_worker_healthcheck_authenticates_and_requires_privacy():
    wf = _WORKFLOW.read_text(encoding="utf-8")
    step = wf.split("name: Post-deploy healthcheck (worker)", 1)[1].split("- name:", 1)[0]
    assert 'gcloud auth print-identity-token --audiences="$WORKER_URL"' in step
    assert '-H "Authorization: Bearer $token"' in step
    assert '"$anon" != "403"' in step, "an anonymous request must be refused"
    assert f"WORKER_URL: {_WORKER_URL}" in step
