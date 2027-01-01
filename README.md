<p align="center">
  <img src="frontend/public/app-icon-512.png" width="120" alt="Chemins Communs">
</p>

<h1 align="center">CHEMINS COMMUNS</h1>

<p align="center">
  <strong><em>Cartographier ensemble, pédaler librement.</em></strong><br>
  The open-source community cycling heatmap — import your rides, build a shared map of the
  paths people actually ride, and export it into the routing tool of your choice.
</p>

<p align="center">
  <a href="https://github.com/polomarcus/common-trails/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/polomarcus/common-trails/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="Code license" src="https://img.shields.io/badge/code-AGPL--3.0-blue.svg"></a>
  <a href="https://opendatacommons.org/licenses/odbl/"><img alt="Data license" src="https://img.shields.io/badge/data-ODbL%201.0-orange.svg"></a>
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-16-black?logo=next.js">
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-Python%203.13-009688?logo=fastapi">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-17%20%2B%20PostGIS-336791?logo=postgresql">
</p>

<p align="center">
  <a href="#-why">Why</a> ·
  <a href="#-what-it-does">Features</a> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#%EF%B8%8F-how-it-works">How it works</a> ·
  <a href="#-contributing">Contributing</a> ·
  <a href="docs/">Docs</a>
</p>

---

## 🌍 Why

Strava popularised the **heatmap** — a map that colours paths by how many cyclists actually
ride them — then locked it behind a subscription. The underlying signal, though, comes from
riders' own GPS traces.

**Chemins Communs rebuilds that heatmap as an open commons.** You import your own rides; they
enrich a shared, openly-licensed popularity map (ODbL 1.0); and you export the result — the
raw, precise traces — into whatever router you already trust (gpx.studio, BRouter,
GraphHopper…). The project's job is to be the **open heatmap and trace source**, not yet
another general-purpose routing engine: the drawing tool of the map only follows paths, and
turns, that somebody already took.

> **What we believe** — mapping is a commons · your traces are yours · the shared data is
> public, auditable and re-usable.
>
> **What we refuse** — scraping private APIs · importing proprietary heatmaps · sharing without
> explicit consent · opaque centralisation of community data.

---

## ✨ What it does

### 🔥 Community heatmap (raw traces, law of large numbers)
Every consented upload draws its precise GPS polyline onto a shared map. Where many riders
overlap, the line grows hot — the Strava-heatmap look, openly licensed. Rendered as static
[PMTiles](https://protomaps.com/) + a raster tile pyramid, from a public storage bucket.

### 📥 One-drop import
Drag GPX, FIT or TCX files, or a whole Strava/Garmin export (`.zip` or unzipped folder) onto a single dropzone — the
app routes small files through the direct path and big archives through a streaming,
GB-safe archive pipeline. Sport is classified automatically; out-of-scope activities
(indoor, virtual, swim…) are skipped rather than mis-mapped.

### 🔒 Privacy by construction
Only the files you **upload yourself** feed the community layer: uploading is the consent, and
the text is shown above the dropzone. No third-party account is connected. Trace **endpoints
are masked** (`TRACE_MASK_METERS`, 200 m) to protect home/work, and a per-cell **distinct-user
floor** (`HEATMAP_MIN_USERS`, K=1 during the beta: it hides nothing yet) can hide
sparsely-ridden pixels. The map and its ODbL files are public. What stays exposed is written
down in [`docs/privacy-model.md`](docs/privacy-model.md).

### ✏️ Draw a route
Tap a start and a finish on the map: up to three ways to go, made only of paths already
ridden or run in that sport, computed **in the browser** from a file published with the
heatmap. Move, add or remove a point without disturbing the rest; go in a straight line where
nobody went. GPX without an account, saved and shared by link with one.

### 🧭 Export to your router
Download the community heatmap (**PMTiles / GeoJSONL**), your own traces (**GeoJSON**) or the
routes you draw (**GPX**), or add the live heatmap as a **map overlay**: a MapLibre style for
gpx.studio, a standard raster XYZ tile URL for VisuGPX and other apps.

### 📊 Personal stats
Distance, elevation, activity count, per-sport breakdown and personal records for your own
history — computed from your activities, never from the shared layer.

> **Status.** The maintained product is the import → heatmap → draw / export loop above. Earlier
> experiments that shipped in git history — an in-browser WASM router and a GitHub-style
> route fork/PR model — are **retired/frozen** and not part of the current app.

---

## ⚡ Quick start

```bash
git clone https://github.com/polomarcus/common-trails.git
cd common-trails
make up
```

Then open **http://localhost:3787** — a demo account is seeded automatically:

| Email | Password |
|-------|----------|
| `admin@admin` | `admin` |

Backend: **http://localhost:8787** · Postgres: **localhost:5487**

> **Prerequisites**: Docker + Make. Node 22 only to develop the frontend outside Docker.
> `.env` is optional: the dev defaults (`TEST_MODE=true`, `HEATMAP_K_ANONYMITY=1`, …) come from
> `docker-compose.yml`. Full reference: [`docs/configuration.md`](docs/configuration.md).

---

## 🏗️ How it works

```mermaid
graph LR
    User["🚴 Rider"] -->|"GPX / FIT / TCX / .zip (consented)"| API["🚀 FastAPI<br/>Cloud Run"]
    API --> DB[("🐘 Cloud SQL<br/>Postgres 17 + PostGIS")]
    subgraph Jobs["Cloud Run Jobs"]
        Drain["ingest archive<br/>(streaming, GB-safe)"]
        Build["build_pmtiles<br/>mask endpoints · bin density<br/>· distinct-user floor → PMTiles + raster<br/>+ trace network"]
    end
    API -. triggers .-> Drain
    Drain --> DB
    Build --> DB
    Build --> Files[("☁️ Cloud Storage (public)<br/>PMTiles · raster tiles · trace network")]
    Browser["🌐 MapLibre map"] -->|"/tiles, relayed by the API"| Files
    Browser -->|routes · GPX · own traces| API
    style DB fill:#2d6a4f,color:#fff
    style Files fill:#2563eb,color:#fff
    style Build fill:#1a4731,color:#fff
    style Drain fill:#1a4731,color:#fff
```

Your uploaded activities stay **private**; only the consented, endpoint-masked traces
(filtered by the distinct-user floor) are published. The heatmap is built by streaming over consented activities
with **bounded memory** (peak RAM scales with occupied geography, not ride count), so it runs
on a small instance.

```
┌──────────────────────────────────────────────┐
│  PRIVATE — never published                     │
│  activities · saved routes · your raw uploads  │
└───────────────────────┬────────────────────────┘
   consent + endpoint masking + distinct-user floor
                        ▼
┌──────────────────────────────────────────────┐
│  COMMONS — Open Database Licence 1.0           │
│  the popularity heatmap · exports              │
└──────────────────────────────────────────────┘
```

> **Distinct-user floor.** `HEATMAP_MIN_USERS=1` shows every consented trace (used during the
> invited beta); set it to `2` to hide any pixel ridden by a single user before a wide public
> launch. This is a per-cell floor, not route-level anonymisation — see
> [`docs/privacy-model.md`](docs/privacy-model.md).

🔬 Deep dives live in [`docs/`](docs/README.md) — architecture, configuration, CI, runbooks.

---

## 🧪 Stack

| Layer | Tech |
|---|---|
| Frontend | Next.js 16 (static export) · TypeScript · MapLibre GL 6 · PMTiles |
| Backend | FastAPI · Python 3.13 · SQLAlchemy · Alembic |
| Database | PostgreSQL 17 · PostGIS 3.6 |
| Tests | pytest (backend) · Vitest (frontend) · Playwright (E2E) |
| Infra | GCP serverless — Cloud Run · Cloud SQL · Cloud Storage |

### Key configuration

| Variable | Dev (compose) | Prod | Purpose |
|---|---|---|---|
| `TEST_MODE` | `true` | `false` | Stubs all external calls |
| `HEATMAP_MIN_USERS` | unset → `1` | `1` | Per-cell distinct-user floor |
| `TRACE_MASK_METERS` | unset → `200` | `200` | Endpoint masking (extrémités masquées) |
| `JWT_EXPIRE_MINUTES` | `10080` (7 d) | unset → `129600` (90 d, code default) | Session lifetime |

Full list: [`docs/configuration.md`](docs/configuration.md).

---

## 🤝 Contributing

Contributions are welcome — a bug fix, a new region, better cartography, docs.

```bash
git checkout -b feat/<slug>        # never commit on main
# … change code …
scripts/test-backend.sh                        # backend
cd frontend && npm run build && npx tsc --noEmit  # frontend build + types
ruff check backend/                             # Python lint
git commit -s -m "feat: <what>"                 # -s = Developer Certificate of Origin
gh pr create --base main
```

House rules: **never push to `main`**, open a PR and **squash-merge**, and ship a
non-regression test with every bug fix (UI fixes get a Playwright spec or an explicit
manual-smoke note). Full workflow in [`CONTRIBUTING.md`](CONTRIBUTING.md); CI gates in
[`docs/ci.md`](docs/ci.md).

---

## 📜 Licence

Deliberate dual-license:

- **Source code** — [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)
- **Community data** (the heatmap, exports) — [Open Database Licence 1.0 (ODbL)](https://opendatacommons.org/licenses/odbl/),
  **dual-licensed**: also available under a separate **commercial licence** for uses that
  cannot meet ODbL's share-alike (e.g. folding the data into a closed, proprietary product).
  Contact: paul@epauler.fr. Contributors grant the project a non-exclusive right to offer
  their contributions under that commercial licence (contribution consent v5, 2026-09);
  the ODbL publication is unconditional and permanent — the data stays free for everyone
  who honours attribution + share-alike. Revenue funds the project's infrastructure.

**Why AGPL?** It closes the *SaaS loophole* of plain GPL: if anyone takes this code, modifies
it and runs it as an online service, they must publish their modifications under the same
licence. Contribute, fork, self-host, sell support — all allowed; run a closed modified SaaS —
not allowed. Same choice as Mastodon, Plausible, Grafana, Nextcloud.

**Why ODbL + commercial for the data?** The same share-alike-or-pay logic: anyone can use the
community heatmap — commercially included — as long as derived databases stay open under ODbL.
A closed platform that won't open up buys a licence instead of free-riding on the commons.
The point: industry giants don't get to use the community's data without an agreement.

Your personal activities stay **private**: only the files you upload yourself are published,
with their endpoints masked. By submitting a PR you agree your contribution is published under AGPL-3.0
(code) and, where it includes commons data, under ODbL-1.0 — materialised by a
`Signed-off-by` line (`git commit -s`, Developer Certificate of Origin). No CLA.

---

<p align="center">
  <sub>Construit en France · for the Cévennes, the Mercantour, the Alps, and every path we share.</sub>
</p>
