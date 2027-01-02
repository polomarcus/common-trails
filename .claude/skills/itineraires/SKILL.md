---
name: itineraires
description: 'Route drawing and route management brain for Common Trails — « Tracer un itinéraire » (/map?tracer=…), proposals on the trace network, edits, elevation / surface / GPX, « Mes itinéraires », share by link, the /routes API. Use for ANY work or question on drawing, editing, saving, sharing or exporting a route, on `frontend/lib/planner/`, `trace_network.py`, or "why does it draw a straight line there / why this way". For the heatmap build itself, load the `heatmap` skill.'
---

# Itineraries — the brain

Read the code before trusting this file (written 2026-12-30 with PR #157). If they
disagree, the code wins — then fix this skill.

## In five lines

- The rider puts points on `/map?tracer=1`; the browser proposes up to 3 ways that only
  use paths **someone already rode in the same sport**. No routing server, no OSM graph.
- The paths come from one file, the **trace network**, built with the heatmap and
  announced by its pointer (`network_url`). No network = no « Tracer » button.
- Where nobody went: a dashed **straight line**, said as such. The rider can also ask for
  straight lines (« Suivre les traces » off).
- An edit **never moves the rest of the line**. This is the promise of the tool.
- The server stores routes (`/routes`, private by default) and computes nothing.

## Decisions (Paul's, keep them)

- Proposals only on ridden paths. Say « déjà parcourus », **never « sûr »**: the floor is
  one contributor, and joining two traces can be new (it goes from one to the other only
  where somebody turned).
- Up to three proposals, once, when a leg of ≥ 1.5 km is created. Not on every edit.
- Straight lines as the way out when the tool is wrong, not a cleverer algorithm.
- Mostly Hérault and Gard today; other regions come with contributors. Don't fill the
  holes with another source.
- Not gpx.studio: no segments, no styles, no multi-file. « Ouvrir dans gpx.studio » exists.
- Phone first, no account needed to draw or to download the GPX.
- Asked for later, not done: loop by distance, ranking by share of unpaved, duration.

## The trace network (build side)

`services/trace_network.py` (fusion) + `trace_network_file.py` (format) +
`jobs/build_trace_network.py` (own process, never raises: the heatmap publishes without it).
- Input = the masked, gated runs the map draws. Nothing more is published than on the map;
  ride and contributor ranks never leave the build.
- A node every 20 m; two passes < 12 m apart with the same axis (25°) are one path. A
  **link exists only if somebody went from one node to the other**: a bridge, the two legs
  of a hairpin, or both sides of a GPS hole (> 300 m) are not connected.
- Sports: `route` = road, `offroad` = gravel + mtb + offroad, `running`. Passes are capped
  per contributor, and each direction of travel is recorded (bikes only). The panel has four
  (`lib/planner/sports.ts`): gravel and MTB, one or both (`bikes`), share `offroad`. They only
  change the heatmaps shown, the sport saved (both = `offroad`) and the type in the GPX.
- The constants were tuned on real rides kept aside: **change one only with a new
  measurement**. The bench used real traces, so it is not in the repo.
- Changing the fusion or the format → `cd backend && python -m scripts.make_trace_network_fixture`
  (a test fails until the committed fixture is up to date). Format change → bump `v` on both
  sides (`network-format.ts` refuses an unknown version).

## The editor (`frontend/lib/planner/`)

| File | Role |
|---|---|
| `network-format.ts`, `network-store.ts` | reads the file by HTTP ranges: index, then the z11 tiles around the trip |
| `network-graph.ts` | graph of ONE sport, cost of a metre, search. Rules per sport in `RULES` |
| `routing.ts` | `proposeLegs` (different ways), `moveBetween` / `mergeLegs` (local edits) |
| `service.ts`, `planner.worker.ts`, `client.ts` | questions to the worker; a failure is an answer, never an exception |
| `plan.ts` | the plan: points + one leg between two points. Pure functions, new plan each time |
| `session.ts` | order of edits, undo/redo, whose drawing it is (`route` / `copiedFrom`) |
| `draft.ts`, `saved-routes.ts` | draft in this browser; load and save through the API |
| `map-view.ts` | MapLibre: lines, markers, tap / drag / pull |
| `elevation.ts`, `surface.ts`, `route-facts.ts` | climb (IGN), ground (OpenStreetMap tiles), profile |
| `components/planner/`, `hooks/usePlannerSession.ts` | panel, device help, wiring |

- **Local edits**: moving a point redraws at most 1 km on each side + 4 × the length of
  the gesture (`LOOSE_M`, `LOOSE_PER_M`). A point put on the line changes nothing.
- Edits are **queued** (`session.edit`): each runs on the result of the previous one; undo
  during a search cancels that search.
- One leg ≤ 100 km (`MAX_LEG_KM`), else `too-far`: put a point in between.
- **Road or track?** The file does not know the ground, and rides without a precise sport
  count as road. So a path that gravel and MTB riders use as much, or twice as much, costs a
  road bike more, and the other way round (`othersToo`, `othersMore` in `RULES`). They also
  ride good roads: when keeping off their paths is over 1.2 × longer, the way found without
  that rule comes first (`MAX_AVOIDING`). Measured on 72 trips between towns of Hérault and
  Gard: first proposal off tarmac 8.4 % → 5.1 % on a road bike, 19 % → 26 % in gravel / MTB,
  for 1 to 2 % more distance. Tracks remain among the 2nd and 3rd ways: the panel shows
  their share in orange from 15 %.
- **Notices about the last leg** (`onLast` in the session): `no-trace` first, else `long-way`
  when every way proposed is over 1.7 × the crow's way, on a leg ≥ 1.5 km. On a road bike or
  running they offer « Essayer en Gravel / VTT »: `redoLast` draws that leg again and the
  sport changes, said on screen (`sportBefore`: on a phone the sport is under « Détails »).
  One undo takes back both. Nobody there either (`neither`): nothing changes.
- **Closing, saving, sharing and the GPX never scroll away**: `PlannerPanel` is a fixed head,
  a body (`planner-body`, which scrolls) and a fixed foot. What a button of the foot opens
  (name, sign-in, link, error) goes in `.planner-question`, above its button on screen and
  after it in the page. On a phone a question hides the body, until the rider goes on drawing
  (`answering`). « Détails » folds the rest there. With room (901 × 481 px, or 641 × 600), the head and body are a card, and the
  figures, profile and foot a bar along the bottom (`planner-dock`, height `--dock`). `useKeyboardInset` lifts the panel above the
  keyboard of a phone. A new line in the body: measure it at 1280 × 720 in both languages.
- **Address = key of the draft** (`drawingKey`): `?tracer=1` new, `?tracer=<id>` my route,
  `?tracer=copy-<id>` a copy. `readKey` looks under both keys, then loads the route. A tab
  only deletes a draft it wrote or read itself (`seen` in `draft.ts`).
- The build deletes old network files: on failure the page reads the pointer again and
  restarts the worker once (`usePlannerSession`).
- A worker obeys the CSP of **its own response**: `_SCRIPT_CSP` in `app/main.py`.

Outside services, called from the browser (keep `app/privacy` true when this changes):
IGN altimetry (5 requests/s per IP, 5 000 points, POST, France only, `-99999` = unknown, never
0) and OpenFreeMap z14 tiles. `shared-queue.ts` shares and paces the requests. The drawing
works without either of them.

## Saving, copying, sharing (`backend/app/api/routes.py`)

- `owner_id` is **null for everyone but the owner**. Never compare it to a user id without
  checking it first: signed out, `null === null` made a friend's route look like mine.
- `PUT` sends `based_on` = the `revision` the editor started from → **412** when the trace
  changed elsewhere; **403** when it belongs to another account. Both turn the drawing into
  a private copy; nothing is overwritten, nothing is a dead end.
- The row lock (`_refuse_if_changed`) is taken last and rolled back at once on refusal. Any
  wait inside an `async` handler with a sync session blocks the whole API.
- `PUT` never sends the visibility: sharing stopped in another tab must not start again.
- Trace changed → `current_geometry` everywhere (page, GPX, fork), derived columns cleared.
- Sharing = `unlisted`; the link shows the whole line, ends included, and the panel says so.
  A stopped link answers a readable 404 page.
- Limits per account: 500 routes, 5 MB. Deleted routes come back for 30 days.
- « Mes itinéraires » = `app/me/routes/page.tsx` + `lib/my-routes.ts`.

## Tests

- `map-draw-route.test.tsx`: the real page, a fake map, a fake API. **The fake API must act
  like the real one** (owner hidden, 403, 412): a kinder fake hid a blocking bug.
- `planner-*.test.ts`: engine, file, session, elevation, surface. Invented networks:
  `helpers/trace-network.ts`.
- `e2e/tests/draw-route.spec.ts`: worker, canvas, real mouse, real API, two devices, a friend
  without an account. MapLibre also hears a press on a marker: test drags with a real mouse.
  `draw-route-touch.spec.ts`: the same with a finger. `my-routes.spec.ts`: the list.
- Backend: `test_trace_network*.py`, `test_route_editing.py`, `test_route_write_limits.py`.
- `make pmtiles` also writes the local network file.

## Known limits (2026-12-30)

- Points are placed and moved with a mouse or a finger, not with the keyboard.
- A route renamed in « Mes itinéraires » while open in the editor gets its old name back at
  the next save (`name` is always sent, `revision` covers the trace only).
- A network file that cannot be read is only reported after the second point.
- No climb outside France. Running has few traces: most trips between towns get none, and
  `planner.hint.startRunning` says so. Take that text away once it is no longer true.
- Never tried on a real phone, watch or bike computer.

## Diagnostics

- **"Straight line, but the heatmap shows a path"**: other sport? · one-way passes only? ·
  the two traces cross but nobody turned there · hole > 300 m · ride imported after the last
  build · trace within 200 m of its start or end (masked).
- **"No « Tracer » button"**: no `network_url` in
  `https://chemins-communs.fr/tiles/heatmap-display.json` → build log `trace network: …`.
- **"No climb"**: IGN down, or abroad.
