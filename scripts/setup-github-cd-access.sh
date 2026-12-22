#!/usr/bin/env bash
#
# setup-github-cd-access.sh — keyless access for the prod CD workflow.
#
# GitHub Actions gets a short-lived GCP token (Workload Identity Federation):
# no service-account key is created or stored anywhere. Google only accepts a
# token issued for THIS repository, for .github/workflows/deploy-gcp.yml, run
# from main. A fork, a pull request or another workflow is refused.
#
# The deploy identity gets exactly what scripts/deploy-prod.sh and the CD
# healthcheck use. If deploy-prod.sh starts managing a new resource, add the
# matching grant here and re-run the script.
#
# Run it BEFORE merging a workflow change that relies on it, and give IAM a few
# minutes. If it stops midway (a new account can take a moment to be visible),
# run it again.
#
# USAGE (as a project owner; idempotent — it only creates and adds)
#   scripts/setup-github-cd-access.sh            # print the commands, change nothing
#   scripts/setup-github-cd-access.sh --apply    # run them
#
# Extra gcloud flags (e.g. an account) can be passed through GCLOUD_FLAGS.

set -euo pipefail

APPLY=0
case "${1:-}" in
  "") ;;
  --apply) APPLY=1 ;;
  *) echo "usage: $0 [--apply]" >&2; exit 2 ;;
esac

PROJECT="common-trails"
PROJECT_NUMBER="301616827398"
REGION="europe-west1"

# Numeric ids: unlike names, they cannot be taken over after a rename.
GITHUB_REPO="polomarcus/common-trails"
GITHUB_REPO_ID="1330026138"
GITHUB_OWNER_ID="4059615"

POOL="github"
PROVIDER="deploy-prod"
CD_SA_NAME="github-cd"
CD_SA="${CD_SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
MEMBER="serviceAccount:${CD_SA}"

UPLOADS_BUCKET="${PROJECT}-common-trails-uploads-prod"
MY_HEATMAP_BUCKET="common-trails-my-heatmap-prod"
ARTEFACT_QUEUE="common-trails-artefact-rebuild-prod"
TASKS_INVOKER_SA="common-trails-tasks-invoker@${PROJECT}.iam.gserviceaccount.com"

WORKFLOW_REF="${GITHUB_REPO}/.github/workflows/deploy-gcp.yml@refs/heads/main"
CONDITION="assertion.repository_id == '${GITHUB_REPO_ID}'"
CONDITION+=" && assertion.repository_owner_id == '${GITHUB_OWNER_ID}'"
CONDITION+=" && assertion.ref == 'refs/heads/main'"
CONDITION+=" && assertion.workflow_ref == '${WORKFLOW_REF}'"

gc() {  # every call is pinned to the project
  # shellcheck disable=SC2086
  gcloud "$@" --project="$PROJECT" ${GCLOUD_FLAGS:-}
}
run() {
  printf '+ gcloud'; printf ' %q' "$@"; printf '\n'
  [[ "$APPLY" == "1" ]] || return 0
  gc "$@" >/dev/null
}
exists() { gc "$@" >/dev/null 2>&1; }

custom_role() {  # $1 = role id, $2 = title, $3 = permissions
  if exists iam roles describe "$1"; then
    run iam roles update "$1" --permissions="$3" --quiet
  else
    run iam roles create "$1" --title="$2" --permissions="$3" --stage=GA
  fi
}

echo "── 1. Token exchange API"
run services enable sts.googleapis.com iamcredentials.googleapis.com

echo "── 2. Deploy identity (no key)"
exists iam service-accounts describe "$CD_SA" ||
  run iam service-accounts create "$CD_SA_NAME" --display-name="GitHub CD (keyless)"

echo "── 3. GitHub → GCP trust, limited to the deploy workflow on main"
exists iam workload-identity-pools describe "$POOL" --location=global ||
  run iam workload-identity-pools create "$POOL" --location=global --display-name="GitHub Actions"
provider_flags=(
  --location=global --workload-identity-pool="$POOL"
  --issuer-uri="https://token.actions.githubusercontent.com"
  --attribute-mapping="google.subject=assertion.sub,attribute.workflow_ref=assertion.workflow_ref"
  --attribute-condition="$CONDITION"
)
if exists iam workload-identity-pools providers describe "$PROVIDER" --location=global --workload-identity-pool="$POOL"; then
  run iam workload-identity-pools providers update-oidc "$PROVIDER" "${provider_flags[@]}"
else
  run iam workload-identity-pools providers create-oidc "$PROVIDER" "${provider_flags[@]}"
fi
run iam service-accounts add-iam-policy-binding "$CD_SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL}/attribute.workflow_ref/${WORKFLOW_REF}"

echo "── 4. Custom roles (no predefined role is this narrow)"
custom_role githubCdBucketConfig "GitHub CD: bucket settings" \
  "storage.buckets.get,storage.buckets.getIamPolicy,storage.buckets.update"
custom_role githubCdBucketAccess "GitHub CD: bucket access policy" \
  "storage.buckets.setIamPolicy"
custom_role githubCdScheduler "GitHub CD: update scheduler jobs" \
  "cloudscheduler.jobs.get,cloudscheduler.jobs.fullView,cloudscheduler.jobs.update,cloudscheduler.locations.get,cloudscheduler.locations.list"

echo "── 5. Project-level roles"
for role in \
  roles/run.admin \
  roles/serviceusage.serviceUsageConsumer \
  "projects/${PROJECT}/roles/githubCdScheduler"
do
  run projects add-iam-policy-binding "$PROJECT" --member="$MEMBER" --role="$role" --condition=None
done

echo "── 6. Roles on single resources"
run artifacts repositories add-iam-policy-binding "$PROJECT" --location="$REGION" \
  --member="$MEMBER" --role=roles/artifactregistry.writer
# Deploy as the runtime identities only (never the default compute account).
for sa in common-trails-api common-trails-jobs common-trails-tasks-invoker; do
  run iam service-accounts add-iam-policy-binding "${sa}@${PROJECT}.iam.gserviceaccount.com" \
    --member="$MEMBER" --role=roles/iam.serviceAccountUser
done
run iam service-accounts add-iam-policy-binding "$TASKS_INVOKER_SA" \
  --member="$MEMBER" --role=roles/iam.serviceAccountViewer
run tasks queues add-iam-policy-binding "$ARTEFACT_QUEUE" --location="$REGION" \
  --member="$MEMBER" --role=roles/cloudtasks.queueAdmin
for bucket in "$UPLOADS_BUCKET" "$MY_HEATMAP_BUCKET"; do
  run storage buckets add-iam-policy-binding "gs://${bucket}" \
    --member="$MEMBER" --role="projects/${PROJECT}/roles/githubCdBucketConfig"
done
run storage buckets add-iam-policy-binding "gs://${MY_HEATMAP_BUCKET}" \
  --member="$MEMBER" --role="projects/${PROJECT}/roles/githubCdBucketAccess"

if [[ "$APPLY" == "1" ]]; then
  echo "Done. IAM changes can take a few minutes to apply."
else
  echo "Nothing was changed. Re-run with --apply to run these commands."
fi
