"""The prod CD reaches GCP without a stored key, and keeps npm code away from it.

Static checks on .github/workflows/deploy-gcp.yml and on the script that sets up
the matching GCP access (run here in print-only mode with a ``gcloud`` stub).
"""

from __future__ import annotations

import os
import re
import shutil
import stat
import subprocess
from pathlib import Path

import pytest


def _find(rel: str) -> Path | None:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / rel
        if candidate.is_file():
            return candidate
    return None


_WORKFLOW = _find(".github/workflows/deploy-gcp.yml")
_SETUP = _find("scripts/setup-github-cd-access.sh")
_DEPLOY = _find("scripts/deploy-prod.sh")

needs_workflow = pytest.mark.skipif(_WORKFLOW is None, reason=".github not mounted here")
needs_setup = pytest.mark.skipif(
    _SETUP is None or shutil.which("bash") is None, reason="./scripts (or bash) not reachable here",
)


def _code(text: str) -> str:
    """The text without its comments."""
    return re.sub(r"(^|\s)#.*", "", text)


def _jobs() -> dict[str, str]:
    body = _code(_WORKFLOW.read_text(encoding="utf-8")).split("\njobs:\n", 1)[1]
    parts = re.split(r"^  ([\w-]+):\s*$", body, flags=re.M)[1:]
    return dict(zip(parts[::2], parts[1::2], strict=True))


@needs_workflow
def test_no_service_account_key_in_any_workflow():
    for wf in _WORKFLOW.parent.glob("*.yml"):
        code = _code(wf.read_text(encoding="utf-8"))
        assert "credentials_json" not in code, wf.name
        assert "GCP_SA_KEY" not in code, wf.name


@needs_workflow
def test_only_the_deploy_job_can_reach_gcp():
    jobs = _jobs()
    assert set(jobs) == {"frontend", "deploy"}
    assert "id-token: write" in jobs["deploy"]
    assert "id-token" not in jobs["frontend"]
    assert "secrets." not in jobs["frontend"]
    assert "google-github-actions" not in jobs["frontend"]
    header = _code(_WORKFLOW.read_text(encoding="utf-8")).split("\njobs:\n", 1)[0]
    assert "id-token" not in header, "a workflow-level grant would reach the npm job"


@needs_workflow
def test_npm_code_never_runs_in_the_deploy_job():
    jobs = _jobs()
    assert "npm ci" in jobs["frontend"]
    assert not re.search(r"\b(npm|npx|yarn|pnpm|setup-node)\b", jobs["deploy"])
    assert "type=gha" not in jobs["deploy"], "that cache is writable by the jobs running npm code"


def _setup_commands(tmp_path: Path) -> tuple[str, str]:
    """Print-only run on an empty project: (printed commands, gcloud calls)."""
    log = tmp_path / "calls.log"
    log.touch()
    stub = tmp_path / "gcloud"
    stub.write_text(f'#!/usr/bin/env bash\necho "$*" >> "{log}"\nexit 1\n', encoding="utf-8")
    stub.chmod(stub.stat().st_mode | stat.S_IEXEC)
    env = {**os.environ, "PATH": f"{tmp_path}{os.pathsep}{os.environ.get('PATH', '')}"}
    proc = subprocess.run(["bash", str(_SETUP)], env=env, capture_output=True, text=True, timeout=60)
    assert proc.returncode == 0, proc.stderr
    return proc.stdout.replace("\\", ""), log.read_text(encoding="utf-8")


@needs_setup
def test_setup_changes_nothing_without_apply(tmp_path):
    _, calls = _setup_commands(tmp_path)
    assert calls
    assert all(" describe " in f" {line} " for line in calls.splitlines()), calls


@needs_setup
def test_trust_is_limited_to_this_repo_workflow_and_main(tmp_path):
    out, _ = _setup_commands(tmp_path)
    condition = out.split("--attribute-condition=", 1)[1].split("\n", 1)[0]
    clauses = [c.strip() for c in condition.split("&&")]
    assert [c.split(" == ")[0] for c in clauses] == [
        "assertion.repository_id", "assertion.repository_owner_id", "assertion.ref", "assertion.workflow_ref",
    ]
    assert "'refs/heads/main'" in clauses[2]
    assert "/.github/workflows/deploy-gcp.yml@refs/heads/main'" in clauses[3]
    binding = next(line for line in out.splitlines() if "workloadIdentityUser" in line)
    assert binding.endswith("/.github/workflows/deploy-gcp.yml@refs/heads/main")


@needs_setup
def test_deploy_identity_gets_no_broad_role(tmp_path):
    out, _ = _setup_commands(tmp_path)
    project_roles = {
        re.search(r"--role=(\S+)", line).group(1)
        for line in out.splitlines() if "projects add-iam-policy-binding" in line
    }
    assert project_roles == {
        "roles/run.admin",
        "roles/serviceusage.serviceUsageConsumer",
        "projects/common-trails/roles/githubCdScheduler",
    }


@needs_setup
@needs_workflow
def test_workflow_script_and_deploy_agree_on_names(tmp_path):
    out, _ = _setup_commands(tmp_path)
    wf = _WORKFLOW.read_text(encoding="utf-8")
    account = re.search(r"CD_SERVICE_ACCOUNT: (\S+)", wf).group(1)
    pool, provider = re.search(r"workloadIdentityPools/(\S+)/providers/(\S+)", wf).groups()
    assert f"serviceAccount:{account}" in out
    assert f"providers create-oidc {provider} " in out
    assert f"--workload-identity-pool={pool} " in out
    deploy = _DEPLOY.read_text(encoding="utf-8")
    for sa in ("common-trails-api", "common-trails-jobs", "common-trails-tasks-invoker"):
        assert f'_SA="{sa}@' in deploy
        assert f"service-accounts add-iam-policy-binding {sa}@" in out
