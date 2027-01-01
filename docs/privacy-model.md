# Privacy model — Common Trails / Chemins Communs

**Status: definitive decision doc.** Records what the community heatmap
collects, what it publishes, how individuals are protected, the exposures that
remain, and the concrete posture chosen for the private-beta launch.

Companion docs: [`archive/raw-trace-cutover-runbook.md`](archive/raw-trace-cutover-runbook.md)
(the staged flip to the raw-trace display — executed, archived) and
[`gdpr-deletion-runbook.md`](gdpr-deletion-runbook.md) (account deletion).

Decided by Paul (2026-07): *raw precise traces + endpoint masking + a tunable
distinct-user gate*, replacing the earlier "aggregate + K-anonymise" model. This
doc reflects that decision honestly, including where it is weaker than
K-anonymity.

---

## 1. What we collect

| Data | Purpose | Visibility |
|---|---|---|
| **GPS traces** (GPX / FIT / TCX, or a Strava / Garmin / Komoot export archive) | the user's personal map + the community popularity map | the stored trace is private; the masked geometry of eligible traces is published (see §3) |
| **Activity metadata** (name, sport, date, distance, elevation, moving time) | personal stats + sport classification | private (the sport is published with the masked trace) |
| **Saved itineraries** (`routes`: the drawn line, its name, its sport) | "Mes itinéraires" | private until the owner shares the link. The line is stored and shared **in full, start and finish included**: endpoint masking (§4) does not apply. Whoever has the link sees the line and can download the GPX, and the share panel says so. `/routes` hides the owner's id |
| **Email address** | passwordless magic-link login, import recaps, and three reminders (the archive one the user asks for, one if they never uploaded, one a year to re-export). The unsubscribe link is in the reminders and stops those three only; login links and import recaps still go out | private, never published, never sold |
| **Login requests** (`magic_link_tokens`: email + IP address) | login and its rate limits | private. The daily job deletes them a day after they expire (15 minutes), except the first one used per account and address, kept without its IP address until the account is deleted: it proves the address was confirmed (`backend/app/services/retention.py`) |
| **Technical logs** (IP, user-agent) | server operation / abuse defence | server logs, retained 30 days |

A drawing in progress is kept in the browser only (`localStorage`), and cleared
when the user logs out.

We do **not** run advertising, behavioural profiling, third-party analytics
cookies, or data resale. The only cookie is the auth JWT.

**Outside services.** Emails go through Resend; backend errors go to Sentry, with
email addresses, coordinates, file names and database values stripped
(`backend/app/sentry_scrub.py`). The browser itself calls the map services listed on
the privacy page. Two of them receive more than the area on screen: IGN gets the
positions of the drawn itinerary and of the proposed ways, to return the altitudes,
and Photon gets what is typed in the place search.

## 2. Legal basis

- **Consent** (GDPR Art. 6(1)(a)) for contributing traces to the public map.
  **There is no checkbox: uploading is the consent act.** The consent text is
  shown above the dropzone (`frontend/components/ContributionDropzone.tsx`), and
  the same text is stored in `contribution_consents` with each upload
  (version-stamped — currently `contribution-2026-09-v5`,
  `frontend/lib/strava-archive-consent.ts`). An upload without a consent record
  stays personal, but both upload paths of the site always send one: the interface
  offers no way to import a trace for oneself only. v5 also carries the
  non-exclusive grant allowing the project to offer contributions under a
  commercial licence alongside ODbL; v1–v4 were ODbL-only.
  - A GPX dropped *on the map* (`frontend/app/map/page.tsx`) shows that same text
    above its button, and records exactly what it shows. **Before that fix (end of
    December 2026) it recorded the text without showing it**: for those older uploads
    the record does not prove what the user read, and nothing in the row tells them
    apart from the others.
- **Contract / legitimate interest** for running the account itself (login,
  showing the user their own traces).
- The published community dataset is released under the **ODbL 1.0** open
  licence — reusable and downloadable by anyone, share-alike.

## 3. What is published (and what is NOT)

The community popularity map is built **only** from traces that meet all four
conditions of `community_eligible_conditions` (`backend/app/services/provenance.py`):

- `source = 'manual_upload'` — a file the user uploaded themselves (loose
  GPX/FIT/TCX, or their own export archive);
- `contribute_heatmap = true` — set only when the upload carries consent;
- a date (`activity_date`) — a file without one may be a planned route, not a ride;
- a geometry.

**Excluded from publication, by construction:** the traces once pulled through
the **Strava API** (`source = 'strava_api'` — that sync no longer exists, the old
rows stay in the user's *personal* view) and the legacy traces with
`source = NULL`.

This gate is enforced **in code, at read time**, by the only build path
(`backend/app/services/raw_trace_display.py`).

**The files published**, all public, all built from the already masked traces:
the display tiles (`heatmap-display*.pmtiles`), the raster calques (`raster*/`),
the open-data exports (`heatmap-display*.geojsonl.gz`), the figures shown on the
site (contributor count included), and the **trace network**
(`trace-network-v….bin`): the paths already ridden, as a graph that "Tracer"
follows. The network carries positions, links and a rounded popularity level per
sport group, never an activity or a person, and applies the same
`HEATMAP_MIN_USERS` gate.

## 4. The protections

Two independent mechanisms, both always applicable to the published map:

1. **Endpoint masking (always on, radial — `backend/app/services/trace_privacy.py`).** Every point lying within
   `TRACE_MASK_METERS` (**default 200 m**) of an activity's physical start *or*
   end is removed — anywhere in the trace, so a loop that swings back past the
   house mid-ride is masked there too. "Start" and "end" are *zones*, not a
   single point. Recorded fixes are grouped into distinct positions (fixes
   within 30 m of each other, e.g. the rider waiting at the door, or a long
   run of stale fixes). The zone always holds the first 3 distinct positions,
   then more (10 at most) while it spans ≤ 100 m along the track. A 200 m disc is centred
   on every zone fix, and everything before the start zone's last fix (after
   the end zone's first fix) is dropped. This covers a stale first fix far
   from home, even a long run of them. Masking runs on the raw fixes, before
   densification. Cuts are interpolated exactly on the circle. An
   out-and-back ride has *both* physical ends masked.
2. **Tunable distinct-user gate `HEATMAP_MIN_USERS`.** A fine display cell is
   only rendered once at least *K* **distinct users** have passed through it.
   - **K = 1 during the private beta** — everything shows, including solo
     traces. This is the honest current setting.
   - **K = 2 before any public announcement** (target trigger: ~50 contributors,
     or immediately before opening the map to the public — whichever comes
     first). One env var + a PMTiles rebuild; single-user pixels then disappear.

The eligibility gate (§3) is the third protection: a trace without consent, without
a date or not uploaded by its owner never reaches the map at all.

## 5. Residual exposures — stated plainly

The raw-trace model is deliberately weaker than the old K-anonymity aggregation.
The honest exposures:

- **Under K = 1, an individual's precise mid-route trace is visible** on the
  public map and **downloadable under ODbL**. A solo rider's route line is drawn
  as-is (minus its two endpoints). This is the core trade Paul chose ("on oublie
  K, on fait confiance à l'avenir") — it must not be presented as anonymised.
- **The K gate protects a CELL, not a ROUTE.** `HEATMAP_MIN_USERS` is *cell-K*:
  it decides whether a ~11 m cell is drawn, based on how many distinct users
  crossed *that cell*. It does **not** give *route-K* — even at K = 2, wherever
  an individual's cells happen to clear the gate, that individual's distinct
  route line is still traced through them.
- **Masking only knows the start and the end of each activity.** Any other
  sensitive place on the way (a workplace ridden past, a friend's house, a long
  stop) stays visible. So does home on a ride that starts and ends elsewhere and
  passes it mid-route.
- **A shared itinerary is not masked at all** (§1): drawn from the door, it shows
  the door to whoever has the link.
- **ODbL is irrevocable for data already published.** A user can delete their
  traces from our systems (§7), but anyone who downloaded the ODbL dataset while
  a trace was public keeps their copy. Deletion stops *future* publication and
  removes it from *our* map; it cannot recall third-party copies.

## 6. Posture for the K = 1 ramp — decision

**Ratified decision (Paul, 2026-07): the community MAP is PUBLICLY VIEWABLE; the
community DATA EXPORT is for members.** In the code, that second half is only a
login asked by the export window: the exported files themselves are public (see
below). Privacy for the raw K = 1 traces rests
on **endpoint masking + the `HEATMAP_MIN_USERS` (K) gate (both in §4)** — NOT on
gating who can *look* at the map.

Concretely:

- **The map is public.** Anonymous visitors can browse the heatmap on the home
  hero and on `/map`. Making it visible "pour donner envie" is a deliberate
  growth lever: see the map freely → sign up → contribute. The PMTiles display
  asset is served publicly to match.
- **The export window (`ExportHeatmapModal`) asks for a login**: an anonymous user
  who opens it gets a passwordless login CTA; a logged-in user exports normally.
  This is a conversion point, in the page only. The API behind it
  (`GET /export/heatmap*`, `backend/app/api/export.py`) checks no session, and the
  files sit in the public bucket: **anyone with the address can download the whole
  dataset without an account.** Never count this login as a protection. The GPX of
  an itinerary the user draws never asks for a login.

Options considered and **rejected**:

- **Login-gate the whole map until K ≥ 2 — REJECTED.** An earlier iteration
  gated all of `/map` behind login. Paul reversed it: hiding the map defeats the
  "donner envie" growth goal, and the map's privacy properties come from masking
  + K, not from who can view it. (This is why the map is public even at K = 1.)
- **Ship K = 2 from day one — not yet.** Strongest privacy, but on a
  single-/few-user beta corpus the map is nearly empty (nothing has 2 distinct
  users yet), which defeats the point of the beta. K = 2 is the pre-public-launch
  target (§4, §10), not the beta setting.

**In force: public map render + public ODbL files (login asked in the export
window only) + endpoint masking always on + K = 1 for the private beta → K = 2
before any public announcement.**
Individual precise traces are visible on the public map at K = 1; this is stated
plainly in §5 and must never be presented as anonymised. Relaxing/tightening is a
single env var (`HEATMAP_MIN_USERS`) + a PMTiles rebuild.

## 7. User rights

- **Per-activity deletion** — by the user, on `/map`: click the trace in "Ma heatmap",
  then « Supprimer cette trace », with a confirmation (`DELETE /me/activities/{id}`,
  `backend/app/services/activity_deletion.py`). Removes the activity and the raw file
  it was read from, and asks for a map rebuild; deletions made in the same 5-minute
  window share one rebuild.
  - **What stays:** an upload that held several rides (`.zip`, export folder, large
    batch) is kept whole, since the others need it. The privacy page says so. Erased by
    hand on request.
  - **It can come back:** nothing remembers what was deleted, so importing again an
    archive that holds the trace re-creates it. The user may upload it again; the drain
    also re-reads from the start an archive whose import was cut short, or that an
    operator requeues.
  - **Copies that live a little longer:** the user's own private map file, readable by
    them alone, until it is rebuilt without the trace — a minute or two later, or by
    the daily job when that rebuild fails; the file it replaces is erased at once
    ([`ma-heatmap-fichier-prive.md`](ma-heatmap-fichier-prive.md) §3); and, if the
    uploads bucket has soft delete on (the Cloud Storage default, 7 days; no deploy
    script sets it), the raw file, recoverable by an operator only.
  - A raw file that storage refuses to delete is logged as an error with its path.
- **Itineraries** — the owner deletes them from "Mes itinéraires": the shared link
  stops at once, and the row can be restored for 30 days. After that the daily job
  erases it for good (`backend/app/services/retention.py`), with its versions,
  annotations and suggestions; database backups, if any, keep it until they
  expire. Copies made by other people are theirs and stay.
- **Account deletion** — full erasure of the account and all its data, by hand on
  request; procedure in [`gdpr-deletion-runbook.md`](gdpr-deletion-runbook.md).
- **Consent withdrawal** — by email only: **no code withdraws a consent**. The
  operator sets `contribute_heatmap = false` on the activities (or deletes them),
  then rebuilds the map.
- **"Ma heatmap" share link** — optional, created and revoked by the user. It
  shows their eligible traces, endpoints masked, with the sport only.
- Standard GDPR rights (access, rectification, portability, objection) as listed
  on the in-app privacy page.

Caveat (§5): deletion cannot recall ODbL copies third parties already downloaded.

## 8. Retention

- **Raw files** (archives and loose GPX/FIT/TCX, uploads bucket): kept after the
  import; a loose file goes with its activity (§7), an archive stays. The intended
  limit is **730 days**, by a lifecycle rule of the bucket; no deploy script asserts
  it, so check it on the bucket itself. The derived `activities` rows persist for as
  long as the account is active (or until per-activity/account deletion).
- **Login requests** (email + IP): a day after they expire; the first one used per
  account and address stays, without its IP (§1).
- **Deleted itineraries**: 30 days, then erased by the daily job (§7).
- **Technical logs**: 30 days.
- **Account data**: retained while the account is active; erased on account
  deletion.

## 9. Recommended posture for the private-beta launch

1. Raw-trace display (the only mode left in the code), `HEATMAP_MIN_USERS = 1`,
   `TRACE_MASK_METERS = 200` (endpoint masking ON).
2. **Public map, public files** (§6) — the heatmap map is publicly viewable by
   anonymous visitors (home hero + `/map`), and so are the exported files; the
   login of the export window is only a nudge. Endpoint masking is the privacy
   mechanism (K = 1 hides nothing), not a page gate.
3. Ship the **reworded consent** (v3 — drops the false "anonymisées" claim)
   *with* the cutover, not before — the wording must be true of the behaviour
   actually live. *(Done; current version is v5.)*
4. *(Done.)* The raw display soaked and the OSM matching substrate
   (`osm_road_edges`, `heat_edges_agg`, …) was dropped in prod; the switch back
   to matched is no longer available.

## 10. Checklist to flip to public

- [ ] Contributor base large enough that K = 2 renders a useful map (~50 users,
      or as Paul judges).
- [ ] `HEATMAP_MIN_USERS = 2` set + PMTiles rebuilt (single-user pixels gone).
- [ ] Confirm endpoint masking is on and `TRACE_MASK_METERS` is at the chosen
      value for public.
- [ ] The map and the exported files are already public (no gate to lift). Decide
      whether the export window keeps asking for a login.
- [ ] Consent wording (v5) is live, matches the behaviour, and is shown on every
      upload path (missing today for a GPX dropped on the map, §2); decide with
      legal counsel whether users who consented under an older version need
      re-consent.
- [ ] Privacy page reflects the raw model: no "K=2 minimum / impossible to
      reconstruct an individual trace" claims remain. It must also stop promising
      an activity deletion from the Statistics page (no such button, §7).
- [ ] Confirm no `source = 'strava_api'` / `NULL` traces are in the published
      set (provenance gate green).
- [ ] Public announcement only after all boxes are checked.
