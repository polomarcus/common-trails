# GDPR deletion runbook — full account erasure (operator manual)

Audience: the operator (Paul) handling a "supprimez mon compte et toutes mes
données" request received at the privacy-policy contact address.

Scope: **full account deletion**. A user deletes a single activity alone: on
`/map`, click the trace, « Supprimer cette trace » (`DELETE /me/activities/{id}`,
`backend/app/services/activity_deletion.py`). That removes the row and the raw file
it was read from, and asks for a map rebuild. Three cases still need you:

- **Whole upload kept.** An activity that came in a `.zip`, an export folder or a large
  batch leaves that upload in place, because it holds the user's other rides. On request,
  delete the object by hand (step 3, `archive-intake/USER_ID/` or
  `gpx-archive/USER_ID/bundle-…/`); the activities already imported stay.
- **Storage refused.** The error `raw file NOT deleted with its activity: <path>` (server
  logs, Sentry) names the object or the folder left in the bucket: delete it by hand.
- **Merged accounts.** `app/services/account_merge.py` moves the rows of an old account
  without a login, not its files: they stay under that account's id, where the deletion
  does not look. Find them with `gsutil ls "gs://<UPLOADS_BUCKET>/gpx-archive/*/ACTIVITY_ID/"`
  (the id is in the log line `activity deleted: id=…`). The folder found names the old
  account; its second copy, if any, is `OLD_USER_ID/<sha256 of that file>.gpx`. For a whole
  account, list the activity ids **before** step 2: nothing leads to those files after it.

For a whole account, nothing is automatic: no endpoint, script or job deletes it.
Skipping a step leaves the data in place.

Time budget: ~15 min. Everything below is copy-paste-able; replace the
placeholder `:USER_ID` / `USER_ID` with the user's UUID (string form).

Connect to prod:

```bash
gcloud sql connect common-trails-prod --user=postgres --database=common_trails \
  --account=<prod account> --project=common-trails
```

---

## 1. Identify the user

```sql
SELECT id, email, username, created_at FROM users WHERE email = 'requester@example.com';
```

## 2. Delete the rows

The map is built from `activities` directly: deleting these rows, then rebuilding
(step 5), is what removes the user's traces from it.

```sql
BEGIN;
-- Activities: cascades activity_cells via FK ON DELETE CASCADE.
DELETE FROM activities             WHERE user_id  = ':USER_ID';
DELETE FROM magic_link_tokens      WHERE user_id  = ':USER_ID';   -- email + IP
DELETE FROM pending_archive_files  WHERE user_id  = ':USER_ID';
DELETE FROM pending_archives       WHERE user_id  = ':USER_ID';
DELETE FROM export_requests        WHERE user_id  = ':USER_ID';

-- Copies other people made of the user's itineraries point back to them, without
-- ON DELETE: detach them first, or the DELETE below fails on the foreign key.
UPDATE routes SET forked_from_id = NULL
  WHERE forked_from_id IN (SELECT id FROM routes WHERE owner_id = ':USER_ID');
UPDATE trips  SET forked_from_id = NULL
  WHERE forked_from_id IN (SELECT id FROM trips  WHERE owner_id = ':USER_ID');

-- What the user wrote on other people's itineraries.
DELETE FROM suggestions            WHERE author_id = ':USER_ID';
DELETE FROM route_annotations      WHERE author_id = ':USER_ID';

-- "Mes itinéraires", the deleted ones included (hidden for 30 days, then erased).
DELETE FROM routes                 WHERE owner_id = ':USER_ID';   -- cascades versions/forks/suggestions/tags/annotations/collection items
DELETE FROM route_collections      WHERE owner_id = ':USER_ID';   -- cascades items/annotations
DELETE FROM trips                  WHERE owner_id = ':USER_ID';   -- cascades stages/POIs

-- Consent audit trail: see the note below before deleting.
DELETE FROM contribution_consents  WHERE user_id  = ':USER_ID';
-- Finally the account itself (notifications and the share link cascade via FK).
DELETE FROM users                  WHERE id       = ':USER_ID';
COMMIT;
```

**What other accounts keep and lose.** Someone who copied a shared itinerary owns the
copy: it stays in their account, without any link to the deleted user. They lose what
hung on the deleted user's own itineraries and collections: the suggestions and
annotations they wrote there, and the entries of their collections that pointed to them.
A trip stage of theirs that used one of these itineraries stays, without its trace.

**Consent-record note.** `contribution_consents` is the legal proof that the
user's uploads were consented. Retaining proof of past consent after an
erasure request is defensible under GDPR (legal-obligation/defence basis),
but the row contains only `user_id` + consent wording — once `users` is
gone the id no longer maps to a person we can identify. Default: delete it
with everything else (data minimization). If a dispute is anticipated,
export the rows to a dated file first.

## 3. Delete the raw files (uploads bucket)

The files the user sent are kept after the import, under **several prefixes** of
the uploads bucket (`UPLOADS_BUCKET` env on the prod service):

| Prefix | Content | Written by |
|---|---|---|
| `archive-intake/USER_ID/` | whole export archives and the files taken out of them | `app/services/archive_intake.py` |
| `gpx-archive/USER_ID/` | each loose GPX/FIT/TCX and zip of them | `app/services/gpx_archive.py` |
| `USER_ID/` (bucket root) | second copy of the GPX dropped on the map | `app/services/gpx_backup.py` |
| `founder-import/USER_ID.zip` | archive placed there by an operator, if any | `app/cli/founder_import.py` |

```bash
# Verify first
for p in archive-intake/USER_ID/ gpx-archive/USER_ID/ USER_ID/ founder-import/USER_ID.zip; do
  gsutil ls -r "gs://<UPLOADS_BUCKET>/$p" | head
done

# Then delete, prefix by prefix
gsutil -m rm -r "gs://<UPLOADS_BUCKET>/archive-intake/USER_ID/"
gsutil -m rm -r "gs://<UPLOADS_BUCKET>/gpx-archive/USER_ID/"
gsutil -m rm -r "gs://<UPLOADS_BUCKET>/USER_ID/"
gsutil rm "gs://<UPLOADS_BUCKET>/founder-import/USER_ID.zip"
```

If a prefix doesn't exist, `gsutil` errors with "matched no objects" — that's
fine (the user never used that path).

## 4. Delete the private "Ma heatmap" files

Per-user PMTiles of the user's UNMASKED traces, private bucket
`common-trails-my-heatmap-prod`
([`ma-heatmap-fichier-prive.md`](ma-heatmap-fichier-prive.md)). Deleting the
`activities` rows only marks it stale; the objects must be deleted explicitly
(works whether the feature flag is on or off). The same command also kills the
user's **share link** (`my_heatmap_shares` row → `/s/<token>/…` answers 404)
and deletes the masked shared file (`shares/USER_ID/`):

Run it from `backend/` on your own machine, logged in with the prod account and with
`DATABASE_URL` pointing to prod through the Cloud SQL proxy. A Cloud Run job cannot do
it: its service account gets a 403 on this bucket.

```bash
DATABASE_URL=... MY_HEATMAP_BUCKET=common-trails-my-heatmap-prod \
  python -m app.cli.my_heatmap_files delete --user-id USER_ID
```

Backstop for a forgotten step: `python -m app.cli.my_heatmap_files sweep-orphans
--dry-run` lists file sets (`users/` and `shares/`) whose user no longer
exists, and shared files whose share was revoked (drop `--dry-run` to delete
them).

## 5. Rebuild the published files

The public files (display tiles, raster calques, exports, trace network) still
contain the pre-deletion traces until rebuilt. The build also prunes the older
display snapshots and trace networks, and the raster tiles no trace crosses any
more. Details: [`runbooks/heatmap-rebuild.md`](runbooks/heatmap-rebuild.md).

```bash
gcloud run jobs execute common-trails-build-pmtiles-prod --region=europe-west1 --wait \
  --account=<prod account> --project=common-trails
```

Two cases the build does **not** clean, to delete by hand:

- the user was the only contributor of a sport: `heatmap-display-<sport>.geojsonl.gz`
  keeps its previous content;
- no eligible trace is left at all: the build leaves the published tiles unchanged.

## 6. Distinct-user floor side-effect

Prod runs `HEATMAP_MIN_USERS = 1` (K = 1 during the beta), so removing one
contributor only removes that contributor's traces. Once the floor is raised to
2, removing one contributor can also hide cells that drop below 2 distinct
users — that is the gate working as designed, not data loss for the remaining
contributors.

## 7. What lives outside our database

- **Emails**: the sending history at Resend, and the "Nouveau compte" notification
  in the admin mailbox, both contain the address. Delete them there.
- **Sentry**: errors sent before the scrubbing of addresses may contain it. Search the
  address there and delete those issues.
- **Server logs** (Cloud Run): some lines carry the user id. They expire after 30 days.
- **The user's browser**: a drawing in progress stays in it until they log out. We
  cannot erase it; tell them.
- **Database backups**: if Cloud SQL keeps automatic backups, the deleted rows stay
  in them until they expire. Check the instance.

## 8. Confirm to the requester

Verification queries (all must return 0):

```sql
SELECT
  (SELECT count(*) FROM users                 WHERE id = ':USER_ID')        AS users,
  (SELECT count(*) FROM activities            WHERE user_id = ':USER_ID')   AS activities,
  (SELECT count(*) FROM routes                WHERE owner_id = ':USER_ID')  AS routes,
  (SELECT count(*) FROM route_collections     WHERE owner_id = ':USER_ID')  AS collections,
  (SELECT count(*) FROM trips                 WHERE owner_id = ':USER_ID')  AS trips,
  (SELECT count(*) FROM suggestions           WHERE author_id = ':USER_ID') AS suggestions,
  (SELECT count(*) FROM route_annotations     WHERE author_id = ':USER_ID') AS annotations,
  (SELECT count(*) FROM magic_link_tokens     WHERE user_id = ':USER_ID')   AS login_requests,
  (SELECT count(*) FROM pending_archives      WHERE user_id = ':USER_ID')   AS archives,
  (SELECT count(*) FROM pending_archive_files WHERE user_id = ':USER_ID')   AS archive_files,
  (SELECT count(*) FROM export_requests       WHERE user_id = ':USER_ID')   AS exports,
  (SELECT count(*) FROM notifications         WHERE user_id = ':USER_ID')   AS notifications,
  (SELECT count(*) FROM route_versions        WHERE author_id = ':USER_ID') AS versions,
  (SELECT count(*) FROM route_forks           WHERE forked_by_id = ':USER_ID') AS forks,
  (SELECT count(*) FROM contribution_consents WHERE user_id = ':USER_ID')   AS consents,
  (SELECT count(*) FROM my_heatmap_files      WHERE user_id = ':USER_ID')   AS private_files,
  (SELECT count(*) FROM my_heatmap_shares     WHERE user_id = ':USER_ID')   AS shares;
```

Then list the four prefixes of step 3 again: nothing must be left.

Reply within the 1-month GDPR window; mention that ODbL exports produced
BEFORE the deletion may persist in third-party copies. Those exports contain
the user's **raw traces with masked endpoints** (not anonymous aggregates), so
say so plainly (see [`privacy-model.md`](privacy-model.md) §5).
