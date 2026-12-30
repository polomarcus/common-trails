# Local testing — the trap-free guide

How to bring the stack up, run **every** test tier for real, rebuild the heatmap, and *see* it — without the silent traps that waste an afternoon. If a command here "passes" but you suspect it did nothing, check the **Traps** table at the bottom first.

## 1. One-time setup

```bash
touch frontend/public/heatmap-display.pmtiles   # fresh clone only — Trap #4
make up                        # build + start db + backend + frontend
# .env is optional — dev defaults (TEST_MODE=true, HEATMAP_K_ANONYMITY=1, …) come
# from docker-compose.yml. See docs/configuration.md.
curl -s localhost:8787/healthz # → {"status":"ok"}
```

Open **http://localhost:3787** (demo account seeded automatically).

## 2. Running tests — which tier, which command

| Tier | What it covers | Command | Needs |
|---|---|---|---|
| **Backend** | parsers, handlers, jobs, migrations: exactly what CI runs | `make test` | docker |
| **Backend timing** | only the `slow` tests (response times, drain throughput) | `make test-slow` | docker, a quiet machine |
| **Frontend unit** | Vitest: components + `lib/` modules (jsdom) | `cd frontend && npm run test` | node 22; a new test file must be listed in `frontend/vitest.config.ts`, or it never runs |
| **E2E** | real browser: home, /map layers, import, auth, i18n | `cd e2e && npx playwright test` | `make up` + a fresh `frontend` build |

- **`make test`** runs `scripts/test-backend.sh`: throwaway containers, 4 workers, a freshly migrated database for every test file. It never touches the dev stack, which may stay up.
- Some files only, or any other pytest option:
  ```bash
  scripts/test-backend.sh tests/test_archive_import_e2e.py -k strava
  ```
- `WORKERS=0` runs in one process (easier to read when a test hangs); `WORKERS=2` on a busy machine.
- A test never sees another file's data: create what it needs, and check that the result is not empty before comparing it.

## 3. Rebuild the heatmap + see it

The rendered heatmap is a **static PMTiles binary**: it is stale until you rebuild it and reload the browser.

Prod renders the **raw-trace** pipeline, the only one left in the code, so the dev backend builds the same thing as prod (the floor is `HEATMAP_MIN_USERS`, not `--min-uc`):

```bash
docker compose exec -T -e HEATMAP_MIN_USERS=1 \
    backend python -m app.jobs.build_pmtiles --output-dir /tmp
docker compose exec -T backend cat /tmp/heatmap-display.pmtiles > frontend/public/heatmap-display.pmtiles
# then hard-reload the browser (Cmd-Shift-R)
```

Write the host file **in place** (`cat … >`), never `docker compose cp` — see Trap #2. `make pmtiles` does the same two steps (it still passes `--min-uc ${HEATMAP_K_ANONYMITY}`, which is only stamped into `stats.json`), and also copies `stats.json` and the trace network (itineraries), which the local site serves at `/trace-network.bin`.

## 4. Lint before pushing

```bash
docker compose exec backend ruff check app tests   # Python
cd frontend && npx tsc --noEmit                     # TypeScript
```

## Traps (the silent ones that cost hours)

| # | Trap | Symptom | Fix |
|---|---|---|---|
| 1 | **Frontend serves a snapshot of `out/`** (not bind-mounted) | code/pmtiles change doesn't show | `docker compose up --build frontend -d` — `restart` keeps the OLD build |
| 2 | **PMTiles is a static binary** (bind-mounted by inode) | heatmap changes invisible after a data/code change, or after `docker compose cp` | rebuild it (§3) and write the host file in place (`cat … >`); the binary is NOT auto-refreshed |
| 3 | **PostGIS volume upgrade** | weird PG init errors | `docker compose down -v` to drop the old PG data volume |
| 4 | **`heatmap-display.pmtiles` is gitignored but bind-mounted** | on a fresh clone Docker creates a *directory* of that name; no heatmap, `make pmtiles` can't write | `docker compose down`, `rmdir` it, `touch frontend/public/heatmap-display.pmtiles`, then start again |
| 5 | **`docker-compose.override.yml`** (loaded automatically) empties every `ports:` list | containers are up but `localhost:8787` / `3787` / `5487` don't answer | `docker compose -f docker-compose.yml up --build -d` |

See also: [`development.md`](development.md), [`configuration.md`](configuration.md), [`ci.md`](ci.md) and [`CONTRIBUTING.md`](../CONTRIBUTING.md).
