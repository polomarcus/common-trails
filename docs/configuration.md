# Configuration — variables d'environnement

Référence des variables qui comptent, avec trois colonnes :

- **Défaut code** : valeur quand la variable est absente (`os.environ.get(...)` dans `backend/app/`).
- **Dev (compose)** : valeur posée par `docker-compose.yml` (service `backend`/`frontend`) ; « — » = non posée, donc défaut code.
- **Prod** : valeur appliquée par `scripts/deploy-prod.sh` (bloc `--env-vars-file` des deux services, `job_env_for` pour les jobs, `SECRETS` pour Secret Manager). « — » = non posée.

`.env` est optionnel en dev : `docker-compose.yml` fournit tous les défauts. `.env.example`
ne reflète pas ces défauts (il met `TEST_MODE=false`) — ne pas s'y fier.

## Cœur

| Variable | Défaut code | Dev (compose) | Prod | Rôle |
|---|---|---|---|---|
| `TEST_MODE` | `false` | `true` | `false` | Coupe les emails, Cloud Tasks et le lancement des jobs ; ouvre la connexion par mot de passe. Les autres appels externes (Nominatim) partent quand même |
| `ENV` | selon l'usage | — | — | Absente en prod. `development` retire `Secure` du cookie de session (`auth.py`) ; `production` met les logs en JSON (`logging_config.py`) ; toute autre valeur que `development` active l'avertissement de config des jobs (`main.py`). Sentry l'affiche comme environnement (`production` par défaut) |
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5487/common_trails` | `postgresql://postgres:postgres@db:5432/common_trails` | secret | Connexion Postgres |
| `JWT_SECRET` | — (refusé hors TEST_MODE si faible) | `dev-secret-change-in-production` | secret | Signe les sessions et les liens magiques (`backend/app/api/auth.py`) |
| `JWT_EXPIRE_MINUTES` | `129600` (90 j) | `10080` (7 j) | — → `129600` | Durée de session |
| `MAGIC_LINK_TTL_MIN` | `15` | — | — | Validité du lien magique |
| `FRONTEND_URL` | `http://localhost:3787` | `http://localhost:3787` | `https://chemins-communs.fr` | Origine utilisateur (liens des emails et des partages, CORS) |
| `CORS_ORIGINS` | déduit de `FRONTEND_URL` | — | — | Origines autorisées, séparées par des virgules (`backend/app/main.py`) |
| `SEED_DEMO_DATA` | vide | `true` | — | Itinéraires et voyages de démonstration en dev (le compte `admin@admin`, lui, vient de `TEST_MODE`) |
| `DB_POOL_SIZE` / `DB_MAX_OVERFLOW` | `20` / `10` | — | `5` / `3` | Pool SQLAlchemy par instance (db-f1-micro ≈ 22 connexions). `DB_POOL_SIZE` = aussi le nombre de requêtes qui tiennent une session en même temps, les autres attendent leur tour ; garder `DB_MAX_OVERFLOW` ≥ 2 (`DB_MAX_OVERFLOW` − 1 = téléchargements de `/me/activities` simultanés) |
| `RATELIMIT_ENABLED` | `true` | `false` | — → `true` | Rate limiting (slowapi) |
| `UPLOAD_RATE_LIMIT` | `200/hour` | — | — | Limite `/imports/files` et `/gpx/upload` (un compteur chacun) |
| `ARCHIVE_COMPLETE_RATE_LIMIT` | `20/hour` | — | — | Limite par utilisateur de `/imports/strava-archive/complete` |
| `OG_IMAGE_RATE_LIMIT` | `30/minute` | — | — | Limite par IP des cartes PNG `/share/…/og-image` |
| `GEOCODE_RATE_LIMIT` | `30/minute` | — | — | Limite du nom de lieu (relais Nominatim, `backend/app/api/geocode.py`) |
| `SENTRY_DSN` | vide | vide | secret | Erreurs du backend : le service web, le worker et les jobs (`init_sentry_from_env`) |
| `BETA_INVITE_CODE` | vide | — | — | Non vide : demandé à l'inscription par mot de passe (`auth.py`) |
| `READYZ_STATEMENT_TIMEOUT_MS` | `2000` | — | — | Délai maximal de la requête de `/readyz` (`health.py`) |

## Heatmap

| Variable | Défaut code | Dev (compose) | Prod | Rôle |
|---|---|---|---|---|
| `HEATMAP_MIN_USERS` | `1` | — | `1` | Plancher d'utilisateurs distincts par cellule |
| `TRACE_MASK_METERS` | `200` | — | `200` | Extrémités masquées (`trace_privacy.mask_meters`) |
| `HEATMAP_RAW_BBOX` | vide | — | `-12;34;32;62` | Écarte les traces entièrement hors région (corrompues) |
| `HEATMAP_K_ANONYMITY` | `2` | `1` | `1` | **Hérité** : ne filtre plus le rendu. Valeur `k_anonymity` annoncée par `/export` et champ `min_uc` de `stats.json` (`make pmtiles`) |
| `HEATMAP_RASTER_PYRAMID` | `false` | — | `true` | Publie la pyramide raster XYZ (calque) |
| `HEATMAP_TRACE_NETWORK` | activé | — | `true` | `false` : ne construit plus le réseau de traces des itinéraires (`build_trace_network.py`) ; au build suivant, le pointeur ne l'annonce plus et l'ancien est effacé. La heatmap ne change pas |
| `HEATMAP_GCS_BUCKET` | vide (pas d'upload) | vide | `common-trails-heatmap-prod` | Bucket de publication PMTiles / pointeur |
| `HEATMAP_ARTEFACTS_BUCKET` | vide | — | `common-trails-heatmap-prod` | Bucket public déclaré : `MY_HEATMAP_BUCKET` ne doit pas l'égaler (`my_heatmap_files._resolve_bucket`) |
| `HEATMAP_PUBLIC_BASE_URL` | `https://storage.googleapis.com/<bucket>` | — | `https://chemins-communs.fr/tiles` | Base des URLs publiées (pointeur, raster, emails) |
| `HEATMAP_DEV_PMTILES_URL` | `/heatmap-display.pmtiles` | `http://localhost:3787/heatmap-display.pmtiles` | — | Redirection d'export en dev |
| `TILES_HOST` | vide | — | `tiles.chemins-communs.fr` | Ancien hôte des tuiles : toutes ses URLs sont servies depuis le bucket (`backend/app/api/public_tiles.py`) |
| `HEATMAP_EXPORT_ISOLATED` | activé (sauf sous pytest) | — | — | Export raw dans un process enfant (`build_pmtiles._run_raw_export`) |
| `MY_HEATMAP_FILES_ENABLED` | `false` | — | `true` (défaut du script de déploiement) | Fichier PMTiles privé par utilisateur pour « Ma heatmap » ([doc](ma-heatmap-fichier-prive.md)) ; coupé → `/me/activities` |
| `MY_HEATMAP_FILES_USERS` | vide (= tous) | — | vide | Liste blanche d'ids (`,` ou `;`) pour un déploiement progressif |
| `MY_HEATMAP_BUCKET` | vide | — | `common-trails-my-heatmap-prod` | Bucket **privé** des fichiers ; refusé s'il égale un bucket public de heatmap |
| `MY_HEATMAP_LOCAL_DIR` | vide | à définir pour tester | — | Stockage disque (dev/tests uniquement) |
| `MY_HEATMAP_DEBOUNCE_S` | `60` | — | — → `60` | Fenêtre de débounce des rebuilds par utilisateur |
| `INTERNAL_MY_HEATMAP_HANDLER_URL` | vide | — | `<worker>/internal/my-heatmap/rebuild` | Cible Cloud Tasks (file `CLOUD_TASKS_ARTEFACT_QUEUE`) |
| `MY_HEATMAP_SHARE_BASE_URL` | vide (= `X-Forwarded-Proto` + `Host`) | — | — | Origine absolue des liens « Partager ma heatmap » (`/s/{jeton}/…`, [doc §10](ma-heatmap-fichier-prive.md)) et de l'image d'aperçu des liens `/share/…` |

Réglages fins du rendu (`HEATMAP_RAW_*`, `HEATMAP_PASS*`, `HEATMAP_RASTER_*`) : défauts
dans le code, liste dans le [skill `heatmap`](../.claude/skills/heatmap/SKILL.md).

## Imports, jobs et déclencheurs

| Variable | Défaut code | Dev (compose) | Prod | Rôle |
|---|---|---|---|---|
| `UPLOADS_BUCKET` | vide | — | `common-trails-common-trails-uploads-prod` | Archives uploadées par URL signée |
| `ARCHIVE_RESUMABLE_UPLOADS` | `true` | — | — (`false` si le déploiement n'a pas pu poser le CORS du bucket) | Envoi d'archive avec reprise ; `false` : un seul PUT signé |
| `GPX_BACKUP_BUCKET` | `UPLOADS_BUCKET` | `/data/gpx-backup` | — → `UPLOADS_BUCKET` | Copie des fichiers d'origine (`backend/app/services/gpx_backup.py`) |
| `MAX_ARCHIVE_BYTES` | 512 Mo | — | `2147483648` (2 Go) | Taille max d'archive (services + job drain) |
| `MAX_OPEN_ARCHIVES_PER_USER` / `MAX_ARCHIVE_INITS_PER_DAY` | `5` / `20` | — | — | Archives en cours et envois commencés par jour, par compte |
| `MAX_IMPORT_FILE_SIZE` | 50 Mo | — | — | Taille max d'une requête `/imports/files` |
| `MAX_GPX_SIZE_BYTES` | 25 Mo | — | — | Taille max d'un fichier GPX / FIT / TCX, isolé ou dans un zip |
| `MAX_GPX_XML_TAGS` | `2000000` | — | — | Nombre max de balises d'un GPX, compté avant le parsing (avec le plafond de 100 000 points) |
| `MAX_FIT_FIELD_VALUES` | `1500000` | — | — | Budget d'un FIT (messages + valeurs), compté avant le décodage |
| `MAX_CONCURRENT_PARSES` | `1` | — | — | Parsings GPX/FIT/TCX simultanés par processus (instance web 512 Mio) |
| `PARSE_SLOT_TIMEOUT_S` | `30` | — | — | Attente max d'un créneau de parsing, puis 503 |
| `GCP_PROJECT` / `GCP_REGION` | vide | — | `common-trails` / `europe-west1` | Déclenchement `jobs:run` (`backend/app/services/run_jobs.py`) |
| `INGEST_ARCHIVES_JOB_NAME` | — | — | `common-trails-ingest-pending-archives-prod` | Job déclenché à `/imports/strava-archive/complete` |
| `BUILD_PMTILES_JOB_NAME` | — | — | `common-trails-build-pmtiles-prod` | Job de build déclenché après import |
| `BUILD_PMTILES_DEBOUNCE_S` | `600` | — | — | Anti-rafale du déclencheur direct (fin de lot `/imports/files`, changement de sport), par instance |
| `DRAIN_PMTILES_REPING_S` | `1800` | — | — | Intervalle min. entre deux pings de build dans un même drain |
| `CLOUD_TASKS_LOCATION`, `CLOUD_TASKS_INVOKER_SA` | vide | — | `europe-west1`, SA invoker | Région de la file et compte qui signe le jeton OIDC. Sans le compte, la tâche part sans jeton et le worker la refuse |
| `INTERNAL_ARTEFACT_HANDLER_URL` | vide | — | `<worker>/internal/artefacts/rebuild` | Cible + audience OIDC de la tâche `artefact-rebuild` (le worker lance le job `build-pmtiles`) |
| `ARTEFACT_REBUILD_SCHEDULE_S` | `300` | — | — | Fenêtre de la tâche `artefact-rebuild-{fenêtre}` : les uploads d'une fenêtre = une tâche, lancée à sa fin |
| `CLOUD_TASKS_ARTEFACT_QUEUE` | vide | — | `common-trails-artefact-rebuild-prod` | File Cloud Tasks (`artefact-rebuild` et rebuilds « Ma heatmap »). File ou `INTERNAL_*_HANDLER_URL` vide → rien n'est mis en file |
| `OFFROAD_UNPAVED_SHARE` | `0.15` | — | — | Part de chemins non revêtus à partir de laquelle une sortie est classée tout-terrain (`backend/app/services/surface_inference.py`) |
| `OSM_SURFACE_URL` | `gs://<UPLOADS_BUCKET>/osm-surface/v1` | — | — | Index des revêtements OSM lu pour ce classement |

Les URLs `.run.app` doivent correspondre octet pour octet à l'audience OIDC
(voir [`prod-deploy.md`](prod-deploy.md) §8).

## Email

| Variable | Défaut code | Dev (compose) | Prod | Rôle |
|---|---|---|---|---|
| `ADMIN_NOTIFY_EMAIL` | *(vide : aucune notification)* | — | adresse de l'admin (`deploy-prod.sh`) | Destinataire du mail « nouveau compte confirmé » (première connexion d'un compte) |
| `EMAIL_FROM` | `Chemins Communs <onboarding@resend.dev>` | — | `Chemins Communs <no-reply@chemins-communs.fr>` | Expéditeur (services + jobs drain/rappel) |
| `FILES_RECAP_MIN_IMPORTED` | `5` | — | *(défaut)* | Récap par email après un dépôt GPX / FIT / TCX : toujours pour la première contribution, ensuite seulement à partir de ce nombre de sorties importées dans le lot |
| `FIRST_UPLOAD_REMINDER` | `false` | — | `true` (job `resync-reminder`) | Rappel unique aux comptes confirmés sans aucune sortie |
| `SUPPORT_EMAIL` | dans `backend/app/config.py` | — | — | Adresse de contact affichée dans les emails |
| `RESEND_API_KEY` | vide (envoi no-op) | — | secret | API Resend |

## Frontend (compilé dans l'export statique)

Les `NEXT_PUBLIC_*` sont figées **au build**. En prod elles sont posées par
`.github/workflows/deploy-gcp.yml` ; un build manuel doit les repasser. Celles que
`docker-compose.yml` pose sur `frontend` arrivent après le build de l'image : elles
n'ont pas d'effet. En local, les mettre dans `frontend/.env.local`
(modèle : `frontend/.env.example`) ou devant `npm run dev` / `npm run build`.

| Variable | Si absente | Prod (`deploy-gcp.yml`) | Rôle |
|---|---|---|---|
| `NEXT_PUBLIC_API_URL` | `npm run dev` : `http://localhost:8787` ; build : même origine | `""` (même origine) | Base de l'API (`frontend/lib/env-url.ts`) |
| `NEXT_PUBLIC_HEATMAP_URL` | `npm run dev` : même origine ; build : pas de heatmap commune | `https://chemins-communs.fr/tiles/heatmap-display.pmtiles` | PMTiles commune ; le pointeur `heatmap-display.json` est lu à côté (`frontend/lib/cdn-cache.ts`) |
| `NEXT_PUBLIC_MAP_STYLE_URL` | style par défaut | — | Style MapLibre personnalisé |
| `NEXT_PUBLIC_SITE_URL` | `https://chemins-communs.fr` | — | Origine des liens du sitemap et des métadonnées |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry coupé | — | Sentry frontend (inactif en prod) |
| `NEXT_PUBLIC_MAP_OFFLINE` | fond en ligne | — (CI : `true`) | Fond de carte hors-ligne pour les E2E |

## Jobs Cloud Run (prod)

`deploy-prod.sh` synchronise l'image des 3 jobs et y **fusionne** (`--update-env-vars`)
seulement les variables qui leur sont nécessaires (`job_env_for`) :
`build-pmtiles` reçoit le jeu heatmap raw + `HEATMAP_RASTER_PYRAMID` +
`HEATMAP_TRACE_NETWORK` + `HEATMAP_PUBLIC_BASE_URL` + `HEATMAP_GCS_BUCKET` ;
`ingest-pending-archives` reçoit le jeu raw + uploads, `GCP_PROJECT` / `GCP_REGION`,
`MAX_ARCHIVE_BYTES`, `BUILD_PMTILES_JOB_NAME`, `EMAIL_FROM`, `HEATMAP_PUBLIC_BASE_URL`
et le câblage « Ma heatmap » ; `resync-reminder` reçoit `EMAIL_FROM`,
`FIRST_UPLOAD_REMINDER` et ce même câblage. Les secrets sont fusionnés aussi (`job_secrets_for`). Mémoire
assertée : 8Gi pour les deux premiers, 512Mi pour `resync-reminder` (`job_memory_for`).
Durée maximale assertée : 90 min pour `build-pmtiles` (`job_timeout_for`).
