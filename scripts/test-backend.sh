#!/usr/bin/env bash
# Backend tests in THROWAWAY containers — the one recipe, for a laptop and for CI.
#
#   scripts/test-backend.sh                               what CI runs
#   scripts/test-backend.sh tests/test_routes.py -k list  any pytest args
#   WORKERS=0 scripts/test-backend.sh tests/test_x.py     one process (debugging)
#   WORKERS=0 scripts/test-backend.sh -m slow             the timing tests, alone
#
# Isolation: a docker network created --internal (no internet, no host port), its
# own PostGIS kept in memory, the working tree mounted read-only. The shared dev
# stack (8787/3787/5487) is never touched; everything is removed on exit.
# Speed: pytest-xdist; every test file gets a fresh database (backend/tests/conftest.py).
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORKERS="${WORKERS:-4}"
P="ct-test-$$-$RANDOM"
# Same image as scripts/e2e-import-real.sh, rebuilt when a dependency changes.
DEPS_HASH="$(cat "$REPO/backend/pyproject.toml" "$REPO/backend/uv.lock" "$REPO/backend/Dockerfile" | shasum -a 256 | cut -c1-12)"
IMAGE="${BACKEND_IMAGE:-ct-e2e-import-backend:$DEPS_HASH}"

cleanup() {
  docker rm -f "$P-db" "$P-run" >/dev/null 2>&1 || true
  docker network rm "$P-net" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "▸ building $IMAGE (once per dependency change)…"
  docker build -q -t "$IMAGE" "$REPO/backend" >/dev/null
fi

docker network create --internal "$P-net" >/dev/null
# Nothing to keep: no disk, no fsync.
docker run -d --name "$P-db" --network "$P-net" --network-alias db \
  --platform linux/amd64 --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_DB=common_trails -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres \
  postgis/postgis:17-3.6-alpine -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null
# Over TCP: during its setup the image runs a first server on the socket only.
ready=0
for _ in $(seq 1 120); do
  if docker exec "$P-db" pg_isready -h 127.0.0.1 -U postgres -q 2>/dev/null; then ready=1; break; fi
  sleep 0.5
done
if [[ $ready == 0 ]]; then
  echo "✗ the test database did not start:" >&2
  docker logs --tail 40 "$P-db" >&2
  exit 1
fi

# /scripts, /.github, /frontend/lib, /e2e/fixtures: read by the deploy and heatmap contract tests.
docker run --rm --name "$P-run" --network "$P-net" \
  -e DATABASE_URL=postgresql://postgres:postgres@db:5432/common_trails \
  -e TEST_MODE=true -e PYTHONDONTWRITEBYTECODE=1 -e CI="${CI:-}" -e WORKERS="$WORKERS" \
  -v "$REPO/backend:/app:ro" -v "$REPO/scripts:/scripts:ro" \
  -v "$REPO/.github:/.github:ro" -v "$REPO/frontend/lib:/frontend/lib:ro" \
  -v "$REPO/e2e/fixtures:/e2e/fixtures:ro" \
  -w /app "$IMAGE" sh -c '
    if [ "$WORKERS" = 0 ]; then
      log=$(alembic upgrade head 2>&1) || { echo "$log"; exit 1; }
    fi
    # A later -m in the arguments replaces this one.
    exec python -m pytest -q --tb=short -rs --durations=10 -p no:cacheprovider \
      -m "not slow" -n "$WORKERS" --dist loadfile "$@"
  ' sh "$@"
