# Use the CHEMINS COMMUNS community heatmap in your app

**For:** GPX Studio, OruxMaps, Locus Map, Gaia GPS, Alpine Quest, QGIS,
or any other mapping / route-planning tool whose users would benefit
from a community-cycling heat layer alongside their base map.

**License:** [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/).
Free to use commercially, **attribution required**, derived datasets
must stay under ODbL.

**Attribution string** (copy verbatim, link required):

> © [CHEMINS COMMUNS](https://chemins-communs.fr) contributors — ODbL 1.0

---

## Why this exists

CHEMINS COMMUNS users opt in to share their rides; the consented traces are
published with their endpoints masked (`TRACE_MASK_METERS`, 200 m) and a
per-cell distinct-user floor (`HEATMAP_MIN_USERS`, **K = 1 during the beta** —
solo traces are visible), under ODbL. See [`privacy-model.md`](privacy-model.md). The result is a
heat layer of where cyclists actually ride — useful in road, gravel,
MTB and off-road planning workflows.

We **don't** offer a proprietary API, gated tiers, or rate limits. The
data is yours under ODbL. If GPX Studio (or any other tool) wants to
ship this as a toggleable layer in their app, this page is the
integration recipe.

## Overlay ("calque") — the easy path (gpx.studio / VisuGPX)

The heatmap can be added to any map tool as a custom overlay layer via **one
URL** — no download, no GPX import. Step-by-step for riders:
<https://chemins-communs.fr/calque>.

`<calque>` is one of:

- `bike` — **every cycling sport in one overlay** (road + gravel + MTB +
  off-road). The default: a route planner adds one layer, not three.
- `road`, `gravel`, `mtb`, `offroad` (= gravel + MTB + unspecified off-road),
  `running` — one sport each.

There is no cycling + running blend. In `bike`, popularity is still counted per
sport: a track shared by road and gravel riders shows the busier of the two,
not the sum.

Both forms draw the site's own look: thin lines, one hue, pale pink = rare →
burgundy = frequent (the ramps of `frontend/lib/community-heatmap-layers.ts`,
mirrored in `backend/app/services/heatmap_raster.py`; a test keeps them equal).

**MapLibre style** — vector lines, sharp at every zoom (gpx.studio, MapLibre):

```
https://chemins-communs.fr/tiles/calque/<calque>/style.json
```

One `line` layer over a vector source
(`https://chemins-communs.fr/tiles/calque/vector/{z}/{x}/{y}.pbf`, read out of
the published PMTiles), filtered to the calque's sports. No background layer.

**Raster XYZ template** — for tools that only take PNG tiles (VisuGPX, Leaflet,
OpenLayers, OsmAnd, Locus):

```
https://chemins-communs.fr/tiles/raster-<calque>/{z}/{x}/{y}.png
```

Transparent 256px PNGs, `access-control-allow-origin: *`. Zoom 6–14 are
pre-rendered files (a tile nobody rode is a 404); zoom 15–20 are drawn on
request from the z15 vector tile, with the same renderer (an empty one is a
transparent tile). So a tool with no "max zoom" setting keeps showing the
overlay when zooming in, and none needs to be set.

**TileJSON** of the pre-rendered pyramid (QGIS):

```
https://chemins-communs.fr/tiles/raster-<calque>/tiles.json
```

- **gpx.studio** → *Settings* → *Map layers...* → *Custom layers* → paste the
  **style.json** URL in *URL(s)*, layer type **Overlay**, *Create layer*. (The
  PNG template works too, as a raster overlay.)
- **VisuGPX** → *Cartes* icon → cog → *Cartes supplémentaires* → one line
  `Chemins Communs;<PNG template>`.
- **Leaflet:** `L.tileLayer('https://chemins-communs.fr/tiles/raster-bike/{z}/{x}/{y}.png', {maxZoom: 20, attribution: '© CHEMINS COMMUNS — ODbL 1.0'}).addTo(map)`
- **MapLibre:** fetch the style and add its source + layer to your map.

Attribution (ODbL) is required — the string above.

### What the calques cost (measured 2026-12-22)

On the published corpus (90,645 line features), tiles a trace actually crosses:

| calque | z6–12 | z13 | z14 | total z6–14 |
|---|---:|---:|---:|---:|
| `bike` | 7,135 | 10,008 | 23,262 | 40,405 |
| `road` | 6,567 | 8,968 | 20,440 | 35,975 |
| `offroad` | 1,828 | 2,540 | 6,195 | 10,563 |
| `mtb` | 1,476 | 1,700 | 3,661 | 6,837 |
| `running` | 787 | 583 | 1,248 | 2,618 |
| `gravel` | 123 | 123 | 252 | 498 |

About 97,000 pre-rendered tiles of ~1.6 KB (≈ 160 MB in the bucket). The tile
count roughly doubles per zoom level (lines, not areas) — z15 alone would add
~125,000 more (measured) and z16 about twice that again, which is why those
zooms are drawn on request instead. A
tile is rendered in ~3 ms (2x supersampled, 64-colour palette PNG); the build
rasterises on 2 threads, and a tile whose bytes are already in the bucket is
not uploaded again. Knobs: `HEATMAP_RASTER_PER_SPORT_MAX_ZOOM` (default 14),
`HEATMAP_RASTER_RENDER_WORKERS` (default 2), `HEATMAP_RASTER_UPLOAD_WORKERS`
(default 16).

What the web service computes (`backend/app/api/calque_tiles.py`, one instance):
a vector tile is one byte-range read of the PMTiles, like the site's own map;
a z15+ raster tile adds a decode + draw of a small z15 vector tile (tens of
ms), cached one hour by the client. The heavy low-zoom raster tiles never go
through it.

## Discovery endpoint — start here

A single HTTPS GET returns the current export inventory:

```bash
curl https://chemins-communs.fr/export/heatmap
```

```json
{
  "license": "ODbL-1.0",
  "license_url": "https://opendatacommons.org/licenses/odbl/1-0/",
  "attribution": "© CHEMINS COMMUNS contributors — ODbL 1.0",
  "k_anonymity": 1,
  "generated_at": "2026-12-30T10:00:00+00:00",
  "formats": [
    {
      "format": "pmtiles",
      "mime": "application/vnd.pmtiles",
      "url": "https://chemins-communs.fr/tiles/heatmap-display.pmtiles",
      "size_bytes": 200000000,
      "pinned_url": "https://chemins-communs.fr/tiles/heatmap-display-v494544-a1b2c3d4.pmtiles",
      "version": "v494544-a1b2c3d4",
      "captured_at": "2026-12-26T11:00:00+00:00",
      "pointer_url": "https://storage.googleapis.com/common-trails-heatmap-prod/heatmap-display.json",
      "note": "All sports, full region. Use with MapLibre / pmtiles.js."
    },
    {
      "format": "raster",
      "mime": "image/png",
      "url": "https://chemins-communs.fr/tiles/raster-bike/tiles.json",
      "template": "https://chemins-communs.fr/tiles/raster-bike/{z}/{x}/{y}.png",
      "minzoom": 6,
      "maxzoom": 14,
      "style": "https://chemins-communs.fr/tiles/calque/bike/style.json",
      "styles": { "bike": "https://chemins-communs.fr/tiles/calque/bike/style.json", "road": "…" },
      "sports": {
        "bike": "https://chemins-communs.fr/tiles/raster-bike/{z}/{x}/{y}.png",
        "road": "https://chemins-communs.fr/tiles/raster-road/{z}/{x}/{y}.png",
        "gravel": "https://chemins-communs.fr/tiles/raster-gravel/{z}/{x}/{y}.png",
        "mtb": "https://chemins-communs.fr/tiles/raster-mtb/{z}/{x}/{y}.png",
        "running": "https://chemins-communs.fr/tiles/raster-running/{z}/{x}/{y}.png",
        "offroad": "https://chemins-communs.fr/tiles/raster-offroad/{z}/{x}/{y}.png"
      },
      "note": "Pre-rendered raster XYZ tile pyramids (the 'calques'): ..."
    },
    {
      "format": "geojsonl",
      "mime": "application/geo+json",
      "url": "https://chemins-communs.fr/tiles/heatmap-display.geojsonl.gz",
      "note": "Full-region newline-delimited GeoJSON (gzipped), ... Static pre-built artifact. QGIS / ogr2ogr."
    }
  ]
}
```

To know whether the data changed, compare `version` or `captured_at` of the
`pmtiles` entry; `generated_at` is only the time of the answer.

On the site, the export window asks to accept the ODbL licence before giving the two
file links; the same terms apply to anyone who fetches them directly.

**The downloads are pre-computed static files.** There is no per-request bbox
query, no async job — a rebuild (event-driven, after new contributions) is the
single source of truth, so a deleted trace propagates out on the next build.
Every `url` is public (no auth, `access-control-allow-origin: *`) and served
from `https://chemins-communs.fr/tiles/`, which relays the public bucket (large
downloads answer a 302 to the storage object). The paths listed under
[Stability](#stability--change-policy) don't change; for anything else, **fetch the
discovery endpoint at integration time rather than hard-coding a path** — it is
readable from any origin
(the snippet in Recipe 1 below does this).

The two file downloads also have stable redirect endpoints that 302 to the file under
`https://chemins-communs.fr/tiles/`, convenient for `curl -L`:

- `GET /export/heatmap.pmtiles` → the PMTiles archive.
- `GET /export/heatmap.geojsonl` → the gzipped national GeoJSONL.

## Recipe 1 — MapLibre GL (recommended for browser apps including GPX Studio)

PMTiles is the right choice if your app already uses MapLibre or
MapboxGL. Add this protocol + layer once, and the heatmap renders
on top of your existing base map.

```html
<script src="https://unpkg.com/pmtiles@3/dist/pmtiles.js"></script>
<script type="module">
  import maplibregl from 'https://esm.run/maplibre-gl';

  const protocol = new pmtiles.Protocol();
  maplibregl.addProtocol('pmtiles', protocol.tile);

  const map = new maplibregl.Map({
    container: 'map',
    style: 'https://demotiles.maplibre.org/style.json',   // your base map
    center: [3.876, 43.611],
    zoom: 10,
  });

  // Fetch the canonical PMTiles URL from the discovery endpoint — that
  // way you follow the source of truth even if the underlying storage
  // path changes.
  const discovery = await fetch('https://chemins-communs.fr/export/heatmap').then(r => r.json());
  const pmtilesUrl = discovery.formats.find(f => f.format === 'pmtiles').url;

  map.on('load', () => {
    map.addSource('cc-heatmap', {
      type: 'vector',
      url: `pmtiles://${pmtilesUrl}`,
      attribution: '© <a href="https://chemins-communs.fr">CHEMINS COMMUNS</a> contributors — ODbL 1.0',
    });

    map.addLayer({
      id: 'cc-heat-lines',
      type: 'line',
      source: 'cc-heatmap',
      'source-layer': 'trails',                          // see "Source layers" below
      paint: {
        'line-color': [
          'interpolate', ['linear'], ['get', 'heat_score'],
          0.0, '#3a0f5e',                                // dark plum
          0.5, '#e6398b',                                // hot pink
          1.0, '#ff8a3a',                                // orange
        ],
        'line-width': [
          'interpolate', ['linear'], ['zoom'],
          8,  0.5,
          14, 2.5,
        ],
        'line-opacity': 0.85,
      },
    });
  });
</script>
```

**Source layers** in our PMTiles archive:

- `trails` — the main heat lines (LineString) with attributes:
  - `heat_score` (0.0–1.0) — normalized popularity (log scale of the passes, each rider counting for at most 5); use this for colour
  - `user_count` — distinct riders at a typical point of the line (≥ `HEATMAP_MIN_USERS`, currently 1)
  - `pass_count` — rides at a typical point of the line (a median, not the busiest spot)
  - `sport` — `road` / `gravel` / `mtb` / `offroad` (off-road, type unknown) / `running`
  - `forward_count` / `backward_count` / `oneway_score` — direction of travel, for `gravel` and `mtb` only
  - `highway_type` — always empty, kept for compatibility
- `heat_points` — points every ~20 m along the lines, for a density layer: `w` (weight) and `sport` only.

Each line is a piece of one ride (endpoints masked), not an OSM way: a busy road
is a bundle of near-parallel lines. At low zooms tippecanoe merges or drops some of
them, keeping the highest counts.

Note: there is **no `surface`** attribute in the PMTiles, and no OSM tag to
replace it. Use the sport as a coarse proxy.

Filter client-side via MapLibre expressions, e.g.
`['==', ['get', 'sport'], 'gravel']` or, for everything off-road,
`['in', ['get', 'sport'], ['literal', ['mtb', 'offroad', 'gravel']]]`.

## Recipe 2 — static GeoJSONL for offline apps + analysis tools (QGIS, Python, R)

The whole heatmap is published as a **single gzipped
newline-delimited GeoJSON** file (`.geojsonl.gz`) — one `LineString` Feature
per line of the file, each a masked piece of one ride. Download the whole thing once; no bbox, no query
params, no per-request build.

```bash
curl -L -o cc-heatmap.geojsonl.gz https://chemins-communs.fr/export/heatmap.geojsonl
gunzip cc-heatmap.geojsonl.gz          # → cc-heatmap.geojsonl
```

Each line is a standalone GeoJSON Feature:

```json
{"type":"Feature","geometry":{"type":"LineString","coordinates":[[3.87,43.61],…]},"properties":{"sport":"gravel","user_count":4,"pass_count":11,"forward_count":9,"backward_count":2,"heat_score":0.62,"oneway_score":0.64,"highway_type":""}}
```

Use cases:
- **QGIS / GDAL** — `ogr2ogr cc-heatmap.gpkg cc-heatmap.geojsonl` to convert to
  any vector format, then filter by `sport` / `user_count` and run
  `ST_Length` aggregations or joins against your own network.
- **Python** — read line-by-line (bounded memory) and filter to your area of
  interest client-side.
- **Offline / mobile** — most apps that consume MBTiles can ingest a GeoJSON /
  GeoJSONL source, or convert it locally with `tippecanoe` /
  `ogr2ogr -f MBTILES`.

Same attribute schema as the PMTiles `trails` layer (see Recipe 1). The same
distinct-user floor (`HEATMAP_MIN_USERS`, currently 1) and endpoint masking are
already applied.

## Versioning — pin a specific snapshot

The mutable `heatmap-display.pmtiles` URL always serves the latest
snapshot, refreshed on every rebuild (event-driven). For reproducible
downstream pipelines, the `pmtiles` entry of the discovery payload also exposes an
**immutable** versioned path:

```bash
GET /export/heatmap            # discovery
# in formats[], the "pmtiles" entry has:
{
  "pinned_url": "https://chemins-communs.fr/tiles/heatmap-display-v{H}-{sha8}.pmtiles",
  "version": "v494544-a1b2c3d4",
  "captured_at": "2026-12-26T11:00:00+00:00"
}
```

The pinned URL is served with `Cache-Control: public, max-age=31536000, immutable`,
but **pinned snapshots are not retained**: each successful build prunes the
older ones (so a deleted trace does not survive in an old snapshot). A pinned
URL is stable only until the next build — if you need byte-for-byte
reproducibility, **download the file and host your own copy**. Use the mutable
URL (or follow the pointer `heatmap-display.json`) for the "current heatmap"
toggle.

## Privacy, ODbL

- **Distinct-user floor `HEATMAP_MIN_USERS` = 1** during the beta (2 planned
  before a public launch): individual traces are visible, minus their masked
  endpoints. It is a per-cell floor, not route-level anonymisation — do not
  present the data as anonymised.
- **Strava's proprietary global heatmap is NOT a source.** Scraping or
  importing the public Strava heatmap is forbidden by Strava's TOS and
  we don't do it. Only files a user deliberately uploads with consent
  (`source = 'manual_upload'`: loose GPX/FIT/TCX or their own Strava/Garmin
  archive export) feed the community layer. Rides once synced through the
  Strava API stay personal-only and never reach the public map.
- **ODbL "share-alike"**: if you build a derived dataset (e.g. filter the
  heatmap by intersection with your own track database, then publish
  the result), the derivative must also be ODbL. Using the heatmap as a
  *display layer* in your app does NOT trigger share-alike — that's
  "produced work", which only needs attribution.
- **Attribution placement**: a visible attribution in the map UI's
  attribution control is sufficient. The string above is the canonical form.

## Stability + change policy

- The export surface is the PMTiles, the raster calques
  (`raster-<calque>/tiles.json` + `{z}/{x}/{y}.png`), their MapLibre styles
  (`calque/<calque>/style.json`) and the national GeoJSONL. There is no
  on-demand / async build endpoint.
- The discovery JSON schema is additive-only — we add fields, never
  remove or rename.
- The PMTiles URL is stable: `heatmap-display.pmtiles` (mutable, latest)
  and `heatmap-display-v{H}-{sha8}.pmtiles` (immutable, pinned snapshot).
- The `trails` source-layer / GeoJSONL attribute schema is stable. New
  attribute fields may be added; existing ones won't be renamed or repurposed.
- The redirect endpoints `/export/heatmap.pmtiles` and
  `/export/heatmap.geojsonl` are stable.

If you're shipping this in a real product and want a heads-up before
breaking changes (we don't plan any, but…), open an issue at
[github.com/polomarcus/common-trails](https://github.com/polomarcus/common-trails)
or email Paul directly (see the repo's `README.md`).

## Partnership / outreach

If you maintain a route-planning app and want to add CHEMINS COMMUNS as
a toggleable layer, we'd love to hear from you — open an issue or a PR
on your side referencing this doc, and we'll help with whatever
integration questions come up (palette tuning, attribution wording,
specific MapLibre style snippets, etc.).

**The community heatmap exists because riders share their data. The
more apps integrate it, the more value the community gets back from
that share.** That's the whole point.

---

*Last updated: 2026-12-30. For implementation details (PMTiles build
pipeline, GCS bucket setup, ODbL boundary cases), see
[`docs/archive/heatmap-export-prd.md`](archive/heatmap-export-prd.md) (historical) and
[`docs/heatmap-pipeline.md`](heatmap-pipeline.md).*
