# Architecture

Vue d'ensemble de ce qui tourne aujourd'hui (pipeline **raw-trace**). Chaque
affirmation renvoie au code ; en cas de désaccord, le code a raison.

## Services et jobs (prod, GCP `europe-west1`)

Une seule image Docker (`backend/`, export statique Next.js intégré dans
`backend/static-frontend`) sert deux services Cloud Run et trois jobs —
`scripts/deploy-prod.sh`.

| Composant | Taille | Rôle |
|---|---|---|
| `common-trails-api-prod` (**web**) | 512Mi, min=1, max=1 | Frontend statique + API légère : auth (lien magique), `/imports/*`, `/me/*`, `/export/*` |
| `common-trails-worker-prod` (**worker**) | 2Gi, min=0 | Handlers Cloud Tasks : `/internal/artefacts/rebuild` (lance le job `build-pmtiles`, ne construit rien lui-même), `/internal/my-heatmap/rebuild` (fichier PMTiles privé « Ma heatmap ») |
| Job `build-pmtiles` | 8Gi | Construit et publie la heatmap commune (`backend/app/jobs/build_pmtiles.py`) |
| Job `ingest-pending-archives` | 8Gi | Draine les archives uploadées (`backend/app/jobs/ingest_pending_archives.py`) |
| Job `resync-reminder` | 512Mi | Rappels par email, vérifiés chaque jour : archive (demandé sur la page d'import, 3 jours après), compte sans aucune sortie (un seul, 3 jours après la confirmation du compte ; `FIRST_UPLOAD_REMINDER=false` l'éteint), ré-export (au plus un par an). Lien de désabonnement dans chacun. Le même passage efface les liens de connexion expirés et les itinéraires supprimés depuis plus de 30 jours, et redemande les fichiers « Ma heatmap » restés périmés |
| Cloud SQL `common-trails-prod` | db-f1-micro | Postgres 17 + PostGIS |
| Bucket `common-trails-heatmap-prod` | — | PMTiles, pointeur, raster, GeoJSONL ; relayé par le service web sur `https://chemins-communs.fr/tiles` (et `tiles.chemins-communs.fr` pour les anciens liens) ; au-delà de 16 Mio (téléchargement complet), redirection 302 vers `storage.googleapis.com` |
| Bucket uploads (`UPLOADS_BUCKET`) | — | Archives `.zip` envoyées par URL signée |

Le service web refuse les fichiers pièges (`/.env`, `/.git/…`, `*.php`…) et bloque
15 minutes (429, liste en mémoire) toute IP qui en demande trois différents :
`backend/app/scan_guard.py`.
`GET /routes` renvoie des tracés simplifiés (environ 5 m, sans altitude) depuis un cache
mémoire recalculé dès qu'un itinéraire public change ; le tracé complet reste sur
`GET /routes/{id}` et dans l'export GPX.

En dev, `docker-compose.yml` lance `db` (5487), `backend` (8787) et `frontend`
(3787, export statique servi par `frontend/serve.py`).

## Flux de données

```mermaid
flowchart LR
    U[Navigateur] -->|"GPX/FIT : POST /imports/files"| W[Service web]
    U -->|"zip : URL signée"| B[(Bucket uploads)]
    U -->|"POST /imports/strava-archive/complete"| W
    W -->|activities| DB[(Cloud SQL)]
    W -->|"Cloud Tasks artefact-rebuild-{fenêtre} (5 min)"| K[Service worker]
    K -->|"jobs:run"| BP
    S[Cloud Scheduler] -->|"samedi 11:00"| BP
    W -->|"jobs:run"| D[Job ingest-pending-archives]
    B --> D
    D -->|activities| DB
    D -->|"ping par archive"| BP[Job build-pmtiles]
    W -->|"jobs:run : fin de lot, sport"| BP
    BP -->|"lit manual_upload consenties"| DB
    BP -->|"snapshot + pointeur CAS"| T[(chemins-communs.fr/tiles)]
    T -->|"heatmap-display.json puis PMTiles"| M["/ et /map : Heatmap commune"]
    W -->|"/me/heatmap : fichier privé"| MH["/map : Ma heatmap"]
```

1. **Upload.** Petits fichiers : `POST /imports/files`
   (`backend/app/api/imports.py`), un fichier par requête, stocké dans
   `activities` avec `source='manual_upload'`. Archives : `init` → upload direct
   GCS par URL signée → `complete`, qui déclenche le job de drain
   (`run_jobs.trigger_ingest_archives_job`).
2. **Drain.** Le job lit l'archive en streaming et crée les activités. Pour
   chaque archive qui contribue, il demande un build **avant** l'email « archive
   importée » (`_ArchiveRebuildPinger`, intervalle `DRAIN_PMTILES_REPING_S`).
3. **Build.** `build_pmtiles` (mode raw) lit les activités `manual_upload`
   consenties, masque les extrémités (`TRACE_MASK_METERS`, 200 m), applique le
   plancher `HEATMAP_MIN_USERS`, produit les couches `trails` + `heat_points`
   via tippecanoe, plus la pyramide raster et le GeoJSONL d'export.
   Il produit aussi le **réseau de traces** `trace-network-<version>.bin` : le
   graphe des chemins déjà parcourus, que le navigateur lit par plages pour
   proposer des itinéraires. Un lien n'y existe que si quelqu'un est passé d'un
   point à l'autre : deux routes qui se croisent sur un pont, deux branches d'un
   lacet ou les deux côtés d'une coupure du GPS (plus de 300 m) ne sont pas reliés.
   Deux passages à moins de 12 m et de direction voisine (25°) sont un seul chemin.
   Mêmes traces masquées et même plancher que la carte ; aucun identifiant.
   L'export écrit les sous-parcours dans un fichier temporaire, puis un autre
   processus en fait le graphe (`backend/app/jobs/build_trace_network.py`) :
   12,6 Mo publiés et 2 min 20 s pour les 88 000 km de décembre 2026. S'il échoue, la heatmap se publie sans lui (erreur
   `trace network: …` dans les logs) ; `HEATMAP_TRACE_NETWORK=false` le coupe.
4. **Publication + pointeur.** Snapshot immuable
   `heatmap-display-<version>.pmtiles` → pointeur `heatmap-display.json` publié
   par **compare-and-set** sur `snapshot_started_at` → copie mutable → purge des
   anciens snapshots et réseaux. Le pointeur annonce le réseau du même build
   (`network_url`, absent s'il n'y en a pas). Des builds concurrents sont sans danger : un build plus
   ancien ne remplace jamais un pointeur plus récent
   (`_publish_pointer_cas`). Détails :
   [`heatmap-pipeline.md`](heatmap-pipeline.md#pmtiles-versioning-convention-phase-3).
5. **Affichage.** `/` et `/map` résolvent l'URL PMTiles via le pointeur
   (`frontend/lib/cdn-cache.ts`) et dessinent les couches de
   `frontend/lib/community-heatmap-layers.ts`. **« Ma heatmap »**, en bleu,
   vient d'un fichier PMTiles privé par utilisateur, reconstruit après chaque import et
   servi par `/me/heatmap/*` à son seul propriétaire
   ([`ma-heatmap-fichier-prive.md`](ma-heatmap-fichier-prive.md)). Tant que ce fichier
   n'est pas prêt, `/map` lit `GET /me/activities`, qui sert une version allégée de
   chaque trace ([`runbooks/display-geometry-cache.md`](runbooks/display-geometry-cache.md)).

**Déclencheurs du build** — événementiels, tous par `jobs:run` sur le job
`build-pmtiles` (`run_jobs.trigger_build_pmtiles_job`) : `/gpx/upload` met en
file la tâche Cloud Tasks `artefact-rebuild-{fenêtre}` (un nom par fenêtre de
5 min : une rafale = une tâche, un upload plus tard = une nouvelle tâche), que
le worker transforme en `jobs:run` via `/internal/artefacts/rebuild` ; fin de lot
`/imports/files` et changements de sport (anti-rafale
`BUILD_PMTILES_DEBOUNCE_S`) ; drain d'archive ; suppressions d'activité /
fusion de comptes. Filet de sécurité **hebdomadaire** seulement (samedi 11:00 heure de Paris,
scheduler `common-trails-rebuild-pmtiles-daily-prod`, horaire asserté par
`scripts/deploy-prod.sh` ; un build quotidien coûtait trop cher) : un
déclenchement manqué peut laisser la carte en retard jusqu'à une semaine
([`runbooks/heatmap-rebuild.md`](runbooks/heatmap-rebuild.md)).

## Confidentialité

Seules les traces `manual_upload` consenties (`backend/app/services/provenance.py`)
alimentent la carte commune ; les activités héritées de l'ancienne synchro par
l'API Strava (supprimée) restent personnelles. Une trace **sans date** (`activity_date` nul — en pratique
un itinéraire planifié) reste dans « Ma heatmap » mais n'alimente rien de public
(build, stats, export) : même prédicat SSOT `community_eligible_conditions`. Pour
une archive Strava, un fichier sans horodatage prend la date de `activities.csv`.
Extrémités masquées (`TRACE_MASK_METERS`, 200 m) et
plancher `HEATMAP_MIN_USERS` (K = 1 pendant la bêta). Modèle complet :
[`privacy-model.md`](privacy-model.md).

## Tracer un itinéraire (`/map?tracer=1`)

Tout se passe dans le navigateur, dans un worker (`frontend/lib/planner/`) : il lit
par morceaux le réseau de traces publié avec la heatmap (`network_url` du
pointeur), n'en garde que ce qui sert au sport choisi, et y cherche le chemin.
Le serveur ne calcule rien ; il ne reçoit l'itinéraire que si on l'enregistre
(`/routes`, privé par défaut).

- Rien n'est proposé hors des traces : un chemin que personne n'a pris n'existe pas
  dans le réseau. À défaut, une ligne droite en pointillés. L'enchaînement peut être
  nouveau : à un carrefour, l'outil peut passer d'une trace à une autre.
- `plan.ts` : le tracé et ses retouches (une retouche change au plus 1 km de chaque
  côté du point, plus quatre fois la longueur du geste) ; `routing.ts` : les propositions ;
  `session.ts` : l'ordre des gestes et l'annulation ; `map-view.ts` : la carte.
- Dénivelé (IGN) et type de sol (tuiles OpenFreeMap) sont demandés par le navigateur, sans
  passer par le serveur. Le tracé marche sans eux.
- Le brouillon reste dans le navigateur (`draft.ts`). Enregistrer envoie la version dont on
  est parti (`based_on`) : si l'itinéraire a changé ailleurs (412) ou appartient à un autre
  compte (403), le tracé devient une copie, rien n'est écrasé.
- « Mes itinéraires » (`/me/routes`) : renommer, dupliquer, partager par lien, GPX, corbeille
  de 30 jours. Décisions, limites et pièges : skill
  [`itineraires`](../.claude/skills/itineraires/SKILL.md).
- Un worker obéit à la politique de sécurité de sa propre réponse : les scripts ont
  donc la leur (`_SCRIPT_CSP`, `app/main.py`).

## Déploiement

Merge sur `main` → `deploy-gcp.yml` → `scripts/deploy-prod.sh` (gcloud, pas de
terraform). Voir [`ci.md`](ci.md), [`prod-deploy.md`](prod-deploy.md) et
[`configuration.md`](configuration.md).

## Hérité / gelé

Le pipeline matched (map-matching OSM → `heat_edges` → agrégat) et le routeur WASM sont
retirés. Le modèle social (collections, suggestions, voyages) est gelé : l'API existe
encore, aucun écran ne s'en sert.
Leur documentation est dans [`archive/`](archive/).
